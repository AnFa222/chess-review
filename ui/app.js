'use strict';
/* global Board, placementToMap, drawClassIcon, SVG_NS, endPlay, playFen, playMove, renderPlay, takeBack, yourTurn */

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const KEY_MOMENTS = ['brilliant', 'great', 'miss', 'mistake', 'blunder'];
const RETRYABLE = ['inaccuracy', 'mistake', 'miss', 'blunder'];
const SAMPLE = `[Event "Paris Opera"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

const state = {
  labels: {},
  games: [],
  game: null, // {headers, startFen, moves, title}
  timeline: [], // [{fen, move}] replayed locally from the review or from exploration
  report: null,
  ply: 0,
  showArrow: true,
  branch: null, // exploring away from the game: {fromPly, nodes:[{fen, result}]}
  retry: null, // {ply}
  showBest: false,
  preview: null, // a position part-way along an engine line: {fen, uci, key}
  busy: false,
  pending: null, // a move shown on the board while the engine judges it
  play: null, // playing on from a position; see play.js
  token: 0, // discards answers that arrive after the user moved on
};

const board = new Board($('board'), { onMove: userMove, targets: legalTargets, animate: true });

/** Squares to mark for a selected piece; null when the board shows some other view. */
function legalTargets(square, fen) {
  if (!state.game || state.busy || (state.pending && state.pending.token === state.token)) return [];
  if (state.preview || fen !== currentFen()) return null;
  if (state.play && !yourTurn()) return [];
  return window.api.targets(fen, square);
}

// ---------- helpers ----------

const options = () => ({ depth: $('depth').value });
const ratingFor = (color) => $(color === 'w' ? 'ratingW' : 'ratingB').value;

function setStatus(text, isError = false) {
  $('status').textContent = text || '';
  $('status').className = isError ? 'error' : '';
}

function badge(classification, size = '') {
  const node = el('span', { className: `chip c-${classification} ${size}`, title: state.labels[classification].name });
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('viewBox', '-12 -12 24 24');
  drawClassIcon(icon, classification);
  node.append(icon);
  return node;
}

function pieceIcon(id) {
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('viewBox', '0 0 40 40');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${id}`);
  icon.append(use);
  return icon;
}

/** The coach: a portrait beside whatever it has to say. */
const speech = (...children) => el('div', { className: 'speech' },
  el('div', { className: 'avatar', ariaHidden: 'true' }, pieceIcon('wn')),
  el('div', { className: 'bubble' }, ...children));

const evalPill = (text) => el('span', { className: `score ${/^(-|0-1)/.test(text) ? 'black' : 'white'}`, textContent: text });

/** Engine line as buttons; clicking one shows the board at that point. */
function lineRow(fen, moves, key) {
  let position = fen;
  return el('div', { className: 'pv' }, ...moves.map((m, i) => {
    position = applyUci(position, m.uci);
    const target = position;
    const id = `${key}-${i}`;
    const button = el('button', { className: `pv-move${state.preview && state.preview.key === id ? ' current' : ''}`, textContent: m.label });
    button.onclick = () => {
      state.preview = { fen: target, uci: m.uci, key: id, from: fen, ucis: moves.slice(0, i + 1).map((x) => x.uci) };
      state.showBest = false;
      render();
    };
    return button;
  }));
}

/** Apply a UCI move to a FEN for display only (rules are enforced in the main process). */
function applyUci(fen, uci) {
  const map = placementToMap(fen);
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const piece = map.get(from);
  if (!piece) return fen;
  const parts = fen.split(' ');
  if (piece[1] === 'p' && from[0] !== to[0] && !map.has(to)) map.delete(to[0] + from[1]); // en passant
  if (piece[1] === 'k' && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {
    const kingside = to[0] === 'g';
    const rookFrom = (kingside ? 'h' : 'a') + from[1];
    map.set((kingside ? 'f' : 'd') + from[1], map.get(rookFrom));
    map.delete(rookFrom);
  }
  map.delete(from);
  map.set(to, uci[4] ? piece[0] + uci[4] : piece);
  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '';
    let empty = 0;
    for (const f of 'abcdefgh') {
      const p = map.get(f + r);
      if (!p) { empty++; continue; }
      row += (empty || '') + (p[0] === 'w' ? p[1].toUpperCase() : p[1]);
      empty = 0;
    }
    rows.push(row + (empty || ''));
  }
  parts[0] = rows.join('/');
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  return parts.join(' ');
}

// ---------- loading games ----------

