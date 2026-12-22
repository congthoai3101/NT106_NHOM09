import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import * as dotenv from 'dotenv';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { randomInt, randomUUID } from 'node:crypto';
import { startTcpGameServer } from './game/tcpGameServer';
import { createGameHistory } from './game/gameHistory';
import { getSupabaseAdmin } from './game/supabaseAdmin';
import { error } from 'node:console';
import { constants } from 'node:buffer';

// ============================================================================
// 1. CẤU HÌNH BIẾN MÔI TRƯỜNG & KHỞI TẠO BACKEND SUPABASE CLIENT
// ============================================================================
dotenv.config();  

const PORT = process.env.PORT || 5000;
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.warn('[CẢNH BÁO]: Chưa cấu hình SUPABASE_URL hoặc SUPABASE_ANON_KEY trong file .env!');
}

// Khởi tạo Supabase Client phía Backend Web API
const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false, // Backend là Stateless (không lưu session trong bộ nhớ đĩa như client)
    autoRefreshToken: false
  }
});

// ============================================================================
// 2. KHỞI TẠO EXPRESS APP VÀ CÁC MIDDLEWARE CƠ BẢN
// ============================================================================
const app = express();

// Cho phép các Client khác domain (như Electron Desktop hoặc Web Browser) gửi request
app.use(cors());

// Middleware đọc định dạng JSON gửi lên từ Client và gán vào req.body
app.use(express.json());

// Middleware ghi log request để quan sát khi demo (Rất trực quan cho môn Mạng)
app.use((req: Request, _res: Response, next: NextFunction) => {
  const timestamp = new Date().toLocaleTimeString('vi-VN');
  console.log(`[${timestamp}] 📡 [${req.method}] ${req.originalUrl}`);
  next();
});

// ============================================================================
// 3. MIDDLEWARE XÁC THỰC JWT BEARER TOKEN (Dành cho các route cần bảo vệ)
// ============================================================================
interface AuthenticatedRequest extends Request {
  user?: any;
}

const verifyJwtToken = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;

  // 1. Kiểm tra xem Client có gửi kèm Header "Authorization: Bearer <token>" không
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      success: false,
      message: 'Lỗi xác thực: Thiếu Access Token hoặc sai định dạng Bearer'
    });
    return;
  }

  const token = authHeader.split(' ')[1];

  try {
    // 2. Gửi token sang Supabase Auth để giải mã và kiểm tra tính hợp lệ
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error || !user) {
      res.status(401).json({
        success: false,
        message: 'Lỗi xác thực: Access Token không hợp lệ hoặc đã hết hạn',
        error: error?.message
      });
      return;
    }

    // 3. Gắn thông tin người dùng đã xác thực vào request để các hàm phía sau dùng
    req.user = user;
    next();
  } catch (err: any) {
    res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi xác thực token',
      error: err.message
    });
  }
};

// ============================================================================
// 4. ĐỊNH NGHĨA CÁC ENDPOINT (ROUTES)
// ============================================================================

/**
 * [GET] /
 * Kiểm tra trạng thái hoạt động của Web API (Health Check)
 */
app.get('/', (_req: Request, res: Response) => {
  res.json({
    status: 'online',
    service: 'Tiến Lên Miền Nam - Authentication Web API Gateway',
    timestamp: new Date().toISOString()
  });
});

/**
 * [POST] /api/auth/register
 * Đăng ký tài khoản người chơi mới
 * Body: { email, password, username, avatarUrl? }
 */
app.post('/api/auth/register', async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, username, avatarUrl } = req.body;

    // Bước 1: Validate dữ liệu đầu vào
    if (!email || !password || !username) {
      res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ email, mật khẩu và tên hiển thị'
      });
      return;
    }

    if (password.length < 6) {
      res.status(400).json({
        success: false,
        message: 'Mật khẩu phải có độ dài tối thiểu 6 ký tự'
      });
      return;
    }

    // Bước 2: Gọi Supabase Auth để tạo tài khoản mới (lưu trong bảng auth.users)
    const { data: authData, error: authError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          username,
          display_name: username,
          avatar_url: avatarUrl || 'avatar_chibi_boy'
        }
      }
    });

    if (authError || !authData.user) {
      res.status(400).json({
        success: false,
        message: authError?.message || 'Đăng ký tài khoản thất bại',
        error: authError
      });
      return;
    }

    res.status(201).json({
      success: true,
      message: 'Đăng ký tài khoản thành công',
      data: {
        userId: authData.user.id,
        email: authData.user.email,
        username: username,
        session: authData.session
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Lỗi hệ thống khi đăng ký',
      error: error.message
    });
  }
});

