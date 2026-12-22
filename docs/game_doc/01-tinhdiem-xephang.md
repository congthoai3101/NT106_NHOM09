# ĐẶC TẢ TÍNH NĂNG: TÍNH ĐIỂM, XẾP HẠNG VÀ KẾT THÚC VÁN

* **Dự án:** Game Tiến Lên Miền Nam — NT106 (Nhóm 09)
* **Trạng thái:** Đã thống nhất thiết kế (chờ triển khai)
* **Ngày chốt đặc tả:** 2026-12-21
* **Phạm vi tài liệu:** Chỉ ghi nhận đặc tả đã thảo luận; chưa chỉnh sửa mã nguồn hay các tài liệu khác.

---

## 1. Mục tiêu và phạm vi

### 1.1. Trong phạm vi giai đoạn hiện tại

1. **Tính điểm cơ bản theo thứ hạng** cho các ván PvP (2 người thật và 4 người thật).
2. **Sửa lỗi xếp hạng và quy chuẩn hóa luật bỏ cuộc / mất kết nối** (`FORFEIT`) quá thời gian ân hạn 30 giây.
3. **Kết thúc ván và hiển thị kết quả:** gửi đầy đủ thông tin tổng kết qua `GAME_OVER_BC (3017)` (bao gồm lật `remainingCards`), server đóng phòng ngay sau đó, client giữ màn/modal Tổng kết cho đến khi người chơi tự bấm về sảnh.
4. **Lưu trữ bền vững & bảo mật trên Supabase:** bổ sung cột `points_earned` trong `game_session_players`, bảng tổng hợp `rankings`, cập nhật nguyên tử qua Postgres RPC bằng `SUPABASE_SERVICE_ROLE_KEY` phía server và khóa chặt RLS.
5. **Bảng xếp hạng (`Leaderboard`):** hỗ trợ đầy đủ bộ lọc `Tuần này`, `Tháng này`, `Toàn thời gian` qua Backend API `GET /api/leaderboard`.
6. **Lịch sử trận đấu:** bổ sung hiển thị điểm đạt được (`pointsEarned`) trong `GET /api/history/mine` và màn Lịch sử trận đấu.

### 1.2. Ngoài phạm vi giai đoạn hiện tại (để mở rộng sau)

* Điểm thưởng/phạt đặc biệt: **chặt heo, chặt chồng, thối 2, thối hàng (tứ quý / đôi thông), cóng (13 lá), tới trắng** (`SPECIAL_ACTION_BC (3015)`).
* **Chơi lại nhiều ván trong cùng một phòng** (do hiện tại `game_sessions.id` đang dùng `room.id`).
* **Hệ thống mùa giải (`seasons`) và reset điểm định kỳ** — nhãn `Mùa giải 01` trên UI giữ cố định.
* **Tính điểm xếp hạng cho chế độ đấu với Bot** (không cộng điểm xếp hạng cho trận có Bot).

---

## 2. Quy tắc tính điểm và thứ hạng

### 2.1. Bảng điểm nền theo thứ hạng (chỉ cộng, không trừ)

| Chế độ | Hạng 1 (Nhất) | Hạng 2 (Nhì) | Hạng 3 (Ba) | Hạng 4 (Bét) | `FORFEIT` (Bỏ cuộc / rớt mạng quá 30s) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Đấu 4 người (`4p`)** | `+15` | `+10` | `+5` | `0` | **`0`** |
| **Đấu 2 người (`2p`)** | `+10` | `0` | — | — | **`0`** |
| **Đấu với Bot** *(khi triển khai sau)* | Không tính điểm | Không tính điểm | — | — | Không tính điểm |

* Mô hình **không trừ điểm** (`pointsEarned >= 0` với mọi người chơi, `total_points` không âm).
* Chỉ cộng điểm cho các ván PvP có trạng thái phiên là `COMPLETED`.
* **Nguyên tắc `FORFEIT`:** người chơi có trạng thái `FORFEIT` **luôn nhận `0` điểm**, bất kể thứ hạng cuối cùng được gán là bao nhiêu (kể cả trong ván 4 người có nhiều người bỏ cuộc khiến người bỏ cuộc sau được xếp hạng 2 hoặc hạng 3).
* **Nhãn hiển thị thứ hạng (`title`):**
  * Chế độ 4 người: `1 → "Nhất"`, `2 → "Nhì"`, `3 → "Ba"`, `4 → "Bét"`.
  * Chế độ 2 người: `1 → "Nhất"`, `2 → "Bét"` (hoặc `"Thua"` trên giao diện lịch sử; payload `GAME_OVER_BC` thống nhất dùng `"Nhất"` / `"Nhì"` hoặc `"Nhất"` / `"Bét"` — quy ước chuẩn hóa ở đây: `['Nhất', 'Nhì', 'Ba', 'Bét']` theo `placement - 1`, còn chế độ 2 người vị trí 2 hiển thị `"Nhì"` / `"Thua"` ở UI).