function loadImport(result) {
  if (!result) return;
  state.games = result.games;
  const select = $('gameList');
  select.replaceChildren(...result.games.map((g, i) => el('option', { value: i, textContent: g.title })));
  select.hidden = result.games.length < 2;
  $('importDialog').close();
  selectGame(0);
  const skipped = result.warnings.length ? ` Skipped ${result.warnings.length}: ${result.warnings[0]}` : '';
  setStatus(`Imported ${result.games.length} ${result.format} item${result.games.length > 1 ? 's' : ''}.${skipped}`);
}

function selectGame(index) {
  if (state.busy) window.api.cancelReview();
  state.game = state.games[index];
  state.report = null;
  state.branch = null;
  state.retry = null;
  endPlay();
  state.preview = null;
  state.showBest = false;
  state.ply = 0;
  let fen = state.game.startFen;
  state.timeline = [{ fen }];
  board.reset(); // a different game is not a move
  for (const uci of state.game.moves) {
    fen = applyUci(fen, uci);
    state.timeline.push({ fen, uci });
  }
  const h = state.game.headers;
  $('ratingW').value = Number(h.WhiteElo) || '';
  $('ratingB').value = Number(h.BlackElo) || '';
  $('btnReview').disabled = state.game.moves.length === 0;
  $('btnExport').disabled = true;
  showTab('coach');
  render();
}

async function runImport(promise) {
  $('importError').textContent = '';
  try {
    loadImport(await promise);
  } catch (e) {
    if ($('importDialog').open) $('importError').textContent = e.message;
    else setStatus(e.message, true);
  }
}

// ---------- review ----------

async function startReview() {
  const game = state.game;
  state.busy = true;
  endPlay();
  state.branch = null;
  state.retry = null;
  $('btnReview').disabled = true;
  $('btnCancel').hidden = false;
  $('progress').hidden = false;
  $('progress').removeAttribute('value');
  setStatus('Starting Stockfish…');
  try {
    const report = await window.api.review({ game, ...options(), ratingW: ratingFor('w'), ratingB: ratingFor('b') });
    if (game !== state.game) return;
    if (!report) return setStatus('Review cancelled.');
    state.report = report;
    state.preview = null;
    state.timeline = report.positions.map((p, i) => ({ fen: p.fen, uci: i ? report.moves[i - 1].uci : undefined }));
    state.ply = 0;
    board.reset(); // jumping back to the start is not a move
    $('btnExport').disabled = false;
    setStatus(`Reviewed with ${report.engine} at depth ${report.depth}.`);
    showTab('summary');
    render();
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    state.busy = false;
    $('btnReview').disabled = !state.game.moves.length;
    $('btnCancel').hidden = true;
    $('progress').hidden = true;
  }
}

// ---------- navigation and user moves ----------

function goTo(ply) {
  state.token++;
  endPlay();
  state.branch = null;
  state.retry = null;
  state.showBest = false;
  state.preview = null;
  state.ply = Math.max(0, Math.min(ply, state.timeline.length - 1));
  render();
}

function navigate(where) {
  state.preview = null;
  if (state.play) return where === 'prev' ? takeBack() : render();
  if (state.branch && where === 'prev') {
    state.token++;
    state.branch.nodes.pop();
    if (!state.branch.nodes.length) return goTo(state.branch.fromPly);
    return render();
  }
  if (where === 'start') goTo(0);
  if (where === 'end') goTo(Infinity);
  if (where === 'prev') goTo(state.ply - 1);
  if (where === 'next') goTo(state.ply + 1);
}

function currentFen() {
  if (state.play) return playFen();
  if (state.retry) return state.timeline[state.retry.ply - 1].fen;
  if (state.branch) return state.branch.nodes.at(-1).fen;
  return state.timeline[state.ply].fen;
}

function choosePromotion(color) {
  return new Promise((resolve) => {
    const dialog = $('promoDialog');
    $('promoChoices').replaceChildren(...['q', 'r', 'b', 'n'].map((type) => {
      const button = el('button');
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 40 40');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', `#${color}${type}`);
      icon.append(use);
      button.append(icon);
      button.onclick = () => { dialog.close(); resolve(type); };
      return button;
    }));
    dialog.oncancel = () => resolve(null);
    dialog.showModal();
  });
}