/**
 * [POST] /api/auth/login
 * Đăng nhập và nhận JWT Access Token
 * Body: { email, password }
 */
app.post('/api/auth/login', async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      res.status(400).json({
        success: false,
        message: 'Vui lòng nhập đầy đủ email và mật khẩu'
      });
      return;
    }

    // Bước 1: Gọi Supabase Auth để xác thực mật khẩu
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password
    });

    if (error || !data.session) {
      res.status(401).json({
        success: false,
        message: 'Email hoặc mật khẩu không chính xác',
        error: error?.message
      });
      return;
    }

    // Bước 2: Truy vấn thông tin profile người chơi từ PostgreSQL
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id, username, avatar_url')
      .eq('id', data.user.id)
      .single();

    if (profileError || !profile) {
      res.status(403).json({
        success: false,
        message: 'Tài khoản chưa có hồ sơ người chơi hợp lệ trong cơ sở dữ liệu.'
      });
      return;
    }

    // Bước 3: Trả về JWT Access Token và thông tin cơ bản cho Client
    res.status(200).json({
      success: true,
      message: 'Đăng nhập thành công',
      data: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        expires_in: data.session.expires_in,
        token_type: 'Bearer',
        user: {
          id: data.user.id,
          email: data.user.email,
          username: profile.username,
          avatarUrl: profile.avatar_url
        }
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Lỗi hệ thống khi đăng nhập',
      error: error.message
    });
  }
});

/**
 * [GET] /api/profile/me (Protected Route - Cần JWT Bearer Token)
 * Lấy thông tin người chơi hiện tại sau khi đã xác thực
 * Header: Authorization: Bearer <access_token>
 */
app.get('/api/profile/me', verifyJwtToken, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user.id;

    // Truy vấn dữ liệu người chơi từ PostgreSQL Supabase
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();

    if (error) {
      res.status(404).json({
        success: false,
        message: 'Không tìm thấy hồ sơ người chơi',
        error: error.message
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Lấy thông tin hồ sơ thành công',
      data: {
        id: profile.id,
        username: profile.username,
        avatarUrl: profile.avatar_url,
        email: req.user.email,
        createdAt: profile.created_at
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: 'Lỗi hệ thống khi lấy thông tin hồ sơ',
      error: error.message
    });
  }
});

app.post('/api/auth/forgot-password', async (req: Request, res: Response): Promise<void> => {
    try {
        const { email } = req.body;
        if (!email ) {
            res.status(400).json({
                success: false,
                message: 'Vui lòng nhập email'
            })
            return;
        }
        const { data, error } = await supabase.auth.resetPasswordForEmail(email);

        if (error) {
            res.status(400).json({
                success: false,
                message: error.message
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: 'Đã gửi link reset password tới email'
        });
    } catch(err: any) {
        res.status(500).json({
            success: false,
            message: 'Lỗi hệ thống',
            error: err
        })
    }
})

app.post('/api/auth/reset-password', async (req: Request, res: Response): Promise<void> => {
    try {
        const { email, otp, newPassword } = req.body;

        if (!email || !otp || !newPassword) {
            res.status(400).json({
                success: false,
                message: 'Vui lòng nhập đầy đủ thông tin yêu cầu'
            });
            return;
        }

        if (String(otp).length !== 6) {
            res.status(400).json({
                success: false,
                message: 'Vui lòng nhập đủ 6 kí tự mã OTP'
            });
            return;
        }

        if (newPassword.length < 6 || newPassword.length > 25) {
            res.status(400).json({
                success: false,
                message: 'Mật khẩu phải từ 6 đến 25 kí tự'
            });
            return;
        }

        const requestClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false
            }
        });

        console.log('[RESET] ===== NEW REQUEST =====');
        console.log('[RESET] Verifying OTP for email:', email);
        
        // 2. Xác thực OTP
        const { data, error } = await requestClient.auth.verifyOtp({
            email,
            token: String(otp),
            type: 'recovery'
        });

        if (error || !data.session) {
            res.status(400).json({
                success: false,
                message: 'Mã OTP không hợp lệ hoặc đã hết hạn, vui lòng nhập lại',
                error: error
            });
            return;
        }

        const { error: sessionError } = await requestClient.auth.setSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token
        });

        if (sessionError) {
            res.status(403).json({
                success: false,
                message: 'Không thể thiết lập phiên xác thực',
                error: sessionError
            });
            return;
        }

        console.log('[RESET] Updating password...');
        const { error: updateError } = await requestClient.auth.updateUser({
            password: newPassword
        });

        if (updateError) {
            res.status(400).json({
                success: false,
                message: 'Đổi mật khẩu không thành công',
                error: updateError
            });
            return;
        }

        await requestClient.auth.signOut();

        res.status(200).json({
            success: true,
            message: 'Đổi mật khẩu thành công'
        });

    } catch (err: any) {
        res.status(500).json({
            success: false,
            message: 'Lỗi hệ thống',
            error: err.message || err
        });
    }
});


