'use strict';
// Turns engine lines and board facts into plain-language coaching.

const { Chess } = require('chess.js');
const { describeScore, formatScore } = require('./scoring');
const T = require('./tactics');

const side = (c) => (c === 'w' ? 'White' : 'Black');
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const at = (p) => `the ${T.NAME[p.type || p.piece]} on ${p.square}`;

/**
 * Ideas behind a move, most important first. Each is a verb phrase that
 * completes "This move ...".
 */
function moveIdeas(move, { previous } = {}) {
  const before = new Chess(move.before);
  const after = new Chess(move.after);
  const us = move.color;
  const them = T.other(us);
  const phase = T.gamePhase(move.before);
  const ideas = [];
  const add = (weight, key, text) => ideas.push({ weight, key, text });

  if (after.isCheckmate()) return [{ weight: 100, key: 'mate', text: 'delivers checkmate' }];

  const hungAfter = T.winnableTargets(after);
  const movedPieceLost = hungAfter.find((t) => t.square === move.to);
  const gained = move.captured ? T.VALUE[move.captured] : 0;
  const safe = !movedPieceLost || movedPieceLost.gain <= gained;

  if (move.captured) {
    const isRecapture = previous && previous.captured && previous.to === move.to;
    const net = gained - (movedPieceLost ? movedPieceLost.gain : 0);
    if (isRecapture) add(70, 'recapture', `recaptures on ${move.to}, restoring the material balance`);
    else if (!movedPieceLost) add(80, 'wins', `captures an undefended ${T.NAME[move.captured]} on ${move.to}`);
    else if (net >= 2) add(80, 'wins', `wins material: a ${T.NAME[move.captured]} for a ${T.NAME[move.piece]}`);
    else if (net >= 0) add(50, 'trade', `trades the ${T.NAME[move.piece]} for the ${T.NAME[move.captured]} on ${move.to}`);
    else add(52, 'investment', `gives up the ${T.NAME[move.piece]} for the ${T.NAME[move.captured]} on ${move.to} to break down the defence`);
  }

  if (move.promotion) add(85, 'promotion', `promotes a pawn to a ${T.NAME[move.promotion]}`);

  if (after.inCheck()) {
    const king = T.pieces(after).find((p) => p.type === 'k' && p.color === them);
    const checkers = after.attackers(king.square, us);
    if (checkers.length > 1) add(75, 'doublecheck', 'gives double check, so the king is forced to move');
    else if (checkers[0] !== move.to && !move.san.startsWith('O-O')) add(72, 'discovered', 'uncovers a discovered check');
    else add(45, 'check', 'checks the king');
  }

  const targets = safe ? T.realTargets(after, move.to) : [];
  if (targets.length >= 2) {
    add(78, 'fork', `forks ${list(targets.map(at))}`);
  } else if (targets.length === 1 && targets[0].type !== 'k') {
    add(48, 'attack', `attacks ${at(targets[0])}`);
  }

  if (safe) {
    for (const t of T.lineTactics(after, move.to)) {
      if (t.kind === 'pin') add(62, 'pin', `pins ${at(t.front)} ${t.absolute ? 'to the king' : `against the ${T.NAME[t.back.type]}`}`);
      else add(66, 'skewer', `skewers ${at(t.front)}, with ${at(t.back)} behind it`);
    }
  }

  // Attacks opened up by pieces that did not move.
  for (const target of T.pieces(after)) {
    if (target.color !== them || (target.type !== 'q' && target.type !== 'r')) continue;
    const opened = after.attackers(target.square, us).find((s) => {
      if (s === move.to || move.san.startsWith('O-O')) return false;
      const p = after.get(s);
      return 'brq'.includes(p.type) && T.VALUE[p.type] < T.VALUE[target.type] && !before.attackers(target.square, us).includes(s);
    });
    if (opened) add(64, 'discoveredattack', `uncovers an attack on ${at(target)}`);
  }

  if (safe) {
    // New pressure on pawns and pieces that are not defended often enough.
    const pressed = T.pieces(after).filter((p) => p.color === them && p.type !== 'k'
      && after.attackers(p.square, us).includes(move.to)
      && !before.attackers(p.square, us).includes(move.from)
      && after.attackers(p.square, us).length >= after.attackers(p.square, them).length
      && !targets.some((t) => t.square === p.square));
    if (pressed.length) add(pressed.length > 1 ? 44 : 32, 'pressure', `puts pressure on ${list(pressed.slice(0, 3).map(at))}`);
  }

  const hungBefore = T.hangingPieces(move.before, us);
  const rescued = hungBefore.find((t) => t.square === move.from);
  if (rescued && safe && !move.captured) add(60, 'escape', `moves the attacked ${T.NAME[move.piece]} to safety`);
  const defended = hungBefore.find((t) => t.square !== move.from && !hungAfter.some((h) => h.square === t.square) && after.get(t.square));
  if (defended) add(55, 'defend', `protects ${at(defended)}, which was under threat`);

  if (!after.inCheck()) {
    const next = T.passTurn(move.after);
    const mates = next ? T.matingMoves(next) : [];
    if (mates.length) add(74, 'threatmate', `threatens checkmate with ${mates[0]}`);
  }

  if (move.san.startsWith('O-O')) {
    add(58, 'castle', `castles ${move.san.startsWith('O-O-O') ? 'queenside' : 'kingside'}, tucking the king away and bringing a rook into play`);
  }

  const homeRank = us === 'w' ? '1' : '8';
  if ((move.piece === 'n' || move.piece === 'b') && move.from[1] === homeRank && phase !== 'endgame' && safe) {
    const fianchetto = move.piece === 'b' && ['g2', 'b2', 'g7', 'b7'].includes(move.to);
    add(40, 'develop', fianchetto ? 'fianchettoes the bishop onto the long diagonal' : `develops the ${T.NAME[move.piece]} toward active play`);
  }

  if (move.piece === 'p' && !move.promotion) {
    if (['d4', 'e4', 'd5', 'e5'].includes(move.to) && phase !== 'endgame') add(38, 'center', 'claims space in the center');
    else if (['c4', 'c5', 'f4', 'f5'].includes(move.to) && phase === 'opening') add(30, 'center', 'challenges for control of the center');
    if (T.isPassedPawn(after, move.to, us) && phase !== 'opening') {
      const toGo = us === 'w' ? 8 - T.rankOf(move.to) : T.rankOf(move.to) - 1;
      add(toGo <= 2 ? 57 : 36, 'passer', `advances a passed pawn, now ${toGo} square${toGo === 1 ? '' : 's'} from promotion`);
    }
  }

  if (move.piece === 'r' && safe) {
    const filePawns = T.pieces(after).filter((p) => p.type === 'p' && p.square[0] === move.to[0]);
    const seventh = us === 'w' ? '7' : '2';
    if (move.to[1] === seventh) add(46, 'seventh', 'puts a rook on the seventh rank, where it harasses pawns and boxes in the king');
    else if (move.from[0] !== move.to[0] && !filePawns.length) add(35, 'openfile', `takes control of the open ${move.to[0]}-file`);
    else if (move.from[0] !== move.to[0] && !filePawns.some((p) => p.color === us)) add(28, 'semiopen', `puts pressure down the half-open ${move.to[0]}-file`);
  }

  if (move.piece === 'k' && phase === 'endgame' && !move.san.startsWith('O-O')) {
    add(25, 'king', 'activates the king, which is a strong piece in the endgame');
  }

  if (!ideas.length && safe) {
    const mobility = (fen) => {
      const c = fen.split(' ')[1] === us ? new Chess(fen) : T.passTurn(fen);
      return c ? c.moves().length : null;
    };
    const was = mobility(move.before);
    const now = mobility(move.after);
    if (was !== null && now !== null && now - was >= 3) add(20, 'activity', 'improves piece activity and opens up more options');
    else add(10, 'quiet', `repositions the ${T.NAME[move.piece]} while keeping the position solid`);
  }

  if (!ideas.length) add(5, 'quiet', `leaves the ${T.NAME[move.piece]} on ${move.to} where it can be taken`);

  return ideas.sort((a, b) => b.weight - a.weight);
}

