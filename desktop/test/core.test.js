'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Chess } = require('chess.js');

const { importText, parseUrl } = require('../src/core/importers');
const openings = require('../src/core/openings');
const S = require('../src/core/scoring');
const { classifyMove } = require('../src/core/classify');
const T = require('../src/core/tactics');
const { moveIdeas, materialSwing } = require('../src/core/explain');
const { parseInfo, EnginePool, UciEngine, defaultPoolSize, bundledEnginePath } = require('../src/core/uci');
const { reviewGame, evaluateMove } = require('../src/core/review');

const opera = fs.readFileSync(path.join(__dirname, 'opera.pgn'), 'utf8');
const move = (fen, san) => new Chess(fen).move(san);

test('imports PGN, including several games, comments and variations', () => {
  const one = importText(opera);
  assert.strictEqual(one.format, 'PGN');
  assert.strictEqual(one.games[0].moves.length, 33);
  assert.strictEqual(one.games[0].headers.White, 'Paul Morphy');
  const two = importText(`${opera}\n\n[Event "B"]\n\n1. d4 {a comment\n[%clk 0:01:00] } d5 (1... Nf6 2. c4) 2. c4 *`);
  assert.strictEqual(two.games.length, 2);
  assert.deepStrictEqual(two.games[1].moves, ['d2d4', 'd7d5', 'c2c4']);
});

test('imports bare move lists and UCI commands', () => {
  assert.strictEqual(importText('1. e4 e5 2. Nf3 Nc6').games[0].moves.length, 4);
  assert.deepStrictEqual(importText('e2e4 e7e5 g1f3').games[0].moves, ['e2e4', 'e7e5', 'g1f3']);
  assert.strictEqual(importText('position startpos moves e2e4 c7c5').format, 'UCI moves');
});

test('imports FEN, partial FEN, EPD and diagrams', () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  assert.strictEqual(importText(fen).games[0].startFen, fen);
  assert.match(importText('4k3/8/8/8/8/8/8/R3K3').games[0].startFen, / w Q - /);
  const epd = importText('1k1r4/pp1b1R2/3q2pp/4p3/2B5/4Q3/PPP2B2/2K5 b - - bm Qd1+; id "BK.01";');
  assert.strictEqual(epd.format, 'EPD');
  assert.strictEqual(epd.games[0].headers.bm, 'Qd1+');
  const diagram = importText(['r n b q k b n r', 'p p p p p p p p', '. . . . . . . .', '. . . . . . . .', '. . . . P . . .', '. . . . . . . .', 'P P P P . P P P', 'R N B Q K B N R', 'black to move'].join('\n'));
  assert.strictEqual(diagram.format, 'Diagram');
  assert.match(diagram.games[0].startFen, /^rnbqkbnr\/pppppppp\/8\/8\/4P3\/8\/PPPP1PPP\/RNBQKBNR b KQkq/);
});

test('rejects bad input with a message', () => {
  assert.throws(() => importText(''), /Nothing to import/);
  assert.throws(() => importText('hello world'), /Could not read/);
  assert.throws(() => importText('8/8/8/8/8/8/8/8 w - - 0 1'), /Invalid position/);
  assert.throws(() => importText('e2e4 e2e4'), /Illegal move/);
});

test('recognises lichess game links only', () => {
  assert.deepStrictEqual(parseUrl('https://lichess.org/abcd1234/black'), { site: 'lichess', id: 'abcd1234' });
  assert.strictEqual(parseUrl('https://example.com/abcd1234'), null);
});

test('imports PGN however its comments and variations are arranged', () => {
  const cases = [
    '1. e4 { [%eval 0.2] } { King pawn. } e5 *',
    '1. e4 {a} $1 e5 *',
    '1. {a} e4 e5 *',
    '1. e4 (1. d4 {x (y} d5 (1... Nf6)) {z} 1... e5 *',
    '[Event "x"]\n\n1. e4 ; rest of line (\n1... e5 { two\nlines } { more } 1-0',
  ];
  for (const text of cases) assert.deepStrictEqual(importText(text).games[0].moves, ['e2e4', 'e7e5'], text);
  assert.throws(() => importText('1. e4 { cut off'), /never closed/);
});

test('every opening book line is legal', () => {
  for (const row of openings.LINES.trim().split('\n')) {
    const chess = new Chess();
    for (const san of row.split('|')[1].split(' ')) assert.doesNotThrow(() => chess.move(san), `${row} at ${san}`);
  }
});

test('scoring behaves sensibly', () => {
  assert.strictEqual(S.expectedPoints({ type: 'cp', value: 0 }, 'w'), 0.5);
  assert.strictEqual(S.expectedPoints({ type: 'mate', value: -3 }, 'b'), 1);
  assert.ok(S.expectedPoints({ type: 'cp', value: 300 }, 'w', 800) < S.expectedPoints({ type: 'cp', value: 300 }, 'w', 2400));
  assert.strictEqual(S.moveAccuracy(60, 70), 100);
  assert.ok(S.moveAccuracy(90, 20) < 10);
  assert.strictEqual(S.formatScore({ type: 'mate', value: -2 }), '-M2');
});

test('parses engine output', () => {
  const info = parseInfo('info depth 12 multipv 2 score cp -31 nodes 5 pv e2e4 e7e5');
  assert.deepStrictEqual([info.multipv, info.value, info.pv.length], [2, -31, 2]);
  assert.strictEqual(parseInfo('info depth 3 score cp 5 lowerbound pv e2e4'), null);
});