/**
 * [POST] /api/rooms (Protected Route)
 * Tạo phòng và thêm chủ phòng vào room_players.
 * Body: { name, maxPlayers }
 */
app.post('/api/rooms', verifyJwtToken, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { name, maxPlayers } = req.body as { name?: unknown; maxPlayers?: unknown };
  const roomName = typeof name === 'string' ? name.trim() : '';

  if (!roomName || roomName.length > 32) {
    res.status(400).json({ success: false, message: 'Tên phòng phải có từ 1 đến 32 ký tự.' });
    return;
  }

  if (maxPlayers !== 2 && maxPlayers !== 4) {
    res.status(400).json({ success: false, message: 'Số người chơi chỉ được là 2 hoặc 4.' });
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !req.user?.id) {
    res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  const userSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const roomId = randomUUID();
  const roomCode = randomInt(0, 1_000_000).toString().padStart(6, '0');
  const createdAt = new Date().toISOString();
  let roomCreated = false;

  try {
    const { error: roomError } = await userSupabase.from('rooms').insert({
      id: roomId,
      room_code: roomCode,
      name: roomName,
      host_id: req.user.id,
      mode: maxPlayers === 2 ? '2p' : '4p',
      max_players: maxPlayers,
      status: 'waiting',
      created_at: createdAt
    });

    if (roomError) {
      res.status(500).json({
        success: false,
        message: `Không thể tạo phòng trong Supabase: ${roomError.message}`
      });
      return;
    }
    roomCreated = true;

    const { error: playerError } = await userSupabase.from('room_players').insert({
      room_id: roomId,
      player_id: req.user.id,
      joined_at: createdAt,
      is_ready: true
    });

    if (playerError) {
      const { error: rollbackError } = await userSupabase.from('rooms').delete().eq('id', roomId);
      if (rollbackError) {
        console.error('[Room Create Rollback Error]:', rollbackError.message);
      }
      res.status(500).json({
        success: false,
        message: `Phòng đã tạo nhưng không thể thêm chủ phòng: ${playerError.message}`
      });
      return;
    }

    const adminClient = getSupabaseAdmin();
    if (!adminClient) {
      const { error: rollbackError } = await userSupabase.from('rooms').delete().eq('id', roomId);
      if (rollbackError) {
        console.error('[Room Create Rollback Error]:', rollbackError.message);
      }
      res.status(500).json({
        success: false,
        message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để lưu lịch sử phòng.'
      });
      return;
    }

    const hostUsername = typeof req.user.user_metadata?.username === 'string'
      ? req.user.user_metadata.username
      : String(req.user.email || 'Người chơi').split('@')[0];
    await createGameHistory(adminClient, {
      id: roomId,
      roomCode,
      roomName,
      ownerId: req.user.id,
      mode: maxPlayers === 2 ? '2p' : '4p',
      maxPlayers,
      createdAt
    }, hostUsername);

    res.status(201).json({
      success: true,
      message: 'Tạo phòng thành công.',
      data: { id: roomId, roomCode, name: roomName, maxPlayers }
    });
  } catch (error) {
    if (roomCreated) {
      const adminClient = getSupabaseAdmin();
      if (adminClient) {
        const { error: historyRollbackError } = await adminClient.from('game_sessions').delete().eq('id', roomId);
        if (historyRollbackError) {
          console.error('[Room History Rollback Error]:', historyRollbackError.message);
        }
      }
      const { error: rollbackError } = await userSupabase.from('rooms').delete().eq('id', roomId);
      if (rollbackError) {
        console.error('[Room Create Rollback Error]:', rollbackError.message);
      }
    }
    console.error('[Room Create Error]:', error);
    res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tạo phòng.' });
  }
});

