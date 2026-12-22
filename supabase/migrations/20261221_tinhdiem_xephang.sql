BEGIN;

-- ============================================================================
-- 1. XÓA SẠCH DỮ LIỆU TEST CŨ (theo quyết định đã chốt)
-- ============================================================================
-- CASCADE sẽ tự động xóa sạch các dòng liên quan trong game_session_players
-- (do có khóa ngoại ON DELETE CASCADE).
TRUNCATE TABLE public.game_sessions CASCADE;

-- ============================================================================
-- 2. BỔ SUNG CỘT points_earned VÀ INDEX CHO CÁC BẢNG LỊCH SỬ
-- ============================================================================
ALTER TABLE public.game_session_players
  ADD COLUMN IF NOT EXISTS points_earned INTEGER NOT NULL DEFAULT 0;

-- Thêm ràng buộc không âm theo cách an toàn (chạy lại nhiều lần không báo lỗi trùng)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'game_session_players_points_earned_non_negative'
  ) THEN
    ALTER TABLE public.game_session_players
      ADD CONSTRAINT game_session_players_points_earned_non_negative
      CHECK (points_earned >= 0);
  END IF;
END $$;

-- Tăng tốc lọc bảng xếp hạng Tuần này / Tháng này theo status + ended_at
CREATE INDEX IF NOT EXISTS idx_game_sessions_status_ended_at
  ON public.game_sessions (status, ended_at DESC);

-- ============================================================================
-- 3. TẠO BẢNG TỔNG HỢP rankings (BXH TOÀN THỜI GIAN)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.rankings (
  player_id      UUID        PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  total_points   INTEGER     NOT NULL DEFAULT 0 CHECK (total_points >= 0),
  matches_played INTEGER     NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
  matches_won    INTEGER     NOT NULL DEFAULT 0 CHECK (matches_won >= 0),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index phục vụ sắp xếp BXH & phá hòa (mục 5.2 đặc tả)
CREATE INDEX IF NOT EXISTS idx_rankings_leaderboard
  ON public.rankings (total_points DESC, matches_won DESC, matches_played ASC, updated_at ASC);

-- ============================================================================
-- 4. KHÓA CHẶT BẢO MẬT RLS & PHÂN QUYỀN (CHỈ service_role ĐƯỢC GHI)
-- ============================================================================
ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_session_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rankings ENABLE ROW LEVEL SECURITY;

-- Xóa các policy cũ có thể đang cấp quyền ghi (INSERT/UPDATE/DELETE/ALL)
-- trên game_sessions, game_session_players và rankings (tránh sót policy chủ phòng cũ)
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('game_sessions', 'game_session_players', 'rankings')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- Thu hồi toàn bộ quyền ghi trực tiếp từ client (anon / authenticated)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  public.game_sessions,
  public.game_session_players,
  public.rankings
FROM anon, authenticated;

-- Riêng bảng rankings không cho client đọc trực tiếp -> mọi truy vấn đi qua API / RPC
REVOKE SELECT ON TABLE public.rankings FROM anon, authenticated;

-- Đảm bảo authenticated vẫn đọc được lịch sử của CHÍNH MÌNH (cho GET /api/history/mine)
GRANT SELECT ON TABLE public.game_sessions, public.game_session_players TO authenticated;

-- Policy 1: Người chơi chỉ đọc các dòng game_session_players có player_id của mình
CREATE POLICY game_session_players_select_own
  ON public.game_session_players
  FOR SELECT
  TO authenticated
  USING (player_id = auth.uid());

-- Policy 2: Người chơi chỉ đọc thông tin game_sessions mà mình có tham gia
CREATE POLICY game_sessions_select_own
  ON public.game_sessions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.game_session_players gsp
      WHERE gsp.session_id = game_sessions.id
        AND gsp.player_id = auth.uid()
    )
  );

-- Cấp đầy đủ quyền cho service_role (backend server)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.game_sessions,
  public.game_session_players,
  public.rankings
TO service_role;

