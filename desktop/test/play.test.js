'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Chess } = require('chess.js');
const { chooseReply, replayMoves, gameOver, LEVELS } = require('../src/core/play');
const { UciEngine } = require('../src/core/uci');
const T = require('../src/core/tactics');

test('says why a game has ended, including by repetition', () => {
  const start = new Chess().fen();
  assert.strictEqual(gameOver(new Chess()), null);
  assert.match(gameOver(replayMoves(start, ['f2f3', 'e7e5', 'g2g4', 'd8h4'])), /Black wins/);
  const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  assert.match(gameOver(replayMoves(start, [...shuffle, ...shuffle])), /repetition/);
});

test('every level replies with a legal move, and the strongest finds mate', async () => {
  const engine = await new UciEngine().start();
  try {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 4';
    for (const level of Object.keys(LEVELS)) {
      for (const roll of [0.01, 0.5, 0.99]) {
        const uci = await chooseReply(engine, fen, level, () => roll);
        assert.ok(T.playUci(new Chess(fen), uci), `${level} played ${uci}`);
      }
    }
    assert.strictEqual(await chooseReply(engine, fen, 'maximum'), 'f3f7');
  } finally {
    engine.quit();
  }
});
