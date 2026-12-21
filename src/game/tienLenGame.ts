import { randomInt, randomUUID } from 'node:crypto';

export type CombinationType =
  | 'SINGLE'
  | 'PAIR'
  | 'TRIPLE'
  | 'STRAIGHT'
  | 'FOUR_OF_A_KIND'
  | 'THREE_PAIRS_CHAIN'
  | 'FOUR_PAIRS_CHAIN';

export interface GamePlayer {
  id: string;
  username: string;
}

export interface Combination {
  type: CombinationType;
  cards: number[];
  strength: number;
}

// Trạng thái ván đấu
export interface TienLenGame {
  matchId: string;
  players: GamePlayer[];
  hands: Map<string, number[]>; // bài trên tay của player
  turnIndex: number;
  leaderIndex: number;
  lastPlay: { playerId: string; combination: Combination } | null;
  passedPlayerIds: Set<string>;
  finishedStandings: string[]; // nguoi choi danh het bai hop le.
  forfeitedStandings: string[]; // nguoi choi bo cuoc
  firstPlay: boolean;
}

// Trạng thái cuối ván của từng người chơi dùng chung với TCP Server & DB RPC
export type MatchPlayerStatus = 'FINISHED' | 'FORFEIT';

// Kết quả tổng kết 1 người chơi khi ván kết thúc (sẽ gửi trong GAME_OVER_BC)
export interface MatchPlayerResult {
  playerId: string;
  username: string;
  placement: number;          // Thứ hạng 1..4 (hoặc 1..2)
  title: string;              // 'Nhất' | 'Nhì' | 'Ba' | 'Bét'
  status: MatchPlayerStatus;
  pointsEarned: number;       // Luôn >= 0; nếu status === 'FORFEIT' thì bắt buộc = 0
  remainingCards: number[];   // Các lá bài còn trên tay lúc hết ván (để lật bài công khai)
}

// Bảng điểm nền (chỉ cộng, không trừ) và nhãn thứ hạng theo đặc tả mục 2.1
const PLACEMENT_TITLES = ['Nhất', 'Nhì', 'Ba', 'Bét'] as const;

const BASE_POINTS_BY_PLAYER_COUNT: Record<number, readonly number[]> = {
  2: [10, 0],
  4: [15, 10, 5, 0]
};

export class GameRuleError extends Error {
  constructor(public readonly errorCode: number, message: string) {
    super(message);
    this.name = 'GameRuleError';
  }
}

// Mã hóa 52 lá bài
function cardRank(card: number): number {
  return Math.floor(card / 4);
}

function cardSuit(card: number): number {
  return card % 4;
}

export function classifyCards(cards: number[]): Combination | null {
  if (!cards.length || cards.length > 13 ||
      cards.some((card) => !Number.isInteger(card) || card < 0 || card > 51) ||
      new Set(cards).size !== cards.length) return null;

  const sorted = [...cards].sort((a, b) => a - b);
  const ranks = sorted.map(cardRank);
  const counts = new Map<number, number>();
  ranks.forEach((rank) => counts.set(rank, (counts.get(rank) || 0) + 1));
  const uniqueRanks = [...counts.keys()].sort((a, b) => a - b);
  const strength = (rank: number): number =>
    rank * 4 + Math.max(...sorted.filter((card) => cardRank(card) === rank).map(cardSuit));

  if (sorted.length === 1) return { type: 'SINGLE', cards: sorted, strength: sorted[0] };
  if (counts.size === 1) {
    const rank = uniqueRanks[0];
    if (sorted.length === 2) return { type: 'PAIR', cards: sorted, strength: strength(rank) };
    if (sorted.length === 3) return { type: 'TRIPLE', cards: sorted, strength: strength(rank) };
    if (sorted.length === 4) return { type: 'FOUR_OF_A_KIND', cards: sorted, strength: strength(rank) };
    return null;
  }

  if (sorted.length >= 3 && uniqueRanks.length === sorted.length &&
      uniqueRanks[uniqueRanks.length - 1] < 12 &&
      uniqueRanks.every((rank, index) => index === 0 || rank === uniqueRanks[index - 1] + 1)) {
    const highRank = uniqueRanks[uniqueRanks.length - 1];
    return { type: 'STRAIGHT', cards: sorted, strength: strength(highRank) };
  }

  if ((sorted.length === 6 || sorted.length === 8) &&
      [...counts.values()].every((count) => count === 2) &&
      uniqueRanks.every((rank, index) => index === 0 || rank === uniqueRanks[index - 1] + 1)) {
    const highRank = uniqueRanks[uniqueRanks.length - 1];
    return {
      type: sorted.length === 6 ? 'THREE_PAIRS_CHAIN' : 'FOUR_PAIRS_CHAIN',
      cards: sorted,
      strength: strength(highRank)
    };
  }
  return null;
}

