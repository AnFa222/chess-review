'use strict';
/* SVG chessboard: pieces, highlights, arrows, badges, click and drag input. */

const SVG_NS = 'http://www.w3.org/2000/svg';
const FILE_LETTERS = 'abcdefgh';

function svg(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

// Classification marks, drawn as shapes so they look the same on every system.
const CLASS_TEXT = { brilliant: '!!', great: '!', inaccuracy: '?!', mistake: '?', blunder: '??' };
const CLASS_PATHS = {
  best: 'M0 -8 2.4 -2.6 8.2 -2 3.8 1.9 5.1 7.6 0 4.6 -5.1 7.6 -3.8 1.9 -8.2 -2 -2.4 -2.6Z',
  excellent: 'M-8 -1h3.5v8.5H-8ZM-3 7.5V-1L1 -8c2.5 0 3 2 2 5.500H7c1.500 0 2 1.500 1.200 2.800L5.500 6.500C5 7.200 4.500 7.500 3.500 7.500Z',
  good: 'M-7.5 0 -4.5 -3 -2 -.5 4.5 -7 7.5 -4 -2 5.500Z',
  book: 'M-8 -6c3 -1.500 5.500 -1 7.300 .800V7c-2 -1.500 -4.500 -1.800 -7.300 -.800ZM8 -6c-3 -1.500 -5.500 -1 -7.300 .800V7c2 -1.500 4.500 -1.800 7.300 -.800Z',
  forced: 'M-7 -2H1V-7L8 0 1 7V2H-7Z',
  miss: 'M-4 -7 0 -3 4 -7 7 -4 3 0 7 4 4 7 0 3 -4 7 -7 4 -3 0 -7 -4Z',
};

/** Draw a classification mark centred on 0,0 in a 24-unit space. */
function drawClassIcon(parent, classification) {
  if (CLASS_PATHS[classification]) svg('path', { d: CLASS_PATHS[classification], class: 'mark' }, parent);
  else svg('text', { y: 5.5, class: 'mark' }, parent).textContent = CLASS_TEXT[classification];
}

function placementToMap(fen) {
  const map = new Map();
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else map.set(FILE_LETTERS[f++] + (8 - r), (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toLowerCase());
    }
  });
  return map;
}

const SLIDE_MS = 190;

/**
 * Work out which pieces moved between two positions, in either direction.
 * Returns null when the positions are not a move or two apart.
 */
function findTransition(oldFen, newFen) {
  const before = placementToMap(oldFen);
  const after = placementToMap(newFen);
  const squares = new Set([...before.keys(), ...after.keys()]);
  const changed = [...squares].filter((s) => before.get(s) !== after.get(s));
  const removed = changed.filter((s) => before.has(s));
  const added = changed.filter((s) => after.has(s));
  if (!added.length || added.length > 2 || removed.length > 4) return null;

  const file = (s) => FILE_LETTERS.indexOf(s[0]);
  const distance = (a, b) => Math.hypot(file(a) - file(b), a[1] - b[1]);
  const used = new Set();
  const slides = [];
  for (const to of added) {
    const id = after.get(to);
    const free = removed.filter((s) => s !== to && !used.has(s));
    let from = free.filter((s) => before.get(s) === id).sort((a, b) => distance(a, to) - distance(b, to))[0];
    // Promotion (or taking one back): the piece changes type as it moves.
    if (!from) {
      from = free.find((s) => before.get(s)[0] === id[0] && (before.get(s)[1] === 'p' || id[1] === 'p')
        && Math.abs(file(s) - file(to)) <= 1 && Math.abs(s[1] - to[1]) === 1);
    }
    if (from) {
      used.add(from);
      slides.push({ from, to, id });
    }
  }
  if (!slides.length) return null;

  const capture = after.size < before.size;
  // Pieces that disappear (including from the destination square), shown until
  // the capturing piece arrives.
  const taken = capture ? removed.filter((s) => !used.has(s) || slides.some((m) => m.to === s)).map((s) => ({ square: s, id: before.get(s) })) : [];
  return {
    slides,
    taken,
  };
}

