'use strict';
// Chess.com-style move classification on top of expected points.

const { Chess } = require('chess.js');
const { expectedPoints } = require('./scoring');
const { materialSwing } = require('./explain');
const { findSacrifice, hangingPieces, toUci, VALUE } = require('./tactics');

const LABELS = {
  brilliant: { name: 'Brilliant', symbol: '!!' },
  great: { name: 'Great', symbol: '!' },
  best: { name: 'Best', symbol: '★' },
  excellent: { name: 'Excellent', symbol: '👍' },
  good: { name: 'Good', symbol: '✓' },
  book: { name: 'Book', symbol: '📖' },
  forced: { name: 'Forced', symbol: '□' },
  inaccuracy: { name: 'Inaccuracy', symbol: '?!' },
  mistake: { name: 'Mistake', symbol: '?' },
  miss: { name: 'Miss', symbol: '✗' },
  blunder: { name: 'Blunder', symbol: '??' },
};

// Upper limits of expected points lost, as published by Chess.com.
function byPointsLost(lost) {
  if (lost <= 0.02) return 'excellent';
  if (lost <= 0.05) return 'good';
  if (lost <= 0.1) return 'inaccuracy';
  if (lost <= 0.2) return 'mistake';
  return 'blunder';
}

/**
 * @param {object} input
 * @param {object} input.move      chess.js verbose move (has before/after FEN)
 * @param {object} input.before    analysis of move.before
 * @param {object} input.after     analysis of move.after
 * @param {number} [input.rating]  mover's rating
 * @param {boolean} [input.isBook]
 * @param {object} [input.previous] the opponent's previous result {move, pointsLost, pointsBefore}
 */
function classifyMove({ move, before, after, rating, isBook, previous }) {
  const color = move.color;
  const uci = toUci(move);
  const top = before.lines[0];
  const isMate = move.san.endsWith('#');
  const isTop = top.pv[0] === uci || isMate;
  const pointsBefore = expectedPoints(top.score, color, rating);
  let pointsAfter = expectedPoints(after.lines[0].score, color, rating);
  // Two searches of nearly the same position can disagree slightly. The engine's
  // own first choice must never be charged for that noise.
  const pointsLost = isTop ? 0 : Math.max(0, pointsBefore - pointsAfter);
  if (isTop) pointsAfter = Math.max(pointsAfter, pointsBefore);

  const legal = new Chess(move.before).moves().length;
  // The best line that does not begin with the move played.
  const alternative = before.lines.find((l) => l.pv[0] !== uci);
  const alternativePoints = alternative ? expectedPoints(alternative.score, color, rating) : null;

  const result = { pointsBefore, pointsAfter, pointsLost, isTop, legal, alternative, alternativePoints, sacrifice: null };
  const done = (classification) => ({ ...result, classification });

  if (legal === 1) return done('forced');
  if (isMate) return done(isBook ? 'book' : 'best');
  if (isBook && pointsLost <= 0.1) return done('book');

  // In a game already decided, winning chances barely move, so even handing over
  // a rook, or walking into a quick mate, would pass as "good". Chess.com
  // documents no rule for this; it is this app's own addition.
  if (!isTop && pointsLost <= 0.2) {
    if (walksIntoMate(color, top.score, after.lines[0].score)) return done('blunder');
    const gift = givenAway(move, top, after.lines[0]);
    if (gift) {
      result.gaveAway = gift;
      return done(gift.amount >= 4 ? 'blunder' : 'mistake');
    }
  }

  if (pointsLost <= 0.02) {
    // A sacrifice offers a piece that was safe before the move.
    // Answering a check, or walking the king, is not offering material.
    const forcedOrKing = move.piece === 'k' || new Chess(move.before).inCheck();
    const sacrifice = !forcedOrKing && findSacrifice(move.before, move, { strict: true });
    // Chess.com: the player must not already be completely winning without it.
    // Expected points flatten at lower ratings, so also look at the plain score.
    const winningAnyway = pointsBefore >= 0.9 || (alternativePoints !== null && alternativePoints >= 0.95) || isDecidedWithout(alternative, color);
    if (sacrifice && pointsAfter >= 0.45 && !winningAnyway && !isStillMatingWithoutIt(alternative, color)) {
      result.sacrifice = sacrifice;
      return done('brilliant');
    }
    if (isTop && alternativePoints !== null && isCritical(pointsAfter, alternativePoints, rating) && !isObvious(move, previous)) {
      return done('great');
    }
    return done(isTop ? 'best' : 'excellent');
  }

  const base = byPointsLost(pointsLost);
  if (previous && previous.pointsLost >= 0.1 && pointsLost >= 0.1 && pointsBefore >= 0.65) {
    // "Miss": the opponent erred, we let the chance go, but are no worse off than before.
    const beforeTheirError = 1 - previous.pointsBefore;
    if (pointsAfter >= beforeTheirError - 0.1) return done('miss');
  }
  return done(base);
}

const matedWithin = (color, score, moves) => score.type === 'mate' && (color === 'w' ? score.value < 0 : score.value > 0) && Math.abs(score.value) <= moves;

/** The move allows mate in three or fewer where the best move did not get mated. */
function walksIntoMate(color, bestScore, playedScore) {
  return matedWithin(color, playedScore, 3) && !matedWithin(color, bestScore, Infinity);
}

/**
 * Material lost that the evaluation confirms: either a piece (or the exchange)
 * left to be taken, or material that the engine's line shows going later, as
 * after a fork or a pin.
 */
function givenAway(move, best, played) {
  const sign = move.color === 'w' ? 1 : -1;
  if (best.score.type !== 'cp') return null;
  const worse = played.score.type === 'cp'
    ? sign * (best.score.value - played.score.value) >= 150
    : sign * played.score.value < 0; // it now gets mated
  if (!worse) return null;
  const offer = findSacrifice(move.before, move);
  if (offer && offer.amount >= 2) return offer;
  if (!best.pv.length) return null;
  const kept = materialSwing(move.before, best.pv, move.color, 9);
  const got = materialSwing(move.before, [toUci(move), ...played.pv], move.color, 9);
  // Lines are less certain than an immediate capture, so ask for a piece's worth.
  return got <= -2 && kept - got >= 3 ? { amount: kept - got } : null;
}

/** Even the best other move keeps three pawns or more, or a forced mate. */
const DECIDED_CENTIPAWNS = 300;
function isDecidedWithout(alternative, color) {
  if (!alternative) return false;
  const sign = color === 'w' ? 1 : -1;
  const { type, value } = alternative.score;
  return type === 'mate' ? sign * value > 0 : sign * value >= DECIDED_CENTIPAWNS;
}

function isStillMatingWithoutIt(alternative, color) {
  if (!alternative || alternative.score.type !== 'mate') return false;
  return color === 'w' ? alternative.score.value > 0 : alternative.score.value < 0;
}

/** Only one move holds the result: the next best is much worse. */
function isCritical(points, alternativePoints, rating) {
  const gap = rating && rating < 1200 ? 0.12 : 0.15;
  return points >= 0.4 && points - alternativePoints >= gap;
}

/** Recaptures and taking a free piece are not "great" even if nothing else works. */
function isObvious(move, previous) {
  if (!move.captured) return false;
  if (previous && previous.move.captured && previous.move.to === move.to) return true;
  const free = hangingPieces(move.before, move.color === 'w' ? 'b' : 'w').find((t) => t.square === move.to);
  return Boolean(free && free.gain >= VALUE[move.captured] && free.gain >= 3);
}

module.exports = { classifyMove, byPointsLost, LABELS };