export function combinationBeats(candidate: Combination, previous: Combination): boolean {
  if (candidate.type === previous.type && candidate.cards.length === previous.cards.length) {
    return candidate.strength > previous.strength;
  }
  if (previous.type === 'SINGLE' && cardRank(previous.cards[0]) === 12) {
    return candidate.type === 'FOUR_OF_A_KIND' || candidate.type === 'THREE_PAIRS_CHAIN' ||
      candidate.type === 'FOUR_PAIRS_CHAIN';
  }
  if (previous.type === 'PAIR' && cardRank(previous.cards[0]) === 12) {
    return candidate.type === 'FOUR_PAIRS_CHAIN';
  }
  return false;
}

function shuffledDeck(): number[] {
  const cards = Array.from({ length: 52 }, (_, card) => card);
  for (let index = cards.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}

export function createGame(players: GamePlayer[], deck = shuffledDeck()): TienLenGame {
  if (players.length < 2 || players.length > 4) throw new Error('A game requires two to four players.');
  const cards = [...deck];
  const dealtCardCount = players.length * 13;
  const threeOfSpadesIndex = cards.indexOf(0);
  if (threeOfSpadesIndex < 0) throw new Error('The deck must contain the three of spades.');
  if (threeOfSpadesIndex >= dealtCardCount) {
    const swapIndex = randomInt(dealtCardCount);
    [cards[swapIndex], cards[threeOfSpadesIndex]] = [cards[threeOfSpadesIndex], cards[swapIndex]];
  }

  const hands = new Map<string, number[]>();
  players.forEach((player, index) => {
    hands.set(player.id, [...cards.slice(index * 13, index * 13 + 13)].sort((a, b) => a - b));
  });
  const firstPlayer = players.findIndex((player) => hands.get(player.id)?.includes(0));
  if (firstPlayer < 0) throw new Error('The deck must contain the three of spades.');

  return {
    matchId: randomUUID(),
    players: [...players],
    hands,
    turnIndex: firstPlayer,
    leaderIndex: firstPlayer,
    lastPlay: null,
    passedPlayerIds: new Set(),
    finishedStandings: [],
    forfeitedStandings: [],
    firstPlay: true
  };
}

/*
- Lấy danh sách player còn chơi.
- phục vu cho hàm finishIfComplete, getFinalStandings, closeRoom
*/
export function getActivePlayers(game: TienLenGame): GamePlayer[] {
  return game.players.filter(
    (player) => !game.finishedStandings.includes(player.id) && !game.forfeitedStandings.includes(player.id)
  );
}

/**
 * Kiểm tra người chơi đã rời khỏi ván (đánh hết bài hoặc bị xử bỏ cuộc) hay chưa.
 */
function isPlayerEliminated(game: TienLenGame, playerId: string): boolean {
  return game.finishedStandings.includes(playerId) || game.forfeitedStandings.includes(playerId);
}

/**
 * Ghép bảng thứ hạng cuối cùng (từ hạng 1 -> N) mà không làm biến đổi mảng gốc.
 * Thứ tự: người đánh hết bài (trước -> sau) -> người còn trụ lại -> người bỏ cuộc (sau -> trước).
 */
export function getFinalStandings(game: TienLenGame): string[] {
  const activeIds = getActivePlayers(game).map((player) => player.id);
  const reversedForfeits = [...game.forfeitedStandings].reverse();
  return [...game.finishedStandings, ...activeIds, ...reversedForfeits];
}

/**
 * Tìm chỉ số ghế kế tiếp theo vòng tròn của người chơi vẫn còn đang thi đấu.
 */
function nextActiveIndex(game: TienLenGame, fromIndex: number): number {
  for (let offset = 1; offset <= game.players.length; offset++) {
    const index = (fromIndex + offset) % game.players.length;
    if (!isPlayerEliminated(game, game.players[index].id)) return index;
  }
  return fromIndex;
}

/**
 * Kiểm tra ván đã kết thúc chưa (còn <= 1 người chơi đang thi đấu).
 * Không tự đẩy người còn lại vào finishedStandings để phân biệt với trường hợp cả phòng rời/rớt mạng (CANCELLED).
 */
function finishIfComplete(game: TienLenGame): boolean {
  return getActivePlayers(game).length <= 1;
}

export function playCards(game: TienLenGame, playerId: string, cards: number[]): {
  combination: Combination;
  finished: boolean;
  nextTurnPlayerId: string | null;
} {
  const player = game.players[game.turnIndex];
  if (!player || player.id !== playerId) throw new GameRuleError(3001, 'Chưa đến lượt của bạn.');

  const hand = game.hands.get(playerId);
  if (!hand || cards.some((card) => !hand.includes(card))) {
    throw new GameRuleError(3002, 'Bạn không sở hữu một hoặc nhiều lá bài đã chọn.');
  }

  const combination = classifyCards(cards);
  if (!combination) throw new GameRuleError(3003, 'Tổ hợp bài không hợp lệ.');
  if (game.firstPlay && !cards.includes(0)) {
    throw new GameRuleError(3005, 'Lượt đầu tiên phải đánh lá 3 Bích.');
  }
  if (game.lastPlay && !combinationBeats(combination, game.lastPlay.combination)) {
    throw new GameRuleError(3004, 'Tổ hợp bài không đè được bài trước.');
  }

  game.hands.set(playerId, hand.filter((card) => !cards.includes(card)));
  game.lastPlay = { playerId, combination };
  game.passedPlayerIds.clear();
  game.firstPlay = false;

  // Ghi nhận người chơi đánh hết bài hợp lệ theo đúng thứ tự về đích
  if (game.hands.get(playerId)?.length === 0 && !game.finishedStandings.includes(playerId)) {
    game.finishedStandings.push(playerId);
  }

  const finished = finishIfComplete(game);
  if (finished) return { combination, finished, nextTurnPlayerId: null };
  game.turnIndex = nextActiveIndex(game, game.turnIndex);
  return { combination, finished, nextTurnPlayerId: game.players[game.turnIndex].id };
}

export function passTurn(game: TienLenGame, playerId: string): {
  roundReset: boolean;
  nextTurnPlayerId: string;
} {
  const player = game.players[game.turnIndex];
  if (!player || player.id !== playerId) throw new GameRuleError(3001, 'Chưa đến lượt của bạn.');
  if (!game.lastPlay || game.lastPlay.playerId === playerId) {
    throw new GameRuleError(3006, 'Người mở vòng mới không được bỏ lượt.');
  }

  game.passedPlayerIds.add(playerId);
  const nextIndex = nextActiveIndex(game, game.turnIndex);
  const activeOpponents = game.players.filter((entry) =>
    entry.id !== game.lastPlay?.playerId && !isPlayerEliminated(game, entry.id)
  );
  const everyonePassed = activeOpponents.every((entry) => game.passedPlayerIds.has(entry.id));

  if (everyonePassed) {
    const lastPlayIndex = game.players.findIndex((entry) => entry.id === game.lastPlay?.playerId);
    // Nếu người đánh cuối đã về bài hoặc bỏ cuộc, nhường quyền mở vòng cho người đang chơi kế tiếp
    game.turnIndex = lastPlayIndex >= 0 && !isPlayerEliminated(game, game.players[lastPlayIndex].id)
      ? lastPlayIndex
      : nextIndex;
    game.leaderIndex = game.turnIndex;
    game.lastPlay = null;
    game.passedPlayerIds.clear();
    return { roundReset: true, nextTurnPlayerId: game.players[game.turnIndex].id };
  }

  game.turnIndex = nextIndex;
  return { roundReset: false, nextTurnPlayerId: game.players[nextIndex].id };
}

/**
 * Xử lý hết thời gian lượt (15s): tự bỏ lượt nếu đang trong vòng đánh,
 * hoặc chuyển lượt mở vòng sang người kế tiếp nếu bàn đang trống.
 */
export function handleTurnTimeout(game: TienLenGame, playerId: string): {
  action: 'PASS' | 'SKIP_OPEN';
  roundReset: boolean;
  nextTurnPlayerId: string;
} {
  const currentPlayer = game.players[game.turnIndex];
  if (!currentPlayer || currentPlayer.id !== playerId) {
    throw new GameRuleError(3001, 'Chưa đến lượt của bạn.');
  }

  if (game.lastPlay && game.lastPlay.playerId !== playerId) {
    const passResult = passTurn(game, playerId);
    return { action: 'PASS', ...passResult };
  }

  // Người mở vòng mới hết giờ: tắt ràng buộc 3 Bích (nếu là lượt đầu) để người kế tiếp đánh được
  if (game.firstPlay) {
    game.firstPlay = false;
  }
  game.lastPlay = null;
  game.passedPlayerIds.clear();
  const nextIndex = nextActiveIndex(game, game.turnIndex);
  game.turnIndex = nextIndex;
  game.leaderIndex = nextIndex;
  return {
    action: 'SKIP_OPEN',
    roundReset: false,
    nextTurnPlayerId: game.players[nextIndex].id
  };
}

/**
 * Xử lý người chơi bỏ cuộc hoặc mất kết nối quá thời gian ân hạn 30s.
 * Đẩy vào `forfeitedStandings` để không bao giờ bị xếp nhầm lên trên người đánh hết bài.
 * Trả về `true` nếu ván đấu kết thúc sau khi xử lý.
 */
export function forfeitDisconnectedPlayer(game: TienLenGame, playerId: string): boolean {
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0 || isPlayerEliminated(game, playerId)) return finishIfComplete(game);

  // Nếu người rời ván giữ 3 Bích ở lượt đầu thì mở ràng buộc để người kế tiếp đánh tự do
  if (game.firstPlay && game.hands.get(playerId)?.includes(0)) {
    game.firstPlay = false;
  }

  game.forfeitedStandings.push(playerId);

  if (finishIfComplete(game)) return true;

  if (game.players[game.turnIndex].id === playerId) {
    game.turnIndex = nextActiveIndex(game, playerIndex);
    game.leaderIndex = game.turnIndex;
  }

  return false;
}

