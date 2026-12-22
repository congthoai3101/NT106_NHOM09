import { SupabaseClient } from '@supabase/supabase-js';

export interface GameHistoryRoom {
  id: string;
  roomCode: string;
  roomName: string | null;
  ownerId: string;
  mode: string;
  maxPlayers: number;
  createdAt: string;
}

export interface GameHistoryPlayer {
  playerId: string;
  username: string;
  status: 'WAITING' | 'PLAYING' | 'LEFT' | 'CANCELLED' | 'FINISHED' | 'FORFEIT';
  placement?: number | null;
  pointsEarned?: number;
  endedAt?: string | null;
}

export async function createGameHistory(
  client: SupabaseClient,
  room: GameHistoryRoom,
  ownerUsername: string
): Promise<void> {
  const { error: sessionError } = await client.from('game_sessions').upsert({
    id: room.id,
    room_id: room.id,
    room_code: room.roomCode,
    room_name: room.roomName,
    owner_id: room.ownerId,
    mode: room.mode,
    max_players: room.maxPlayers,
    status: 'WAITING',
    created_at: room.createdAt
  }, { onConflict: 'id', ignoreDuplicates: true });

  if (sessionError) throw new Error(`Không thể tạo lịch sử phòng: ${sessionError.message}`);

  await upsertGameHistoryPlayer(client, room.id, {
    playerId: room.ownerId,
    username: ownerUsername,
    status: 'WAITING'
  });
}

export async function ensureGameHistorySession(
  client: SupabaseClient,
  room: GameHistoryRoom
): Promise<void> {
  const { error } = await client.from('game_sessions').upsert({
    id: room.id,
    room_id: room.id,
    room_code: room.roomCode,
    room_name: room.roomName,
    owner_id: room.ownerId,
    mode: room.mode,
    max_players: room.maxPlayers,
    status: 'WAITING',
    created_at: room.createdAt
  }, { onConflict: 'id', ignoreDuplicates: true });

  if (error) throw new Error(`Không thể khởi tạo lịch sử phòng: ${error.message}`);
}

/**
 * Thêm hoặc cập nhật kết quả/trạng thái của một người chơi trong game_session_players.
 */
export async function upsertGameHistoryPlayer(
  client: SupabaseClient,
  sessionId: string,
  player: GameHistoryPlayer
): Promise<void> {
  const { error } = await client.from('game_session_players').upsert({
    session_id: sessionId,
    player_id: player.playerId,
    username: player.username,
    status: player.status,
    placement: player.placement ?? null,
    ...(player.pointsEarned !== undefined ? { points_earned: player.pointsEarned } : {}),
    left_at: player.endedAt ?? null
  }, { onConflict: 'session_id,player_id' });

  if (error) throw new Error(`Không thể lưu người chơi vào lịch sử: ${error.message}`);
}

export async function updateGameHistoryPlayer(
  client: SupabaseClient,
  sessionId: string,
  playerId: string,
  updates: Pick<GameHistoryPlayer, 'status' | 'placement' | 'endedAt'>
): Promise<void> {
  const { error } = await client.from('game_session_players')
    .update({
      status: updates.status,
      ...(updates.placement !== undefined ? { placement: updates.placement } : {}),
      ...(updates.endedAt !== undefined ? { left_at: updates.endedAt } : {})
    })
    .eq('session_id', sessionId)
    .eq('player_id', playerId);

  if (error) throw new Error(`Không thể cập nhật lịch sử người chơi: ${error.message}`);
}

export async function updateGameHistorySession(
  client: SupabaseClient,
  sessionId: string,
  updates: Record<string, unknown>
): Promise<void> {
  const { data, error } = await client.from('game_sessions')
    .update(updates)
    .eq('id', sessionId)
    .select('id')
    .maybeSingle();

  if (error) throw new Error(`Không thể cập nhật lịch sử trận: ${error.message}`);
  if (!data) throw new Error('Không tìm thấy bản ghi lịch sử trận.');
}
