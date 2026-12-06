'use strict';
// Board-level facts the engine does not report: material, hanging pieces,
// sacrifices, forks, pins and so on.

const { Chess } = require('chess.js');

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const FILES = 'abcdefgh';
const other = (c) => (c === 'w' ? 'b' : 'w');
const fileOf = (sq) => FILES.indexOf(sq[0]);
const rankOf = (sq) => Number(sq[1]);
const squareAt = (f, r) => (f < 0 || f > 7 || r < 1 || r > 8 ? null : FILES[f] + r);

function pieces(chess) {
  return chess.board().flat().filter(Boolean);
}

function toUci(move) {
  return move.from + move.to + (move.promotion || '');
}

function playUci(chess, uci) {
  try {
    return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
}

/** The same position with the other side to move, or null if that is illegal. */
function passTurn(fen) {
  const chess = new Chess(fen);
  if (chess.inCheck()) return null;
  const parts = fen.split(' ');
  parts[1] = other(parts[1]);
  parts[3] = '-';
  try {
    return new Chess(parts.join(' '));
  } catch {
    return null;
  }
}

/** Best material the side to move can win by starting an exchange on `square`. */
function exchangeValue(chess, square, firstMove) {
  const captures = chess
    .moves({ verbose: true })
    .filter((m) => m.to === square && m.captured)
    .sort((a, b) => VALUE[a.piece] - VALUE[b.piece]);
  const move = firstMove || captures[0];
  if (!move) return 0;
  const gain = VALUE[move.captured] + (move.promotion ? VALUE[move.promotion] - 1 : 0);
  chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  const net = gain - exchangeValue(chess, square);
  chess.undo();
  // A side may always decline to start an exchange; a forced first move may not.
  return firstMove ? net : Math.max(0, net);
}

/** Pieces the side to move can profitably capture, best first. */
function winnableTargets(chess) {
  const best = new Map();
  for (const move of chess.moves({ verbose: true })) {
    if (!move.captured) continue;
    const gain = exchangeValue(chess, move.to, move);
    const prev = best.get(move.to);
    if (gain > 0 && (!prev || gain > prev.gain)) {
      best.set(move.to, { square: move.to, piece: move.captured, gain, move });
    }
  }
  return [...best.values()].sort((a, b) => b.gain - a.gain);
}

/** Pieces of `color` that the opponent could win if it were their turn. */
function hangingPieces(fen, color) {
  const chess = fen.split(' ')[1] === color ? passTurn(fen) : new Chess(fen);
  return chess ? winnableTargets(chess) : [];
}

function hasSafeMove(fen, square) {
  const chess = new Chess(fen);
  return chess.moves({ square, verbose: true }).some((m) => {
    chess.move(m);
    const lost = winnableTargets(chess).find((t) => t.square === m.to);
    chess.undo();
    return !lost || lost.gain <= (m.captured ? VALUE[m.captured] : 0);
  });
}

/**
 * Does this move offer a real piece sacrifice? Returns {square, piece, amount,
 * capture} for the offered piece, or null. With `strict`, a piece that was already
 * en prise before the move does not count: the move did not offer it.
 */
function findSacrifice(fenBefore, move, { strict = false } = {}) {
  const after = new Chess(move.after);
  const gained = (move.captured ? VALUE[move.captured] : 0) + (move.promotion ? VALUE[move.promotion] - 1 : 0);
  const hungBefore = new Set(hangingPieces(fenBefore, move.color).map((t) => t.square));

  for (const target of winnableTargets(after)) {
    if (target.piece === 'p') continue;
    // Count what we win back elsewhere if they accept.
    after.move(target.move);
    const counter = winnableTargets(after).find((t) => t.square !== target.square);
    after.undo();
    const amount = target.gain - gained - (counter ? counter.gain : 0);
    if (amount < 1) continue;

    const origin = target.square === move.to ? move.from : target.square;
    // A piece that was already lost with nowhere to go is not a sacrifice.
    if (hungBefore.has(origin) && (strict || !hasSafeMove(fenBefore, origin))) continue;
    return { square: target.square, piece: target.piece, amount, capture: target.move.san };
  }
  return null;
}

const DIRECTIONS = {
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
};
DIRECTIONS.q = [...DIRECTIONS.b, ...DIRECTIONS.r];

/** Pins and skewers made by the slider standing on `square`. */
function lineTactics(chess, square) {
  const slider = chess.get(square);
  const found = [];
  if (!slider || !DIRECTIONS[slider.type]) return found;
  for (const [df, dr] of DIRECTIONS[slider.type]) {
    const hits = [];
    let f = fileOf(square) + df;
    let r = rankOf(square) + dr;
    while (squareAt(f, r) && hits.length < 2) {
      const p = chess.get(squareAt(f, r));
      if (p) hits.push({ ...p, square: squareAt(f, r) });
      f += df;
      r += dr;
    }
    if (hits.length < 2 || hits.some((h) => h.color === slider.color)) continue;
    const [front, back] = hits;
    if (front.type === 'p') continue;
    const defended = chess.attackers(back.square, back.color).length > 0;
    if (back.type === 'k' || (VALUE[back.type] > VALUE[front.type] && VALUE[back.type] > VALUE[slider.type])) {
      found.push({ kind: 'pin', front, back, absolute: back.type === 'k' });
    } else if (VALUE[front.type] > VALUE[back.type] && VALUE[front.type] > VALUE[slider.type] && back.type !== 'p' && (!defended || VALUE[back.type] > VALUE[slider.type])) {
      found.push({ kind: 'skewer', front, back });
    }
  }
  return found;
}

/** Enemy pieces that the piece on `square` attacks in a way that matters. */
function realTargets(chess, square) {
  const attacker = chess.get(square);
  if (!attacker) return [];
  return pieces(chess).filter((p) => {
    if (p.color === attacker.color || p.type === 'p') return false;
    if (!chess.attackers(p.square, attacker.color).includes(square)) return false;
    return p.type === 'k' || VALUE[p.type] > VALUE[attacker.type] || chess.attackers(p.square, p.color).length === 0;
  });
}

function matingMoves(chess) {
  return chess.moves().filter((san) => san.endsWith('#'));
}

function isPassedPawn(chess, square, color) {
  const step = color === 'w' ? 1 : -1;
  for (let r = rankOf(square) + step; r >= 1 && r <= 8; r += step) {
    for (let df = -1; df <= 1; df++) {
      const s = squareAt(fileOf(square) + df, r);
      const p = s && chess.get(s);
      if (p && p.type === 'p' && p.color !== color) return false;
    }
  }
  return true;
}

function material(chess, color) {
  return pieces(chess).reduce((sum, p) => (p.type === 'k' ? sum : sum + (p.color === color ? VALUE[p.type] : -VALUE[p.type])), 0);
}

function gamePhase(fen) {
  const chess = new Chess(fen);
  const heavy = pieces(chess).filter((p) => p.type !== 'p' && p.type !== 'k');
  const total = heavy.reduce((s, p) => s + VALUE[p.type], 0);
  if (total <= 26) return 'endgame';
  const moveNumber = Number(fen.split(' ')[5] || 1);
  const homeMinors = heavy.filter((p) => (p.type === 'n' || p.type === 'b') && p.square[1] === (p.color === 'w' ? '1' : '8')).length;
  if (moveNumber <= 6 || (moveNumber <= 15 && homeMinors >= 3)) return 'opening';
  return 'middlegame';
}

module.exports = {
  VALUE, NAME, other, fileOf, rankOf, squareAt, pieces, toUci, playUci, passTurn,
  exchangeValue, winnableTargets, hangingPieces, findSacrifice, lineTactics,
  realTargets, matingMoves, isPassedPawn, material, gamePhase,
};
