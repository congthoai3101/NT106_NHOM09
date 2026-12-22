import { createServer, Server, Socket } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { readFileSync } from 'node:fs';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { randomInt, randomUUID } from 'node:crypto';
import {
  buildPlayerCounts,
  calculateMatchResults,
  createGame,
  forfeitDisconnectedPlayer,
  GamePlayer,
  GameRuleError,
  getActivePlayers,
  handleTurnTimeout,
  passTurn,
  playCards,
  TienLenGame
} from './tienLenGame';
import { getSupabaseAdmin } from './supabaseAdmin';
import { encodeFrame, FrameDecoder, Opcode } from './tcpProtocol';
import { getRoomJoinError, getStaleMembershipIds, isSupabaseJwtToken } from './roomRules';
import {
  createGameHistory,
  ensureGameHistorySession,
  updateGameHistoryPlayer,
  updateGameHistorySession,
  upsertGameHistoryPlayer
} from './gameHistory';

interface RoomRow {
  id: string;
  room_code: string;
  name?: string | null;
  created_at?: string;
  host_id: string;
  mode: string;
  max_players: number;
  status: string;
}

interface RoomMember extends GamePlayer {
  avatarUrl: string | null;
  isReady: boolean;
}

interface RoomChatMessage {
  id: string;
  senderId: string;
  username: string;
  message: string;
  sentAt: string;
}

interface ClientSession {
  socket: Socket;
  decoder: FrameDecoder;
  token?: string;
  userId?: string;
  username?: string;
  avatarUrl?: string | null;
  supabase?: SupabaseClient;
  roomId?: string;
  lastChatMessageAt?: number;
  closed: boolean;
}

interface RoomRuntime {
  room: RoomRow;
  members: Map<string, RoomMember>;
  sessions: Map<string, ClientSession>;
  hostSupabase?: SupabaseClient;
  game?: TienLenGame;
  starting?: boolean;
  graceTimers: Map<string, ReturnType<typeof setTimeout>>;
  forfeitedPlayers: Set<string>;
  turnTimer?: ReturnType<typeof setTimeout>;
}

const HEARTBEAT_TIMEOUT_MS = 15_000;
const RECONNECT_GRACE_MS = 30_000;
const rooms = new Map<string, RoomRuntime>();
const activeSessions = new Map<string, ClientSession>();
const roomLocks = new Map<string, Promise<void>>();

