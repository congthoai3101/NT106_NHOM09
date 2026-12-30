// Lọc ra những thông tin mà bot được phép thấy 

import { toPublicCombo } from '../tienLenGame';
import type { BotGameSource, BotObservation, PassSignal } from "./types";

export function buildBotObservation(game: BotGameSource, botId: string): Readonly<BotObservation> {
  const opponent = game.players.find((player) => player.id !== botId); // Tìm người chơi
  if (!opponent) throw new Error(`Cannot build BotObservation: missing opponent for ${botId}`);

  const rawHand = game.hands.get(botId);
  if (!rawHand) throw new Error(`Cannot build BotObservation: missing hand for ${botId}`);

  const hand = [...rawHand].sort((a, b) => a - b);
  const opponentCardCount = game.hands.get(opponent.id)?.length ?? 0; // lay so luong bai tren tay doi thu

  const playedCards: number[] = [];
  const opponentPassSignals: PassSignal[] = [];

  for (const action of game.publicHistory) {
    if (action.type === 'PLAY') {
      playedCards.push(...action.combo.cards);
    } else if (action.playerId === opponent.id && action.reason === 'MANUAL') {
      opponentPassSignals.push({
        passedCombo: {
          ...action.passedCombo,
          cards: [...action.passedCombo.cards]
        },
        turnNumber: action.turnNumber
      });
    }
  }

  return {
    hand,
    opponentCardCount,
    currentTrick: game.lastPlay ? toPublicCombo(game.lastPlay.combination) : null,
    mustIncludeCard: game.firstPlay && hand.includes(0) ? 0 : null,
    playedCards,
    opponentPassSignals,
    turnNumber: game.publicHistory.length
  };
}




