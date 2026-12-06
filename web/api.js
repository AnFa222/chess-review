'use strict';
// What the desktop app does in its main process, done in the page instead.
// Exposes the same `window.api` the interface already uses.

const { Chess } = require('chess.js');
const { UciEngine, EnginePool, ENGINES, defaultPoolSize, isMobile, download } = require('./engine');
const { reviewGame, evaluateMove, terminalAnalysis } = require('../core/review');
const importers = require('../core/importers');
const { formatScore, expectedPoints } = require('../core/scoring');
const { lineMoves } = require('../core/explain');
const { LABELS } = require('../core/classify');
const { playUci, toUci } = require('../core/tactics');
const { chooseReply, replayMoves, gameOver } = require('../core/play');

const MAX_FILE_BYTES = 5 * 1024 * 1024;

let kind = 'fast';
try {
  if (localStorage.getItem('engine') === 'strong') kind = 'strong';
} catch {
  // Storage can be blocked; the fast engine is the default anyway.
}
let live = null; // one engine for exploring, so it never waits on a review
let review = null; // AbortController of the running review
let onProgress = () => {};

const depthOf = (value) => Math.min(24, Math.max(6, Number(value) || 14));
const ratingOf = (value) => (Number(value) >= 100 ? Math.min(3500, Number(value)) : undefined);

async function getLive() {
  if (!live) {
    const engine = new UciEngine({ kind, hash: 32 });
    live = engine.start().then(() => engine).catch((e) => { engine.quit(); live = null; throw e; });
  }
  return live;
}

async function shutdownEngines() {
  if (review) review.abort();
  const old = live;
  live = null;
  if (old) await old.then((e) => e.quit(), () => {});
}

function readChosenFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pgn,.fen,.epd,.txt,text/plain';
    input.onchange = () => resolve(input.files[0] || null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function importFile(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error('File is larger than 5 MB. Split it into smaller files.');
  return importers.importText(await file.text());
}

window.api = {
  async assets() {
    const response = await fetch('pieces/standard.svg');
    if (!response.ok) throw new Error('Could not load the piece set');
    return { sprite: await response.text(), labels: LABELS };
  },
  async importText(text) { return importers.importText(text); },
  async readClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('Clipboard not available');
    return navigator.clipboard.readText();
  },
  async importUrl(url) { return importers.importUrl(url); },
  async importUser(site, username) { return importers.importUser(site, username); },
  async openFile() {
    const file = await readChosenFile();
    return file ? importFile(file) : null;
  },
  async dropFile(file) { return importFile(file); },

  async review({ game, depth, ratingW, ratingB }) {
    if (review) review.abort();
    const controller = new AbortController();
    review = controller;
    // Engines live only as long as the review, so their memory is given back.
    const engines = new EnginePool({ kind, size: defaultPoolSize({ kind, positions: game.moves.length + 1 }) });
    try {
      await engines.start();
      return await reviewGame(game, engines, {
        depth: depthOf(depth),
        ratings: { w: ratingOf(ratingW), b: ratingOf(ratingB) },
        signal: controller.signal,
        onProgress: (done, total, stage) => onProgress({ done, total, stage }),
      });
    } catch (e) {
      if (controller.signal.aborted) return null;
      throw e;
    } finally {
      engines.quit();
      if (review === controller) review = null;
    }
  },
  async cancelReview() {
    if (review) review.abort();
  },
  onProgress(fn) { onProgress = fn; },

  async analysePosition({ fen, depth }) {
    const chess = new Chess(fen);
    const analysis = terminalAnalysis(chess) || (await (await getLive()).analyze(fen, { depth: depthOf(depth), multipv: 3 }));
    return {
      score: analysis.lines[0].score,
      scoreText: formatScore(analysis.lines[0].score),
      whiteWin: expectedPoints(analysis.lines[0].score, 'w') * 100,
      depth: analysis.depth,
      lines: analysis.lines.filter((l) => l.pv.length).map((l) => ({ scoreText: formatScore(l.score), uci: l.pv[0], moves: lineMoves(fen, l.pv, 6) })),
    };
  },
  async analyseMove({ fen, uci, depth, rating, previousFen, previousUci }) {
    const result = await evaluateMove(await getLive(), { fen, uci, depth: depthOf(depth), rating: ratingOf(rating), previousFen, previousUci });
    result.whiteWin = expectedPoints(result.score, 'w') * 100;
    delete result.after;
    return result;
  },
  async tryMove(fen, uci) {
    const chess = new Chess(fen);
    return playUci(chess, uci) ? chess.fen() : null;
  },
  async targets(fen, square) {
    return [...new Set(new Chess(fen).moves({ square, verbose: true }).map((m) => m.to))];
  },

  async gameOver(startFen, moves) { return gameOver(replayMoves(startFen, moves)); },
  async position(fen, moves) { return replayMoves(fen, moves).fen(); },
  async reply(startFen, moves, level) {
    const chess = replayMoves(startFen, moves);
    const uci = await chooseReply(await getLive(), chess.fen(), level);
    const move = playUci(chess, uci);
    return { uci: toUci(move), san: move.san, fen: chess.fen(), over: gameOver(chess) };
  },

  isMobile() { return isMobile(); },

  /** Which engine is in use, and what each costs. */
  engine() {
    return { kind, label: ENGINES[kind].label };
  },
  async setEngine(next, onDownload) {
    if (!ENGINES[next]) throw new Error('Unknown engine');
    // Fetch it first, so a failed download leaves the working engine in place.
    await download(next, onDownload);
    await shutdownEngines();
    kind = next;
    try {
      localStorage.setItem('engine', next);
    } catch {
      // Not remembered across visits, which is fine.
    }
    return { kind, label: ENGINES[kind].label };
  },

  async exportPgn(pgn) {
    const url = URL.createObjectURL(new Blob([String(pgn)], { type: 'application/x-chess-pgn' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'reviewed-game.pgn';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  },
};