-- ============================================================================
-- 5. RPC 1: finalize_game_match (chốt ván đấu nguyên tử + chống cộng điểm đúp)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.finalize_game_match(
  p_session_id UUID,
  p_match_id   UUID,
  p_ended_at   TIMESTAMPTZ,
  p_results    JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_session           RECORD;
  v_item              RECORD;
  v_total_rows        INT;
  v_distinct_players  INT;
  v_distinct_places   INT;
  v_players_json      JSONB;
BEGIN
  -- 1. Khóa dòng game_sessions của ván này (chống race condition khi gọi 2 lần sát nhau)
  SELECT id, status, match_id, mode
  INTO v_session
  FROM public.game_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Không tìm thấy phiên game %', p_session_id;
  END IF;

  -- 2. Chốt chống cộng điểm đúp (Idempotency guard):
  --    Nếu ván đã COMPLETED trước đó, trả ngay tổng điểm hiện tại từ rankings và DỪNG.
  IF v_session.status = 'COMPLETED' THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'playerId', gsp.player_id,
        'totalPoints', COALESCE(r.total_points, 0),
        'matchesPlayed', COALESCE(r.matches_played, 0),
        'matchesWon', COALESCE(r.matches_won, 0)
      )
      ORDER BY gsp.placement ASC NULLS LAST
    ), '[]'::jsonb)
    INTO v_players_json
    FROM public.game_session_players gsp
    LEFT JOIN public.rankings r ON r.player_id = gsp.player_id
    WHERE gsp.session_id = p_session_id;

    RETURN jsonb_build_object(
      'alreadyCompleted', true,
      'players', v_players_json
    );
  END IF;

  IF v_session.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'Phiên game % đã bị hủy trước đó', p_session_id;
  END IF;

  -- 3. Validate mảng kết quả p_results
  IF p_results IS NULL
     OR jsonb_typeof(p_results) <> 'array'
     OR jsonb_array_length(p_results) < 2 THEN
    RAISE EXCEPTION 'p_results phải là mảng JSON có ít nhất 2 người chơi';
  END IF;

  SELECT
    COUNT(*),
    COUNT(DISTINCT x."playerId"),
    COUNT(DISTINCT x."placement")
  INTO v_total_rows, v_distinct_players, v_distinct_places
  FROM jsonb_to_recordset(p_results) AS x(
    "playerId"     UUID,
    "username"     TEXT,
    "status"       TEXT,
    "placement"    SMALLINT,
    "pointsEarned" INTEGER
  );

  IF v_distinct_players <> v_total_rows THEN
    RAISE EXCEPTION 'p_results có playerId bị trùng';
  END IF;

  IF v_distinct_places <> v_total_rows THEN
    RAISE EXCEPTION 'p_results có placement bị trùng';
  END IF;

  FOR v_item IN
    SELECT *
    FROM jsonb_to_recordset(p_results) AS x(
      "playerId"     UUID,
      "username"     TEXT,
      "status"       TEXT,
      "placement"    SMALLINT,
      "pointsEarned" INTEGER
    )
  LOOP
    IF v_item."playerId" IS NULL THEN
      RAISE EXCEPTION 'playerId không được rỗng';
    END IF;
    IF v_item."status" NOT IN ('FINISHED', 'FORFEIT') THEN
      RAISE EXCEPTION 'status không hợp lệ: %', v_item."status";
    END IF;
    IF v_item."placement" IS NULL OR v_item."placement" < 1 THEN
      RAISE EXCEPTION 'placement không hợp lệ: %', v_item."placement";
    END IF;
    IF v_item."pointsEarned" IS NULL OR v_item."pointsEarned" < 0 THEN
      RAISE EXCEPTION 'pointsEarned phải >= 0';
    END IF;
    IF v_item."status" = 'FORFEIT' AND v_item."pointsEarned" <> 0 THEN
      RAISE EXCEPTION 'Người chơi FORFEIT (%) phải có pointsEarned = 0', v_item."playerId";
    END IF;
  END LOOP;

  -- 4. Cập nhật trạng thái ván thành COMPLETED
  UPDATE public.game_sessions
  SET status   = 'COMPLETED',
      match_id = p_match_id,
      ended_at = p_ended_at
  WHERE id = p_session_id;

  -- 5. Upsert kết quả từng người chơi vào game_session_players
  --    và cộng dồn vào rankings (chỉ cho chế độ PvP 2p / 4p)
  FOR v_item IN
    SELECT *
    FROM jsonb_to_recordset(p_results) AS x(
      "playerId"     UUID,
      "username"     TEXT,
      "status"       TEXT,
      "placement"    SMALLINT,
      "pointsEarned" INTEGER
    )
  LOOP
    INSERT INTO public.game_session_players (
      session_id, player_id, username, status, placement, points_earned, left_at
    )
    VALUES (
      p_session_id,
      v_item."playerId",
      COALESCE(NULLIF(v_item."username", ''), v_item."playerId"::TEXT),
      v_item."status",
      v_item."placement",
      v_item."pointsEarned",
      p_ended_at
    )
    ON CONFLICT (session_id, player_id) DO UPDATE SET
      username      = EXCLUDED.username,
      status        = EXCLUDED.status,
      placement     = EXCLUDED.placement,
      points_earned = EXCLUDED.points_earned,
      left_at       = EXCLUDED.left_at;

    IF v_session.mode IN ('2p', '4p') THEN
      INSERT INTO public.rankings (
        player_id, total_points, matches_played, matches_won, updated_at
      )
      VALUES (
        v_item."playerId",
        v_item."pointsEarned",
        1,
        CASE WHEN v_item."placement" = 1 AND v_item."status" = 'FINISHED' THEN 1 ELSE 0 END,
        p_ended_at
      )
      ON CONFLICT (player_id) DO UPDATE SET
        total_points   = public.rankings.total_points + EXCLUDED.total_points,
        matches_played = public.rankings.matches_played + 1,
        matches_won    = public.rankings.matches_won + EXCLUDED.matches_won,
        updated_at     = EXCLUDED.updated_at;
    END IF;
  END LOOP;

  -- 6. Trả về tổng điểm MỚI của từng người chơi để server gửi thẳng trong GAME_OVER_BC
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'playerId', gsp.player_id,
      'totalPoints', COALESCE(r.total_points, 0),
      'matchesPlayed', COALESCE(r.matches_played, 0),
      'matchesWon', COALESCE(r.matches_won, 0)
    )
    ORDER BY gsp.placement ASC NULLS LAST
  ), '[]'::jsonb)
  INTO v_players_json
  FROM public.game_session_players gsp
  LEFT JOIN public.rankings r ON r.player_id = gsp.player_id
  WHERE gsp.session_id = p_session_id;

  RETURN jsonb_build_object(
    'alreadyCompleted', false,
    'players', v_players_json
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_game_match(UUID, UUID, TIMESTAMPTZ, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_game_match(UUID, UUID, TIMESTAMPTZ, JSONB)
  TO service_role;

-- ============================================================================
-- 6. RPC 2: get_leaderboard (lọc Tuần / Tháng / Toàn thời gian theo UTC+7)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_leaderboard(
  p_period       TEXT DEFAULT 'all',
  p_limit        INT  DEFAULT 50,
  p_offset       INT  DEFAULT 0,
  p_requester_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_period  TEXT;
  v_limit   INT;
  v_offset  INT;
  v_start   TIMESTAMPTZ;
  v_entries JSONB;
  v_me      JSONB;
BEGIN
  -- Chuẩn hóa tham số đầu vào (chống tham số rác / tải quá lớn)
  v_period := CASE WHEN p_period IN ('week', 'month', 'all') THEN p_period ELSE 'all' END;
  v_limit  := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);

  IF v_period = 'all' THEN
    -- Toàn thời gian: đọc thẳng từ bảng tổng hợp rankings (nhanh nhờ index)
    WITH ranked AS (
      SELECT
        ROW_NUMBER() OVER (
          ORDER BY
            r.total_points DESC,
            CASE WHEN r.matches_played > 0
              THEN ROUND((r.matches_won::numeric / r.matches_played) * 100, 1)
              ELSE 0
            END DESC,
            r.matches_won DESC,
            r.matches_played ASC,
            r.updated_at ASC,
            r.player_id ASC
        )::INT AS rank,
        r.player_id,
        p.username,
        p.avatar_url,
        r.matches_played,
        r.matches_won,
        CASE WHEN r.matches_played > 0
          THEN ROUND((r.matches_won::numeric / r.matches_played) * 100, 1)
          ELSE 0
        END AS win_rate,
        r.total_points
      FROM public.rankings r
      JOIN public.profiles p ON p.id = r.player_id
      WHERE r.matches_played > 0
    )
    SELECT
      (
        SELECT COALESCE(jsonb_agg(
          jsonb_build_object(
            'rank', rank,
            'playerId', player_id,
            'username', username,
            'avatarUrl', avatar_url,
            'matchesPlayed', matches_played,
            'matchesWon', matches_won,
            'winRate', win_rate,
            'totalPoints', total_points
          )
          ORDER BY rank ASC
        ), '[]'::jsonb)
        FROM (SELECT * FROM ranked ORDER BY rank ASC LIMIT v_limit OFFSET v_offset) page
      ),
      (
        SELECT jsonb_build_object(
          'rank', rank,
          'playerId', player_id,
          'username', username,
          'avatarUrl', avatar_url,
          'matchesPlayed', matches_played,
          'matchesWon', matches_won,
          'winRate', win_rate,
          'totalPoints', total_points
        )
        FROM ranked
        WHERE p_requester_id IS NOT NULL AND player_id = p_requester_id
        LIMIT 1
      )
    INTO v_entries, v_me;
  ELSE
    -- Tuần này / Tháng này: tính mốc 00:00:00 đầu tuần (thứ Hai) hoặc ngày 01 theo giờ VN (UTC+7)
    v_start := date_trunc(v_period, now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh';

    WITH aggregated AS (
      SELECT
        gsp.player_id,
        p.username,
        p.avatar_url,
        COUNT(*)::INT AS matches_played,
        COUNT(*) FILTER (WHERE gsp.placement = 1 AND gsp.status = 'FINISHED')::INT AS matches_won,
        COALESCE(SUM(gsp.points_earned), 0)::INT AS total_points,
        MAX(gs.ended_at) AS last_updated
      FROM public.game_session_players gsp
      JOIN public.game_sessions gs ON gs.id = gsp.session_id
      JOIN public.profiles p ON p.id = gsp.player_id
      WHERE gs.status = 'COMPLETED'
        AND gs.mode IN ('2p', '4p')
        AND gsp.status IN ('FINISHED', 'FORFEIT')
        AND gs.ended_at >= v_start
      GROUP BY gsp.player_id, p.username, p.avatar_url
    ),
    ranked AS (
      SELECT
        ROW_NUMBER() OVER (
          ORDER BY
            a.total_points DESC,
            ROUND((a.matches_won::numeric / a.matches_played) * 100, 1) DESC,
            a.matches_won DESC,
            a.matches_played ASC,
            a.last_updated ASC,
            a.player_id ASC
        )::INT AS rank,
        a.player_id,
        a.username,
        a.avatar_url,
        a.matches_played,
        a.matches_won,
        ROUND((a.matches_won::numeric / a.matches_played) * 100, 1) AS win_rate,
        a.total_points
      FROM aggregated a
    )
    SELECT
      (
        SELECT COALESCE(jsonb_agg(
          jsonb_build_object(
            'rank', rank,
            'playerId', player_id,
            'username', username,
            'avatarUrl', avatar_url,
            'matchesPlayed', matches_played,
            'matchesWon', matches_won,
            'winRate', win_rate,
            'totalPoints', total_points
          )
          ORDER BY rank ASC
        ), '[]'::jsonb)
        FROM (SELECT * FROM ranked ORDER BY rank ASC LIMIT v_limit OFFSET v_offset) page
      ),
      (
        SELECT jsonb_build_object(
          'rank', rank,
          'playerId', player_id,
          'username', username,
          'avatarUrl', avatar_url,
          'matchesPlayed', matches_played,
          'matchesWon', matches_won,
          'winRate', win_rate,
          'totalPoints', total_points
        )
        FROM ranked
        WHERE p_requester_id IS NOT NULL AND player_id = p_requester_id
        LIMIT 1
      )
    INTO v_entries, v_me;
  END IF;

  RETURN jsonb_build_object(
    'entries', COALESCE(v_entries, '[]'::jsonb),
    'me', v_me
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_leaderboard(TEXT, INT, INT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_leaderboard(TEXT, INT, INT, UUID)
  TO service_role;

COMMIT;