const TAGS = {
  mate: 'Checkmate', wins: 'Wins material', recapture: 'Recapture', trade: 'Trade', investment: 'Sacrifice', promotion: 'Promotion',
  doublecheck: 'Double check', discovered: 'Discovered check', check: 'Check', fork: 'Fork', attack: 'Attack', pin: 'Pin',
  skewer: 'Skewer', discoveredattack: 'Discovered attack', escape: 'Escapes danger', defend: 'Defends', threatmate: 'Mate threat',
  castle: 'King safety', develop: 'Development', center: 'Center control', passer: 'Passed pawn', seventh: 'Seventh rank',
  openfile: 'Open file', semiopen: 'Half-open file', king: 'Active king', pressure: 'Pressure', activity: 'Activity',
};

/** A UCI line as separate moves, each with the label a score sheet would show. */
function lineMoves(fen, pv, maxPlies = 8) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, maxPlies)) {
    const number = chess.moveNumber();
    const white = chess.turn() === 'w';
    const move = T.playUci(chess, uci);
    if (!move) break;
    const prefix = white ? `${number}. ` : out.length ? '' : `${number}... `;
    out.push({ uci, san: move.san, label: prefix + move.san });
  }
  return out;
}

/** Convert a UCI line to numbered SAN. */
function lineToSan(fen, pv, maxPlies = 6) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, maxPlies)) {
    const number = chess.moveNumber();
    const white = chess.turn() === 'w';
    const move = T.playUci(chess, uci);
    if (!move) break;
    out.push(white ? `${number}. ${move.san}` : out.length ? move.san : `${number}... ${move.san}`);
  }
  return out.join(' ');
}

