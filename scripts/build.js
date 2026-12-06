'use strict';
// Builds the static site into site/: `npm run build`.
// The review code is written as Node modules, so it is packed into one script
// with a tiny module loader; no bundler is needed.

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const site = path.join(root, 'site');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(path.join(site, to)), { recursive: true });
  fs.copyFileSync(path.join(root, from), path.join(site, to));
};

fs.rmSync(site, { recursive: true, force: true });
fs.mkdirSync(site, { recursive: true });

// ---- the script
const modules = {};
for (const file of fs.readdirSync(path.join(root, 'core'))) {
  const id = `core/${file}`;
  modules[id] = file.endsWith('.json') ? `module.exports = ${read('core', file)};` : read('core', file);
}
for (const file of ['api.js', 'engine.js']) modules[`web/${file}`] = read('web', file);
modules['chess.js'] = fs.readFileSync(path.join(root, 'node_modules', 'chess.js', 'dist', 'cjs', 'chess.js'), 'utf8');

const bodies = Object.entries(modules).map(([id, code]) => `${JSON.stringify(id)}: function (module, exports, require) {\n${code}\n}`);
const loader = `
var cache = {};
function resolve(from, name) {
  if (name[0] !== '.') return name;
  var parts = from.split('/').slice(0, -1).concat(name.split('/')), out = [];
  parts.forEach(function (p) { if (p === '..') out.pop(); else if (p !== '.') out.push(p); });
  return out.join('/');
}
function load(id) {
  var found = [id, id + '.js', id + '.json'].filter(function (x) { return defs[x]; })[0];
  if (!found) throw new Error('Module not found: ' + id);
  if (!cache[found]) {
    var module = { exports: {} };
    cache[found] = module;
    defs[found](module, module.exports, function (name) { return load(resolve(found, name)); });
  }
  return cache[found].exports;
}
load('web/api.js');
`;
fs.writeFileSync(path.join(site, 'review.js'), `(function () {\n'use strict';\nvar defs = {\n${bodies.join(',\n')}\n};\n${loader}})();\n`);

// ---- the page
for (const file of ['index.html', 'app.js', 'board.js', 'play.js', 'styles.css', 'manifest.webmanifest']) copy(path.join('ui', file), file);
for (const file of fs.readdirSync(path.join(root, 'assets'))) copy(path.join('assets', file), file);
copy(path.join('node_modules', 'cm-chessboard', 'assets', 'pieces', 'standard.svg'), path.join('pieces', 'standard.svg'));

// ---- the engines: lite always, and the full network on request
const bin = path.join('node_modules', 'stockfish', 'bin');
for (const name of ['stockfish-19-lite-single', 'stockfish-19-single']) {
  copy(path.join(bin, `${name}.js`), path.join('engine', `${name}.js`));
  copy(path.join(bin, `${name}.wasm`), path.join('engine', `${name}.wasm`));
}

// ---- licences, because the page ships GPL code
copy('STOCKFISH-COPYING.txt', 'COPYING-stockfish.txt');
fs.writeFileSync(path.join(site, 'NOTICE.txt'), read('NOTICE.txt'));
fs.writeFileSync(path.join(site, '.nojekyll'), '');

const mb = (file) => (fs.statSync(path.join(site, file)).size / 1e6).toFixed(1);
console.log(`built site/: review.js ${mb('review.js')} MB, lite engine ${mb('engine/stockfish-19-lite-single.wasm')} MB, full engine ${mb('engine/stockfish-19-single.wasm')} MB`);