/**
 * Tính bảng kết quả cuối ván (thứ hạng, nhãn, trạng thái, điểm cộng và bài còn lại).
 * Quy tắc cứng: người chơi FORFEIT luôn nhận 0 điểm bất kể placement cuối cùng.
 */
export function calculateMatchResults(game: TienLenGame): MatchPlayerResult[] {
  const finalOrder = getFinalStandings(game);
  const basePoints = BASE_POINTS_BY_PLAYER_COUNT[game.players.length] ?? BASE_POINTS_BY_PLAYER_COUNT[4];

  return finalOrder.map((playerId, index) => {
    const player = game.players.find((entry) => entry.id === playerId);
    const isForfeit = game.forfeitedStandings.includes(playerId);
    const status: MatchPlayerStatus = isForfeit ? 'FORFEIT' : 'FINISHED';

    return {
      playerId,
      username: player?.username ?? playerId,
      placement: index + 1,
      title: PLACEMENT_TITLES[index] ?? 'Bét',
      status,
      pointsEarned: isForfeit ? 0 : (basePoints[index] ?? 0),
      remainingCards: [...(game.hands.get(playerId) ?? [])]
    };
  });
}

export function buildPlayerCounts(game: TienLenGame): Record<string, number> {
  return Object.fromEntries(game.players.map((player) => [player.id, game.hands.get(player.id)?.length || 0]));
}