test('uses the full network with a pool sized to the machine', () => {
  assert.match(bundledEnginePath(), /stockfish-19-single\.js$/);
  const size = (threads, freeGb, positions) => defaultPoolSize({ threads, freeBytes: freeGb * 2 ** 30, positions });
  assert.strictEqual(size(32, 20), 16); // limited by the processor
  assert.strictEqual(size(32, 5), 6); // limited by free memory
  assert.strictEqual(size(32, 20, 34), 6); // limited by the length of the game
  assert.strictEqual(size(8, 8), 4);
  assert.strictEqual(size(64, 64), 32);
  assert.strictEqual(size(1, 1), 1); // never fewer than one
});

test('a pool carries on when some of its engines cannot start', async () => {
  const pool = new EnginePool({ size: 3 });
  const original = UciEngine.prototype.start;
  let calls = 0;
  UciEngine.prototype.start = async function start() {
    if (++calls === 2) throw new Error('out of memory');
    return this;
  };
  try {
    await pool.start();
  } finally {
    UciEngine.prototype.start = original;
  }
  assert.strictEqual(pool.size, 2);
});

test('the rating estimate stays near the rating of the player', () => {
  assert.strictEqual(S.estimateRating(73.8, 30, undefined), null);
  assert.ok(S.estimateRating(73.8, 30, 200) <= 450);
  assert.ok(S.estimateRating(82.8, 30, 633) <= 950);
  assert.ok(S.estimateRating(45, 30, 1500) < 1100);
});

test('handing over a rook in a lost position is a blunder, not a good move', async () => {
  const engine = await new UciEngine().start();
  try {
    const result = await evaluateMove(engine, { fen: '2k3rr/pp1n3p/2p2p1b/3pp3/1PP5/4nK2/P7/3R4 w - - 0 31', uci: 'd1g1', rating: 200, depth: 12 });
    assert.strictEqual(result.classification, 'blunder');
    assert.match(result.explanation.reasons.join(' '), /gives away the rook on g1/);
  } finally {
    engine.quit();
  }
});

test('a mild label in a lost game still says the piece can be taken', async () => {
  const engine = await new UciEngine().start();
  try {
    const result = await evaluateMove(engine, { fen: 'rn2kb1r/pp3ppp/2pp4/2n5/2b5/5P1N/PPP1K1PP/RN1R4 w kq - 0 1', uci: 'd1d3', rating: 200, depth: 14 });
    const said = result.explanation.reasons.join(' ');
    assert.match(said, /can take the rook on d3/);
    assert.match(said, /already lost/);
  } finally {
    engine.quit();
  }
});

test('walking into a quick mate is a blunder even when already lost', () => {
  const fen = '6k1/5ppp/8/8/8/8/r4PPP/1R4K1 w - - 0 1';
  const played = move(fen, 'Rf1');
  const before = { lines: [{ score: { type: 'cp', value: -900 }, pv: ['h2h3'] }] };
  const after = { lines: [{ score: { type: 'mate', value: -2 }, pv: [] }] };
  assert.strictEqual(classifyMove({ move: played, before, after, rating: 200 }).classification, 'blunder');
});

test('detects forks, pins and hanging pieces', () => {
  const fork = move('r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', 'Nc7+');
  assert.ok(moveIdeas(fork).some((i) => i.key === 'fork'));
  const pin = move('4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1', 'Bb5');
  assert.ok(moveIdeas(pin).some((i) => i.key === 'pin'));
  assert.strictEqual(T.hangingPieces('4k3/8/8/3r4/8/8/8/3QK3 b - - 0 1', 'b')[0].square, 'd5');
});

test('finds sacrifices but not even trades', () => {
  const greek = 'rnbq1rk1/pppn1ppp/4p3/3pP3/3P4/3B1N2/PPP2PPP/RNBQK2R w KQ - 0 1';
  assert.strictEqual(T.findSacrifice(greek, move(greek, 'Bxh7+')).square, 'h7');
  const trade = 'rnbqkb1r/ppp1pppp/5n2/3p4/3P1B2/5N2/PPP1PPPP/RN1QKB1R b KQkq - 0 1';
  assert.strictEqual(T.findSacrifice(trade, move(trade, 'e6')), null);
});

test('material swing ignores unfinished exchanges', () => {
  const fen = '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1';
  assert.strictEqual(materialSwing(fen, ['e4d5'], 'w'), 0);
  assert.strictEqual(materialSwing(fen, ['e4d5', 'e8d7', 'e1d2'], 'w'), 1);
});

test('reviews a real game with Stockfish', { timeout: 120000 }, async () => {
  const pool = await new EnginePool({ size: 3 }).start();
  try {
    const report = await reviewGame(importText(opera).games[0], pool, { depth: 12 });
    assert.strictEqual(report.moves.length, 33);
    assert.strictEqual(report.moves.at(-1).classification, 'best');
    assert.strictEqual(report.moves.at(-1).scoreText, '1-0');
    assert.strictEqual(report.moves[18].classification, 'brilliant', 'Nxb5 is a real sacrifice in a position that is not yet decided');
    assert.notStrictEqual(report.moves[30].classification, 'brilliant', 'Qb8+ comes when White is already completely winning');
    assert.ok(report.summary.w.accuracy > report.summary.b.accuracy);
    assert.ok(report.moves.every((m) => m.explanation.text.length));
  } finally {
    pool.quit();
  }
});

test('flags a blunder that allows mate', { timeout: 60000 }, async () => {
  const engine = await new UciEngine().start();
  try {
    const result = await evaluateMove(engine, { fen: 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2', uci: 'g2g4', depth: 12 });
    assert.strictEqual(result.classification, 'blunder');
    assert.match(result.explanation.text.join(' '), /forced checkmate in 1, starting with Qh4#/);
  } finally {
    engine.quit();
  }
});