function createSupabase(token?: string): SupabaseClient {
  return createClient(process.env.SUPABASE_URL || '', process.env.SUPABASE_ANON_KEY || '', {
    ...(token ? { global: { headers: { Authorization: `Bearer ${token}` } } } : {}),
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

function withRoomLock<T>(roomId: string, operation: () => Promise<T>): Promise<T> {
  const previous = roomLocks.get(roomId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  roomLocks.set(roomId, current);
  return previous.then(operation).finally(() => {
    release();
    if (roomLocks.get(roomId) === current) roomLocks.delete(roomId);
  });
}

function send(session: ClientSession, opcode: number, payload: unknown): void {
  if (!session.closed && !session.socket.destroyed) session.socket.write(encodeFrame(opcode, payload));
}

function reply(session: ClientSession, opcode: number, request: Record<string, unknown>, payload: object): void {
  send(session, opcode, {
    ...payload,
    ...(typeof request.requestId === 'string' ? { requestId: request.requestId } : {})
  });
}

function sendError(session: ClientSession, errorCode: number, message: string, requestId?: unknown): void {
  send(session, Opcode.SYSTEM_ERROR_NOTIFY, {
    errorCode,
    message,
    ...(typeof requestId === 'string' ? { requestId } : {})
  });
}

function broadcast(room: RoomRuntime, opcode: number, payload: unknown, exceptPlayerId?: string): void {
  for (const [playerId, session] of room.sessions) {
    if (playerId !== exceptPlayerId) send(session, opcode, payload);
  }
}

async function loadMembers(client: SupabaseClient, roomId: string): Promise<RoomMember[]> {
  const { data: memberships, error: membershipsError } = await client
    .from('room_players')
    .select('player_id,is_ready,joined_at')
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });
  if (membershipsError) throw new Error(membershipsError.message);

  const playerIds = (memberships || []).map((member) => member.player_id as string);
  if (!playerIds.length) return [];

  const { data: profiles, error: profilesError } = await client
    .from('profiles')
    .select('id,username,avatar_url')
    .in('id', playerIds);
  if (profilesError) throw new Error(profilesError.message);

  const profileMap = new Map((profiles || []).map((profile) => [profile.id as string, profile]));
  return (memberships || []).flatMap((membership) => {
    const profile = profileMap.get(membership.player_id as string);
    if (!profile) return [];
    return [{
      id: membership.player_id as string,
      username: profile.username as string,
      avatarUrl: (profile.avatar_url as string | null) ?? null,
      isReady: Boolean(membership.is_ready)
    }];
  });
}

async function loadChatHistory(client: SupabaseClient, roomId: string): Promise<RoomChatMessage[]> {
  const { data: chatRows, error: chatError } = await client
    .from('chat_logs')
    .select('id,sender_id,message,created_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (chatError) throw new Error(`Không thể tải lịch sử chat: ${chatError.message}`);

  const rows = (chatRows || []) as Array<{
    id: string;
    sender_id: string;
    message: string;
    created_at: string;
  }>;
  if (!rows.length) return [];

  const senderIds = [...new Set(rows.map((row) => row.sender_id))];
  const { data: profiles, error: profilesError } = await client
    .from('profiles')
    .select('id,username')
    .in('id', senderIds);
  if (profilesError) throw new Error(`Không thể tải tên người gửi chat: ${profilesError.message}`);

  const usernames = new Map((profiles || []).map((profile) => [profile.id as string, profile.username as string]));
  return rows.reverse().map((row) => {
    const username = usernames.get(row.sender_id);
    if (!username) throw new Error(`Không tìm thấy hồ sơ người gửi chat ${row.sender_id}.`);
    return {
      id: row.id,
      senderId: row.sender_id,
      username,
      message: row.message,
      sentAt: row.created_at
    };
  });
}

async function tryLoadChatHistory(
  client: SupabaseClient,
  roomId: string
): Promise<{ chatHistory: RoomChatMessage[]; chatHistoryError?: string }> {
  try {
    return { chatHistory: await loadChatHistory(client, roomId) };
  } catch (error) {
    console.error('[TCP Chat History Load Error]:', error);
    return {
      chatHistory: [],
      chatHistoryError: 'Phòng đã vào, nhưng chat chưa sẵn sàng. Kiểm tra bảng chat_logs và policy RLS trên Supabase.'
    };
  }
}

function roomSnapshot(room: RoomRuntime): object {
  return {
    id: room.room.id,
    roomCode: room.room.room_code,
    hostId: room.room.host_id,
    mode: room.room.max_players === 2 ? 'PVP_TWO' : 'PVP_FOUR',
    maxPlayers: room.room.max_players,
    status: room.room.status.toUpperCase(),
    players: [...room.members.values()].map((player) => ({
      id: player.id,
      username: player.username,
      avatarUrl: player.avatarUrl,
      isReady: player.isReady,
      isHost: player.id === room.room.host_id,
      connected: room.sessions.has(player.id)
    }))
  };
}

async function getActiveMembershipIds(
  client: SupabaseClient,
  playerId: string,
  preserveRoomId?: string
): Promise<string[]> {
  const { data: memberships, error: membershipError } = await client
    .from('room_players')
    .select('room_id')
    .eq('player_id', playerId);
  if (membershipError) throw new Error(membershipError.message);
  const roomIds = (memberships || []).map((membership) => membership.room_id as string);
  if (!roomIds.length) return [];

  const { data: activeRooms, error: roomsError } = await client
    .from('rooms')
    .select('id')
    .in('id', roomIds)
    .in('status', ['waiting', 'playing']);
  if (roomsError) throw new Error(roomsError.message);
  const activeRoomIds = (activeRooms || []).map((room) => room.id as string);
  const liveRoomIds = activeRoomIds.filter((roomId) => {
    const runtime = rooms.get(roomId);
    return Boolean(
      runtime?.sessions.has(playerId) ||
      runtime?.graceTimers.has(playerId)
    );
  });
  const staleRoomIds = getStaleMembershipIds(activeRoomIds, liveRoomIds, preserveRoomId);

  for (const roomId of staleRoomIds) {
    const { error } = await client.from('room_players')
      .delete()
      .eq('room_id', roomId)
      .eq('player_id', playerId);
    if (error) throw new Error(`Không thể dọn thành viên phòng cũ ${roomId}: ${error.message}`);

    const runtime = rooms.get(roomId);
    if (runtime && !runtime.game && runtime.members.delete(playerId)) {
      broadcast(runtime, Opcode.ROOM_USER_LEFT_BC, {
        playerId,
        currentCount: runtime.sessions.size,
        disconnected: false
      });
    }
  }

  return liveRoomIds;
}

async function authenticate(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const token = payload.token;
  if (!isSupabaseJwtToken(token)) {
    send(session, Opcode.AUTH_TOKEN_RES, { success: false, errorCode: 1001, message: 'Access token không hợp lệ.' });
    session.socket.end();
    return;
  }

  const authClient = createSupabase();
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) {
    send(session, Opcode.AUTH_TOKEN_RES, { success: false, errorCode: 1001, message: 'Access token không hợp lệ hoặc đã hết hạn.' });
    session.socket.end();
    return;
  }

  const userClient = createSupabase(token);
  const { data: profile, error: profileError } = await userClient
    .from('profiles')
    .select('id,username,avatar_url')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (profileError || !profile) {
    send(session, Opcode.AUTH_TOKEN_RES, { success: false, errorCode: 1001, message: 'Không thể tải hồ sơ người chơi.' });
    session.socket.end();
    return;
  }

  const previous = activeSessions.get(authData.user.id);
  if (previous && !previous.closed && previous !== session) {
    send(session, Opcode.AUTH_TOKEN_RES, { success: false, errorCode: 1002, message: 'Tài khoản đang có kết nối khác.' });
    session.socket.end();
    return;
  }

  session.token = token;
  session.userId = authData.user.id;
  session.username = profile.username as string;
  session.avatarUrl = (profile.avatar_url as string | null) ?? null;
  session.supabase = userClient;
  activeSessions.set(session.userId, session);
  send(session, Opcode.AUTH_TOKEN_RES, {
    success: true,
    profile: { id: session.userId, username: session.username, avatarUrl: session.avatarUrl }
  });
}

async function createRoom(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const maxPlayers = payload.maxPlayers;
  if (maxPlayers !== 2 && maxPlayers !== 4) {
    sendError(session, 2004, 'Số người chơi chỉ được là 2 hoặc 4.', payload.requestId);
    reply(session, Opcode.CREATE_ROOM_RES, payload, { success: false, errorCode: 2004, message: 'Số người chơi không hợp lệ.' });
    return;
  }

  const client = session.supabase!;
  if ((await getActiveMembershipIds(client, session.userId!)).length) {
    reply(session, Opcode.CREATE_ROOM_RES, payload, {
      success: false,
      errorCode: 2005,
      message: 'Bạn đang ở trong một phòng khác.'
    });
    return;
  }
  const roomId = randomUUID();
  const roomCode = randomInt(0, 1_000_000).toString().padStart(6, '0');
  const now = new Date().toISOString();
  const { error: roomError } = await client.from('rooms').insert({
    id: roomId,
    room_code: roomCode,
    host_id: session.userId,
    mode: maxPlayers === 2 ? '2p' : '4p',
    max_players: maxPlayers,
    status: 'waiting',
    created_at: now
  });
  if (roomError) {
    reply(session, Opcode.CREATE_ROOM_RES, payload, { success: false, errorCode: 5000, message: roomError.message });
    return;
  }

  const { error: memberError } = await client.from('room_players').insert({
    room_id: roomId, player_id: session.userId, joined_at: now, is_ready: true
  });
  if (memberError) {
    const { error: rollbackError } = await client.from('rooms').delete().eq('id', roomId);
    if (rollbackError) console.error('[TCP Room Rollback Error]:', rollbackError.message);
    reply(session, Opcode.CREATE_ROOM_RES, payload, { success: false, errorCode: 5000, message: memberError.message });
    return;
  }

  const adminClient = getSupabaseAdmin();
  if (!adminClient) {
    const { error: roomRollbackError } = await client.from('rooms').delete().eq('id', roomId);
    if (roomRollbackError) console.error('[TCP Room Rollback Error]:', roomRollbackError.message);
    reply(session, Opcode.CREATE_ROOM_RES, payload, {
      success: false,
      errorCode: 5000,
      message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để lưu lịch sử phòng.'
    });
    return;
  }

  try {
    await createGameHistory(adminClient, {
      id: roomId,
      roomCode,
      roomName: null,
      ownerId: session.userId!,
      mode: maxPlayers === 2 ? '2p' : '4p',
      maxPlayers,
      createdAt: now
    }, session.username || 'Người chơi');
  } catch (error) {
    const { error: historyRollbackError } = await adminClient.from('game_sessions').delete().eq('id', roomId);
    if (historyRollbackError) console.error('[TCP Room History Rollback Error]:', historyRollbackError.message);
    const { error: roomRollbackError } = await client.from('rooms').delete().eq('id', roomId);
    if (roomRollbackError) console.error('[TCP Room Rollback Error]:', roomRollbackError.message);
    const message = error instanceof Error ? error.message : 'Không thể lưu lịch sử phòng.';
    reply(session, Opcode.CREATE_ROOM_RES, payload, { success: false, errorCode: 5000, message });
    return;
  }

  reply(session, Opcode.CREATE_ROOM_RES, payload, {
    success: true,
    room: { id: roomId, roomCode, hostId: session.userId, mode: maxPlayers === 2 ? 'PVP_TWO' : 'PVP_FOUR', maxPlayers, status: 'WAITING' }
  });
}

async function joinRoom(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode.trim().toUpperCase() : '';
  if (!roomCode) {
    reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 2001, message: 'Vui lòng nhập mã phòng.' });
    return;
  }

  const client = session.supabase!;
  const { data: roomRow, error: roomError } = await client
    .from('rooms')
    .select('id,room_code,name,host_id,mode,max_players,status,created_at')
    .eq('room_code', roomCode)
    .maybeSingle();
  if (roomError || !roomRow) {
    reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 2001, message: 'Không tìm thấy phòng.' });
    return;
  }

  const room = roomRow as RoomRow;
  await withRoomLock(`player:${session.userId}`, () =>
    withRoomLock(room.id, async () => {
        if (session.roomId && session.roomId !== room.id) {
          reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 2005, message: 'Bạn đang ở trong một phòng khác.' });
          return;
        }

        let runtime = rooms.get(room.id);
        if (runtime?.game || room.status !== 'waiting') {
          reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 2001, message: 'Ván đấu đã bắt đầu; hãy dùng khôi phục phiên.' });
          return;
        }

        const activeMemberships = await getActiveMembershipIds(client, session.userId!, room.id);
        const existingMembers = await loadMembers(client, room.id);
        const alreadyMember = existingMembers.some((member) => member.id === session.userId);
        const joinError = getRoomJoinError({
          roomExists: true,
          roomStatus: room.status,
          maxPlayers: room.max_players,
          memberIds: existingMembers.map((member) => member.id),
          playerId: session.userId!,
        activeOtherRoom: activeMemberships.some((roomId) => roomId !== room.id)
        });
        if (joinError) {
          reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, ...joinError });
          return;
        }

        if (!alreadyMember) {
          const { error: insertError } = await client.from('room_players').insert({
            room_id: room.id,
            player_id: session.userId,
            joined_at: new Date().toISOString(),
            is_ready: false
          });
          if (insertError) {
            reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 5000, message: insertError.message });
            return;
          }
        }

        const adminClient = getSupabaseAdmin();
        if (!adminClient) {
          if (!alreadyMember) {
            const { error: rollbackError } = await client.from('room_players')
              .delete()
              .eq('room_id', room.id)
              .eq('player_id', session.userId!);
            if (rollbackError) console.error('[TCP Join History Rollback Error]:', rollbackError.message);
          }
          reply(session, Opcode.JOIN_ROOM_RES, payload, {
            success: false,
            errorCode: 5000,
            message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để lưu lịch sử tham gia phòng.'
          });
          return;
        }

        try {
          if (session.userId === room.host_id) {
            await ensureGameHistorySession(adminClient, {
              id: room.id,
              roomCode: room.room_code,
              roomName: room.name || null,
              ownerId: room.host_id,
              mode: room.mode,
              maxPlayers: room.max_players,
              createdAt: room.created_at || new Date().toISOString()
            });
          }
          await upsertGameHistoryPlayer(adminClient, room.id, {
            playerId: session.userId!,
            username: session.username || 'Người chơi',
            status: 'WAITING'
          });
        } catch (error) {
          if (!alreadyMember) {
            const { error: rollbackError } = await client.from('room_players')
              .delete()
              .eq('room_id', room.id)
              .eq('player_id', session.userId!);
            if (rollbackError) console.error('[TCP Join History Rollback Error]:', rollbackError.message);
          }
          const message = error instanceof Error ? error.message : 'Không thể lưu lịch sử tham gia phòng.';
          reply(session, Opcode.JOIN_ROOM_RES, payload, { success: false, errorCode: 5000, message });
          return;
        }

        const members = alreadyMember
          ? existingMembers
          : await loadMembers(client, room.id);
        const wasConnected = runtime?.sessions.has(session.userId!) ?? false;
        if (!runtime) {
          runtime = {
            room,
            members: new Map(),
            sessions: new Map(),
            graceTimers: new Map(),
            forfeitedPlayers: new Set()
          };
          rooms.set(room.id, runtime);
        }
        runtime.room = room;
        runtime.members = new Map(members.map((member) => [member.id, member]));
        runtime.sessions.set(session.userId!, session);
        if (session.userId === room.host_id) runtime.hostSupabase = session.supabase;
        session.roomId = room.id;

        const chat = await tryLoadChatHistory(client, room.id);
        reply(session, Opcode.JOIN_ROOM_RES, payload, {
          success: true,
          room: { ...roomSnapshot(runtime), ...chat }
        });
        if (!wasConnected) {
          const joinedMember = runtime.members.get(session.userId!);
          broadcast(runtime, Opcode.ROOM_USER_JOINED_BC, {
            player: {
              id: joinedMember?.id || session.userId,
              username: joinedMember?.username || session.username,
              avatarUrl: joinedMember?.avatarUrl ?? session.avatarUrl,
              isReady: joinedMember?.isReady ?? false,
              isHost: session.userId === room.host_id,
              connected: true
            },
            currentCount: runtime.members.size,
            maxPlayers: room.max_players
          }, session.userId);
        }
    })
  );
}

