'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');

test('the site builds with everything the page loads', () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build.js')], { stdio: 'pipe' });
  const site = path.join(root, 'site');
  for (const file of ['favicon.ico', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'index.html', 'review.js', 'app.js', 'board.js', 'play.js', 'styles.css', 'pieces/standard.svg', 'NOTICE.txt',
    'engine/stockfish-19-lite-single.js', 'engine/stockfish-19-lite-single.wasm', 'engine/stockfish-19-single.js', 'engine/stockfish-19-single.wasm']) {
    assert.ok(fs.existsSync(path.join(site, file)), file);
  }
  const html = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
  for (const script of html.match(/src="[^"]+\.js"/g)) assert.ok(fs.existsSync(path.join(site, script.slice(5, -1))), script);
});

test('the packed review code reviews a game without any browser engine', async () => {
  const window = { localStorage: { getItem: () => null } };
  const sandbox = { window, localStorage: window.localStorage, navigator: { hardwareConcurrency: 8 }, document: {}, fetch: () => { throw new Error('no network'); }, console, setTimeout, clearTimeout, URL, Blob: class {}, AbortController, AbortSignal };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'site', 'review.js'), 'utf8'), sandbox);
  const { api } = window;
  const { games } = await api.importText('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
  assert.strictEqual(games[0].moves.length, 6);
  assert.strictEqual(await api.tryMove(games[0].startFen, 'e2e5'), null);
  assert.strictEqual(JSON.stringify((await api.targets(games[0].startFen, 'g1')).sort()), JSON.stringify(['f3', 'h3']));
  assert.match(await api.gameOver(games[0].startFen, ['f2f3', 'e7e5', 'g2g4', 'd8h4']), /Black wins/);
});

test('phones are recognised, and the page is built to scale down', () => {
  const load = (userAgent) => {
    const window = { localStorage: { getItem: () => null } };
    const sandbox = { window, localStorage: window.localStorage, navigator: { userAgent, hardwareConcurrency: 8, maxTouchPoints: 5, platform: 'Linux armv8l' }, document: {}, console, setTimeout, clearTimeout, URL, Blob: class {}, AbortController, AbortSignal };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'site', 'review.js'), 'utf8'), sandbox);
    return window.api;
  };
  assert.strictEqual(load('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148').isMobile(), true);
  assert.strictEqual(load('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36').isMobile(), false);
  const html = fs.readFileSync(path.join(root, 'site', 'index.html'), 'utf8');
  assert.match(html, /name="viewport" content="width=device-width/);
  assert.match(fs.readFileSync(path.join(root, 'site', 'styles.css'), 'utf8'), /@media \(max-width: 820px\)/);
});