### 2.2. Xếp hạng trận đấu & xử lý bỏ cuộc / mất kết nối

* **Quyết định thống nhất (cập nhật lại `game-rules.md.md` & `requirements.md`):**
  * **KHÔNG áp dụng luật "Hòa" khi thoát/mất kết nối ở chế độ 2 người** (để tránh hành vi cố tình rút mạng/tắt app khi sắp thua làm người thắng mất `+10` điểm).
  * Người chơi rời phòng hoặc mất kết nối và **không kết nối lại trong 30 giây ân hạn (`RECONNECT_GRACE_MS`)** bị xử `FORFEIT` (`0` điểm).

* **Cấu trúc lưu thứ hạng trong `TienLenGame` (sửa bug xếp hạng ngược hiện tại):**
  * Hiện tại [tienLenGame.ts](file:///home/quang/NT106_NHOM09/src/game/tienLenGame.ts#L276) gọi `game.standings.push(playerId)` cho người bỏ cuộc, dẫn đến người bỏ cuộc sớm bị xếp **Nhất (hạng 1)**.
  * Cần tách thành **2 mảng riêng biệt**:
    * `finishedStandings: string[]` — những người **đánh hết bài hợp lệ**, theo đúng thứ tự về trước → sau.
    * `forfeitedStandings: string[]` — những người **bỏ cuộc / quá hạn 30s**, theo đúng thứ tự bỏ cuộc trước → sau.
  * Khi xác định người chơi còn đang thi đấu (`activePlayers`):
    ```ts
    activePlayers = players.filter(
      (p) => !finishedStandings.includes(p.id) && !forfeitedStandings.includes(p.id)
    );
    ```
  * **Ván kết thúc khi:** `activePlayers.length <= 1`.
  * **Thứ hạng cuối cùng (`finalStandings`) khi ván kết thúc:**
    ```ts
    finalStandings = [
      ...finishedStandings,
      ...activePlayers.map((p) => p.id),      // 0 hoặc 1 người còn trụ lại cuối cùng
      ...[...forfeitedStandings].reverse()    // Người bỏ cuộc SAU xếp trên người bỏ cuộc TRƯỚC
    ];
    ```
  * **Trạng thái (`status`) của từng người chơi khi tổng kết:**
    * Nằm trong `forfeitedStandings` → `FORFEIT` (`pointsEarned = 0`).
    * Nằm trong `finishedStandings` hoặc là người cuối cùng trong `activePlayers` khi ván kết thúc → `FINISHED` (hưởng điểm theo `placement`).

#### Ví dụ kiểm chứng (chế độ 4 người: A, B, C, D)

| Kịch bản | `finishedStandings` | `activePlayers` | `forfeitedStandings` | Kết quả (`Hạng — Người — Trạng thái — Điểm`) |
| :--- | :---: | :---: | :---: | :--- |
| Đánh bình thường | `[A, B, C]` | `[D]` | `[]` | 1: A (`FINISHED`, `+15`) · 2: B (`FINISHED`, `+10`) · 3: C (`FINISHED`, `+5`) · 4: D (`FINISHED`, `0`) |
| C bỏ cuộc giữa chừng, A và B đánh hết | `[A, B]` | `[D]` | `[C]` | 1: A (`FINISHED`, `+15`) · 2: B (`FINISHED`, `+10`) · 3: D (`FINISHED`, `+5`) · 4: C (`FORFEIT`, `0`) |
| C bỏ cuộc trước, sau đó B bỏ cuộc, A đánh hết | `[A]` | `[D]` | `[C, B]` | 1: A (`FINISHED`, `+15`) · 2: D (`FINISHED`, `+10`) · 3: B (`FORFEIT`, **`0`**) · 4: C (`FORFEIT`, **`0`**) |
| A đánh hết (Nhất), sau đó C rồi B bỏ cuộc | `[A]` | `[D]` | `[C, B]` | 1: A (`FINISHED`, `+15`) · 2: D (`FINISHED`, `+10`) · 3: B (`FORFEIT`, **`0`**) · 4: C (`FORFEIT`, **`0`**) |
| C, B, A lần lượt bỏ cuộc, chỉ còn D online | `[]` | `[D]` | `[C, B, A]` | 1: D (`FINISHED`, `+15`) · 2: A (`FORFEIT`, **`0`**) · 3: B (`FORFEIT`, **`0`**) · 4: C (`FORFEIT`, **`0`**) |

#### Ví dụ kiểm chứng (chế độ 2 người: A, B)

| Kịch bản | Kết quả |
| :--- | :--- |
| A đánh hết bài | 1: A (`FINISHED`, `+10`) · 2: B (`FINISHED`, `0`) |
| A rớt mạng quá 30s / rời phòng, B còn online | 1: B (`FINISHED`, `+10`) · 2: A (`FORFEIT`, `0`) |

---

## 3. Xử lý trường hợp biên & độ tin cậy

### 3.1. Cả phòng đều mất kết nối / rời phòng không có người hoàn thành

* **Điều kiện hủy ván (`CANCELLED`):** khi `finishedStandings.length === 0` **và** không còn `activePlayer` nào đang kết nối/chơi (ví dụ tất cả cùng mất kết nối hoặc rời phòng trước khi có người thắng).
* Khi đó:
  * `game_sessions.status = 'CANCELLED'`
  * Các dòng `game_session_players` chưa có kết quả giữ trạng thái `FORFEIT` (hoặc `CANCELLED`) với `points_earned = 0`, `placement = NULL`.
  * **Không** cộng điểm, **không** tăng `matches_played` hoặc `matches_won` trong `rankings`.
* Ngược lại, nếu đã có **ít nhất 1 người `FINISHED`** (kể cả thắng do đối thủ bỏ cuộc khi người đó vẫn còn online), phiên vẫn là `COMPLETED` và người đó giữ nguyên điểm thắng.

### 3.2. Lỗi ghi cơ sở dữ liệu tạm thời khi kết thúc ván

* Nếu RPC `finalize_game_match` thất bại (mất mạng tới Supabase, timeout, v.v.):
  * Server **ghi log lỗi đầy đủ** (kèm `roomId`, `matchId`, danh sách `standings`).
  * Server **vẫn phát `GAME_OVER_BC (3017)`** kèm trường `persisted: false` để các client không bị treo giữa bàn bài.
  * Phía client hiển thị thông báo nhẹ trên màn tổng kết: *"Chưa lưu được điểm lên máy chủ, vui lòng kiểm tra lại lịch sử sau."*
  * Sau này có thể bổ sung cơ chế retry/dead-letter queue nếu cần; trong phạm vi hiện tại không giữ phòng sống vô hạn chỉ để chờ DB.

### 3.3. Đồng bộ khóa (`withRoomLock`) và chống ghi trùng (Idempotency)

* Mọi lời gọi `finishGame(room)` đều chạy bên trong `withRoomLock(room.room.id, ...)` và có cờ kiểm tra `room.game` (gán `room.game = undefined` sau khi hoàn tất) để tránh gọi kết thúc ván 2 lần từ hai sự kiện sát nhau (ví dụ: đánh lá cuối cùng trùng thời điểm `graceTimer` của người khác nổ).
* Ở tầng DB, RPC `finalize_game_match` khóa hàng `game_sessions` bằng `SELECT ... FOR UPDATE`: nếu `status = 'COMPLETED'` hoặc `match_id` đã được chốt trước đó thì **trả về ngay kết quả đã lưu và không cộng điểm lại lần 2**.

---

## 4. Vòng đời phòng chơi và luồng kết thúc ván (UX)

### 4.1. Thứ tự xử lý phía Server

```mermaid
sequenceDiagram
    participant C as Clients (trong phòng)
    participant S as TCP Game Server
    participant DB as Supabase (Postgres RPC)

    Note over S: Điều kiện kết thúc ván đạt (activePlayers <= 1)
    S->>S: Tính finalStandings, status, pointsEarned (in-memory)
    S->>DB: RPC finalize_game_match(...) [Service Role]
    alt Lưu thành công
        DB-->>S: ok + totalPoints mới của từng người chơi
        S->>C: GAME_OVER_BC (3017) { persisted: true, standings, ... }
    else Lỗi DB
        DB-->>S: error
        S->>S: Log lỗi
        S->>C: GAME_OVER_BC (3017) { persisted: false, standings, ... }
    end
    S->>S: Dọn graceTimers, turnTimer, room.game = undefined
    S->>DB: Xóa phòng hoạt động khỏi bảng rooms
    S->>C: ROOM_CLOSED_BC (2010) { reason: "Ván đấu đã kết thúc.", matchEnded: true }
```

### 4.2. Hành vi phía Client

* Khi nhận `GAME_OVER_BC (3017)`:
  * Đặt cờ trạng thái `showingGameOver = true`.
  * Xóa `localStorage.currentRoomCode`, dừng đồng hồ lượt, vô hiệu hóa nút Đánh bài / Bỏ lượt.
  * Mở **Màn/Modal Tổng kết cuối ván** hiển thị đầy đủ bảng xếp hạng, lá bài còn lại, điểm nhận được và tổng điểm mới (nếu có).
* Khi nhận `ROOM_CLOSED_BC (2010)` ngay sau đó:
  * Nếu `showingGameOver === true` **hoặc** `payload.matchEnded === true`:
    * Client **chỉ** dọn state phòng ngầm (`currentRoom = null`, `myCards = []`, `selectedCards.clear()`, `playerCardCounts = {}`, `currentTurnPlayerId = ''`, làm mới danh sách phòng).
    * **KHÔNG** đóng màn Tổng kết, **KHÔNG** đá về sảnh, **KHÔNG** hiện banner *"Phòng đã bị đóng"*.
* Chỉ khi người chơi bấm:
  * **"Về sảnh"** → đóng màn Tổng kết (`showingGameOver = false`), quay về màn sảnh.
  * **"Xem bảng xếp hạng"** → đóng màn Tổng kết, chuyển sang màn `leaderboard` và tải dữ liệu mới.
  * **"Xem lịch sử"** → đóng màn Tổng kết, chuyển sang màn `history` và tải dữ liệu mới.
* Khi `ROOM_CLOSED_BC (2010)` đến trong các trường hợp khác (chủ phòng hủy phòng chờ, mất kết nối chủ phòng khi chưa bắt đầu ván): giữ nguyên hành vi cũ (về sảnh + hiện banner).

---

## 5. Đặc tả Bảng xếp hạng (`Leaderboard`)

### 5.1. Dữ liệu được tính vào xếp hạng

* **Chỉ tính** các bản ghi thỏa mãn đồng thời:
  * `game_sessions.status = 'COMPLETED'`
  * `game_sessions.mode IN ('2p', '4p')` *(loại trừ chế độ Bot)*
  * `game_session_players.status IN ('FINISHED', 'FORFEIT')`
* **Không tính** các trạng thái: `WAITING`, `PLAYING`, `LEFT`, `CANCELLED`.
* **Định nghĩa chỉ số:**
  * `matches_played` = tổng số ván thỏa điều kiện trên.
  * `matches_won` = số ván có `placement = 1 AND status = 'FINISHED'`.
  * `total_points` = tổng `points_earned` (không âm).
  * `win_rate` = `matches_played > 0 ? ROUND((matches_won::numeric / matches_played) * 100, 1) : 0`.

### 5.2. Quy tắc sắp xếp và phá hòa (Tie-breaker)

Sắp xếp thứ hạng từ cao xuống thấp theo đúng thứ tự:

1. `total_points DESC` — Tổng điểm cao hơn xếp trên.
2. `win_rate DESC` — Bằng điểm → tỉ lệ thắng cao hơn xếp trên.
3. `matches_won DESC` — Bằng tỉ lệ thắng → số ván thắng nhiều hơn xếp trên.
4. `matches_played ASC` — Bằng số ván thắng → chơi ít trận hơn xếp trên (hiệu suất tốt hơn).
5. `updated_at ASC` (hoặc `last_match_at ASC`) — Đạt thành tích đó sớm hơn xếp trên.

*(Dùng `ROW_NUMBER() OVER (...)` để gán hạng hiển thị `1, 2, 3, ...` rõ ràng.)*

### 5.3. Bộ lọc thời gian (`period`)

Tất cả mốc thời gian tính theo múi giờ **`Asia/Ho_Chi_Minh` (`UTC+7`)**, lọc dựa trên `game_sessions.ended_at`:

| Giá trị `period` | Nhãn UI | Khoảng lọc `game_sessions.ended_at` |
| :--- | :--- | :--- |
| `week` | **Tuần này** | Từ `00:00:00` thứ Hai đầu tuần hiện tại (UTC+7) đến hiện tại |
| `month` | **Tháng này** | Từ `00:00:00` ngày 01 tháng hiện tại (UTC+7) đến hiện tại |
| `all` | **Toàn thời gian** | Đọc trực tiếp bảng tổng hợp `rankings` (đồng bộ nguyên tử với `game_session_players`) |

* Nguồn dữ liệu gốc (Single Source of Truth) luôn là `game_session_players.points_earned` + `game_sessions.ended_at`.
* Nhãn **`Mùa giải 01`** hiển thị cố định trên giao diện.

---

## 6. Thiết kế Cơ sở dữ liệu và Bảo mật RLS (PostgreSQL / Supabase)

### 6.1. Thay đổi Schema

#### A. Bổ sung cột vào `game_session_players`

| Cột mới | Kiểu dữ liệu | Ràng buộc | Mô tả |
| :--- | :--- | :--- | :--- |
| `points_earned` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (points_earned >= 0)` | Điểm đạt được trong ván đấu (`0`, `5`, `10`, `15`). |

Index bổ sung phục vụ truy vấn `Tuần này` / `Tháng này`:
* `game_sessions (status, ended_at DESC)` — tăng tốc lọc theo trạng thái và khoảng thời gian.

#### B. Tạo bảng tổng hợp `rankings`

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
| :--- | :--- | :--- | :--- |
| `player_id` | `UUID` | `PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE` | Khóa chính, 1-1 với hồ sơ người chơi. |
| `total_points` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (total_points >= 0)` | Tổng điểm tích lũy toàn thời gian. |
| `matches_played` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (matches_played >= 0)` | Tổng số ván PvP đã hoàn thành (`FINISHED` / `FORFEIT`). |
| `matches_won` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (matches_won >= 0)` | Tổng số ván về nhất (`placement = 1 AND status = 'FINISHED'`). |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Thời điểm cập nhật gần nhất. |

Index:
* `rankings (total_points DESC, matches_won DESC, matches_played ASC, updated_at ASC)`

*(Cập nhật tương ứng vào [prisma/schema.prisma](file:///home/quang/NT106_NHOM09/prisma/schema.prisma) khi triển khai.)*

### 6.2. Khắc phục rủi ro bảo mật (`room.hostSupabase` → `SUPABASE_SERVICE_ROLE_KEY`)

* **Vấn đề cũ:** Server đang ghi kết quả bằng JWT của chủ phòng (`room.hostSupabase`). Nếu mở RLS cho JWT người dùng ghi `points_earned` hoặc `rankings`, client độc hại có thể tự gọi Supabase API để gian lận điểm; ngoài ra nếu chủ phòng mất kết nối và token hết hạn thì server không lưu được kết quả ván.
* **Giải pháp:**
  * Thêm biến môi trường **`SUPABASE_SERVICE_ROLE_KEY`** (CHỈ cấu hình ở backend `.env`, tuyệt đối **không** đưa xuống Electron client / preload / frontend).
  * Server khởi tạo một client nội bộ `supabaseAdmin` dùng `SUPABASE_SERVICE_ROLE_KEY` để gọi `finalize_game_match` và `get_leaderboard`.
  * Nếu thiếu `SUPABASE_SERVICE_ROLE_KEY` khi khởi chạy server: log cảnh báo rõ ràng (và fail-fast ở production).

### 6.3. Chính sách RLS

* **Bảng `rankings`:**
  * Bật RLS (`ENABLE ROW LEVEL SECURITY`).
  * **KHÔNG** cấp quyền `INSERT`, `UPDATE`, `DELETE` cho role `anon` hay `authenticated`.
  * Chỉ cho phép `SELECT` qua `service_role` (hoặc Backend API `GET /api/leaderboard` gọi RPC `get_leaderboard`).
* **Bảng `game_session_players`:**
  * Bật RLS.
  * Người chơi (`authenticated`) chỉ được `SELECT` các dòng có `player_id = auth.uid()`.
  * Khóa quyền client tự chỉnh sửa `points_earned`, `placement`, `status` khi ván đã `COMPLETED` — việc chốt ván chỉ đi qua `service_role` gọi `finalize_game_match`.

### 6.4. Đặc tả Postgres RPC

#### 1. `finalize_game_match(...)`

* **Tham số đầu vào:**
  * `p_session_id UUID` (bằng `room.id`)
  * `p_match_id UUID`
  * `p_ended_at TIMESTAMPTZ`
  * `p_results JSONB` — mảng các phần tử:
    ```json
    [
      {
        "playerId": "uuid",
        "username": "quang_uit",
        "status": "FINISHED",
        "placement": 1,
        "pointsEarned": 15
      }
    ]
    ```
* **Logic trong 1 transaction nguyên tử:**
  1. `SELECT status, match_id, mode INTO v_session FROM game_sessions WHERE id = p_session_id FOR UPDATE;`
  2. Nếu không tìm thấy bản ghi → báo lỗi (để server log).
  3. **Idempotency guard:** nếu `v_session.status = 'COMPLETED'`, trả về ngay trạng thái đã chốt (`alreadyCompleted: true`) kèm `total_points` hiện tại từ `rankings`, **không** cộng điểm lần 2.
  4. Validate `p_results`:
     * Mọi `pointsEarned >= 0`.
     * Với `status = 'FORFEIT'`, ép/kiểm tra `pointsEarned = 0`.
     * Không có `placement` trùng nhau trong cùng ván.
  5. Cập nhật `game_sessions`:
     * `status = 'COMPLETED'`, `match_id = p_match_id`, `ended_at = p_ended_at`.
  6. Upsert từng phần tử vào `game_session_players` (`status`, `placement`, `points_earned`, `left_at = p_ended_at`, `username`).
  7. Nếu `v_session.mode IN ('2p', '4p')`, upsert cộng dồn vào `rankings`:
     ```sql
     INSERT INTO rankings (player_id, total_points, matches_played, matches_won, updated_at)
     VALUES (r.player_id, r.points_earned, 1, CASE WHEN r.placement = 1 AND r.status = 'FINISHED' THEN 1 ELSE 0 END, p_ended_at)
     ON CONFLICT (player_id) DO UPDATE SET
       total_points   = rankings.total_points + EXCLUDED.total_points,
       matches_played = rankings.matches_played + 1,
       matches_won    = rankings.matches_won + EXCLUDED.matches_won,
       updated_at     = EXCLUDED.updated_at;
     ```
  8. Trả về JSONB chứa `alreadyCompleted: false` và mảng `{ playerId, totalPoints, matchesPlayed, matchesWon }` mới của từng người chơi để server nhét thẳng vào `GAME_OVER_BC (3017)`.
* **Phân quyền:** `REVOKE ALL ON FUNCTION finalize_game_match FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION finalize_game_match TO service_role;`

#### 2. `get_leaderboard(p_period TEXT, p_limit INT, p_offset INT, p_requester_id UUID)`

* `p_period`: chỉ nhận `'week'`, `'month'`, `'all'` (sai thì mặc định `'all'`).
* `p_limit`: chặn trong khoảng `1..100` (mặc định `50`).
* Với `'all'`: đọc từ `rankings JOIN profiles`.
* Với `'week'` / `'month'`: tính `v_start` bằng `date_trunc('week' | 'month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh'`, tổng hợp từ `game_session_players gsp JOIN game_sessions gs ON gs.id = gsp.session_id JOIN profiles p ON p.id = gsp.player_id` với điều kiện:
  * `gs.status = 'COMPLETED'`
  * `gs.mode IN ('2p', '4p')`
  * `gsp.status IN ('FINISHED', 'FORFEIT')`
  * `gs.ended_at >= v_start`
* Trả về:
  * `entries`: danh sách `{ rank, playerId, username, avatarUrl, matchesPlayed, matchesWon, winRate, totalPoints }`.
  * `me`: bản ghi xếp hạng của `p_requester_id` (hoặc `null` nếu chưa có trận nào trong kỳ lọc) để UI ghim thứ hạng bản thân dù nằm ngoài Top 50.
* **Phân quyền:** `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`

---

## 7. Đặc tả Giao thức TCP và HTTP API

### 7.1. Gói TCP `GAME_OVER_BC (OpCode: 3017)`

```json
{
  "matchId": "match_9921b7",
  "mode": "4p",
  "endedAt": "2026-12-21T11:30:00.000Z",
  "persisted": true,
  "standings": [
    {
      "playerId": "e6a0d2f1-5f33-4f93-b67e-4050a41d9901",
      "username": "quang_uit",
      "avatarUrl": null,
      "placement": 1,
      "title": "Nhất",
      "status": "FINISHED",
      "pointsEarned": 15,
      "totalPoints": 120,
      "remainingCards": []
    },
    {
      "playerId": "player_uuid_4567",
      "username": "thoai_dev",
      "avatarUrl": null,
      "placement": 2,
      "title": "Nhì",
      "status": "FINISHED",
      "pointsEarned": 10,
      "totalPoints": 85,
      "remainingCards": [35, 41]
    },
    {
      "playerId": "player_uuid_8899",
      "username": "player_c",
      "avatarUrl": null,
      "placement": 3,
      "title": "Ba",
      "status": "FORFEIT",
      "pointsEarned": 0,
      "totalPoints": 40,
      "remainingCards": [14, 20, 22]
    },
    {
      "playerId": "player_uuid_1122",
      "username": "player_d",
      "avatarUrl": null,
      "placement": 4,
      "title": "Bét",
      "status": "FORFEIT",
      "pointsEarned": 0,
      "totalPoints": 10,
      "remainingCards": [50]
    }
  ]
}
```

* `standings` được **sắp xếp tăng dần theo `placement`** (`1 → 2 → 3 → 4`).
* `totalPoints` có thể là `null` nếu `persisted: false`.
* `remainingCards` được lật công khai tại thời điểm ván kết thúc (không vi phạm chống gian lận vì ván đã xong).

### 7.2. Gói TCP `ROOM_CLOSED_BC (OpCode: 2010)` (bổ sung cờ)

```json
{
  "roomId": "room_uuid_1234",
  "reason": "Ván đấu đã kết thúc.",
  "matchEnded": true
}
```

* Khi đóng phòng do kết thúc ván bình thường, server gửi `matchEnded: true` để client biết không được đá người chơi khỏi màn Tổng kết.

### 7.3. HTTP API mới: `GET /api/leaderboard` (Protected — cần JWT Bearer)

* **Query params:**
  * `period`: `week` | `month` | `all` (mặc định `all`)
  * `limit`: `1..100` (mặc định `50`)
  * `offset`: `>= 0` (mặc định `0`)
* **Response `200 OK`:**
  ```json
  {
    "success": true,
    "data": {
      "period": "week",
      "season": "01",
      "entries": [
        {
          "rank": 1,
          "playerId": "e6a0d2f1-5f33-4f93-b67e-4050a41d9901",
          "username": "quang_uit",
          "avatarUrl": null,
          "matchesPlayed": 12,
          "matchesWon": 7,
          "winRate": 58.3,
          "totalPoints": 145
        }
      ],
      "me": {
        "rank": 1,
        "playerId": "e6a0d2f1-5f33-4f93-b67e-4050a41d9901",
        "username": "quang_uit",
        "avatarUrl": null,
        "matchesPlayed": 12,
        "matchesWon": 7,
        "winRate": 58.3,
        "totalPoints": 145
      }
    }
  }
  ```

### 7.4. Cập nhật HTTP API: `GET /api/history/mine`

* Select thêm cột `points_earned` từ `game_session_players`.
* Bổ sung trường `pointsEarned: number` vào từng phần tử trả về.
* Frontend hiển thị:
  * Với `FINISHED` hoặc `FORFEIT`: `+{pointsEarned}` (hoặc `0`).
  * Với `WAITING` / `PLAYING` / `LEFT` / `CANCELLED`: `—`.

---

## 8. Giao diện Client (Electron)

1. **Màn / Modal Tổng kết cuối ván:**
   * Hiển thị ngay khi nhận `GAME_OVER_BC (3017)`.
   * Bảng kết quả gồm: Hạng (Nhất/Nhì/Ba/Bét) · Tên người chơi (highlight dòng của bản thân) · Trạng thái (`Hoàn thành` / `Bỏ cuộc`) · Bài còn lại (lật hình/ký hiệu các lá bài) · Điểm ván (`+15`, `+10`, `+5`, `0`) · Tổng điểm tích lũy mới.
   * Cảnh báo nhẹ nếu `persisted === false`.
   * Các nút: **Về sảnh**, **Xem bảng xếp hạng**, **Xem lịch sử**.
2. **Màn Bảng xếp hạng (`data-screen="leaderboard"`):**
   * Kết nối 3 nút lọc **`Tuần này` / `Tháng này` / `Toàn thời gian`** tới `GET /api/leaderboard?period=...`.
   * Giữ 5 cột sẵn có: `Hạng | Người chơi | Số trận | Tỉ lệ thắng | Điểm` (hiển thị dạng `58.3%`).
   * Đánh dấu nổi bật dòng của người chơi hiện tại (hoặc ghim thêm dòng `Bạn` phía dưới nếu nằm ngoài danh sách trang hiện tại).
   * Có trạng thái loading, rỗng, và lỗi kèm nút tải lại.
3. **Màn Lịch sử trận đấu (`data-screen="history"`):**
   * Mở rộng từ 5 cột thành 6 cột: `Phòng | Mã phòng | Kết quả | Thứ hạng | Điểm | Thời gian chơi`.

---

## 9. Các lỗi / điểm chưa khớp hiện tại cần sửa khi triển khai

| Vị trí | Vấn đề hiện tại | Cách xử lý |
| :--- | :--- | :--- |
| [tienLenGame.ts](file:///home/quang/NT106_NHOM09/src/game/tienLenGame.ts#L265-L279) | `forfeitDisconnectedPlayer` đẩy người bỏ cuộc vào `game.standings` làm họ xếp **hạng 1** ở ván 4 người | Tách `finishedStandings` và `forfeitedStandings`, thêm hàm tính `getFinalStandings(game)` và `calculateMatchResults(game)` |
| [tcpGameServer.ts](file:///home/quang/NT106_NHOM09/src/game/tcpGameServer.ts#L618-L675) | `finishGame` hardcode `pointsEarned: 0`, dùng `room.hostSupabase` để ghi, gọi `closeRoom` ngay không có cờ `matchEnded` | Tính điểm thật, gọi RPC `finalize_game_match` qua `supabaseAdmin` (`SUPABASE_SERVICE_ROLE_KEY`), gửi `totalPoints` + `persisted`, truyền `matchEnded: true` vào `closeRoom` |
| [tcpGameServer.ts](file:///home/quang/NT106_NHOM09/src/game/tcpGameServer.ts#L1051-L1077) | `closeRoom` khi `room.game` còn tồn tại (tất cả đều thoát/rớt mạng) vẫn ghi `status: 'COMPLETED'` | Đổi sang `status: 'CANCELLED'` với `points_earned = 0`, `placement = null` |
| [lobby.ts](file:///home/quang/NT106_NHOM09/src/client/views/lobby/lobby.ts#L731-L775) | `opcode 3017` chỉ hiện toast; `opcode 2010` lập tức đá về sảnh | Bổ sung `showingGameOver`, modal Tổng kết, bỏ qua auto-redirect khi `matchEnded: true` hoặc `showingGameOver === true` |
| [server.ts](file:///home/quang/NT106_NHOM09/src/server.ts) | Chưa có endpoint leaderboard; `/api/history/mine` chưa trả `pointsEarned` | Thêm `GET /api/leaderboard` gọi RPC `get_leaderboard`; bổ sung `points_earned` vào `/api/history/mine` |
| [schema.prisma](file:///home/quang/NT106_NHOM09/prisma/schema.prisma) | Thiếu cột `points_earned` và bảng `rankings` | Cập nhật schema + migration SQL trên Supabase (bảng, index, RLS, 2 RPC) |
| [.env.example](file:///home/quang/NT106_NHOM09/.env.example) | Thiếu `SUPABASE_SERVICE_ROLE_KEY` | Khai báo thêm biến môi trường backend |

---

## 10. Các tài liệu cần đồng bộ sau khi chốt triển khai

* [docs/game-rules.md.md](file:///home/quang/NT106_NHOM09/docs/game-rules.md.md): cập nhật mục 7.3 (bỏ luật "Hòa" ở chế độ 2 người khi thoát/mất kết nối), mục 8.1 (`Bét = 0đ`), mục 8.2 (`2 người: Nhất +10đ, thua 0đ`), mục 8.3 (quy tắc phá hòa & không tính điểm Bot).
* [docs/requirements.md](file:///home/quang/NT106_NHOM09/docs/requirements.md): sửa dòng quy tắc nghiệp vụ cuối về chế độ 2 người thoát/mất kết nối.
* [docs/tcp-protocol.md](file:///home/quang/NT106_NHOM09/docs/tcp-protocol.md): cập nhật ví dụ `GAME_OVER_BC (3017)` (`+15/+10/+5/0` thay vì `+20/+10/-10/-20`), thêm `matchEnded` ở `ROOM_CLOSED_BC (2010)`, sửa mục 6.4 (chế độ 2 người xử thắng/thua).
* [docs/database-design.md](file:///home/quang/NT106_NHOM09/docs/database-design.md): thêm cột `points_earned` vào `game_session_players`, mô tả RPC `finalize_game_match` và `get_leaderboard` cùng chính sách RLS `service_role`.

---

## 11. Tiêu chí nghiệm thu & kịch bản kiểm thử

### Unit test (luật xếp hạng & tính điểm)
* Ván 4 người đánh hết bình thường → `[+15, +10, +5, 0]`, tất cả `FINISHED`.
* Ván 2 người đánh hết bình thường → `[+10, 0]`, tất cả `FINISHED`.
* Ván 2 người có 1 người bỏ cuộc quá 30s → người ở lại `placement = 1, FINISHED, +10`; người bỏ cuộc `placement = 2, FORFEIT, 0`.
* Ván 4 người có C bỏ cuộc trước → C luôn `placement = 4, FORFEIT, 0`.
* Ván 4 người có C bỏ cuộc trước rồi B bỏ cuộc → C hạng 4 (`FORFEIT, 0`), B hạng 3 (`FORFEIT, 0`), D và A nhận điểm đúng theo hạng 1/2.
* Ván 4 người A về Nhất rồi C, B, D lần lượt bỏ cuộc → A giữ `placement = 1, FINISHED, +15`; B, C, D đều `FORFEIT, 0`.
* Cả phòng đều rời/rớt mạng khi chưa ai về nhất → đánh dấu `CANCELLED`, không tính điểm/trận.

### Integration / DB / API
* Gọi `finalize_game_match` 2 lần cho cùng `session_id` → lần 2 không cộng điểm đúp.
* Client cầm JWT `authenticated` gọi trực tiếp `INSERT/UPDATE` vào `rankings` hoặc sửa `points_earned` → bị RLS từ chối.
* `GET /api/leaderboard?period=week|month|all` trả đúng thứ tự sắp xếp và phá hòa theo quy tắc mục 5.2, lọc đúng ranh giới `UTC+7`.
* `GET /api/history/mine` trả chính xác `pointsEarned` khớp `GAME_OVER_BC`.
* Mô phỏng lỗi Supabase khi kết thúc ván → server không crash, vẫn gửi `GAME_OVER_BC` với `persisted: false`.

### Kiểm thử giao diện (E2E)
* Kết thúc ván → client hiển thị màn Tổng kết đầy đủ hạng, bài còn lại, điểm cộng, tổng điểm mới; nhận `ROOM_CLOSED_BC` vẫn **không** bị đá về sảnh.
* Bấm "Về sảnh" / "Xem bảng xếp hạng" / "Xem lịch sử" chuyển màn chính xác và dữ liệu mới được phản ánh ngay.

---

## 12. Hướng mở rộng tương lai (ngoài phạm vi hiện tại)

* **Điểm thưởng/phạt đặc biệt:** theo dõi sự kiện chặt Heo (`3 đôi thông`, `4 đôi thông`, `Tứ quý`), chặt chồng và phát `SPECIAL_ACTION_BC (3015)`; tính phạt `thối 2`, `thối hàng`, `cóng` (còn nguyên 13 lá), `tới trắng` (cần quyết định lúc đó có cho điểm ván âm hay chặn sàn `0`).
* **Chơi lại trong cùng phòng:** tách khóa chính `game_sessions.id` khỏi `room.id` (dùng `match_id` làm khóa chính từng ván).
* **Mùa giải (`seasons`):** thêm bảng `seasons`, gán `season_id` vào `game_sessions` và hỗ trợ reset bảng xếp hạng theo mùa.
* **Bot:** triển khai AI Bot cho chế độ 2 người (vẫn giữ nguyên tắc không cộng điểm vào bảng xếp hạng PvP).