async function setReady(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  if (!room) {
    reply(session, Opcode.PLAYER_READY_BC, payload, { success: false, message: 'Bạn chưa ở trong phòng.' });
    return;
  }
  const member = room.members.get(session.userId!);
  if (!member) return;
  const requestedReady = payload.isReady === true;
  const { data: updatedMember, error } = await session.supabase!.from('room_players')
    .update({ is_ready: requestedReady })
    .eq('room_id', room.room.id)
    .eq('player_id', session.userId)
    .select('is_ready')
    .maybeSingle();
  if (error || !updatedMember) {
    reply(session, Opcode.PLAYER_READY_BC, payload, {
      success: false,
      message: error?.message || 'Không tìm thấy thành viên trong phòng để cập nhật trạng thái.'
    });
    return;
  }
  member.isReady = Boolean(updatedMember.is_ready);
  reply(session, Opcode.PLAYER_READY_BC, payload, { success: true, playerId: session.userId, isReady: member.isReady });
  broadcast(room, Opcode.PLAYER_READY_BC, { playerId: session.userId, isReady: member.isReady }, session.userId);
}

function sendTurn(room: RoomRuntime): void {
  if (!room.game) return;
  if (room.turnTimer) clearTimeout(room.turnTimer);
  const playerId = room.game.players[room.game.turnIndex].id;
  broadcast(room, Opcode.GAME_TURN_NOTIFY_BC, { playerId, timeLimitSeconds: 15 });

  // Chạy đồng hồ 15 giây cho cả người đang online (AFK) lẫn người đang mất kết nối
  const timer = setTimeout(() => {
    void withRoomLock(room.room.id, async () => {
      if (room.turnTimer !== timer) return;
      room.turnTimer = undefined;
      if (!room.game || room.game.players[room.game.turnIndex].id !== playerId) return;

      try {
        const result = handleTurnTimeout(room.game, playerId);
        if (result.roundReset) {
          broadcast(room, Opcode.ROUND_RESET_BC, {
            leaderPlayerId: result.nextTurnPlayerId,
            message: 'Người chơi hết thời gian lượt và bỏ lượt. Vòng mới bắt đầu!'
          });
        } else {
          broadcast(room, Opcode.PASS_TURN_BC, {
            playerId,
            nextTurnPlayerId: result.nextTurnPlayerId,
            timeLimitSeconds: 15,
            automatic: true
          });
        }
        sendTurn(room);
      } catch (error) {
        if (!(error instanceof GameRuleError)) throw error;
      }
    }).catch((error) => console.error('[TCP Turn Timeout Error]:', error));
  }, 15_000);
  room.turnTimer = timer;
}