/** Net material `color` gains along a line, measured where the exchanges settle. */
function materialSwing(fen, pv, color, maxPlies = 8) {
  const chess = new Chess(fen);
  const start = T.material(chess, color);
  const history = [];
  for (const uci of pv.slice(0, maxPlies + 1)) {
    const move = T.playUci(chess, uci);
    if (!move) break;
    history.push({ move, balance: T.material(chess, color) - start });
  }
  // Judge only quiet points (no check just given, no capture coming next), and
  // take the smaller of the last two so half-finished exchanges are not reported.
  const quiet = history.filter((h, i) => {
    const next = history[i + 1];
    return i < maxPlies && next && !next.move.captured && !/[+#]$/.test(h.move.san);
  });
  const last = quiet.slice(-2).map((h) => h.balance);
  if (!last.length) return 0;
  return last.reduce((x, y) => (Math.abs(y) < Math.abs(x) ? y : x));
}

function materialPhrase(points) {
  const n = Math.abs(points);
  if (n === 1) return 'a pawn';
  if (n === 2) return 'the equivalent of two pawns';
  if (n === 3) return 'a minor piece';
  if (n <= 4) return 'a piece';
  if (n <= 6) return 'a rook’s worth of material';
  if (n <= 8) return 'heavy material';
  return 'a queen’s worth of material';
}

const mateFor = (score, color) => score.type === 'mate' && score.value !== 0 && (score.value > 0) === (color === 'w');

function describeBest(move, before, previousMove, playedScore) {
  const chess = new Chess(move.before);
  const best = T.playUci(chess, before.lines[0].pv[0]);
  if (!best) return null;
  const idea = moveIdeas(best, { previous: previousMove }).filter((i) => i.key !== 'quiet')[0];
  const swing = materialSwing(move.before, before.lines[0].pv, move.color);
  let why = idea ? `it ${idea.text}` : null;
  if (mateFor(before.lines[0].score, move.color) && !mateFor(playedScore, move.color)) why = `it forces mate in ${Math.abs(before.lines[0].score.value)}`;
  else if (swing >= 2 && (!idea || idea.weight < 75)) why = `${why ? `${why}, and ` : ''}the line wins ${materialPhrase(swing)}`;
  return { san: best.san, uci: before.lines[0].pv[0], why, line: lineToSan(move.before, before.lines[0].pv) };
}

const FORCEFUL = ['mate', 'wins', 'promotion', 'doublecheck', 'discovered', 'fork', 'skewer', 'pin', 'threatmate', 'discoveredattack', 'attack', 'pressure', 'passer', 'seventh'];

/** Why a poor move is poor: what the opponent can now do. */
function describeProblem(move, before, after) {
  const us = move.color;
  const them = T.other(us);
  const reply = after.lines[0];
  const out = [];
  if (!reply.pv.length) {
    if (new Chess(move.after).isStalemate()) out.push('It stalemates the opponent, throwing the win away as a draw.');
    else out.push('It allows the game to end in a draw.');
    return out;
  }
  const chess = new Chess(move.after);
  const answer = T.playUci(chess, reply.pv[0]);
  if (!answer) return out;

  if (mateFor(reply.score, them)) {
    const n = Math.abs(reply.score.value);
    out.push(mateFor(before.lines[0].score, them)
      ? `${side(them)} keeps a forced mate, starting with ${answer.san} (mate in ${n}).`
      : `It allows a forced checkmate in ${n}, starting with ${answer.san}.`);
    return out;
  }
  if (mateFor(before.lines[0].score, us) && !mateFor(reply.score, us)) {
    out.push(`It lets a forced mate in ${Math.abs(before.lines[0].score.value)} slip away.`);
  }

  const swing = materialSwing(move.before, [T.toUci(move), ...reply.pv], us, 9);
  const idea = moveIdeas(answer, { previous: move }).filter((i) => i.key !== 'quiet' && i.key !== 'activity')[0];
  const hung = T.winnableTargets(new Chess(move.after))[0];
  if (swing <= -1 && hung && hung.square === move.to && hung.move.san === answer.san) {
    out.push(`It puts the ${T.NAME[move.piece]} on ${move.to} where it can be won: ${answer.san} costs ${side(us)} ${materialPhrase(swing)}.`);
  } else if (swing <= -1) {
    out.push(`${side(them)} can reply ${answer.san}${idea && FORCEFUL.includes(idea.key) ? `, which ${idea.text}` : ''}. Following the engine line, ${side(us)} loses ${materialPhrase(swing)}.`);
  } else if (idea && FORCEFUL.includes(idea.key)) {
    out.push(`It gives ${side(them)} the strong reply ${answer.san}, which ${idea.text}.`);
  } else {
    out.push(`${side(them)}’s best answer is ${answer.san}, and ${side(us)} comes out worse than necessary.`);
  }
  out.push(`The evaluation moves from ${formatScore(before.lines[0].score)} to ${formatScore(reply.score)}.`);
  return out;
}

const HEADLINES = {
  brilliant: 'is brilliant',
  great: 'is a great move',
  best: 'is the best move',
  excellent: 'is excellent',
  good: 'is a good move',
  book: 'is a book move',
  forced: 'is forced',
  inaccuracy: 'is an inaccuracy',
  mistake: 'is a mistake',
  miss: 'is a miss',
  blunder: 'is a blunder',
};

/**
 * @returns {{headline:string, text:string[], best:object|null, bestLine:string, refutation:string, ideas:string[]}}
 */
function explainMove({ move, before, after, verdict, previousMove, opening }) {
  const { classification } = verdict;
  const ideas = moveIdeas(move, { previous: previousMove });
  // The sacrifice sentence already says that material is being given up.
  const strong = ideas.filter((i) => i.key !== 'quiet' && !(classification === 'brilliant' && i.key === 'investment')).slice(0, 2).map((i) => i.text);
  const ideaSentence = (lead) => `${lead} ${list(strong.length ? strong : [ideas[0] ? ideas[0].text : 'keeps the game going'])}.`;
  const bad = ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(classification);
  const best = verdict.isTop ? null : describeBest(move, before, previousMove, after.lines[0].score);
  const reply = after.lines[0];
  const text = [];
  const score = reply.score;

  if (classification === 'brilliant') {
    const s = verdict.sacrifice;
    text.push(`A real piece sacrifice: ${at(s)} can be taken (${s.capture}), yet the engine says the move is sound.`);
    if (strong.length) text.push(ideaSentence('It'));
    const swing = materialSwing(move.before, [T.toUci(move), ...reply.pv], move.color, 11);
    if (mateFor(score, move.color)) text.push(`It leads to a forced mate in ${Math.abs(score.value)}.`);
    else if (swing > 0) text.push(`The material comes back with interest: the main line ends up winning ${materialPhrase(swing)}.`);
    else text.push('The compensation is activity and pressure that outweigh the material given up.');
  } else if (classification === 'great') {
    text.push(ideaSentence('This move'));
    if (verdict.alternative) {
      const alt = T.playUci(new Chess(move.before), verdict.alternative.pv[0]);
      if (alt) text.push(`It was the only good choice: after the next best move, ${alt.san}, ${describeScore(verdict.alternative.score)} (${formatScore(verdict.alternative.score)}).`);
    }
  } else if (classification === 'book') {
    text.push(`A well-known theory move${opening ? ` in the ${opening}` : ''}.`);
    if (strong.length) text.push(ideaSentence('It'));
  } else if (classification === 'forced') {
    text.push('It is the only legal move in the position.');
  } else if (!bad) {
    text.push(ideaSentence(classification === 'good' ? 'A sensible move that' : 'This move'));
    const settled = ideas.some((i) => ['wins', 'recapture', 'trade'].includes(i.key));
    if (verdict.isTop && reply.pv.length) {
      const swing = materialSwing(move.before, [T.toUci(move), ...reply.pv], move.color, 9);
      if (mateFor(score, move.color)) text.push(`It keeps a forced mate in ${Math.abs(score.value)}.`);
      else if (swing >= 2 && !settled && !mateFor(score, T.other(move.color))) text.push(`With accurate follow-up it wins ${materialPhrase(swing)}.`);
    }
    if (best) {
      const lead = classification === 'good' ? 'Stronger was' : 'The engine slightly prefers';
      text.push(`${lead} ${best.san}${best.why ? `, because ${best.why}` : ''}.`);
    }
  } else {
    if (classification === 'miss') text.push(`${side(T.other(move.color))}’s last move gave you a chance, and this lets it go.`);
    const gift = verdict.gaveAway;
    if (gift && gift.square) {
      const whole = gift.amount >= T.VALUE[gift.piece];
      text.push(`It ${whole ? 'gives away' : 'loses material on'} the ${T.NAME[gift.piece]} on ${gift.square}: ${side(T.other(move.color))} can take it with ${gift.capture}.`);
      text.push(`The evaluation moves from ${formatScore(before.lines[0].score)} to ${formatScore(reply.score)}.`);
    } else text.push(...describeProblem(move, before, after));
    if (best) text.push(`Best was ${best.san}${best.why ? `: ${best.why}` : ''}.`);
  }

  if (!bad && !['brilliant', 'book', 'forced'].includes(classification)) {
    // A mild label must not hide that the piece can be taken, or why it is mild.
    const exposed = T.winnableTargets(new Chess(move.after)).find((t) => t.square === move.to && t.gain >= 2);
    if (exposed) text.push(`Be aware that ${side(T.other(move.color))} can take the ${T.NAME[move.piece]} on ${move.to} (${exposed.move.san}).`);
    if (verdict.pointsBefore <= 0.12 && before.lines[0].score.type === 'cp') {
      const sign = move.color === 'w' ? 1 : -1;
      const gap = Math.max(0, (sign * (before.lines[0].score.value - score.value)) / 100);
      if (score.type === 'cp') {
        text.push(`${side(move.color)} was already lost: even the best move scores ${formatScore(before.lines[0].score)}, and this one is ${gap < 0.05 ? 'no worse' : `only ${gap.toFixed(1)} pawns worse`}. The label compares it with that, not with a level game.`);
      }
    }
  }

  const situation = new Chess(move.after).isGameOver() ? '' : `${capital(describeScore(score))} (${formatScore(score)}).`;
  if (situation) text.push(situation);

  // The same facts in pieces, for interfaces that lay them out separately.
  const aside = ['Stronger was', 'The engine slightly prefers', 'Best was', 'The evaluation moves'];
  const reasons = text.filter((t) => t !== situation && !aside.some((a) => t.startsWith(a)));
  const tagged = bad ? [] : ideas.filter((i) => TAGS[i.key]).slice(0, 3).map((i) => TAGS[i.key]);
  if (classification === 'brilliant') tagged.unshift('Sacrifice');

  return {
    reasons,
    situation: situation.replace(/ \([^)]*\)\.$/, ''),
    tags: [...new Set(tagged)],
    bestMoves: lineMoves(move.before, before.lines[0].pv, 8),
    replyMoves: lineMoves(move.after, reply.pv, 8),
    headline: `${move.san} ${HEADLINES[classification]}`,
    text,
    ideas: strong,
    best,
    bestLine: lineToSan(move.before, before.lines[0].pv, 8),
    refutation: reply.pv.length ? lineToSan(move.after, reply.pv, 8) : '',
  };
}

module.exports = { explainMove, moveIdeas, lineToSan, lineMoves, materialSwing };