async function userMove(from, to) {
  if (state.play) return playMove(from, to);
  if (!state.game || state.busy || (state.pending && state.pending.token === state.token)) return;
  if (state.preview) { state.preview = null; return render(); }
  const fen = currentFen();
  const piece = placementToMap(fen).get(from);
  let uci = from + to;
  if (piece && piece[1] === 'p' && (to[1] === '8' || to[1] === '1')) {
    const choice = await choosePromotion(piece[0]);
    if (!choice) return;
    uci += choice;
  }
  // Show the move at once; judging it takes the engine a moment longer.
  const played = await window.api.tryMove(fen, uci);
  if (fen !== currentFen()) return;
  if (!played) {
    return setStatus('That move is not legal.', true);
  }
  const token = ++state.token;
  state.pending = { token, fen: played, uci };
  render();
  const retry = state.retry;
  const previous = state.branch ? state.branch.nodes.at(-1) : state.timeline[state.ply];
  const previousFen = state.branch
    ? (state.branch.nodes.at(-2) || state.timeline[state.branch.fromPly]).fen
    : state.ply ? state.timeline[state.ply - 1].fen : undefined;
  setStatus('Analysing your move…');
  try {
    const result = await window.api.analyseMove({
      fen, uci, ...options(), rating: ratingFor(fen.split(' ')[1]),
      previousFen: retry ? undefined : previousFen,
      previousUci: retry ? undefined : previous.uci,
    });
    if (token !== state.token) return;
    state.pending = null;
    setStatus('');
    if (retry) {
      retry.result = result;
      retry.solved = result.pointsLost <= 0.02;
    } else if (!state.branch && state.timeline[state.ply + 1] && state.timeline[state.ply + 1].uci === uci) {
      return goTo(state.ply + 1); // they played the game move
    } else {
      if (!state.branch) state.branch = { fromPly: state.ply, nodes: [] };
      state.branch.nodes.push({ fen: result.fenAfter, uci, result });
    }
    showTab('coach');
    render();
  } catch (e) {
    if (token !== state.token) return;
    state.pending = null;
    render();
    setStatus(e.message, true);
  }
}

// ---------- rendering ----------

function viewed() {
  if (state.retry) return state.retry.result || null;
  if (state.branch) return state.branch.nodes.at(-1).result;
  return state.report && state.ply ? state.report.moves[state.ply - 1] : null;
}

function render() {
  if (!state.game) return;
  if (state.play) return renderPlay();
  const move = viewed();
  const retrying = state.retry && !state.retry.solved;
  const fen = state.retry && state.retry.solved ? state.retry.result.fenAfter : currentFen();
  const uci = state.retry ? state.retry.result && state.retry.solved && state.retry.result.uci
    : state.branch ? state.branch.nodes.at(-1).uci : state.timeline[state.ply].uci;
  const highlights = uci ? [uci.slice(0, 2), uci.slice(2, 4)].map((square) => ({ square, kind: move ? `c-${move.classification}` : 'last' })) : [];
  const arrows = [];
  if (!retrying && state.showArrow && state.report && !state.branch && !state.retry) {
    const best = state.report.positions[state.ply].bestUci;
    if (best) arrows.push({ uci: best, kind: 'best' });
  }
  if (state.showBest && move) arrows.splice(0, arrows.length, { uci: move.bestUci, kind: 'suggest' });
  const showBefore = state.showBest && move;
  const pending = state.pending && state.pending.token === state.token ? state.pending : null;
  if (pending && !state.preview) {
    board.set(pending.fen, { highlights: [pending.uci.slice(0, 2), pending.uci.slice(2, 4)].map((square) => ({ square, kind: 'last' })) });
  } else if (state.preview) {
    const squares = [state.preview.uci.slice(0, 2), state.preview.uci.slice(2, 4)];
    board.set(state.preview.fen, { highlights: squares.map((square) => ({ square, kind: 'preview' })) });
  } else board.set(showBefore ? move.fenBefore : fen, {
    highlights: showBefore ? [] : highlights,
    arrows,
    badge: move && uci && !showBefore && !retrying ? { square: uci.slice(2, 4), classification: move.classification } : null,
  });

  $('btnReview').textContent = state.report ? 'Review again' : '★ Game Review';
  $('btnReview').classList.toggle('compact', Boolean(state.report));
  renderPlayers();
  renderEval();
  renderCoach();
  renderMoveList();
  renderSummary();
  renderGraph();
}

function renderPlayers() {
  const h = state.game.headers;
  const name = (c) => {
    const n = c === 'w' ? h.White : h.Black;
    const elo = c === 'w' ? h.WhiteElo : h.BlackElo;
    const turn = currentFen().split(' ')[1] === c ? ' •' : '';
    const acc = state.report && state.report.summary[c].accuracy;
    return `${n && n !== '?' ? n : c === 'w' ? 'White' : 'Black'}${elo ? ` (${elo})` : ''}${acc ? ` — ${acc.toFixed(1)}% accuracy` : ''}${turn}`;
  };
  $('playerTop').textContent = name(board.flipped ? 'w' : 'b');
  $('playerBottom').textContent = name(board.flipped ? 'b' : 'w');
}