function scheduleForfeit(room: RoomRuntime, playerId: string): void {
  const previous = room.graceTimers.get(playerId);
  if (previous) clearTimeout(previous);

  const timer = setTimeout(() => {
    void withRoomLock(room.room.id, async () => {
      if (room.graceTimers.get(playerId) !== timer) return;
      room.graceTimers.delete(playerId);
      if (!room.game) return;

      const gameFinished = forfeitDisconnectedPlayer(room.game, playerId);
      room.forfeitedPlayers.add(playerId);
      broadcast(room, Opcode.SYSTEM_ERROR_NOTIFY, {
        errorCode: 1003,
        message: `Hết thời gian kết nối lại cho người chơi ${playerId}; người chơi bị xử thua.`
      });
      if (gameFinished) await finishGame(room);
      else if (room.sessions.size === 0 && room.graceTimers.size === 0) {
        await closeRoom(room, 'Không còn người chơi trong phòng.');
      }
      else sendTurn(room);
    }).catch((error) => console.error('[TCP Forfeit Error]:', error));
  }, RECONNECT_GRACE_MS);
  room.graceTimers.set(playerId, timer);
}

/**
 * Chốt kết thúc ván đấu: kiểm tra hủy ván nếu không còn người online, tính điểm,
 * gọi RPC finalize_game_match bằng service_role, phát GAME_OVER_BC rồi đóng phòng.
 */
async function finishGame(room: RoomRuntime): Promise<void> {
  const game = room.game;
  if (!game) return;

  // Không ai đánh hết bài và không còn active player nào online -> hủy ván (CANCELLED)
  const hasOnlineActivePlayer = getActivePlayers(game).some((player) => room.sessions.has(player.id));
  if (game.finishedStandings.length === 0 && !hasOnlineActivePlayer) {
    await closeRoom(room, 'Tất cả người chơi đã mất kết nối.');
    return;
  }

  const endedAt = new Date().toISOString();
  const results = calculateMatchResults(game);
  const mode = game.players.length === 2 ? '2p' : '4p';

  let persisted = false;
  const totalPointsByPlayer = new Map<string, number>();
  const adminClient = getSupabaseAdmin();

  if (!adminClient) {
    console.error('[TCP Match Finalize Error]: Thiếu supabaseAdmin (SUPABASE_SERVICE_ROLE_KEY).', {
      roomId: room.room.id,
      matchId: game.matchId
    });
  } else {
    try {
      const rpcResults = results.map((result) => ({
        playerId: result.playerId,
        username: room.members.get(result.playerId)?.username || result.username,
        status: result.status,
        placement: result.placement,
        pointsEarned: result.pointsEarned
      }));

      const { data, error } = await adminClient.rpc('finalize_game_match', {
        p_session_id: room.room.id,
        p_match_id: game.matchId,
        p_ended_at: endedAt,
        p_results: rpcResults
      });

      if (error) throw error;

      persisted = true;
      const rpcPlayers = Array.isArray((data as { players?: unknown })?.players)
        ? (data as { players: Array<{ playerId: string; totalPoints: number }> }).players
        : [];
      for (const entry of rpcPlayers) {
        if (typeof entry.playerId === 'string' && typeof entry.totalPoints === 'number') {
          totalPointsByPlayer.set(entry.playerId, entry.totalPoints);
        }
      }
    } catch (error) {
      // Lỗi DB tạm thời vẫn phát GAME_OVER_BC với persisted: false để client không bị treo
      console.error('[TCP Match Finalize Error]:', {
        roomId: room.room.id,
        matchId: game.matchId,
        standings: results.map((result) => ({
          playerId: result.playerId,
          placement: result.placement,
          status: result.status,
          pointsEarned: result.pointsEarned
        })),
        error
      });
    }
  }

  const standings = results.map((result) => ({
    playerId: result.playerId,
    username: room.members.get(result.playerId)?.username || result.username,
    avatarUrl: room.members.get(result.playerId)?.avatarUrl ?? null,
    placement: result.placement,
    title: result.title,
    status: result.status,
    pointsEarned: result.pointsEarned,
    totalPoints: persisted ? (totalPointsByPlayer.get(result.playerId) ?? null) : null,
    remainingCards: result.remainingCards
  }));

  broadcast(room, Opcode.GAME_OVER_BC, {
    matchId: game.matchId,
    mode,
    endedAt,
    persisted,
    standings
  });

  for (const timer of room.graceTimers.values()) clearTimeout(timer);
  room.graceTimers.clear();
  if (room.turnTimer) clearTimeout(room.turnTimer);
  room.turnTimer = undefined;
  room.game = undefined;
  room.forfeitedPlayers.clear();
  room.room.status = 'finished';

  if (adminClient) {
    const { error } = await adminClient.from('rooms')
      .update({ status: 'finished' })
      .eq('id', room.room.id)
      .eq('status', 'playing');
    if (error) console.error('[TCP Room Finish Persist Error]:', error.message);
  }

  // Gắn matchEnded: true để client giữ modal Tổng kết thay vì đá về sảnh
  await closeRoom(room, 'Ván đấu đã kết thúc.', { matchEnded: true });
}