/**
 * [GET] /api/leaderboard (Protected Route - Cần JWT Bearer Token)
 * Lấy bảng xếp hạng PvP theo kỳ (week | month | all) qua RPC get_leaderboard.
 */
app.get('/api/leaderboard', verifyJwtToken, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  if (!req.user?.id) {
    res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  const adminClient = getSupabaseAdmin();
  if (!adminClient) {
    res.status(500).json({
      success: false,
      message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để tải bảng xếp hạng.'
    });
    return;
  }

  const rawPeriod = typeof req.query.period === 'string' ? req.query.period : 'all';
  const period: 'week' | 'month' | 'all' =
    rawPeriod === 'week' || rawPeriod === 'month' || rawPeriod === 'all' ? rawPeriod : 'all';

  const parsedLimit = Number.parseInt(String(req.query.limit ?? '50'), 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 50;

  const parsedOffset = Number.parseInt(String(req.query.offset ?? '0'), 10);
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;

  try {
    const { data, error } = await adminClient.rpc('get_leaderboard', {
      p_period: period,
      p_limit: limit,
      p_offset: offset,
      p_requester_id: req.user.id
    });

    if (error) {
      res.status(500).json({
        success: false,
        message: `Không thể tải bảng xếp hạng: ${error.message}`
      });
      return;
    }

    const payload = (data && typeof data === 'object' ? data : {}) as {
      entries?: unknown[];
      me?: unknown;
    };

    res.status(200).json({
      success: true,
      data: {
        period,
        season: '01',
        entries: Array.isArray(payload.entries) ? payload.entries : [],
        me: payload.me ?? null
      }
    });
  } catch (err) {
    console.error('[Leaderboard Error]:', err);
    res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tải bảng xếp hạng.' });
  }
});

/**
 * [GET] /api/history/mine (Protected Route - Cần JWT Bearer Token)
 * Lấy danh sách lịch sử các phòng/ván đấu của người chơi hiện tại kèm điểm đạt được.
 */
app.get('/api/history/mine', verifyJwtToken, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  if (!req.user?.id) {
    res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ.' });
    return;
  }

  const authHeader = req.headers.authorization;
  const userSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader || '' } },
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    const { data: playerHistory, error: playerError } = await userSupabase
      .from('game_session_players')
      .select('session_id, status, placement, points_earned, joined_at')
      .eq('player_id', req.user.id)
      .order('joined_at', { ascending: false })
      .limit(100);

    if (playerError) {
      res.status(500).json({ success: false, message: `Không thể tải lịch sử: ${playerError.message}` });
      return;
    }

    const sessionIds = Array.from(new Set((playerHistory || [])
      .map((player) => player.session_id)
      .filter((id): id is string => typeof id === 'string')));
    if (sessionIds.length === 0) {
      res.status(200).json({ success: true, data: [] });
      return;
    }

    const { data: sessions, error: sessionsError } = await userSupabase
      .from('game_sessions')
      .select('id, room_code, room_name, mode, max_players, status, created_at, started_at, ended_at')
      .in('id', sessionIds);

    if (sessionsError) {
      res.status(500).json({ success: false, message: `Không thể tải kết quả trận: ${sessionsError.message}` });
      return;
    }

    const playerBySession = new Map((playerHistory || []).map((player) => [player.session_id, player]));
    const sessionById = new Map((sessions || []).map((session) => [session.id, session]));
    const history = sessionIds.flatMap((id) => {
      const session = sessionById.get(id);
      const player = playerBySession.get(id);
      if (!session || !player) return [];
      return [{
        id: session.id,
        roomCode: session.room_code,
        roomName: session.room_name,
        mode: session.mode,
        maxPlayers: session.max_players,
        status: session.status,
        createdAt: session.created_at,
        startedAt: session.started_at,
        endedAt: session.ended_at,
        resultStatus: player.status,
        placement: player.placement,
        pointsEarned: typeof player.points_earned === 'number' ? player.points_earned : 0
      }];
    });

    res.status(200).json({ success: true, data: history });
  } catch (error) {
    console.error('[Match History Error]:', error);
    res.status(500).json({ success: false, message: 'Lỗi máy chủ khi tải lịch sử trận.' });
  }
});

