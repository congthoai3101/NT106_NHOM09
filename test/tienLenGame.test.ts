import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyCards, createGame } from '../src/game/tienLenGame';

test('two-player deal includes the three of spades when it is outside the dealt cards', () => {
  const deck = Array.from({ length: 52 }, (_, index) => (index + 1) % 52);
  const players = [
    { id: 'player-1', username: 'Player 1' },
    { id: 'player-2', username: 'Player 2' }
  ];

  const game = createGame(players, deck);
  const dealtCards = [...game.hands.values()].flat();

  assert.equal(dealtCards.length, 26);
  assert.equal(new Set(dealtCards).size, 26);
  assert.ok(dealtCards.includes(0));
  assert.equal(game.hands.get(game.players[game.turnIndex].id)?.includes(0), true);
  assert.deepEqual(deck, Array.from({ length: 52 }, (_, index) => (index + 1) % 52));
});

test('từ chối ba đôi thông và bốn đôi thông chứa lá 2 (rank 12)', () => {
  // K=10, A=11, 2=12 -> mã lá = rank * 4 + suit
  assert.equal(classifyCards([40, 41, 44, 45, 48, 49]), null);         // K-K-A-A-2-2
  assert.equal(classifyCards([36, 37, 40, 41, 44, 45, 48, 49]), null); // Q-Q-K-K-A-A-2-2
  assert.equal(classifyCards([0, 1, 4, 5, 8, 9])?.type, 'THREE_PAIRS_CHAIN');
  assert.equal(classifyCards([0, 1, 4, 5, 8, 9, 12, 13])?.type, 'FOUR_PAIRS_CHAIN');
});