async function startGame(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  if (!room) {
    reply(session, Opcode.START_GAME_RES, payload, { success: false, errorCode: 2004, message: 'Bạn chưa ở trong phòng.' });
    return;
  }
  if (session.userId !== room.room.host_id) {
    reply(session, Opcode.START_GAME_RES, payload, { success: false, errorCode: 2003, message: 'Chỉ chủ phòng mới được bắt đầu.' });
    return;
  }
  if (room.game || room.starting || room.room.status !== 'waiting') {
    reply(session, Opcode.START_GAME_RES, payload, { success: false, errorCode: 2004, message: 'Phòng không ở trạng thái chờ hoặc đang đếm ngược.' });
    return;
  }
  const members = await loadMembers(session.supabase!, room.room.id);
  const notReady = members.filter((member) => !member.isReady);
  const disconnected = members.filter((member) => !room.sessions.has(member.id));
  if (members.length !== room.room.max_players || disconnected.length) {
    const reasons = [
      members.length !== room.room.max_players ? `Cần đủ ${room.room.max_players} người chơi` : '',
      disconnected.length ? `Mất kết nối: ${disconnected.map((member) => member.username).join(', ')}` : ''
    ].filter(Boolean);
    reply(session, Opcode.START_GAME_RES, payload, {
      success: false,
      errorCode: 2004,
      message: `${reasons.join('. ')}.`
    });
    return;
  }

  if (notReady.length) {
    const playerIds = notReady.map((member) => member.id);
    broadcast(room, Opcode.ROOM_READY_REMINDER_BC, { playerIds });
    reply(session, Opcode.START_GAME_RES, payload, {
      success: true,
      waitingForReady: true,
      message: 'Đã nhắc người chơi chưa sẵn sàng.'
    });
    return;
  }

  room.starting = true;
  try {
    const countdownSeconds = 3;
    broadcast(room, Opcode.GAME_START_COUNTDOWN_BC, { seconds: countdownSeconds });
    await new Promise<void>((resolve) => setTimeout(resolve, countdownSeconds * 1000));

    // Kiểm tra lại session & danh sách thành viên sau 3 giây đếm ngược
    if (room.game || room.room.status !== 'waiting' || !room.sessions.has(session.userId!)) {
      reply(session, Opcode.START_GAME_RES, payload, {
        success: false,
        errorCode: 2004,
        message: 'Phòng đã thay đổi trạng thái trong lúc đếm ngược.'
      });
      return;
    }

    const latestMembers = await loadMembers(session.supabase!, room.room.id);
    const missingAfterCountdown = latestMembers.filter((member) => !room.sessions.has(member.id));
    const unreadyAfterCountdown = latestMembers.filter((member) => !member.isReady);
    if (latestMembers.length !== room.room.max_players || missingAfterCountdown.length || unreadyAfterCountdown.length) {
      const msg = 'Có người chơi đã thoát hoặc bỏ sẵn sàng trong lúc đếm ngược, hủy bắt đầu ván.';
      broadcast(room, Opcode.SYSTEM_ERROR_NOTIFY, { errorCode: 2004, message: msg });
      reply(session, Opcode.START_GAME_RES, payload, { success: false, errorCode: 2004, message: msg });
      return;
    }

    const players = latestMembers.map(({ id, username }) => ({ id, username }));
    const game = createGame(players);
    const { data: startedRoom, error } = await session.supabase!.from('rooms')
      .update({ status: 'playing' })
      .eq('id', room.room.id)
      .eq('host_id', session.userId)
      .eq('status', 'waiting')
      .select('id')
      .maybeSingle();
    if (error || !startedRoom) {
      reply(session, Opcode.START_GAME_RES, payload, {
        success: false,
        errorCode: error ? 5000 : 2004,
        message: error?.message || 'Phòng đã được bắt đầu hoặc không còn ở trạng thái chờ.'
      });
      return;
    }

    const startedAt = new Date().toISOString();
    const adminClient = getSupabaseAdmin();
    if (!adminClient) {
      const { error: rollbackError } = await session.supabase!.from('rooms')
        .update({ status: 'waiting' })
        .eq('id', room.room.id)
        .eq('status', 'playing');
      if (rollbackError) console.error('[TCP Start History Rollback Error]:', rollbackError.message);
      reply(session, Opcode.START_GAME_RES, payload, {
        success: false,
        errorCode: 5000,
        message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để lưu lịch sử ván đấu.'
      });
      return;
    }

    try {
      await updateGameHistorySession(adminClient, room.room.id, {
        status: 'PLAYING',
        match_id: game.matchId,
        started_at: startedAt
      });
    } catch (historyError) {
      const { error: rollbackError } = await session.supabase!.from('rooms')
        .update({ status: 'waiting' })
        .eq('id', room.room.id)
        .eq('status', 'playing');
      if (rollbackError) console.error('[TCP Start History Rollback Error]:', rollbackError.message);
      const message = historyError instanceof Error ? historyError.message : 'Không thể lưu lịch sử ván đấu.';
      reply(session, Opcode.START_GAME_RES, payload, {
        success: false,
        errorCode: 5000,
        message
      });
      return;
    }

    room.game = game;
    room.room.status = 'playing';
    room.members = new Map(latestMembers.map((member) => [member.id, member]));
    room.hostSupabase = session.supabase;
    reply(session, Opcode.START_GAME_RES, payload, { success: true, matchId: game.matchId });
    for (const player of players) {
      const playerSession = room.sessions.get(player.id);
      if (playerSession) {
        send(playerSession, Opcode.GAME_DEAL_CARDS_BC, {
          matchId: game.matchId,
          firstTurnPlayerId: game.players[game.turnIndex].id,
          reason: 'Người sở hữu lá 3 Bích (CardID: 0) đi trước.',
          myCards: game.hands.get(player.id),
          playerCardCounts: buildPlayerCounts(game)
        });
      }
    }
    sendTurn(room);
  } finally {
    room.starting = false;
  }
}

