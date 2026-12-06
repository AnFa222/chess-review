'use strict';
/* Play on from any position, against the computer or both sides, with feedback
 * on every move. Shares the page's state and helpers with app.js. */
/* global $, el, state, board, speech, badge, evalPill, options, ratingFor, render, goTo, selectGame,
   startReview, showTab, setStatus, setEvalBar, renderPlayers, renderMoveList, renderSummary, renderGraph,
   feedbackNodes, currentFen, choosePromotion, placementToMap */

const sideName = (c) => (c === 'w' ? 'White' : 'Black');
const turnOf = (fen) => fen.split(' ')[1];

const playFen = () => (state.play.nodes.length ? state.play.nodes.at(-1).fen : state.play.startFen);
const playOver = () => (state.play.nodes.length ? state.play.nodes.at(-1).over : state.play.startOver);
const thinkingAboutYou = () => state.pending && state.pending.token === state.token;

function yourTurn() {
  const p = state.play;
  return !p.thinking && !playOver() && (p.opponent === 'self' || turnOf(playFen()) === p.color);
}

/** Leave play mode, putting the board back the way round it was. */
function endPlay() {
  if (!state.play) return;
  board.flipped = state.play.wasFlipped;
  state.play = null;
}

function openPlayDialog() {
  if (!state.game || state.busy) return;
  $('playColor').value = turnOf(board.fen);
  $('playDialog').showModal();
}

async function startPlay() {
  $('playDialog').close();
  // Start from whatever is on the board, including a point along an engine line.
  let fen = currentFen();
  try {
    if (state.preview) fen = await window.api.position(state.preview.from, state.preview.ucis);
    else if (state.showBest) fen = board.fen; // the position before the move
    const startOver = await window.api.gameOver(fen, []);
    state.token++;
    const returnPly = state.play ? state.play.returnPly : state.ply;
    endPlay(); // starting again from within a game
    state.play = {
      startFen: fen,
      startOver,
      nodes: [],
      opponent: $('playOpponent').value,
      color: $('playColor').value,
      level: $('playLevel').value,
      thinking: false,
      hint: null,
      returnPly,
      wasFlipped: board.flipped,
    };
    state.branch = null;
    state.retry = null;
    state.preview = null;
    state.showBest = false;
    if (state.play.opponent === 'computer') board.flipped = state.play.color === 'b';
    setStatus('');
    showTab('coach');
    render();
    computerIfDue();
  } catch (e) {
    setStatus(e.message, true);
  }
}

async function computerIfDue() {
  const p = state.play;
  if (!p || p.opponent !== 'computer' || playOver() || turnOf(playFen()) === p.color) return;
  const token = state.token;
  p.thinking = true;
  render();
  try {
    const moves = p.nodes.map((n) => n.uci);
    // A short pause, so your move is seen before the answer arrives.
    const [reply] = await Promise.all([window.api.reply(p.startFen, moves, p.level), new Promise((r) => setTimeout(r, 450))]);
    if (state.play !== p || state.token !== token) return;
    p.thinking = false;
    p.nodes.push({ ...reply, by: 'computer' });
    state.preview = null;
    state.showBest = false;
    render();
  } catch (e) {
    if (state.play !== p || state.token !== token) return;
    p.thinking = false;
    render();
    setStatus(e.message, true);
  }
}

async function playMove(from, to) {
  const p = state.play;
  if (state.busy || thinkingAboutYou()) return;
  if (state.preview || state.showBest) {
    state.preview = null;
    state.showBest = false;
    return render();
  }
  if (!yourTurn()) return;
  const fen = playFen();
  const piece = placementToMap(fen).get(from);
  let uci = from + to;
  if (piece && piece[1] === 'p' && (to[1] === '8' || to[1] === '1')) {
    const choice = await choosePromotion(piece[0]);
    if (!choice) return;
    uci += choice;
  }
  const played = await window.api.tryMove(fen, uci);
  if (state.play !== p || fen !== playFen()) return;
  if (!played) return setStatus('That move is not legal.', true);

  const token = ++state.token;
  state.pending = { token, fen: played, uci };
  p.hint = null;
  setStatus('');
  render();
  const previous = p.nodes.at(-1);
  try {
    const [result, over] = await Promise.all([
      window.api.analyseMove({
        fen, uci, ...options(), rating: ratingFor(turnOf(fen)),
        previousUci: previous && previous.uci,
        previousFen: previous && (p.nodes.length > 1 ? p.nodes.at(-2).fen : p.startFen),
      }),
      window.api.gameOver(p.startFen, [...p.nodes.map((n) => n.uci), uci]),
    ]);
    if (state.play !== p || state.token !== token) return;
    state.pending = null;
    p.nodes.push({ fen: result.fenAfter, uci, san: result.san, over, result, by: 'you' });
    showTab('coach');
    render();
    computerIfDue();
  } catch (e) {
    if (state.play !== p || state.token !== token) return;
    state.pending = null;
    render();
    setStatus(e.message, true);
  }
}

/** Undo your last move, along with any answer to it. */
function takeBack() {
  const p = state.play;
  if (!p.nodes.some((n) => n.by === 'you') && !thinkingAboutYou()) return;
  state.token++;
  p.thinking = false;
  p.hint = null;
  state.preview = null;
  state.showBest = false;
  if (state.pending) state.pending = null; // the move was still being judged
  else if (p.opponent === 'self') p.nodes.pop();
  else p.nodes.splice(p.nodes.map((n) => n.by).lastIndexOf('you'));
  setStatus('');
  render();
}