function setEvalBar(whiteWin, text) {
  $('evalfill').style.height = `${whiteWin}%`;
  $('evalbar').classList.toggle('flipped', board.flipped);
  $('evaltext').textContent = text;
}

function renderEval() {
  const move = viewed();
  if (state.retry) return;
  if (state.branch) return setEvalBar(move.whiteWin, move.scoreText);
  if (state.report) {
    const p = state.report.positions[state.ply];
    return setEvalBar(p.whiteWin, p.scoreText);
  }
  setEvalBar(50, '–');
}

function renderCoach() {
  const box = $('coach');
  const move = viewed();
  const unsolved = state.retry && !state.retry.solved;
  $('lines').replaceChildren();
  $('btnRetry').hidden = !(move && !state.retry && !state.branch && RETRYABLE.includes(move.classification));
  $('btnKey').hidden = !(state.report && !state.retry && !state.branch);
  $('btnBack').hidden = !(state.branch || state.retry || state.preview);
  $('btnBack').textContent = state.preview ? 'Back to the position' : 'Back to game';

  if (state.retry && !state.retry.result) {
    const original = state.report.moves[state.retry.ply - 1];
    box.replaceChildren(speech(el('h2', { textContent: 'Find a better move' }),
      el('p', { textContent: `You played ${original.san} here. Make a stronger move on the board.` })));
    return;
  }

  if (!move) {
    const opening = state.report && state.report.opening;
    box.replaceChildren(speech(
      el('h2', { textContent: state.game.title }),
      el('p', {
        textContent: state.report
          ? `${opening ? `This was the ${opening}. ` : ''}Step through with the arrow keys, or jump between key moments. You can also try your own moves on the board.`
          : state.game.moves.length
            ? 'Run a game review and I will go through every move with you.'
            : 'Play a move on the board and I will tell you what I think of it.',
      }),
    ));
    if (!state.report) showPositionLines();
    return;
  }

  const number = `${move.moveNumber}${move.color === 'w' ? '.' : '...'} `;
  const text = move.explanation.headline;
  box.replaceChildren(...feedbackNodes(move, {
    headline: state.retry ? (state.retry.solved ? 'Solved! ' : 'Not quite. ') + text : number + text,
    subtitle: state.branch ? 'Your variation' : move.opening || `${move.color === 'w' ? 'White' : 'Black'} to move`,
    unsolved,
  }));
}

/** The verdict, explanation and alternatives for one judged move. */
function feedbackNodes(move, { headline, subtitle, unsolved = false }) {
  const e = move.explanation;
  const mover = move.color === 'w' ? 'White' : 'Black';
  const percent = (v) => Math.round(Math.max(0, Math.min(1, v)) * 100);
  const was = percent(move.pointsBefore);
  const now = percent(move.pointsBefore - move.pointsLost);

  const verdict = el('div', { className: `verdict c-${move.classification}` },
    badge(move.classification, 'large'),
    el('div', {}, el('h2', { textContent: headline }),
      el('small', { textContent: subtitle })),
    evalPill(move.scoreText));

  const reasons = (unsolved ? e.reasons.slice(0, 1) : e.reasons);
  const bubble = speech(
    ...reasons.map((t, i) => el('p', { className: i ? 'more' : 'lead', textContent: t })),
    e.tags.length && !unsolved ? el('div', { className: 'tags' }, ...e.tags.map((t) => el('span', { textContent: t }))) : null,
    unsolved ? el('p', { className: 'more', textContent: 'Try another move on the board.' }) : null,
  );

  const meter = el('div', { className: `meter c-${move.classification}` },
    el('div', { className: 'meter-text' },
      el('span', { textContent: `${mover}’s winning chances` }),
      el('b', { textContent: was === now ? `${now}%` : `▼ ${was - now}%: ${was}% before, ${now}% after` })),
    el('div', { className: 'track' },
      el('i', { className: 'kept', style: `width:${now}%` }),
      el('i', { className: 'lost', style: `width:${was - now}%` })),
    e.situation && !unsolved ? el('small', { textContent: e.situation }) : null);

  let better = null;
  if (e.best && !unsolved) {
    const show = el('button', { textContent: state.showBest ? 'Hide arrow' : 'Show on board' });
    show.onclick = () => { state.showBest = !state.showBest; state.preview = null; render(); };
    better = el('section', { className: 'card better' },
      el('header', {}, badge('best'), el('h3', { textContent: `Best was ${e.best.san}` }), show),
      e.best.why ? el('p', { textContent: `${e.best.why.charAt(0).toUpperCase()}${e.best.why.slice(1)}.` }) : null,
      lineRow(move.fenBefore, e.bestMoves, 'best'));
  }
  const next = e.replyMoves.length && !unsolved
    ? el('section', { className: 'card' }, el('h3', { textContent: 'What could happen next' }), lineRow(move.fenAfter, e.replyMoves, 'reply'))
    : null;

  // replaceChildren would print a null as the word "null".
  return [verdict, bubble, unsolved ? null : meter, better, next].filter(Boolean);
}

