'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, args) {
  const reply = await ipcRenderer.invoke(channel, args);
  if (reply.error) throw new Error(reply.error);
  return reply.value;
}

contextBridge.exposeInMainWorld('api', {
  assets: () => call('app:assets'),
  importText: (text) => call('import:text', { text }),
  readClipboard: () => call('clipboard:read'),
  importUrl: (url) => call('import:url', { url }),
  importUser: (site, username) => call('import:user', { site, username }),
  openFile: () => call('import:file'),
  // Only files the user actually dropped can be resolved to a path.
  dropFile: (file) => call('import:file', { filePath: webUtils.getPathForFile(file) }),
  review: (args) => call('review:start', args),
  cancelReview: () => call('review:cancel'),
  onProgress: (fn) => ipcRenderer.on('review:progress', (_e, p) => fn(p)),
  analysePosition: (args) => call('analyse:position', args),
  analyseMove: (args) => call('analyse:move', args),
  tryMove: (fen, uci) => call('move:try', { fen, uci }),
  targets: (fen, square) => call('move:targets', { fen, square }),
  reply: (startFen, moves, level) => call('play:reply', { startFen, moves, level }),
  gameOver: (startFen, moves) => call('play:over', { startFen, moves }),
  position: (fen, moves) => call('play:position', { fen, moves }),
  chooseEngine: () => call('engine:choose'),
  resetEngine: () => call('engine:reset'),
  exportPgn: (pgn) => call('export:pgn', { pgn }),
});
