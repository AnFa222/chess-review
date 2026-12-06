'use strict';
// Turns data/openings/*.tsv (lichess-org/chess-openings, CC0) into the position
// table the app loads: `npm run openings`.

const fs = require('node:fs');
const path = require('node:path');
const { Chess } = require('chess.js');
const { key } = require('../src/core/openings');

const source = path.join(__dirname, '..', 'data', 'openings');
const target = path.join(__dirname, '..', 'src', 'core', 'openings-data.json');

const positions = new Map(); // position -> name, or "" if only passed through
let count = 0;
for (const volume of 'abcde') {
  const rows = fs.readFileSync(path.join(source, `${volume}.tsv`), 'utf8').trim().split(/\r?\n/).slice(1);
  for (const row of rows) {
    const [, name, pgn] = row.split('\t');
    const chess = new Chess();
    for (const san of pgn.split(' ').filter((t) => !/^\d+\.$/.test(t))) {
      chess.move(san);
      const k = key(chess.fen());
      if (!positions.has(k)) positions.set(k, '');
    }
    const end = key(chess.fen());
    if (!positions.get(end)) positions.set(end, name);
    count++;
  }
}
fs.writeFileSync(target, JSON.stringify(Object.fromEntries(positions)));
console.log(`${count} openings, ${positions.size} positions`);