/** Engine lines for a position that has not been reviewed. */
async function showPositionLines() {
  if (state.busy) return;
  const token = state.token;
  const game = state.game;
  const fen = currentFen();
  try {
    const result = await window.api.analysePosition({ fen, ...options() });
    if (token !== state.token || game !== state.game || fen !== currentFen() || state.report) return;
    setEvalBar(result.whiteWin, result.scoreText);
    const draw = () => $('lines').replaceChildren(el('section', { className: 'card' },
      el('h3', { textContent: result.lines.length ? `Engine’s top choices, depth ${result.depth}` : 'The game is over in this position.' }),
      ...result.lines.map((l, n) => el('div', { className: 'engine-line' }, evalPill(l.scoreText), lineRow(fen, l.moves, `line${n}`)))));
    draw();
    if (state.showArrow && !state.preview && result.lines[0]) {
      board.options.arrows = [{ uci: result.lines[0].uci, kind: 'best' }];
      board.draw();
    }
  } catch (e) {
    setStatus(e.message, true);
  }
}

function renderMoveList() {
  const listNode = $('movelist');
  listNode.replaceChildren();
  if (!state.report) {
    listNode.append(el('p', { className: 'hint', textContent: state.game.moves.length ? `${state.game.moves.length} half-moves. Run Game Review to see them classified.` : 'No moves in this position.' }));
    return;
  }
  let row = null;
  state.report.moves.forEach((m, i) => {
    if (m.color === 'w' || !row) {
      row = el('li', {}, el('span', { className: 'num', textContent: `${m.moveNumber}.` }));
      if (m.color === 'b') row.append(el('span', { textContent: '…' }));
      listNode.append(row);
    }
    const button = el('button', { className: `move c-${m.classification}${state.ply === i + 1 && !state.branch ? ' current' : ''}` }, badge(m.classification), el('span', { textContent: m.san }), el('small', { textContent: m.scoreText }));
    button.onclick = () => goTo(i + 1);
    row.append(button);
    if (state.ply === i + 1) requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }));
  });
}

function renderSummary() {
  const box = $('tab-summary');
  if (!state.report) {
    return box.replaceChildren(speech(el('p', { textContent: 'Run a game review to see accuracy, move counts and an estimated rating.' })));
  }
  const { w, b } = state.report.summary;
  const h = state.report.headers;
  const pct = (v) => (v === null ? '–' : v.toFixed(1));
  const player = (side, data, name) => el('div', { className: `player-card ${side}` },
    el('div', { className: 'who' }, pieceIcon(side === 'white' ? 'wk' : 'bk'), el('span', { textContent: name })),
    el('strong', { textContent: pct(data.accuracy) }),
    el('small', { textContent: 'accuracy' }),
    el('div', { className: 'rating', textContent: data.estimatedRating ? `Played like ${data.estimatedRating}*` : data.rated ? 'Too short to rate' : 'Add a rating to estimate' }));
  const known = (n, fallback) => (n && n !== '?' ? n : fallback);

  const counts = el('table', { className: 'counts' });
  for (const [key, label] of Object.entries(state.labels)) {
    if (key === 'forced' && !w.counts[key] && !b.counts[key]) continue;
    const cell = (n) => el('td', { className: n ? '' : 'zero', textContent: n });
    const name = el('button', { textContent: label.name });
    const tr = el('tr', { className: `c-${key}` }, cell(w.counts[key]), el('th', {}, badge(key), name), cell(b.counts[key]));
    if (w.counts[key] || b.counts[key]) {
      tr.classList.add('clickable');
      tr.onclick = () => {
        const moves = state.report.moves;
        for (let step = 1; step <= moves.length; step++) {
          const i = (state.ply - 1 + step + moves.length) % moves.length;
          if (moves[i].classification === key) { showTab('coach'); return goTo(i + 1); }
        }
      };
    } else name.disabled = true;
    counts.append(tr);
  }

  const phases = el('table', { className: 'phases' });
  for (const phase of ['opening', 'middlegame', 'endgame']) {
    const cell = (v) => el('td', {}, v === null ? el('span', { className: 'zero', textContent: '–' }) : el('span', { className: 'bar', style: `--v:${v}%`, textContent: pct(v) }));
    phases.append(el('tr', {}, cell(w.phases[phase]), el('th', { textContent: phase[0].toUpperCase() + phase.slice(1) }), cell(b.phases[phase])));
  }

  box.replaceChildren(
    el('div', { className: 'players' }, player('white', w, known(h.White, 'White')), player('black', b, known(h.Black, 'Black'))),
    el('p', { className: 'opening', textContent: state.report.opening || 'Opening not in the book' }),
    counts,
    el('h3', { textContent: 'Accuracy by phase' }),
    phases,
    el('p', { className: 'hint', textContent: '*Their rating, moved up or down by how this game’s accuracy compares with what that rating usually scores. Very rough.' }),
  );
}

