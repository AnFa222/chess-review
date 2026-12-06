'use strict';
// The "Game Review" pipeline: analyse every position, then judge every move.

const { Chess } = require('chess.js');
const S = require('./scoring');
const T = require('./tactics');
const { classifyMove, LABELS } = require('./classify');
const { explainMove } = require('./explain');
const openings = require('./openings');

const PHASES = ['opening', 'middlegame', 'endgame'];

/** Analysis for a finished position, which needs no engine; otherwise null. */
function terminalAnalysis(chess) {
  if (chess.isCheckmate()) {
    return { depth: 0, lines: [{ depth: 0, pv: [], score: { type: 'mate', value: 0, winner: T.other(chess.turn()) } }] };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial() || chess.isDraw()) {
    return { depth: 0, lines: [{ depth: 0, pv: [], score: { type: 'cp', value: 0 } }] };
  }
  return null;
}

/** Replay a game, returning verbose moves and the finished-position analyses. */
function replay(game) {
  const chess = new Chess(game.startFen);
  const moves = [];
  const fens = [chess.fen()];
  const terminals = [terminalAnalysis(chess)];
  for (const uci of game.moves) {
    const move = T.playUci(chess, uci);
    if (!move) throw new Error(`Illegal move ${uci} at ply ${moves.length + 1}`);
    moves.push(move);
    fens.push(chess.fen());
    // `chess` keeps the history, so repetition and the 50-move rule are seen.
    terminals.push(terminalAnalysis(chess));
  }
  return { moves, fens, terminals };
}

function judge({ move, before, after, rating, isBook, previous, opening }) {
  const verdict = classifyMove({ move, before, after, rating, isBook, previous });
  const explanation = explainMove({ move, before, after, verdict, previousMove: previous && previous.move, opening });
  const best = before.lines[0].pv[0];
  return {
    san: move.san,
    uci: T.toUci(move),
    from: move.from,
    to: move.to,
    color: move.color,
    fenBefore: move.before,
    fenAfter: move.after,
    moveNumber: Number(move.before.split(' ')[5]),
    classification: verdict.classification,
    label: LABELS[verdict.classification],
    pointsLost: verdict.pointsLost,
    pointsBefore: verdict.pointsBefore,
    score: after.lines[0].score,
    scoreText: S.formatScore(after.lines[0].score),
    bestUci: best,
    bestSan: explanation.best ? explanation.best.san : verdict.isTop ? move.san : null,
    explanation,
  };
}

/**
 * A shallow search can miss a tactic that is obvious one move later, which makes
 * a good move look like an error. Wherever the evaluation swings sharply, search
 * both sides of the move again, deeper. Each position is an independent search
 * from a clean engine, so any number of engines gives the same answer.
 */
async function verifySwings(pool, { moves, fens, terminals }, analyses, depth, signal, onProgress) {
  const win = (i, color) => S.expectedPoints(analyses[i].lines[0].score, color);
  const suspects = moves.map((move, i) => i).filter((i) => win(i, moves[i].color) - win(i + 1, moves[i].color) > 0.05);
  // Neighbouring moves share a position, which needs searching only once.
  const positions = [...new Set(suspects.flatMap((i) => [i, i + 1]))].filter((i) => !terminals[i]);
  let finished = 0;
  const results = await pool.map(
    positions,
    async (engine, index) => {
      const analysis = await engine.analyze(fens[index], { depth: depth + 4, multipv: 2, fresh: true });
      if (onProgress) onProgress(++finished, positions.length);
      return analysis;
    },
    signal,
  );
  positions.forEach((index, n) => { analyses[index] = results[n]; });
}

