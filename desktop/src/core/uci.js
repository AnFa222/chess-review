'use strict';
// Minimal UCI driver plus a pool, so a whole game can be analysed in parallel.

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const os = require('node:os');

function bundledEnginePath() {
  const pkg = require.resolve('stockfish/package.json');
  return path.join(path.dirname(pkg), 'bin', 'stockfish-19-single.js');
}

const GIB = 2 ** 30;
const ENGINE_BYTES = 0.5 * GIB; // one copy of the full network, with its hash table
const SPARE_BYTES = 2 * GIB; // left free for the app and everything else
const POSITIONS_PER_ENGINE = 6; // an engine with less to do is not worth starting

/**
 * Parallelism comes from running several single-threaded engines on different
 * positions. In benchmarks of the WebAssembly build this was far faster than
 * giving one engine many threads. The number is the smallest of three limits:
 * - processor: one engine per two logical processors (roughly one per core;
 *   going beyond that made reviews no faster);
 * - memory: what is free right now, keeping some spare;
 * - work: a short game does not repay starting many engines.
 */
function defaultPoolSize({ threads = os.availableParallelism(), freeBytes = os.freemem(), positions = Infinity } = {}) {
  const byProcessor = Math.ceil(threads / 2);
  const byMemory = Math.floor((freeBytes - SPARE_BYTES) / ENGINE_BYTES);
  const byWork = Math.ceil(positions / POSITIONS_PER_ENGINE);
  return Math.max(1, Math.min(byProcessor, byMemory, byWork));
}

class UciEngine {
  /** @param {{enginePath?: string, hash?: number, threads?: number}} opts */
  constructor(opts = {}) {
    this.enginePath = opts.enginePath || bundledEnginePath();
    this.hash = opts.hash || 32;
    this.threads = opts.threads || 1;
    this.proc = null;
    this.listeners = new Set();
    this.queue = Promise.resolve();
    this.name = 'Stockfish';
  }

  async start() {
    const isScript = /\.js$/i.test(this.enginePath);
    const command = isScript ? process.execPath : this.enginePath;
    const args = isScript ? [this.enginePath] : [];
    // Inside Electron, execPath is the Electron binary; this makes it behave as Node.
    const env = isScript ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
    this.proc = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.dead = null;
    const fail = (err) => {
      this.dead = err;
      for (const l of [...this.listeners]) l(null, err);
    };
    this.proc.on('error', (e) => fail(new Error(`Could not start engine: ${e.message}`)));
    this.proc.on('exit', (code) => fail(new Error(`Engine exited (code ${code})`)));
    this.proc.stdin.on('error', () => {});
    this.proc.stderr.on('data', () => {});
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
      if (line.startsWith('id name ')) this.name = line.slice(8).trim();
      for (const l of [...this.listeners]) l(line, null);
    });

    await this.command('uci', (l) => l === 'uciok');
    this.send(`setoption name Hash value ${this.hash}`);
    if (this.threads > 1) this.send(`setoption name Threads value ${this.threads}`);
    await this.command('isready', (l) => l === 'readyok');
    return this;
  }

  send(text) {
    if (this.proc && !this.dead) this.proc.stdin.write(text + '\n');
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
      const timer = setTimeout(() => done(reject, new Error(`Engine did not answer "${text}" in time`)), timeoutMs);
      this.listeners.add(listener);
      this.send(text);
    });
  }

  /**
   * Analyse a position. Scores are returned from White's point of view.
   * @returns {Promise<{depth:number, lines:Array<{score:object, pv:string[], depth:number}>}>}
   */
  analyze(fen, { depth = 14, multipv = 2, movetime = 30000, fresh = false } = {}) {
    const run = async () => {
      const sign = fen.split(' ')[1] === 'b' ? -1 : 1;
      const lines = [];
      // Forgetting earlier searches makes a result depend only on the position,
      // not on what this engine happened to analyse before.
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
          lines[info.multipv - 1] = {
            depth: info.depth,
            score: { type: info.type, value: info.value * sign || 0 },
            pv: info.pv,
          };
        },
        movetime + 30000,
      );
      const found = lines.filter(Boolean);
      if (!found.length) throw new Error(`Engine returned no analysis for ${fen}`);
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
    if (!this.proc) return;
    this.send('quit');
    const proc = this.proc;
    setTimeout(() => proc.exitCode === null && proc.kill(), 500).unref();
    this.proc = null;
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
    // A machine that cannot start them all (memory ran short) carries on with
    // those that did start.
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

module.exports = { UciEngine, EnginePool, parseInfo, bundledEnginePath, defaultPoolSize };