function renderGraph() {
  const canvas = $('graph');
  canvas.hidden = !state.report;
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.fillStyle = '#403d39';
  ctx.fillRect(0, 0, width, height);
  if (!state.report) return;
  const points = state.report.positions;
  const x = (i) => (i / Math.max(1, points.length - 1)) * width;
  const y = (win) => height - (win / 100) * height;
  ctx.beginPath();
  ctx.moveTo(0, height);
  points.forEach((p, i) => ctx.lineTo(x(i), y(p.whiteWin)));
  ctx.lineTo(width, height);
  ctx.fillStyle = '#e8e6e3';
  ctx.fill();
  ctx.fillStyle = '#8886';
  ctx.fillRect(0, height / 2, width, 1);
  const css = getComputedStyle(document.documentElement);
  state.report.moves.forEach((m, i) => {
    if (!KEY_MOMENTS.includes(m.classification)) return;
    ctx.beginPath();
    ctx.arc(x(i + 1), Math.max(5, Math.min(height - 5, y(points[i + 1].whiteWin))), 4, 0, Math.PI * 2);
    ctx.fillStyle = css.getPropertyValue(`--${m.classification}`);
    ctx.fill();
  });
  ctx.fillStyle = '#81b64c';
  ctx.fillRect(Math.min(width - 2, x(state.ply)), 0, 2, height);
}

function showTab(name) {
  for (const button of document.querySelectorAll('.tabs button')) button.classList.toggle('active', button.dataset.tab === name);
  for (const tab of document.querySelectorAll('.tab')) tab.hidden = tab.id !== `tab-${name}`;
}

function nextKeyMoment() {
  const moves = state.report.moves;
  const i = moves.findIndex((m, index) => index >= state.ply && KEY_MOMENTS.includes(m.classification));
  if (i === -1) return setStatus('No more key moments. Press Home to start again.');
  goTo(i + 1);
}

function exportPgn() {
  const r = state.report;
  const headers = { Event: '?', Site: '?', Date: '????.??.??', Round: '?', White: '?', Black: '?', Result: '*', ...r.headers };
  if (r.startFen !== START) Object.assign(headers, { SetUp: '1', FEN: r.startFen });
  headers.Annotator = r.engine;
  const clean = (s) => String(s).replace(/[{}]/g, '');
  const tags = Object.entries(headers).map(([k, v]) => `[${k} "${String(v).replace(/["\\]/g, '')}"]`).join('\n');
  const nags = { brilliant: '$3', great: '$1', inaccuracy: '$6', mistake: '$2', blunder: '$4' };
  const body = r.moves.map((m) => {
    const number = `${m.moveNumber}${m.color === 'w' ? '.' : '...'}`;
    return [number, m.san, nags[m.classification], `{ [%eval ${m.scoreText.replace('+', '').replace('M', '#')}] ${m.label.name}. ${clean(m.explanation.text.join(' '))} }`].filter(Boolean).join(' ');
  }).join('\n');
  return `${tags}\n\n${body} ${headers.Result}\n`;
}

// ---------- board editor ----------

let editorPieces = new Map();
let brush = 'wp';
const editor = new Board($('editorBoard'), {
  onSquare: (square, erase) => {
    if (!square) return;
    if (erase || brush === 'erase') editorPieces.delete(square);
    else editorPieces.set(square, brush);
    drawEditor();
  },
});

function editorFen() {
  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '';
    for (const f of 'abcdefgh') {
      const p = editorPieces.get(f + r);
      row += p ? (p[0] === 'w' ? p[1].toUpperCase() : p[1]) : '1';
    }
    rows.push(row.replace(/1+/g, (run) => run.length));
  }
  return rows.join('/');
}