/** Judge a single move, e.g. one the user tries on the board. */
async function evaluateMove(engine, { fen, uci, rating, depth = 14, previousUci = null, previousFen = null }) {
  const chess = new Chess(fen);
  const move = T.playUci(chess, uci);
  if (!move) throw new Error(`Illegal move ${uci}`);
  const before = await engine.analyze(fen, { depth, multipv: 3, fresh: true });
  const after = terminalAnalysis(chess) || (await engine.analyze(move.after, { depth, multipv: 1 }));
  let previous = null;
  if (previousUci && previousFen) {
    const prevMove = T.playUci(new Chess(previousFen), previousUci);
    if (prevMove) previous = { move: prevMove, pointsLost: 0, pointsBefore: 0.5 };
  }
  const book = openings.lookup(move.after);
  return { ...judge({ move, before, after, rating, isBook: book.isBook, previous, opening: book.name }), after };
}

/**
 * @param {{startFen:string, moves:string[], headers?:object}} game
 * @param {import('./uci').EnginePool} pool
 */
async function reviewGame(game, pool, { depth = 14, ratings = {}, onProgress, signal } = {}) {
  const replayed = replay(game);
  const { moves, fens, terminals } = replayed;
  let finished = 0;
  const analyses = await pool.map(
    fens,
    async (engine, fen, i) => {
      const analysis = terminals[i] || (await engine.analyze(fen, { depth, multipv: 2, fresh: true }));
      if (onProgress) onProgress(++finished, fens.length);
      return analysis;
    },
    signal,
  );
  await verifySwings(pool, replayed, analyses, depth, signal, onProgress && ((done, total) => onProgress(done, total, 'verify')));

  const standardStart = game.startFen.split(' ')[0] === new Chess().fen().split(' ')[0];
  let inBook = standardStart;
  let opening = null;
  let previous = null;
  const results = moves.map((move, i) => {
    const book = inBook ? openings.lookup(move.after) : { isBook: false, name: null };
    inBook = book.isBook;
    if (book.name) opening = book.name;
    const result = judge({
      move,
      before: analyses[i],
      after: analyses[i + 1],
      rating: ratings[move.color],
      isBook: book.isBook,
      previous,
      opening,
    });
    result.phase = T.gamePhase(move.before);
    result.opening = opening;
    previous = { move, pointsLost: result.pointsLost, pointsBefore: result.pointsBefore };
    return result;
  });

  return {
    engine: pool.name,
    depth,
    headers: game.headers || {},
    startFen: game.startFen,
    opening,
    positions: fens.map((fen, i) => ({
      fen,
      score: analyses[i].lines[0].score,
      scoreText: S.formatScore(analyses[i].lines[0].score),
      whiteWin: S.expectedPoints(analyses[i].lines[0].score, 'w') * 100,
      bestUci: analyses[i].lines[0].pv[0] || null,
      lines: analyses[i].lines.filter((l) => l.pv.length).map((l) => ({ scoreText: S.formatScore(l.score), uci: l.pv[0], pv: l.pv })),
    })),
    moves: results,
    summary: summarise(results, analyses, ratings),
  };
}

function summarise(results, analyses, ratings = {}) {
  const wins = analyses.map((a) => S.accuracyWin(a.lines[0].score));
  const scored = results.map((m, i) => {
    const win = (index) => (m.color === 'w' ? wins[index] : 100 - wins[index]);
    const accuracy = m.classification === 'book' || m.pointsLost === 0 ? 100 : S.moveAccuracy(win(i), win(i + 1));
    m.accuracy = accuracy;
    return { color: m.color, phase: m.phase, classification: m.classification, accuracy };
  });

  const summary = {};
  for (const color of ['w', 'b']) {
    const own = scored.filter((m) => m.color === color);
    const accuracy = S.gameAccuracy(own);
    const counts = Object.fromEntries(Object.keys(LABELS).map((k) => [k, own.filter((m) => m.classification === k).length]));
    summary[color] = {
      accuracy,
      estimatedRating: S.estimateRating(accuracy, own.length, ratings[color]),
      rated: Boolean(ratings[color]),
      counts,
      phases: Object.fromEntries(PHASES.map((p) => [p, S.gameAccuracy(own.filter((m) => m.phase === p))])),
    };
  }
  return summary;
}

module.exports = { reviewGame, evaluateMove, terminalAnalysis, replay, summarise };