async function kickPlayer(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  const playerId = typeof payload.playerId === 'string' ? payload.playerId : '';
  if (!room) {
    reply(session, Opcode.KICK_PLAYER_RES, payload, { success: false, errorCode: 2004, message: 'Bạn chưa ở trong phòng.' });
    return;
  }
  if (session.userId !== room.room.host_id) {
    reply(session, Opcode.KICK_PLAYER_RES, payload, { success: false, errorCode: 2003, message: 'Chỉ chủ phòng mới được mời người chơi ra.' });
    return;
  }
  if (room.game || room.room.status !== 'waiting') {
    reply(session, Opcode.KICK_PLAYER_RES, payload, { success: false, errorCode: 2004, message: 'Chỉ có thể mời người chơi ra khi phòng đang chờ.' });
    return;
  }
  if (!playerId || playerId === session.userId || !room.members.has(playerId)) {
    reply(session, Opcode.KICK_PLAYER_RES, payload, { success: false, errorCode: 2004, message: 'Không tìm thấy người chơi trong phòng.' });
    return;
  }

  const { data: removedMember, error } = await session.supabase!.from('room_players')
    .delete()
    .eq('room_id', room.room.id)
    .eq('player_id', playerId)
    .select('player_id')
    .maybeSingle();
  if (error || !removedMember) {
    reply(session, Opcode.KICK_PLAYER_RES, payload, {
      success: false,
      errorCode: error ? 5000 : 2004,
      message: error?.message || 'Không thể cập nhật thành viên phòng.'
    });
    return;
  }

  const kickedSession = room.sessions.get(playerId);
  room.sessions.delete(playerId);
  room.members.delete(playerId);
  if (kickedSession) {
    kickedSession.roomId = undefined;
    send(kickedSession, Opcode.ROOM_PLAYER_KICKED_BC, {
      playerId,
      message: 'Bạn đã được chủ phòng mời ra khỏi phòng.'
    });
  }

  reply(session, Opcode.KICK_PLAYER_RES, payload, { success: true, playerId });
  broadcast(room, Opcode.ROOM_USER_LEFT_BC, {
    playerId,
    currentCount: room.members.size,
    disconnected: false,
    kicked: true
  }, playerId);
}

async function sendChatMessage(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  const playerId = session.userId;
  const member = playerId ? room?.members.get(playerId) : undefined;
  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (!room || !playerId || !member || !room.sessions.has(playerId)) {
    reply(session, Opcode.CHAT_MSG_RES, payload, { success: false, errorCode: 2004, message: 'Bạn chưa ở trong phòng.' });
    return;
  }
  if (!message || message.length > 500) {
    reply(session, Opcode.CHAT_MSG_RES, payload, { success: false, errorCode: 4002, message: 'Tin nhắn phải có từ 1 đến 500 ký tự.' });
    return;
  }
  const now = Date.now();
  if (session.lastChatMessageAt && now - session.lastChatMessageAt < 700) {
    reply(session, Opcode.CHAT_MSG_RES, payload, { success: false, errorCode: 4001, message: 'Bạn gửi tin nhắn quá nhanh.' });
    return;
  }

  const { data: chatRow, error } = await session.supabase!.from('chat_logs')
    .insert({
      id: randomUUID(),
      room_id: room.room.id,
      sender_id: playerId,
      message
    })
    .select('id,created_at')
    .single();
  if (error || !chatRow) {
    if (error) console.error('[TCP Chat Insert Error]:', error.message);
    reply(session, Opcode.CHAT_MSG_RES, payload, {
      success: false,
      errorCode: 5000,
      message: 'Không thể lưu tin nhắn. Kiểm tra bảng chat_logs và policy RLS trên Supabase.'
    });
    return;
  }

  session.lastChatMessageAt = now;
  const chatMessage: RoomChatMessage = {
    id: chatRow.id as string,
    senderId: playerId,
    username: member.username,
    message,
    sentAt: chatRow.created_at as string
  };
  reply(session, Opcode.CHAT_MSG_RES, payload, {
    success: true,
    id: chatMessage.id,
    sentAt: chatMessage.sentAt
  });
  broadcast(room, Opcode.CHAT_MSG_BC, chatMessage);
}

async function sendSnapshot(room: RoomRuntime, session: ClientSession, request: Record<string, unknown>): Promise<void> {
  const game = room.game!;
  const chat = await tryLoadChatHistory(session.supabase!, room.room.id);
  send(session, Opcode.RECONNECT_RES, {
    success: true,
    matchId: game.matchId,
    roomCode: room.room.room_code,
    currentTurnPlayerId: game.players[game.turnIndex].id,
    myCards: game.hands.get(session.userId!),
    tableCards: game.lastPlay?.combination.cards || [],
    lastCombination: game.lastPlay?.combination.type || null,
    passedPlayerIds: [...game.passedPlayerIds],
    playerCardCounts: buildPlayerCounts(game),
    room: { ...roomSnapshot(room), ...chat },
    ...(typeof request.requestId === 'string' ? { requestId: request.requestId } : {})
  });
}

async function reconnect(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const playerId = session.userId!;
  const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode.trim().toUpperCase() : '';
  const room = [...rooms.values()].find((entry) => entry.room.room_code === roomCode);
  if (!room) {
    reply(session, Opcode.RECONNECT_RES, payload, { success: false, errorCode: 1003, message: 'Không tìm thấy phiên chơi để khôi phục.' });
    return;
  }

  await withRoomLock(room.room.id, async () => {
    if (!room.game || !room.members.has(playerId)) {
      reply(session, Opcode.RECONNECT_RES, payload, { success: false, errorCode: 1003, message: 'Không tìm thấy phiên chơi để khôi phục.' });
      return;
    }

    const graceTimer = room.graceTimers.get(playerId);
    if (!graceTimer) {
      reply(session, Opcode.RECONNECT_RES, payload, { success: false, errorCode: 1003, message: 'Thời gian khôi phục phiên đã hết.' });
      return;
    }
    clearTimeout(graceTimer);
    room.graceTimers.delete(playerId);
    room.sessions.set(playerId, session);
    session.roomId = room.room.id;
    await sendSnapshot(room, session, payload);
    broadcast(room, Opcode.ROOM_USER_JOINED_BC, {
      player: { ...room.members.get(playerId), isHost: playerId === room.room.host_id },
      currentCount: room.sessions.size,
      maxPlayers: room.room.max_players
    }, playerId);
    sendTurn(room);
  });
}

async function handlePlay(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  if (!room?.game || !Array.isArray(payload.cards) || !payload.cards.every((card) => Number.isInteger(card))) {
    reply(session, Opcode.PLAY_CARDS_RES, payload, { success: false, errorCode: 3003, message: 'Yêu cầu đánh bài không hợp lệ.' });
    return;
  }
  try {
    const result = playCards(room.game, session.userId!, payload.cards as number[]);
    reply(session, Opcode.PLAY_CARDS_RES, payload, { success: true });
    broadcast(room, Opcode.PLAY_CARDS_BC, {
      playerId: session.userId,
      cards: result.combination.cards,
      combination: result.combination.type,
      remainingCardCount: room.game.hands.get(session.userId!)?.length || 0,
      nextTurnPlayerId: result.nextTurnPlayerId,
      playerCardCounts: buildPlayerCounts(room.game),
      timeLimitSeconds: 15
    });
    if (result.finished) {
      await finishGame(room);
      return;
    }
    sendTurn(room);
  } catch (error) {
    if (error instanceof GameRuleError) {
      reply(session, Opcode.PLAY_CARDS_RES, payload, { success: false, errorCode: error.errorCode, message: error.message });
    } else {
      throw error;
    }
  }
}