function drawEditor() {
  editor.set(`${editorFen()} w - - 0 1`);
}

function buildPalette() {
  const ids = ['wk', 'wq', 'wr', 'wb', 'wn', 'wp', 'bk', 'bq', 'br', 'bb', 'bn', 'bp', 'erase'];
  $('palette').replaceChildren(...ids.map((id) => {
    const button = el('button', { className: id === brush ? 'toggled' : '', title: id === 'erase' ? 'Eraser' : id });
    if (id === 'erase') button.textContent = '⌫';
    else {
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 40 40');
      const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', `#${id}`);
      icon.append(use);
      button.append(icon);
    }
    button.onclick = () => { brush = id; buildPalette(); };
    return button;
  }));
}

// ---------- wiring ----------

$('btnImport').onclick = () => { $('importError').textContent = ''; $('importDialog').showModal(); };
$('btnCloseImport').onclick = () => $('importDialog').close();
$('btnPaste').onclick = async () => {
  $('importError').textContent = '';
  try {
    const text = await window.api.readClipboard();
    if (!text || !text.trim()) throw new Error('The clipboard has no text.');
    $('importText').value = text;
  } catch (e) {
    $('importError').textContent = e.message === 'The clipboard has no text.' ? e.message : 'The page could not read the clipboard. Press and hold in the box, then choose Paste.';
    $('importText').focus();
  }
};
// On a small screen the Game Review button sits in the top bar, which frees room for the coach.
const smallScreen = matchMedia('(max-width: 820px), (max-height: 560px)');
const placeReviewButton = () => {
  const actions = document.querySelector('.actions');
  if (smallScreen.matches) $('btnMore').after(actions);
  else $('progress').before(actions);
};
smallScreen.addEventListener('change', placeReviewButton);
placeReviewButton();
$('btnMore').onclick = () => {
  const open = $('moreTools').classList.toggle('open');
  $('btnMore').setAttribute('aria-expanded', String(open));
};
$('btnLoadText').onclick = () => {
  const text = $('importText').value.trim();
  runImport(/^(https?:\/\/)?(www\.)?(lichess\.org|chess\.com)\/\S+$/i.test(text) ? window.api.importUrl(text) : window.api.importText(text));
};
$('btnLoadFile').onclick = () => runImport(window.api.openFile());
$('btnSample').onclick = () => runImport(window.api.importText(SAMPLE));
$('btnFetch').onclick = async () => {
  $('btnFetch').disabled = true;
  await runImport(window.api.importUser($('site').value, $('username').value));
  $('btnFetch').disabled = false;
};
$('gameList').onchange = (e) => selectGame(Number(e.target.value));
$('btnReview').onclick = startReview;
$('btnCancel').onclick = () => window.api.cancelReview();
$('btnFlip').onclick = () => { board.flipped = !board.flipped; render(); };
$('btnArrow').onclick = () => { state.showArrow = !state.showArrow; $('btnArrow').classList.toggle('toggled', state.showArrow); render(); };
$('btnRetry').onclick = () => { state.token++; state.showBest = false; state.preview = null; state.retry = { ply: state.ply }; render(); };
$('btnKey').onclick = nextKeyMoment;
$('btnBack').onclick = () => {
  if (state.preview) { state.preview = null; return render(); }
  goTo(state.retry ? state.retry.ply : state.branch.fromPly);
};
$('btnExport').onclick = async () => {
  try {
    if (await window.api.exportPgn(exportPgn())) setStatus('Saved the annotated PGN.');
  } catch (e) {
    setStatus(e.message, true);
  }
};
function showEngine() {
  $('btnEngine').textContent = `Engine: ${window.api.engine().kind === 'strong' ? 'Strong' : 'Fast'}`;
}
$('btnEngine').onclick = () => {
  $('engineError').textContent = '';
  $('engineProgress').hidden = true;
  document.querySelector(`input[name=engine][value=${window.api.engine().kind}]`).checked = true;
  $('mobileNote').hidden = !window.api.isMobile();
  $('engineDialog').showModal();
};
$('engineCancel').onclick = () => $('engineDialog').close();
$('engineSave').onclick = async () => {
  const kind = document.querySelector('input[name=engine]:checked').value;
  if (kind === window.api.engine().kind) return $('engineDialog').close();
  $('engineSave').disabled = true;
  $('engineProgress').hidden = false;
  $('engineProgress').removeAttribute('value');
  try {
    const chosen = await window.api.setEngine(kind, (done, total) => {
      if (total) { $('engineProgress').max = total; $('engineProgress').value = done; }
    });
    $('engineDialog').close();
    setStatus(`Now using ${chosen.label}.`);
    showEngine();
  } catch (e) {
    $('engineError').textContent = e.message;
  } finally {
    $('engineSave').disabled = false;
    $('engineProgress').hidden = true;
  }
};
showEngine();

