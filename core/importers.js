'use strict';
// Accepts "whatever the user pasted" and normalises it to games of the shape
// { headers, startFen, moves: [uci], title }.

const { Chess, DEFAULT_POSITION } = require('chess.js');
const T = require('./tactics');

const TAG_LINE = /^\s*\[[A-Za-z0-9_]+\s+"/;
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/i;
const PLACEMENT = /^[pnbrqkPNBRQK1-8]+(\/[pnbrqkPNBRQK1-8]+){7}$/;

function title(headers, fallback) {
  const known = (v) => v && v !== '?';
  if (known(headers.White) || known(headers.Black)) {
    const result = known(headers.Result) && headers.Result !== '*' ? ` (${headers.Result})` : '';
    return `${headers.White || '?'} vs ${headers.Black || '?'}${result}`;
  }
  return fallback;
}

function game(headers, startFen, moves, fallback) {
  return { headers, startFen, moves, title: title(headers, fallback) };
}

/** Castling rights that the piece placement allows, for FENs that omit them. */
function inferCastling(placement) {
  const rows = placement.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(Number(d))));
  let rights = '';
  if (rows[7][4] === 'K') rights += (rows[7][7] === 'R' ? 'K' : '') + (rows[7][0] === 'R' ? 'Q' : '');
  if (rows[0][4] === 'k') rights += (rows[0][7] === 'r' ? 'k' : '') + (rows[0][0] === 'r' ? 'q' : '');
  return rights || '-';
}

/** Validate and complete a FEN that may be missing trailing fields. */
function normaliseFen(text) {
  const parts = text.trim().split(/\s+/);
  if (!PLACEMENT.test(parts[0])) throw new Error('Not a FEN position');
  const full = [
    parts[0],
    parts[1] || 'w',
    parts[2] || inferCastling(parts[0]),
    parts[3] || '-',
    /^\d+$/.test(parts[4]) ? parts[4] : '0',
    /^\d+$/.test(parts[5]) ? parts[5] : '1',
  ].join(' ');
  let chess;
  try {
    chess = new Chess(full);
  } catch (e) {
    throw new Error(`Invalid position: ${e.message.replace(/^Invalid FEN:\s*/, '')}`);
  }
  // The side that just moved cannot still be in check.
  const king = T.pieces(chess).find((p) => p.type === 'k' && p.color !== chess.turn());
  if (chess.attackers(king.square, chess.turn()).length) throw new Error('Invalid position: the side not to move is in check');
  return chess.fen();
}

function parseFenOrEpd(lines) {
  return lines.map((line, i) => {
    const parts = line.trim().split(/\s+/);
    const isEpd = parts.length > 4 && !/^\d+$/.test(parts[4]);
    const headers = {};
    let fen = line;
    if (isEpd) {
      fen = parts.slice(0, 4).join(' ');
      const operations = parts.slice(4).join(' ');
      for (const [, op, value] of operations.matchAll(/(\w+)\s+("[^"]*"|[^;]*);/g)) headers[op] = value.replace(/^"|"$/g, '').trim();
    }
    const label = headers.id || `${isEpd ? 'EPD' : 'FEN'} position${lines.length > 1 ? ` ${i + 1}` : ''}`;
    return game(headers, normaliseFen(fen), [], label);
  });
}

function splitPgn(text) {
  const games = [];
  let current = [];
  let hasMoves = false;
  let depth = 0; // inside { } comments a line may start with "["
  for (const line of text.split('\n')) {
    if (depth === 0 && TAG_LINE.test(line)) {
      if (hasMoves) {
        games.push(current.join('\n'));
        current = [];
        hasMoves = false;
      }
    } else if (line.trim()) {
      hasMoves = true;
      if (!line.startsWith('%')) depth = Math.max(0, depth + (line.split('{').length - 1) - (line.split('}').length - 1));
    }
    current.push(line);
  }
  if (current.join('').trim()) games.push(current.join('\n'));
  return games;
}

/**
 * Reduce PGN move text to its main line. Comments, side variations and numeric
 * annotations are not shown by the app, and chess.js rejects several legal ways
 * of arranging them, such as two comments in a row (common in Lichess exports).
 */
function mainLine(body) {
  let out = '';
  let variations = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{' || c === ';') {
      const end = body.indexOf(c === '{' ? '}' : '\n', i + 1);
      if (end === -1 && c === '{') throw new Error('A { comment is never closed. Check that the whole game was copied');
      i = end === -1 ? body.length : end;
      out += ' ';
    } else if (c === '(') variations++;
    else if (c === ')' && variations) {
      variations--;
      out += ' ';
    } else if (!variations) out += c;
  }
  if (variations) throw new Error('A ( variation is never closed. Check that the whole game was copied');
  return out.replace(/\$\d+/g, ' ');
}

function parsePgnGame(pgn, index, total) {
  const chess = new Chess();
  const lines = pgn.trim().split('\n');
  let split = 0;
  while (split < lines.length && (TAG_LINE.test(lines[split]) || !lines[split].trim())) split++;
  const tags = lines.slice(0, split).filter((l) => l.trim()).map((l) => l.trim());
  const variant = tags.join('\n').match(/\[Variant\s+"([^"]*)"/);
  if (variant && !/^(standard|from position|chess)$/i.test(variant[1])) throw new Error(`The ${variant[1]} variant is not supported`);
  const body = mainLine(lines.slice(split).join('\n').replace(/^%.*$/gm, '')).replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O');
  chess.loadPgn(tags.length ? `${tags.join('\n')}\n\n${body}` : body);
  const history = chess.history({ verbose: true });
  const headers = chess.getHeaders();
  for (const [k, v] of Object.entries(headers)) if (v === null || v === undefined) delete headers[k];
  const startFen = history.length ? history[0].before : chess.fen();
  if (!history.length && !headers.FEN) throw new Error('No moves found');
  return game(headers, startFen, history.map(T.toUci), `Game${total > 1 ? ` ${index + 1}` : ''}`);
}

function parseUciList(text) {
  let startFen = DEFAULT_POSITION;
  let rest = text.trim();
  const command = rest.match(/^position\s+(startpos|fen\s+(.+?))(\s+moves\s+(.*))?$/s);
  if (command) {
    if (command[2]) startFen = normaliseFen(command[2]);
    rest = command[4] || '';
  }
  const tokens = rest.split(/[\s,]+/).filter(Boolean).map((t) => t.toLowerCase());
  const chess = new Chess(startFen);
  tokens.forEach((t, i) => {
    if (!T.playUci(chess, t)) throw new Error(`Illegal move "${t}" (move ${i + 1} of the list)`);
  });
  return game({}, startFen, tokens, 'UCI move list');
}

const GLYPHS = { '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♙': 'P', '♚': 'k', '♛': 'q', '♜': 'r', '♝': 'b', '♞': 'n', '♟': 'p' };

/** Text diagrams: eight rows of piece letters or symbols, '.' for empty. */
function parseDiagram(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const cleaned = line
      .replace(/[♔-♟]/g, (g) => GLYPHS[g])
      .replace(/[·_□■-]/g, '.')
      .replace(/^\s*[1-8]\s*/, '')
      .replace(/\s*[1-8]\s*$/, '')
      .replace(/[\s|]+/g, '');
    if (/^[pnbrqkPNBRQK.]{8}$/.test(cleaned)) rows.push(cleaned);
  }
  if (rows.length !== 8) return null;
  const placement = rows.map((r) => r.replace(/\.+/g, (d) => String(d.length))).join('/');
  const toMove = /black to (move|play)/i.test(text) ? 'b' : 'w';
  return game({}, normaliseFen(`${placement} ${toMove}`), [], 'Text diagram');
}