async function showHint() {
  const p = state.play;
  if (!yourTurn() || thinkingAboutYou()) return;
  const token = state.token;
  const fen = playFen();
  try {
    const result = await window.api.analysePosition({ fen, ...options() });
    if (state.play !== p || state.token !== token || !result.lines[0]) return;
    p.hint = { uci: result.lines[0].uci, san: result.lines[0].moves[0].label, fen };
    state.preview = null;
    state.showBest = false;
    render();
  } catch (e) {
    setStatus(e.message, true);
  }
}

/** Turn what has been played into a game and run the full review on it. */
function reviewPlayed() {
  const p = state.play;
  const name = (c) => (p.opponent === 'self' ? sideName(c) : c === p.color ? 'You' : 'Computer');
  const played = { headers: { White: name('w'), Black: name('b') }, startFen: p.startFen, moves: p.nodes.map((n) => n.uci), title: `Played from a position (${p.nodes.length} half-moves)` };
  state.games = [...state.games, played];
  $('gameList').replaceChildren(...state.games.map((g, i) => el('option', { value: i, textContent: g.title })));
  $('gameList').hidden = state.games.length < 2;
  $('gameList').value = state.games.length - 1;
  selectGame(state.games.length - 1);
  startReview();
}

function renderPlay() {
  const p = state.play;
  const last = p.nodes.at(-1);
  const judged = [...p.nodes].reverse().find((n) => n.result);
  const move = judged ? judged.result : null;
  const pending = thinkingAboutYou() ? state.pending : null;
  const squares = (uci, kind) => [uci.slice(0, 2), uci.slice(2, 4)].map((square) => ({ square, kind }));
  const hint = p.hint && p.hint.fen === playFen() ? p.hint : null;

  if (state.preview) board.set(state.preview.fen, { highlights: squares(state.preview.uci, 'preview') });
  else if (state.showBest && move) board.set(move.fenBefore, { arrows: [{ uci: move.bestUci, kind: 'suggest' }] });
  else if (pending) board.set(pending.fen, { highlights: squares(pending.uci, 'last') });
  else {
    board.set(playFen(), {
      highlights: last ? squares(last.uci, last.result ? `c-${last.result.classification}` : 'last') : [],
      arrows: hint ? [{ uci: hint.uci, kind: 'suggest' }] : [],
      badge: last && last.result ? { square: last.uci.slice(2, 4), classification: last.result.classification } : null,
    });
  }

  $('btnReview').textContent = state.report ? 'Review again' : '★ Game Review';
  renderPlayers();
  if (move) setEvalBar(move.whiteWin, move.scoreText);
  else setEvalBar(50, '–');

  const turn = sideName(turnOf(playFen()));
  const title = playOver() || (pending ? 'Judging your move…' : p.thinking ? 'Computer is thinking…' : p.opponent === 'self' ? `${turn} to move` : 'Your move');
  const said = [];
  if (last && last.by === 'computer') said.push(el('p', { className: 'lead', textContent: `The computer played ${last.san}.` }));
  if (hint) said.push(el('p', { className: 'more', textContent: `Hint: consider ${hint.san}.` }));
  if (!said.length) {
    said.push(el('p', { textContent: p.nodes.length ? 'Your last move is judged below.' : 'Make a move on the board and I will tell you what I think of it.' }));
  }

  const button = (text, action, enabled) => {
    const node = el('button', { textContent: text, disabled: !enabled });
    node.onclick = action;
    return node;
  };
  const controls = el('div', { className: 'play-controls' },
    button('↶ Take back', takeBack, Boolean(pending) || p.nodes.some((n) => n.by === 'you')),
    button('Hint', showHint, yourTurn() && !pending),
    button('Review these moves', reviewPlayed, p.nodes.length > 0 && !pending),
    button('Stop', () => goTo(p.returnPly), true));

  let number = Number(p.startFen.split(' ')[5]);
  let colour = turnOf(p.startFen);
  const sheet = p.nodes.map((n, i) => {
    const prefix = colour === 'w' ? `${number}. ` : i === 0 ? `${number}... ` : '';
    if (colour === 'b') number++;
    colour = colour === 'w' ? 'b' : 'w';
    return el('span', { className: `played${n.result ? ` c-${n.result.classification}` : ''}` }, prefix, n.result ? badge(n.result.classification) : null, n.san);
  });

  const feedback = move && !pending
    ? feedbackNodes(move, { headline: `${move.moveNumber}${move.color === 'w' ? '.' : '...'} ${move.explanation.headline}`, subtitle: p.opponent === 'self' ? `${sideName(move.color)}'s move` : 'Your move' })
    : [];
  $('coach').replaceChildren(...[
    speech(el('h2', { textContent: title }), ...said),
    controls,
    sheet.length ? el('div', { className: 'sheet' }, ...sheet) : null,
    ...feedback,
  ].filter(Boolean));
  $('lines').replaceChildren();
  $('btnRetry').hidden = true;
  $('btnKey').hidden = true;
  $('btnBack').hidden = !state.preview;
  $('btnBack').textContent = 'Back to the position';
  renderMoveList();
  renderSummary();
  renderGraph();
}

$('btnPlay').onclick = openPlayDialog;
$('playStart').onclick = startPlay;
$('playCancel').onclick = () => $('playDialog').close();
$('playOpponent').onchange = () => { $('playAgainst').hidden = $('playOpponent').value !== 'computer'; };
