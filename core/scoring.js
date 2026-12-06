'use strict';
// Evaluation -> winning chances -> accuracy.
//
// Chess.com publishes its classification cut-offs but not its rating-dependent
// Expected Points curve, so the curve here is our approximation: the logistic fit
// Lichess publishes, flattened for lower-rated players (who convert less often).

const BASE_K = 0.00368208;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function ratingSlope(rating) {
  if (!rating) return BASE_K;
  return BASE_K * (0.65 + 0.35 * clamp((rating - 600) / 1600, 0, 1.3));
}

/** Expected points (0..1) for `color`, given a White point-of-view score. */
function expectedPoints(score, color, rating) {
  let white;
  if (score.type === 'mate') {
    const winner = score.value === 0 ? score.winner : score.value > 0 ? 'w' : 'b';
    white = winner === 'w' ? 1 : 0;
  } else {
    white = 1 / (1 + Math.exp(-ratingSlope(rating) * clamp(score.value, -2000, 2000)));
  }
  return color === 'w' ? white : 1 - white;
}

// Accuracy. Chess.com does not publish its formula, so these three numbers were
// fitted to the accuracy it reported for 280 blitz and rapid games (560 players),
// analysed by this app at depth 14. On games held out from the fit the average
// gap was 2.4 points. They affect accuracy only, not the move labels.
const ACCURACY_SLOPE = BASE_K * 0.52; // flatter winning-chances curve
const ACCURACY_DECAY = 0.06; // how fast a move's score falls with chances lost
const ACCURACY_SPREAD = 2.15; // stretches the game average away from 100

/** White's winning chances (0..100) on the curve used for accuracy. */
function accuracyWin(score) {
  if (score.type === 'mate') return 100 * expectedPoints(score, 'w');
  return 100 / (1 + Math.exp(-ACCURACY_SLOPE * clamp(score.value, -2000, 2000)));
}

/** Accuracy of one move (0..100) from the drop in win percentage. */
function moveAccuracy(winBefore, winAfter) {
  return 100 * Math.exp(-ACCURACY_DECAY * Math.max(0, winBefore - winAfter));
}

/** @param {Array<{accuracy:number}>} moves */
function gameAccuracy(moves) {
  if (!moves.length) return null;
  const mean = moves.reduce((sum, m) => sum + m.accuracy, 0) / moves.length;
  return clamp(100 - ACCURACY_SPREAD * (100 - mean), 0, 100);
}

// The accuracy players of each rating usually get, from the median Chess.com
// reported in 1,022 games. Below 500 there were only a handful, so that end is a
// guess. Accuracy rises very little with rating (about 70 at 600, 76 at 1500),
// so on its own it cannot tell a rating; the estimate therefore starts from the
// player's own rating and moves with how this game compares.
const USUAL_ACCURACY = [[100, 64], [600, 70], [1000, 73], [1500, 76], [2200, 81], [2750, 83], [3300, 88]];
const POINTS_PER_ACCURACY = 20; // a presentation choice, not measured
const LARGEST_SHIFT = 500;

function usualAccuracy(rating) {
  const i = USUAL_ACCURACY.findIndex(([r]) => r >= rating);
  if (i === 0) return USUAL_ACCURACY[0][1];
  if (i === -1) return USUAL_ACCURACY.at(-1)[1];
  const [r0, a0] = USUAL_ACCURACY[i - 1];
  const [r1, a1] = USUAL_ACCURACY[i];
  return a0 + ((rating - r0) / (r1 - r0)) * (a1 - a0);
}

/** @returns {number|null} null for a short game or an unknown rating */
function estimateRating(accuracy, moveCount, rating) {
  if (accuracy === null || moveCount < 10 || !rating) return null;
  const shift = clamp((accuracy - usualAccuracy(rating)) * POINTS_PER_ACCURACY, -LARGEST_SHIFT, LARGEST_SHIFT);
  return Math.max(100, Math.round((rating + shift) / 50) * 50);
}

/** "+1.35", "-0.20", "M3", "-M2", "1-0" */
function formatScore(score) {
  if (score.type === 'mate') {
    if (score.value === 0) return score.winner === 'w' ? '1-0' : '0-1';
    return `${score.value < 0 ? '-' : ''}M${Math.abs(score.value)}`;
  }
  const pawns = score.value / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

function describeScore(score) {
  if (score.type === 'mate') {
    if (score.value === 0) return `${score.winner === 'w' ? 'White' : 'Black'} has delivered checkmate`;
    return `${score.value > 0 ? 'White' : 'Black'} has a forced mate in ${Math.abs(score.value)}`;
  }
  const v = score.value;
  const side = v > 0 ? 'White' : 'Black';
  const a = Math.abs(v);
  if (a < 35) return 'the position is roughly equal';
  if (a < 110) return `${side} is slightly better`;
  if (a < 250) return `${side} has a clear advantage`;
  return `${side} is winning`;
}

module.exports = { expectedPoints, accuracyWin, moveAccuracy, gameAccuracy, estimateRating, formatScore, describeScore, ratingSlope, clamp };