function handlePass(session: ClientSession, payload: Record<string, unknown>): void {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  if (!room?.game) {
    reply(session, Opcode.PASS_TURN_RES, payload, { success: false, errorCode: 3001, message: 'Ván đấu chưa bắt đầu.' });
    return;
  }
  try {
    const result = passTurn(room.game, session.userId!);
    reply(session, Opcode.PASS_TURN_RES, payload, { success: true });
    if (result.roundReset) {
      broadcast(room, Opcode.ROUND_RESET_BC, {
        leaderPlayerId: result.nextTurnPlayerId,
        message: 'Tất cả đối thủ đã bỏ lượt. Vòng mới bắt đầu!'
      });
    } else {
      broadcast(room, Opcode.PASS_TURN_BC, {
        playerId: session.userId,
        nextTurnPlayerId: result.nextTurnPlayerId,
        timeLimitSeconds: 15
      });
    }
    sendTurn(room);
  } catch (error) {
    if (error instanceof GameRuleError) {
      reply(session, Opcode.PASS_TURN_RES, payload, { success: false, errorCode: error.errorCode, message: error.message });
      return;
    }
    throw error;
  }
}

/**
 * Đóng phòng đang hoạt động, dọn timer/bộ nhớ, cập nhật lịch sử CANCELLED nếu ván
 * chưa hoàn tất qua finishGame, xóa khỏi bảng rooms và phát ROOM_CLOSED_BC.
 */
async function closeRoom(
  room: RoomRuntime,
  reason: string,
  options?: { matchEnded?: boolean }
): Promise<void> {
  const adminClient = getSupabaseAdmin();
  const endedAt = new Date().toISOString();
  if (adminClient) {
    if (room.game) {
      // Còn room.game nghĩa là chưa đi qua finishGame() -> ván bị bỏ dở -> CANCELLED
      try {
        await updateGameHistorySession(adminClient, room.room.id, {
          status: 'CANCELLED',
          match_id: room.game.matchId,
          ended_at: endedAt
        });
      } catch (error) {
        console.error('[TCP Cancelled Match History Error]:', error);
      }

      for (const player of room.game.players) {
        try {
          await upsertGameHistoryPlayer(adminClient, room.room.id, {
            playerId: player.id,
            username: room.members.get(player.id)?.username || player.username,
            status: 'FORFEIT',
            placement: null,
            pointsEarned: 0,
            endedAt
          });
        } catch (error) {
          console.error(`[TCP Cancelled Player History Error] ${player.id}:`, error);
        }
      }
    } else if (room.room.status !== 'finished') {
      try {
        await updateGameHistorySession(adminClient, room.room.id, {
          status: 'CANCELLED',
          ended_at: endedAt
        });
      } catch (error) {
        console.error('[TCP Cancelled Room History Error]:', error);
      }
      const { error } = await adminClient.from('game_session_players')
        .update({ status: 'CANCELLED', left_at: endedAt, points_earned: 0 })
        .eq('session_id', room.room.id)
        .neq('status', 'LEFT');
      if (error) console.error('[TCP Cancelled Player History Error]:', error.message);
    }
  } else {
    console.error('[TCP Room History Error]: Thiếu supabaseAdmin để lưu trạng thái đóng phòng.');
  }

  rooms.delete(room.room.id);
  for (const timer of room.graceTimers.values()) clearTimeout(timer);
  room.graceTimers.clear();
  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = undefined; }
  if (adminClient) {
    const { data: deletedRoom, error: roomError } = await adminClient.from('rooms')
      .delete()
      .eq('id', room.room.id)
      .eq('host_id', room.room.host_id)
      .select('id')
      .maybeSingle();
    if (roomError || !deletedRoom) {
      console.error('[TCP Room Close - delete room error]:', roomError?.message || 'Không tìm thấy phòng để xóa.');
    }
  }
  broadcast(room, Opcode.ROOM_CLOSED_BC, {
    roomId: room.room.id,
    reason,
    matchEnded: options?.matchEnded === true
  });
  for (const [pid, s] of room.sessions) {
    s.roomId = undefined;
    room.sessions.delete(pid);
  }
}

async function leaveRoom(session: ClientSession, payload: Record<string, unknown>): Promise<void> {
  const room = session.roomId ? rooms.get(session.roomId) : undefined;
  if (!room) {
    reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: true });
    return;
  }
  const playerId = session.userId!;
  const isHost = playerId === room.room.host_id;

  // Nếu chủ phòng rời và chưa có game → đóng phòng
  if (isHost && !room.game) {
    room.sessions.delete(playerId);
    session.roomId = undefined;
    try {
      await closeRoom(room, 'Chủ phòng đã đóng phòng.');
    } catch (error) {
      room.sessions.set(playerId, session);
      session.roomId = room.room.id;
      const message = error instanceof Error ? error.message : 'Không thể đóng phòng.';
      reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: false, message });
      return;
    }
    reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: true });
    return;
  }

  room.sessions.delete(playerId);
  session.roomId = undefined;

  if (!room.game && room.room.status !== 'finished') {
    const adminClient = getSupabaseAdmin();
    if (!adminClient) {
      room.sessions.set(playerId, session);
      session.roomId = room.room.id;
      reply(session, Opcode.LEAVE_ROOM_RES, payload, {
        success: false,
        message: 'Server chưa cấu hình SUPABASE_SERVICE_ROLE_KEY để lưu lịch sử rời phòng.'
      });
      return;
    }

    try {
      await updateGameHistoryPlayer(adminClient, room.room.id, playerId, {
        status: 'LEFT',
        endedAt: new Date().toISOString()
      });
    } catch (error) {
      room.sessions.set(playerId, session);
      session.roomId = room.room.id;
      const message = error instanceof Error ? error.message : 'Không thể lưu lịch sử rời phòng.';
      reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: false, message });
      return;
    }

    const { error } = await session.supabase!.from('room_players')
      .delete()
      .eq('room_id', room.room.id)
      .eq('player_id', playerId);
    if (error) {
      room.sessions.set(playerId, session);
      session.roomId = room.room.id;
      try {
        await updateGameHistoryPlayer(adminClient, room.room.id, playerId, {
          status: 'WAITING',
          endedAt: null
        });
      } catch (historyRollbackError) {
        console.error('[TCP Leave History Rollback Error]:', historyRollbackError);
      }
      reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: false, message: error.message });
      return;
    }
    room.members.delete(playerId);
  } else if (room.game) {
    scheduleForfeit(room, playerId);
  } else {
    const { error } = await session.supabase!.from('room_players')
      .delete()
      .eq('room_id', room.room.id)
      .eq('player_id', playerId);
    if (error) {
      room.sessions.set(playerId, session);
      session.roomId = room.room.id;
      reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: false, message: error.message });
      return;
    }
    room.members.delete(playerId);
  }

  if ((room.sessions.size === 0 && room.graceTimers.size === 0) || room.members.size === 0) {
    await closeRoom(room, 'Tất cả người chơi đã rời phòng.');
    reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: true });
    return;
  }

  reply(session, Opcode.LEAVE_ROOM_RES, payload, { success: true });
  broadcast(room, Opcode.ROOM_USER_LEFT_BC, {
    playerId,
    currentCount: room.sessions.size,
    disconnected: false
  });
  if (room.game && !room.turnTimer) sendTurn(room);
}

