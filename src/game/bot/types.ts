// Hợp đồng dữ liệu dùng chung cho module Bot (không chứa logic): tách phụ thuộc một chiều và chặn Bot truy cập bài ẩn.

import type { PublicCombo, TienLenGame } from '../tienLenGame';

export type BotDifficulty = 'easy' | 'hard';

// Ghi lại một lần người chơi bỏ lượt gồm các thông tin: bộ bài nào và ở lượt thứ mấy
export interface PassSignal {
  readonly passedCombo: PublicCombo;
  readonly turnNumber: number;
}

// Những thông tin bot được phép thấy 
export interface BotObservation {
  readonly hand: readonly number[];
  readonly opponentCardCount: number;
  readonly currentTrick: PublicCombo | null;
  readonly mustIncludeCard: number | null;
  readonly playedCards: readonly number[];
  readonly opponentPassSignals: readonly PassSignal[];
  readonly turnNumber: number;
}
export type EasyBotInput = Pick<BotObservation, 'hand' | 'currentTrick' | 'mustIncludeCard'>;

// Một cách đánh hợp lệ
export interface LegalPlay {
  readonly cards: readonly number[];
  readonly combo: PublicCombo;
}

// Tổng hợp các cách đánh hợp lệ
export interface LegalMovesResult {
  readonly playMoves: readonly LegalPlay[];
  readonly canPass: boolean;
}

export type BotAction =
  | { readonly type: 'PLAY'; readonly cards: readonly number[] }
  | { readonly type: 'PASS' };

export type RngFn = () => number;

// Chiến lược của bot
export interface BotStrategy {
  readonly difficulty: BotDifficulty;
  chooseMove(obs: Readonly<BotObservation>, rng?: RngFn): BotAction;
}

export type BotGameSource = Pick<
  TienLenGame,
  'players' | 'hands' | 'lastPlay' | 'firstPlay' | 'publicHistory'
>;