/** @returns {{format:string, games:object[], warnings:string[]}} */
function importText(input) {
  const text = String(input || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('Nothing to import');
  const lines = text.split('\n').filter((l) => l.trim());
  const ok = (format, games, warnings = []) => ({ format, games, warnings });

  if (lines.every((l) => PLACEMENT.test(l.trim().split(/\s+/)[0]))) {
    const games = parseFenOrEpd(lines);
    return ok(games.some((g) => Object.keys(g.headers).length) ? 'EPD' : 'FEN', games);
  }
  const diagram = parseDiagram(text);
  if (diagram) return ok('Diagram', [diagram]);

  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (text.startsWith('position ') || tokens.every((t) => UCI_MOVE.test(t))) return ok('UCI moves', [parseUciList(text)]);

  const parts = splitPgn(text);
  const games = [];
  const warnings = [];
  parts.forEach((part, i) => {
    try {
      games.push(parsePgnGame(part, i, parts.length));
    } catch (e) {
      warnings.push(`Game ${i + 1}: ${e.message}`);
    }
  });
  if (!games.length) {
    const reason = warnings[0] ? warnings[0].replace(/^Game 1: /, '') : 'unknown format';
    throw new Error(`Could not read this as FEN, EPD, PGN, UCI moves or a diagram. ${reason}`);
  }
  const headered = parts.some((p) => TAG_LINE.test(p.trim()));
  return ok(headered ? 'PGN' : 'Move list', games, warnings);
}

// ---- Online sources (public, unauthenticated APIs) ----

async function request(url, accept) {
  const response = await fetch(url, {
    headers: { Accept: accept, 'User-Agent': 'chess-review-desktop' },
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 404) throw new Error('Not found. Check the link or username.');
  if (response.status === 429) throw new Error('The site is rate limiting requests. Try again in a minute.');
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status})`);
  return response.text();
}

function parseUrl(value) {
  const lichess = value.trim().match(/^(?:https?:\/\/)?(?:www\.)?lichess\.org\/(?:game\/(?:export\/)?)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:\/(?:white|black))?(?:[#?].*)?$/);
  if (lichess) return { site: 'lichess', id: lichess[1] };
  return null;
}

async function importUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) {
    if (/chess\.com\//i.test(url)) throw new Error('Chess.com has no public download for a single game link. Use "Fetch by username", or paste the PGN from the game’s Share menu.');
    throw new Error('Only lichess.org game links are supported');
  }
  return importText(await request(`https://lichess.org/game/export/${parsed.id}`, 'application/x-chess-pgn'));
}

async function importUser(site, username, limit = 15) {
  const name = String(username).trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(name)) throw new Error('Enter a valid username');
  if (site === 'lichess') {
    const pgn = await request(`https://lichess.org/api/games/user/${name}?max=${limit}`, 'application/x-chess-pgn');
    if (!pgn.trim()) throw new Error('That player has no games');
    return importText(pgn);
  }
  const { archives } = JSON.parse(await request(`https://api.chess.com/pub/player/${name.toLowerCase()}/games/archives`, 'application/json'));
  const games = [];
  for (const archive of archives.slice(-3).reverse()) {
    if (!/^https:\/\/api\.chess\.com\/pub\//.test(archive)) continue;
    const month = JSON.parse(await request(archive, 'application/json'));
    games.push(...month.games.filter((g) => g.rules === 'chess' && g.pgn).reverse().map((g) => g.pgn));
    if (games.length >= limit) break;
  }
  if (!games.length) throw new Error('No recent standard games found');
  return importText(games.slice(0, limit).join('\n\n'));
}

module.exports = { importText, importUrl, importUser, normaliseFen, splitPgn, parseUrl };
