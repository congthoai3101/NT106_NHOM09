import assert from 'node:assert/strict';
import test from 'node:test';
import { createGame } from '../src/game/tienLenGame';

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