class Board {
  /**
   * @param {HTMLElement} host
   * @param {{onMove?:Function, onSquare?:Function, targets?:Function, animate?:boolean}} handlers
   *   `targets(square, fen)` resolves to the squares that piece may move to, or
   *   null when that cannot be told.
   */
  constructor(host, handlers = {}) {
    this.handlers = handlers;
    this.flipped = false;
    this.fen = '8/8/8/8/8/8/8/8 w - - 0 1';
    this.options = {};
    this.selected = null;
    this.targets = null; // where the selected piece may go
    this.drag = null; // {from, start, at, moved, again} while a piece is held
    this.dropped = null; // where a dragged piece was let go, until it is drawn
    this.version = 0; // counts positions shown
    this.root = svg('svg', { viewBox: '0 0 320 320', class: 'chessboard' });
    host.appendChild(this.root);
    this.root.addEventListener('pointerdown', (e) => this.pointerDown(e));
    this.root.addEventListener('pointermove', (e) => this.pointerMove(e));
    this.root.addEventListener('pointerup', (e) => this.pointerUp(e));
    this.root.addEventListener('pointercancel', () => { this.drag = null; this.draw(); });
    this.root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.handlers.onSquare) this.handlers.onSquare(this.squareFrom(e), true);
    });
  }

  xy(square) {
    const f = FILE_LETTERS.indexOf(square[0]);
    const r = Number(square[1]) - 1;
    return this.flipped ? [(7 - f) * 40, r * 40] : [f * 40, (7 - r) * 40];
  }

  squareFrom(event) {
    const box = this.root.getBoundingClientRect();
    let f = Math.floor(((event.clientX - box.left) / box.width) * 8);
    let r = 7 - Math.floor(((event.clientY - box.top) / box.height) * 8);
    if (f < 0 || f > 7 || r < 0 || r > 7) return null;
    if (this.flipped) [f, r] = [7 - f, 7 - r];
    return FILE_LETTERS[f] + (r + 1);
  }

  /** Pointer position in board units (0..320). */
  point(event) {
    const box = this.root.getBoundingClientRect();
    return [((event.clientX - box.left) / box.width) * 320, ((event.clientY - box.top) / box.height) * 320];
  }

  pointerDown(event) {
    if (event.button !== 0) return;
    const square = this.squareFrom(event);
    if (!square) return;
    if (this.handlers.onSquare) return this.handlers.onSquare(square, false);
    if (!this.handlers.onMove) return;
    const piece = placementToMap(this.fen).get(square);
    const own = piece && piece[0] === this.fen.split(' ')[1];
    if (own) {
      const again = this.selected === square;
      if (!again) this.select(square);
      const at = this.point(event);
      this.drag = { from: square, start: at, at, moved: false, again };
      try {
        this.root.setPointerCapture(event.pointerId); // keep following outside the board
      } catch {
        // The pointer has already gone; the release simply will not be seen.
      }
    } else if (this.selected) {
      this.attempt(this.selected, square);
    }
  }

  pointerMove(event) {
    const drag = this.drag;
    if (!drag) return;
    drag.at = this.point(event);
    if (!drag.moved && Math.hypot(drag.at[0] - drag.start[0], drag.at[1] - drag.start[1]) < 4) return;
    drag.moved = true;
    this.carry();
  }

  pointerUp(event) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    const square = this.squareFrom(event);
    if (!drag.moved) {
      if (drag.again) this.select(null); // a second click puts the piece down
      return;
    }
    const release = this.point(event);
    if (square && square !== drag.from) return this.attempt(drag.from, square, release);
    this.draw();
    this.settle(drag.from, release);
  }

  /** Select a piece and mark where it may go. */
  select(square) {
    this.selected = square;
    this.targets = null;
    this.draw();
    if (!square || !this.handlers.targets) return;
    const version = this.version;
    Promise.resolve(this.handlers.targets(square, this.fen)).then((targets) => {
      if (this.version !== version || this.selected !== square) return;
      this.targets = targets;
      this.draw();
    }).catch(() => {});
  }

  /** @param {number[]} [release] where a dragged piece was let go */
  attempt(from, to, release) {
    const illegal = this.targets && !this.targets.includes(to);
    this.selected = null;
    this.targets = null;
    this.draw();
    if (illegal) {
      if (release) this.settle(from, release);
      return;
    }
    if (release) {
      // Leave the piece where it was put while the move is being made.
      const node = this.piece(from);
      const captured = this.piece(to);
      if (captured) captured.remove();
      if (node) {
        const [x, y] = this.xy(to);
        node.setAttribute('transform', `translate(${x} ${y})`);
        this.root.appendChild(node);
      }
      this.dropped = { to, release };
    }
    const version = this.version;
    // If nothing new gets shown (the move was refused), put the board back.
    Promise.resolve(this.handlers.onMove(from, to)).finally(() => {
      if (this.version !== version) return;
      this.dropped = null;
      this.draw();
    });
  }

  piece(square) {
    return this.root.querySelector(`.piece[data-square="${square}"]`);
  }

  /** Keep the held piece under the pointer. */
  carry() {
    const node = this.piece(this.drag.from);
    if (!node) return;
    node.setAttribute('transform', `translate(${this.drag.at[0] - 20} ${this.drag.at[1] - 20})`);
    node.classList.add('held');
    this.root.appendChild(node);
  }

  /** Ease a released piece from the pointer into the middle of `square`. */
  settle(square, release) {
    const node = this.piece(square);
    if (!node || !this.handlers.animate) return;
    const [x, y] = this.xy(square);
    const wrapper = svg('g');
    this.root.appendChild(wrapper);
    wrapper.appendChild(node);
    wrapper.animate([{ transform: `translate(${release[0] - 20 - x}px, ${release[1] - 20 - y}px)` }, { transform: 'translate(0px, 0px)' }], { duration: 110, easing: 'ease-out' });
  }

  set(fen, options = {}) {
    const samePieces = fen.split(' ')[0] === this.fen.split(' ')[0];
    const transition = this.handlers.animate && !samePieces ? findTransition(this.fen, fen) : null;
    const dropped = samePieces ? null : this.dropped;
    this.fen = fen;
    this.options = options;
    this.selected = null;
    this.targets = null;
    this.drag = null;
    if (!samePieces) {
      this.version++;
      this.dropped = null;
    }
    this.draw();
    // A dragged piece is already there; sliding it again from the start would jar.
    if (dropped) return this.settle(dropped.to, dropped.release);
    if (transition) this.slide(transition);
  }

  /** Forget the current position, so the next one appears without a move. */
  reset() {
    this.fen = '8/8/8/8/8/8/8/8 w - - 0 1';
  }

  /** Animate pieces from where they were to where they have just been drawn. */
  slide({ slides, taken }) {
    const timing = { duration: SLIDE_MS, easing: 'cubic-bezier(.25,.6,.3,1)' };
    const movers = slides.map((s) => ({ ...s, node: this.root.querySelector(`.piece[data-square="${s.to}"]`) }));
    const above = this.root.querySelector('.arrow, .badge');
    // Captured pieces stay underneath and fade as the attacker lands on them.
    for (const { square, id } of taken) {
      const [x, y] = this.xy(square);
      const ghost = svg('use', { href: `#${id}`, transform: `translate(${x} ${y})`, class: 'piece' });
      this.root.insertBefore(ghost, above);
      ghost.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], timing).onfinish = () => ghost.remove();
    }
    for (const { from, to, node } of movers) {
      if (!node) continue;
      const [x1, y1] = this.xy(from);
      const [x2, y2] = this.xy(to);
      // A wrapper carries the animation, leaving the piece's own transform alone.
      const wrapper = svg('g');
      this.root.insertBefore(wrapper, above);
      wrapper.appendChild(node);
      wrapper.animate([{ transform: `translate(${x1 - x2}px, ${y1 - y2}px)` }, { transform: 'translate(0px, 0px)' }], timing);
    }
    const mark = this.root.querySelector('.badge');
    if (mark) mark.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: SLIDE_MS * 1.6 });
  }

  draw() {
    const { highlights = [], arrows = [], badge } = this.options;
    this.root.replaceChildren();
    for (let f = 0; f < 8; f++) {
      for (let r = 0; r < 8; r++) {
        const square = FILE_LETTERS[f] + (r + 1);
        const [x, y] = this.xy(square);
        svg('rect', { x, y, width: 40, height: 40, class: (f + r) % 2 ? 'light' : 'dark' }, this.root);
        if (x === 0) svg('text', { x: 2, y: y + 9, class: `coord ${(f + r) % 2 ? 'on-light' : 'on-dark'}` }, this.root).textContent = r + 1;
        if (y === 280) svg('text', { x: x + 33, y: 317, class: `coord ${(f + r) % 2 ? 'on-light' : 'on-dark'}` }, this.root).textContent = square[0];
      }
    }
    for (const { square, kind } of highlights) {
      const [x, y] = this.xy(square);
      svg('rect', { x, y, width: 40, height: 40, class: `highlight ${kind}` }, this.root);
    }
    if (this.selected) {
      const [x, y] = this.xy(this.selected);
      svg('rect', { x, y, width: 40, height: 40, class: 'highlight selected' }, this.root);
    }
    for (const [square, id] of placementToMap(this.fen)) {
      const [x, y] = this.xy(square);
      svg('use', { href: `#${id}`, transform: `translate(${x} ${y})`, class: 'piece', 'data-square': square }, this.root);
    }
    for (const { uci, kind } of arrows) this.drawArrow(uci.slice(0, 2), uci.slice(2, 4), kind);
    if (this.selected && this.targets) {
      const occupied = placementToMap(this.fen);
      for (const square of this.targets) {
        const [x, y] = this.xy(square);
        // A dot on an empty square, a ring around a piece that can be taken.
        if (occupied.has(square)) svg('circle', { cx: x + 20, cy: y + 20, r: 18, class: 'target ring' }, this.root);
        else svg('circle', { cx: x + 20, cy: y + 20, r: 6.5, class: 'target dot' }, this.root);
      }
    }
    if (this.drag && this.drag.moved) this.carry();
    if (badge) {
      const [x, y] = this.xy(badge.square);
      const g = svg('g', { class: `badge c-${badge.classification}`, transform: `translate(${Math.min(x + 34, 311)} ${Math.max(y + 6, 9)})` }, this.root);
      svg('circle', { r: 9 }, g);
      drawClassIcon(svg('g', { transform: 'scale(.75)' }, g), badge.classification);
    }
  }

  drawArrow(from, to, kind = 'best') {
    const centre = (s) => this.xy(s).map((v) => v + 20);
    const [x1, y1] = centre(from);
    const [x2, y2] = centre(to);
    const length = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x2 - x1) / length;
    const uy = (y2 - y1) / length;
    const bx = x2 - ux * 13;
    const by = y2 - uy * 13;
    const g = svg('g', { class: `arrow ${kind}` }, this.root);
    svg('line', { x1: x1 + ux * 10, y1: y1 + uy * 10, x2: bx, y2: by }, g);
    svg('polygon', { points: `${x2},${y2} ${bx - uy * 8},${by + ux * 8} ${bx + uy * 8},${by - ux * 8}` }, g);
  }
}

window.Board = Board;
window.placementToMap = placementToMap;
window.drawClassIcon = drawClassIcon;
window.findTransition = findTransition;
window.SVG_NS = SVG_NS;
