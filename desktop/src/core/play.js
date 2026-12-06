'use strict';
// Playing against the computer from any position.

const { Chess } = require('chess.js');
const S = require('./scoring');
const T = require('./tactics');

/**
 * Weaker levels search less and are willing to pick worse moves. `temperature`
 * is how much winning chance (0..1) the computer is casual about giving away;
 * `blunder` is how often it moves without looking at all. These are not
 * calibrated to any rating.
 */
const LEVELS = {
  beginner: { depth: 3, temperature: 0.2, blunder: 0.25 },
  easy: { depth: 5, temperature: 0.1, blunder: 0.08 },
  medium: { depth: 8, temperature: 0.04, blunder: 0 },
  hard: { depth: 11, temperature: 0.012, blunder: 0 },
  maximum: { depth: 16, temperature: 0, blunder: 0 },
};

function replayMoves(startFen, moves) {
  const chess = new Chess(startFen);
  for (const uci of moves) {
    if (!T.playUci(chess, uci)) throw new Error(`Illegal move ${uci}`);
  }
  return chess;
}

/** Why the game is finished, or null. The move history matters for repetition. */
function gameOver(chess) {
  if (chess.isCheckmate()) return `Checkmate. ${chess.turn() === 'w' ? 'Black' : 'White'} wins.`;
  if (chess.isStalemate()) return 'Stalemate. The game is drawn.';
  if (chess.isInsufficientMaterial()) return 'Draw: neither side can give mate.';
  if (chess.isThreefoldRepetition()) return 'Draw by threefold repetition.';
  if (chess.isDraw()) return 'Draw by the fifty-move rule.';
  return null;
}

/** @returns {Promise<string>} the computer's move in UCI form */
async function chooseReply(engine, fen, level, random = Math.random) {
  const setting = LEVELS[level] || LEVELS.medium;
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true });
  if (!legal.length) throw new Error('There are no legal moves');
  if (legal.length === 1) return T.toUci(legal[0]);
  if (random() < setting.blunder) return T.toUci(legal[Math.floor(random() * legal.length)]);

  const { lines } = await engine.analyze(fen, { depth: setting.depth, multipv: setting.temperature ? 8 : 1, movetime: 5000 });
  if (!setting.temperature) return lines[0].pv[0];
  const points = lines.map((l) => S.expectedPoints(l.score, chess.turn()));
  const best = Math.max(...points);
  const weights = points.map((p) => Math.exp((p - best) / setting.temperature));
  let pick = random() * weights.reduce((a, b) => a + b, 0);
  const index = weights.findIndex((w) => (pick -= w) <= 0);
  return lines[Math.max(0, index)].pv[0];
}

module.exports = { LEVELS, replayMoves, gameOver, chooseReply };