// Where the source code and the desktop app live, when the site is on GitHub Pages.
// ?repo=owner/name points the links elsewhere, for trying it out.
const repoName = (() => {
  const given = new URLSearchParams(location.search).get('repo');
  if (/^[\w.-]+\/[\w.-]+$/.test(given || '')) return given;
  const match = location.hostname.match(/^([^.]+)[.]github[.]io$/);
  const repo = location.pathname.split('/')[1];
  return match && repo ? `${match[1]}/${repo}` : null;
})();
if (repoName) {
  $('sourceCode').href = `https://github.com/${repoName}`;
  $('sourceCode').hidden = false;
  $('btnDesktop').href = `https://github.com/${repoName}/releases/latest`;
  // The desktop app is Windows only, so it is no use on a phone.
  $('btnDesktop').hidden = window.api.isMobile();
  // Go straight to the Windows installer when a release has one.
  fetch(`https://api.github.com/repos/${repoName}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((release) => {
      const asset = release && (release.assets || []).find((a) => /setup.*[.]exe$/i.test(a.name)) || (release && (release.assets || []).find((a) => /[.]exe$/i.test(a.name)));
      if (!asset) return;
      $('btnDesktop').href = asset.browser_download_url;
      $('btnDesktop').title = `Windows app, ${release.tag_name}, ${Math.round(asset.size / 1e6)} MB. Windows may warn that it is from an unknown publisher.`;
      $('btnDesktop').removeAttribute('target');
    })
    .catch(() => {}); // the link to the releases page stays
}

$('btnEditor').onclick = () => {
  editorPieces = placementToMap(state.game ? currentFen() : START);
  $('editorTurn').value = state.game ? currentFen().split(' ')[1] : 'w';
  $('editorError').textContent = '';
  buildPalette();
  drawEditor();
  $('editorDialog').showModal();
};
$('editorStart').onclick = () => { editorPieces = placementToMap(START); drawEditor(); };
$('editorClear').onclick = () => { editorPieces = new Map(); drawEditor(); };
$('editorCancel').onclick = () => $('editorDialog').close();
$('editorUse').onclick = async () => {
  try {
    // Send only placement and side to move; castling rights are inferred.
    const [placement, turn] = [editorFen(), $('editorTurn').value];
    const result = await window.api.importText(`${placement} ${turn}`);
    $('editorDialog').close();
    loadImport(result);
  } catch (e) {
    $('editorError').textContent = e.message;
  }
};

for (const button of document.querySelectorAll('[data-nav]')) button.onclick = () => state.game && navigate(button.dataset.nav);
for (const button of document.querySelectorAll('.tabs button')) button.onclick = () => showTab(button.dataset.tab);

$('graph').onclick = (e) => {
  if (!state.report) return;
  const box = e.currentTarget.getBoundingClientRect();
  showTab('coach');
  goTo(Math.round(((e.clientX - box.left) / box.width) * (state.report.positions.length - 1)));
};

document.addEventListener('keydown', (e) => {
  if (!state.game || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
  const nav = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'start', End: 'end' }[e.key];
  if (nav) { e.preventDefault(); document.activeElement.blur(); navigate(nav); }
  if (e.key === 'f') $('btnFlip').click();
  if (e.key === 'b') $('btnArrow').click();
});

document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file) runImport(window.api.dropFile(file));
  else if (e.dataTransfer.getData('text')) runImport(window.api.importText(e.dataTransfer.getData('text')));
});

window.api.onProgress(({ done, total, stage }) => {
  $('progress').max = total;
  $('progress').value = done;
  setStatus(stage === 'verify' ? `Double-checking sharp moments: ${done} of ${total}…` : `Analysing position ${done} of ${total}…`);
});

// Every script must have run before the first position is drawn.
const scriptsLoaded = new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve));
(async () => {
  await scriptsLoaded;
  const { sprite, labels } = await window.api.assets();
  state.labels = labels;
  const doc = new DOMParser().parseFromString(sprite, 'image/svg+xml');
  const holder = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  holder.append(document.importNode(doc.documentElement, true));
  $('sprite').replaceChildren(holder);
  // `hidden` would stop <use> references from painting, so park it off-screen.
  $('sprite').hidden = false;
  $('sprite').className = 'offscreen';
  loadImport(await window.api.importText(START));
  setStatus('Import a game to begin.');
})().catch((e) => setStatus(e.message, true));