async function handleFrame(session: ClientSession, opcode: number, payload: Record<string, unknown>): Promise<void> {
  if (opcode === Opcode.AUTH_TOKEN_REQ && !session.userId) {
    await authenticate(session, payload);
    return;
  }
  if (!session.userId || !session.supabase) {
    sendError(session, 1001, 'Socket chưa được xác thực.', payload.requestId);
    session.socket.end();
    return;
  }

  switch (opcode) {
    case Opcode.HEARTBEAT_PING:
      send(session, Opcode.HEARTBEAT_PONG, { timestamp: Date.now() });
      break;
    case Opcode.CREATE_ROOM_REQ:
      await withRoomLock(`player:${session.userId}`, () => createRoom(session, payload));
      break;
    case Opcode.JOIN_ROOM_REQ:
      await joinRoom(session, payload);
      break;
    case Opcode.RECONNECT_REQ:
      await reconnect(session, payload);
      break;
    case Opcode.PLAYER_READY_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => setReady(session, payload));
      else await setReady(session, payload);
      break;
    case Opcode.START_GAME_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => startGame(session, payload));
      else await startGame(session, payload);
      break;
    case Opcode.KICK_PLAYER_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => kickPlayer(session, payload));
      else await kickPlayer(session, payload);
      break;
    case Opcode.CHAT_MSG_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => sendChatMessage(session, payload));
      else await sendChatMessage(session, payload);
      break;
    case Opcode.PLAY_CARDS_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => handlePlay(session, payload));
      else await handlePlay(session, payload);
      break;
    case Opcode.PASS_TURN_REQ:
      if (session.roomId) await withRoomLock(session.roomId, async () => handlePass(session, payload));
      else handlePass(session, payload);
      break;
    case Opcode.LEAVE_ROOM_REQ:
      if (session.roomId) await withRoomLock(session.roomId, () => leaveRoom(session, payload));
      else await leaveRoom(session, payload);
      break;
    default:
      sendError(session, 5000, `Opcode không được hỗ trợ: ${opcode}.`, payload.requestId);
  }
}

function attachSocket(socket: Socket): void {
  const session: ClientSession = { socket, decoder: new FrameDecoder(), closed: false };
  socket.setNoDelay(true);
  socket.setTimeout(HEARTBEAT_TIMEOUT_MS);
  socket.on('timeout', () => socket.destroy(new Error('Heartbeat timeout.')));
  socket.on('data', (chunk) => {
    try {
      for (const frame of session.decoder.push(chunk)) {
        void handleFrame(session, frame.opcode, frame.payload as Record<string, unknown>).catch((error) => {
          console.error('[TCP Request Error]:', error);
          sendError(session, 5000, 'Lỗi nội bộ game server.', (frame.payload as Record<string, unknown>).requestId);
        });
      }
    } catch (error) {
      console.warn('[TCP Protocol Error]:', error);
      sendError(session, 5000, 'Khung TCP không hợp lệ.');
      socket.destroy();
    }
  });
  socket.on('error', (error) => console.warn('[TCP Socket Error]:', error.message));
  socket.on('close', () => {
    session.closed = true;
    if (session.userId && activeSessions.get(session.userId) === session) activeSessions.delete(session.userId);
    const room = session.roomId ? rooms.get(session.roomId) : undefined;
    if (!room || !session.userId || room.sessions.get(session.userId) !== session) return;
    const disconnectedUserId = session.userId;
    const isHost = disconnectedUserId === room.room.host_id;
    room.sessions.delete(disconnectedUserId);
    session.roomId = undefined;

    // Nếu chủ phòng ngắt kết nối mà chưa bắt đầu game → đóng phòng
    if (isHost && !room.game) {
      void withRoomLock(room.room.id, () => closeRoom(room, 'Chủ phòng đã mất kết nối.'))
        .catch((error) => console.error('[TCP Room Close on Disconnect Error]:', error));
      return;
    }

    broadcast(room, Opcode.ROOM_USER_LEFT_BC, {
      playerId: disconnectedUserId,
      currentCount: room.sessions.size,
      disconnected: true
    });
    if (room.game) {
      scheduleForfeit(room, disconnectedUserId);
      if (!room.turnTimer) sendTurn(room);
    }
  });

  const authTimeout = setTimeout(() => {
    if (!session.userId) socket.destroy(new Error('Authentication timeout.'));
  }, 10_000);
  socket.once('close', () => clearTimeout(authTimeout));
}

export function startTcpGameServer(): Server | null {
  const port = Number(process.env.GAME_TCP_PORT || 6000);
  const host = process.env.GAME_TCP_BIND_HOST || '0.0.0.0';
  const supabaseUrl = process.env.SUPABASE_URL || '';
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';
  if (!supabaseUrl || !supabaseAnonKey) {
    console.warn('[TCP Game Server] Không khởi chạy: cần cấu hình SUPABASE_URL và SUPABASE_ANON_KEY.');
    return null;
  }

  let server: Server;
  const keyPath = process.env.GAME_TLS_KEY_PATH;
  const certPath = process.env.GAME_TLS_CERT_PATH;
  if ((keyPath && !certPath) || (!keyPath && certPath)) {
    throw new Error('Cần cấu hình đồng thời GAME_TLS_KEY_PATH và GAME_TLS_CERT_PATH.');
  }
  if (process.env.NODE_ENV === 'production' && (!keyPath || !certPath)) {
    throw new Error('Bắt buộc cấu hình TLS certificate/key cho TCP game server ở production.');
  }

  if (keyPath && certPath) {
    server = createTlsServer({
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
      minVersion: 'TLSv1.2'
    }, attachSocket);
  } else {
    server = createServer(attachSocket);
  }

  server.on('error', (error) => console.error('[TCP Game Server Error]:', error));
  server.listen(port, host, () => {
    console.log(`[TCP Game Server] Đang lắng nghe ${host}:${port}`);
  });
  return server;
}
