'use strict';
// Stockfish in Web Workers. Offers the same interface as the desktop app's
// engine driver (UciEngine, EnginePool), so the review code is unchanged.

const ENGINES = {
  fast: { script: 'engine/stockfish-19-lite-single.js', hash: 16, memoryMb: 160, maxWorkers: 8, label: 'Stockfish 19 (lite)' },
  strong: { script: 'engine/stockfish-19-single.js', hash: 32, memoryMb: 560, maxWorkers: 4, label: 'Stockfish 19 (full)' },
};
const POSITIONS_PER_ENGINE = 6;

/** Phones and tablets: less memory to spare, and the browser closes a page that uses too much. */
function isMobile() {
  const agent = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(agent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform || ''));
}
const MOBILE_WORKERS = { fast: 3, strong: 1 };

/**
 * How many engines to run: one per two logical processors at most, no more than
 * about half of the device's memory allows (browsers tend to report 8 GB at
 * most, or nothing), no more than the game needs, and a ceiling per engine type.
 */
function defaultPoolSize({ kind = 'fast', positions = Infinity, threads = navigator.hardwareConcurrency || 4, memoryGb = navigator.deviceMemory || 4, mobile = isMobile() } = {}) {
  const config = ENGINES[kind];
  const byProcessor = Math.ceil(threads / 2);
  const byMemory = Math.floor((memoryGb * 1024 * 0.5) / config.memoryMb);
  const byWork = Math.ceil(positions / POSITIONS_PER_ENGINE);
  return Math.max(1, Math.min(byProcessor, byMemory, byWork, mobile ? MOBILE_WORKERS[kind] : config.maxWorkers));
}

class UciEngine {
  constructor({ kind = 'fast', hash } = {}) {
    this.config = ENGINES[kind];
    this.hash = hash || this.config.hash;
    this.worker = null;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.name = this.config.label;
    this.dead = null;
  }

  async start() {
    this.worker = new Worker(this.config.script);
    const fail = (err) => {
      this.dead = err;
      for (const l of [...this.listeners]) l(null, err);
    };
    this.worker.onerror = (e) => fail(new Error(`The engine could not start (${e.message || 'it failed to load'})`));
    this.worker.onmessage = (event) => {
      const text = typeof event.data === 'string' ? event.data : String(event.data && event.data.data !== undefined ? event.data.data : '');
      for (const line of text.split('\n')) {
        if (!line) continue;
        if (line.startsWith('id name ')) this.name = line.slice(8).trim();
        for (const l of [...this.listeners]) l(line, null);
      }
    };
    await this.command('uci', (l) => l === 'uciok', null, 120000);
    this.send(`setoption name Hash value ${this.hash}`);
    await this.command('isready', (l) => l === 'readyok');
    return this;
  }

  send(text) {
    if (this.worker && !this.dead) this.worker.postMessage(text);
  }

  command(text, isDone, onLine, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(this.dead);
      const done = (fn, v) => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        fn(v);
      };
      const listener = (line, err) => {
        if (err) return done(reject, err);
        if (onLine) onLine(line);
        if (isDone(line)) done(resolve, line);
      };
      const timer = setTimeout(() => done(reject, new Error(`The engine did not answer "${text}" in time`)), timeoutMs);
      this.listeners.add(listener);
      this.send(text);
    });
  }

  /** Scores are returned from White's point of view. */
  analyze(fen, { depth = 14, multipv = 2, movetime = 30000, fresh = false } = {}) {
    const run = async () => {
      const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
      const lines = [];
      if (fresh) this.send('ucinewgame');
      this.send(`setoption name MultiPV value ${multipv}`);
      await this.command('isready', (l) => l === 'readyok');
      this.send(`position fen ${fen}`);
      await this.command(
        `go depth ${depth} movetime ${movetime}`,
        (l) => l.startsWith('bestmove'),
        (l) => {
          const info = parseInfo(l);
          if (!info) return;
          lines[info.multipv - 1] = { depth: info.depth, score: { type: info.type, value: info.value * sign || 0 }, pv: info.pv };
        },
        movetime + 30000,
      );
      const found = lines.filter(Boolean);
      if (!found.length) throw new Error(`The engine returned no analysis for ${fen}`);
      return { depth: found[0].depth, lines: found };
    };
    const result = this.queue.then(run);
    this.queue = result.catch(() => {});
    return result;
  }

  stop() {
    this.send('stop');
  }

  quit() {
    if (!this.worker) return;
    this.send('quit');
    this.worker.terminate();
    this.worker = null;
  }
}

function parseInfo(line) {
  if (!line.startsWith('info ') || !line.includes(' pv ') || /\b(lowerbound|upperbound)\b/.test(line)) return null;
  const score = line.match(/ score (cp|mate) (-?\d+)/);
  if (!score) return null;
  return {
    depth: Number((line.match(/ depth (\d+)/) || [])[1] || 0),
    multipv: Number((line.match(/ multipv (\d+)/) || [])[1] || 1),
    type: score[1],
    value: Number(score[2]),
    pv: line.slice(line.indexOf(' pv ') + 4).trim().split(/\s+/),
  };
}

class EnginePool {
  constructor({ size = defaultPoolSize(), ...engineOpts } = {}) {
    this.size = size;
    this.engineOpts = engineOpts;
    this.engines = [];
  }

  async start() {
    this.engines = Array.from({ length: this.size }, () => new UciEngine(this.engineOpts));
    // Carry on with the engines that did start if the device ran short of memory.
    const started = await Promise.allSettled(this.engines.map((e) => e.start()));
    const failed = this.engines.filter((_, i) => started[i].status === 'rejected');
    failed.forEach((e) => e.quit());
    this.engines = this.engines.filter((e) => !failed.includes(e));
    this.size = this.engines.length;
    if (!this.size) throw started[0].reason;
    return this;
  }

  get name() {
    return this.engines[0] ? this.engines[0].name : 'Stockfish';
  }

  /** Run `task(engine, item, index)` over all items, one at a time per engine. */
  async map(items, task, signal) {
    const results = new Array(items.length);
    let next = 0;
    const onAbort = () => this.engines.forEach((e) => e.stop());
    if (signal) signal.addEventListener('abort', onAbort);
    try {
      await Promise.all(
        this.engines.map(async (engine) => {
          while (next < items.length) {
            if (signal && signal.aborted) throw new Error('Analysis cancelled');
            const i = next++;
            results[i] = await task(engine, items[i], i);
          }
        }),
      );
      if (signal && signal.aborted) throw new Error('Analysis cancelled');
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    return results;
  }

  quit() {
    this.engines.forEach((e) => e.quit());
    this.engines = [];
  }
}

/** Fetch the engine files ahead of time, so progress can be shown and the workers start from the cache. */
async function download(kind, onProgress) {
  const script = ENGINES[kind].script;
  const urls = [script, script.replace(/\.js$/, '.wasm')];
  const sizes = urls.map(() => 0);
  let total = 0;
  await Promise.all(urls.map(async (url, i) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download the engine (HTTP ${response.status})`);
    const length = Number(response.headers.get('content-length')) || 0;
    total += length;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sizes[i] += value.length;
      if (onProgress) onProgress(sizes.reduce((a, b) => a + b, 0), total);
    }
  }));
}

module.exports = { UciEngine, EnginePool, ENGINES, defaultPoolSize, isMobile, parseInfo, download };
