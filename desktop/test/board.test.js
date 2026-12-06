'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Chess } = require('chess.js');
const openings = require('../src/core/openings');

// The renderer files are plain scripts, so run them against a stand-in window.
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'board.js'), 'utf8'), context);
const { findTransition } = context.window;

const play = (fen, san) => {
  const chess = new Chess(fen);
  chess.move(san);
  return chess.fen();
};
const moved = (t) => t.slides.map((s) => `${s.from}${s.to}`).sort().join(' ');

test('a move is recognised forwards and backwards', () => {
  const start = new Chess().fen();
  const after = play(start, 'e4');
  assert.strictEqual(moved(findTransition(start, after)), 'e2e4');
  assert.strictEqual(moved(findTransition(after, start)), 'e4e2');
});

test('captures, castling, en passant and promotion are recognised', () => {
  const cases = [
    ['4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'exd5', 'e4d5'],
    ['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'exd6', 'e5d6'],
    ['4k3/8/8/8/8/8/8/4K2R w K - 0 1', 'O-O', 'e1g1 h1f1'],
    ['4k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a8=Q', 'a7a8'],
    ['1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'axb8=N', 'a7b8'],
  ];
  for (const [fen, san, squares] of cases) {
    const t = findTransition(fen, play(fen, san));
    assert.strictEqual(moved(t), squares, san);
    assert.strictEqual(t.taken.length, san.includes('x') ? 1 : 0, `${san} captured pieces`);
    assert.strictEqual(moved(findTransition(play(fen, san), fen)), squares.split(' ').map((m) => m.slice(2) + m.slice(0, 2)).sort().join(' '), `undo ${san}`);
  }
});

test('unrelated positions are not animated', () => {
  assert.strictEqual(findTransition('8/8/8/8/8/8/8/8 w - - 0 1', new Chess().fen()), null);
});

test('the opening book knows the lesser-known openings', () => {
  const after = (moves) => {
    const chess = new Chess();
    for (const san of moves.split(' ')) chess.move(san);
    return openings.lookup(chess.fen());
  };
  assert.strictEqual(after('Nh3').name, 'Amar Opening');
  assert.match(after('e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6').name, /Najdorf/);
  assert.strictEqual(after('a4 h5 a5 h4 a6').isBook, false);
});
