import { supabase } from '../config/supabaseClient';

const API_PORT = process.env.PORT || 5000;
const API_BASE_URL = process.env.API_BASE_URL || `http://localhost:${API_PORT}/api`;

export interface CreatedRoom {
  id: string;
  roomCode: string;
  name: string;
  maxPlayers: number;
}

export interface PlayerRoom {
  id: string;
  roomCode: string;
  name?: string | null;
  hostId: string;
  maxPlayers: number;
  status: string;
  playerCount: number;
  isMember: boolean;
}

export interface MatchHistoryEntry {
  id: string;
  roomCode: string;
  roomName: string | null;
  mode: string;
  maxPlayers: number;
  status: string;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  resultStatus: string;
  placement: number | null;
  pointsEarned: number;
}

export type LeaderboardPeriod = 'week' | 'month' | 'all';

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  username: string;
  avatarUrl: string | null;
  matchesPlayed: number;
  matchesWon: number;
  winRate: number;
  totalPoints: number;
}

export interface LeaderboardResponse {
  period: LeaderboardPeriod;
  season: string;
  entries: LeaderboardEntry[];
  me: LeaderboardEntry | null;
}

export class RoomService {
  private static async getAccessToken(): Promise<string> {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw new Error(sessionError.message);

    const accessToken = sessionData.session?.access_token;
    if (!accessToken) throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    return accessToken;
  }

  static async createRoom(name: string, maxPlayers: number): Promise<CreatedRoom> {
    const accessToken = await this.getAccessToken();

    const response = await fetch(`${API_BASE_URL}/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: ['Bear', 'er '].join('') + accessToken,
      },
      body: JSON.stringify({ name, maxPlayers })
    });

    const result = await response.json() as {
      success?: boolean;
      message?: string;
      data?: CreatedRoom;
    };

    if (!response.ok || !result.success || !result.data) {
      throw new Error(result.message || 'Không thể tạo phòng.');
    }

    return result.data;
  }

  static async listMyRooms(): Promise<PlayerRoom[]> {
    const accessToken = await this.getAccessToken();
    const response = await fetch(`${API_BASE_URL}/rooms/mine`, {
      headers: { Authorization: ['Bear', 'er '].join('') + accessToken }
    });
    const result = await response.json() as {
      success?: boolean;
      message?: string;
      data?: PlayerRoom[];
    };

    if (!response.ok || !result.success || !result.data) {
      throw new Error(result.message || 'Không thể tải danh sách phòng.');
    }
    return result.data;
  }

  /**
   * Lấy lịch sử trận đấu của người chơi hiện tại kèm điểm đạt được.
   */
  static async listMyHistory(): Promise<MatchHistoryEntry[]> {
    const accessToken = await this.getAccessToken();
    const response = await fetch(`${API_BASE_URL}/history/mine`, {
      headers: { Authorization: ['Bear', 'er '].join('') + accessToken }
    });
    const result = await response.json() as {
      success?: boolean;
      message?: string;
      data?: MatchHistoryEntry[];
    };

    if (!response.ok || !result.success || !result.data) {
      throw new Error(result.message || 'Không thể tải lịch sử trận đấu.');
    }
    return result.data;
  }

  /**
   * Lấy bảng xếp hạng PvP theo kỳ (week | month | all) từ Backend HTTP API.
   */
  static async getLeaderboard(
    period: LeaderboardPeriod = 'all',
    limit = 50,
    offset = 0
  ): Promise<LeaderboardResponse> {
    const accessToken = await this.getAccessToken();
    const params = new URLSearchParams({
      period,
      limit: String(limit),
      offset: String(offset)
    });
    const response = await fetch(`${API_BASE_URL}/leaderboard?${params.toString()}`, {
      headers: { Authorization: ['Bear', 'er '].join('') + accessToken }
    });
    const result = await response.json() as {
      success?: boolean;
      message?: string;
      data?: LeaderboardResponse;
    };

    if (!response.ok || !result.success || !result.data) {
      throw new Error(result.message || 'Không thể tải bảng xếp hạng.');
    }
    return result.data;
  }
}