/**
 * [GET] /api/rooms/mine
 * Tra ve cac phong ma nguoi dung dang la thanh vien.
 */
app.get('/api/rooms/mine', verifyJwtToken, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  if (!req.user?.id) {
    res.status(401).json({ success: false, message: 'Phien dang nhap khong hop le.' });
    return;
  }

  const authHeader = req.headers.authorization;
  const userSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader || '' } },
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    const { data: memberships, error: membershipError } = await userSupabase
      .from('room_players')
      .select('room_id')
      .eq('player_id', req.user.id);

    if (membershipError) {
      res.status(500).json({
        success: false,
        message: `Khong the tai danh sach phong: ${membershipError.message}`
      });
      return;
    }

    const roomIds = Array.from(new Set((memberships || [])
      .map((membership) => membership.room_id)
      .filter((roomId): roomId is string => typeof roomId === 'string')));

    if (roomIds.length === 0) {
      res.status(200).json({ success: true, data: [] });
      return;
    }

    const [{ data: rooms, error: roomsError }, { data: players, error: playersError }] = await Promise.all([
      userSupabase
        .from('rooms')
        .select('id, room_code, name, host_id, max_players, status, created_at')
        .in('id', roomIds)
        .neq('status', 'finished'),
      userSupabase
        .from('room_players')
        .select('room_id')
        .in('room_id', roomIds)
    ]);

    if (roomsError) {
      res.status(500).json({
        success: false,
        message: `Khong the tai thong tin phong: ${roomsError.message}`
      });
      return;
    }
    if (playersError) {
      res.status(500).json({
        success: false,
        message: `Khong the dem nguoi choi: ${playersError.message}`
      });
      return;
    }

    const playerCounts = new Map<string, number>();
    for (const player of players || []) {
      if (typeof player.room_id !== 'string') continue;
      playerCounts.set(player.room_id, (playerCounts.get(player.room_id) || 0) + 1);
    }

    const data = (rooms || [])
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .map((room) => ({
        id: room.id,
        roomCode: room.room_code,
        name: typeof room.name === 'string' ? room.name : null,
        hostId: room.host_id,
        maxPlayers: room.max_players,
        status: String(room.status || 'waiting').toUpperCase(),
        playerCount: playerCounts.get(room.id) || 0,
        isMember: true
      }));

    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[Room List Error]:', error);
    res.status(500).json({ success: false, message: 'Loi may chu khi tai danh sach phong.' });
  }
});


// ============================================================================
// 5. KHỞI CHẠY HTTP SERVER VÀ LẮNG NGHE PORT
// ============================================================================
app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 [BACKEND WEB API] Đang chạy tại: http://localhost:${PORT}`);
  console.log(`📡 [HEALTH CHECK] : http://localhost:${PORT}/`);
  console.log(`🔑 [REGISTER]     : POST http://localhost:${PORT}/api/auth/register`);
  console.log(`🔓 [LOGIN]        : POST http://localhost:${PORT}/api/auth/login`);
  console.log(`🛡️ [PROFILE ME]   : GET  http://localhost:${PORT}/api/profile/me`);
  console.log(`🏠 [CREATE ROOM]  : POST http://localhost:${PORT}/api/rooms`);
  console.log(`🏆 [LEADERBOARD]  : GET  http://localhost:${PORT}/api/leaderboard`);
  console.log(`====================================================`);
});

startTcpGameServer();
