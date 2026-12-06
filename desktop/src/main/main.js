'use strict';

const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { Chess } = require('chess.js');

const { EnginePool, UciEngine, defaultPoolSize } = require('../core/uci');
const { reviewGame, evaluateMove, terminalAnalysis } = require('../core/review');
const importers = require('../core/importers');
const { formatScore, expectedPoints } = require('../core/scoring');
const { lineMoves } = require('../core/explain');
const { LABELS } = require('../core/classify');
const { playUci, toUci } = require('../core/tactics');
const { chooseReply, replayMoves, gameOver } = require('../core/play');

const MAX_FILE_BYTES = 5 * 1024 * 1024;

let window = null;
let enginePath = ''; // empty = bundled Stockfish
let live = null; // separate engine for exploring, so it never waits on a review
let review = null; // AbortController of the running review

async function getLive() {
  if (!live) {
    const engine = new UciEngine({ enginePath, hash: 64 });
    live = engine.start().catch((e) => { engine.quit(); live = null; throw e; });
  }
  return live;
}

async function shutdownEngines() {
  if (review) review.abort();
  const old = live;
  live = null;
  if (old) await old.then((e) => e.quit(), () => {});
}

const depthOf = (value) => Math.min(24, Math.max(6, Number(value) || 14));
const ratingOf = (value) => (Number(value) >= 100 ? Math.min(3500, Number(value)) : undefined);

/** IPC errors travel as data so the UI gets a clean message. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, args) => {
    if (!window || event.sender !== window.webContents) return { error: 'Unknown sender' };
    try {
      return { value: await fn(args || {}) };
    } catch (e) {
      return { error: e.message || String(e) };
    }
  });
}

handle('app:assets', async () => {
  const sprite = require.resolve('cm-chessboard/assets/pieces/standard.svg');
  return { sprite: await fs.readFile(sprite, 'utf8'), labels: LABELS };
});

handle('clipboard:read', () => clipboard.readText());

handle('import:text', ({ text }) => importers.importText(text));
handle('import:url', ({ url }) => importers.importUrl(url));
handle('import:user', ({ site, username }) => importers.importUser(site, username));

handle('import:file', async ({ filePath }) => {
  let target = filePath;
  if (!target) {
    const picked = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: [{ name: 'Chess files', extensions: ['pgn', 'fen', 'epd', 'txt'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (picked.canceled) return null;
    target = picked.filePaths[0];
  }
  const info = await fs.stat(target);
  if (info.size > MAX_FILE_BYTES) throw new Error('File is larger than 5 MB. Split it into smaller files.');
  return importers.importText(await fs.readFile(target, 'utf8'));
});

handle('review:start', async ({ game, depth, ratingW, ratingB }) => {
  if (review) review.abort();
  const controller = new AbortController();
  review = controller;
  // Engines live only as long as the review, so their memory is given back.
  const engines = new EnginePool({ size: defaultPoolSize({ positions: game.moves.length + 1 }), enginePath });
  try {
    await engines.start();
    return await reviewGame(game, engines, {
      depth: depthOf(depth),
      ratings: { w: ratingOf(ratingW), b: ratingOf(ratingB) },
      signal: controller.signal,
      onProgress: (done, total, stage) => window && window.webContents.send('review:progress', { done, total, stage }),
    });
  } catch (e) {
    if (controller.signal.aborted) return null;
    throw e;
  } finally {
    engines.quit();
    if (review === controller) review = null;
  }
});

handle('review:cancel', () => {
  if (review) review.abort();
});

handle('analyse:position', async ({ fen, depth }) => {
  const chess = new Chess(fen);
  const analysis = terminalAnalysis(chess) || (await (await getLive()).analyze(fen, { depth: depthOf(depth), multipv: 3 }));
  return {
    score: analysis.lines[0].score,
    scoreText: formatScore(analysis.lines[0].score),
    whiteWin: expectedPoints(analysis.lines[0].score, 'w') * 100,
    depth: analysis.depth,
    lines: analysis.lines.filter((l) => l.pv.length).map((l) => ({ scoreText: formatScore(l.score), uci: l.pv[0], moves: lineMoves(fen, l.pv, 6) })),
  };
});

handle('play:over', ({ startFen, moves }) => gameOver(replayMoves(startFen, moves)));

handle('play:position', ({ fen, moves }) => replayMoves(fen, moves).fen());

handle('play:reply', async ({ startFen, moves, level }) => {
  const chess = replayMoves(startFen, moves);
  const uci = await chooseReply(await getLive(), chess.fen(), level);
  const move = playUci(chess, uci);
  return { uci: toUci(move), san: move.san, fen: chess.fen(), over: gameOver(chess) };
});

// The squares the piece on `square` may legally move to.
handle('move:targets', ({ fen, square }) => [...new Set(new Chess(fen).moves({ square, verbose: true }).map((m) => m.to))]);

// The position after a move, or null if the move is not legal.
handle('move:try', ({ fen, uci }) => {
  const chess = new Chess(fen);
  return playUci(chess, uci) ? chess.fen() : null;
});

handle('analyse:move', async ({ fen, uci, depth, rating, previousFen, previousUci }) => {
  const result = await evaluateMove(await getLive(), { fen, uci, depth: depthOf(depth), rating: ratingOf(rating), previousFen, previousUci });
  result.whiteWin = expectedPoints(result.score, 'w') * 100;
  delete result.after;
  return result;
});

handle('engine:choose', async () => {
  const picked = await dialog.showOpenDialog(window, {
    title: 'Choose a UCI engine, e.g. a native Stockfish executable',
    properties: ['openFile'],
  });
  if (picked.canceled) return null;
  const candidate = picked.filePaths[0];
  const probe = new UciEngine({ enginePath: candidate });
  try {
    await probe.start();
  } finally {
    probe.quit();
  }
  await shutdownEngines();
  enginePath = candidate;
  return { name: probe.name };
});

handle('engine:reset', async () => {
  await shutdownEngines();
  enginePath = '';
});

handle('export:pgn', async ({ pgn }) => {
  const picked = await dialog.showSaveDialog(window, { defaultPath: 'reviewed-game.pgn', filters: [{ name: 'PGN', extensions: ['pgn'] }] });
  if (picked.canceled) return false;
  await fs.writeFile(picked.filePath, String(pgn), 'utf8');
  return true;
});

function createWindow() {
  window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 980,
    minHeight: 660,
    backgroundColor: '#262421',
    autoHideMenuBar: true,
    title: 'Chess Review',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (e) => e.preventDefault());
  window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  window.on('closed', () => { window = null; });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', async () => {
  await shutdownEngines();
  app.quit();
});
