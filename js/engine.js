// ENGINE: everything that decides what happens. No drawing, no buttons.
//
// The whole engine lives in one function so app.js can hand its source text to
// background workers. It only uses + - * / and sqrt in the simulation, never
// Math.sin or Math.tanh, because browsers may round those differently. That is
// what makes the same creature walk exactly the same distance on every machine.
function EvoEngine() {
  'use strict';

  // ---------- 1. Constants ----------
  const DT = 1 / 60;          // one physics step, in seconds
  const ITER = 8;             // constraint passes per step: more = stiffer bones
  const BRAIN_EVERY = 3;      // the brain thinks 20 times a second
  const SETTLE = 60;          // steps to drop and settle before the clock starts
  const H = 8;                // hidden neurons
  const GLOBAL = ['Clock A', 'Clock B', 'Speed', 'Rise', 'Height', 'Upright', 'Lean', 'Slope'];
  const G = GLOBAL.length;
  const R = 0.12;             // joint radius, metres
  const FORCE = 160;          // newtons a full-strength muscle can pull (joints weigh 1 kg)
  const SPEED = 1.6;          // how fast a muscle shortens, in lengths per second
  const LIMIT = { nodes: 12, links: 26, minLen: 0.3, maxLen: 1.9, box: 2.6 };

  const DEFAULTS = {
    task: 'walk', terrain: 'flat', seconds: 15, gravity: 9.8, grip: 1,
    pop: 240, mutation: 1, energy: 0.02, seed: 7, lockBody: false, upright: true,
  };

  // ---------- 2. Portable maths and random numbers ----------
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const q = v => Math.round(v * 1e4) / 1e4;      // short numbers keep saves small
  const squash = v => v / (1 + (v < 0 ? -v : v)); // like tanh: any number -> -1..1

  // Sine of a whole turn: wave(0)=0, wave(0.25)=1, wave(0.75)=-1.
  function wave(t) {
    t -= Math.floor(t);
    const p = t < 0.5 ? 16 * t * (0.5 - t) : -16 * (t - 0.5) * (1 - t);
    return 0.775 * p + 0.225 * p * (p < 0 ? -p : p);
  }

  // Mulberry32: a tiny seeded generator. Same seed, same evolution.
  function makeRng(seed) {
    let s = seed >>> 0;
    const next = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      next,
      range: (a, b) => a + (b - a) * next(),
      int: n => Math.floor(next() * n),
      pick: list => list[Math.floor(next() * list.length)],
      chance: p => next() < p,
      bell: () => (next() + next() + next() + next() + next() + next() - 3) * 1.414,
      id: () => 1 + Math.floor(next() * 2147483646),
      get state() { return s; },
      set state(v) { s = v >>> 0; },
    };
  }

  // ---------- 3. Terrain: a table of heights, one every 10 cm ----------
  const T_STEP = 0.1, T_MIN = -30, T_COUNT = 2600;
  const terrainCache = {};
  function makeTerrain(kind) {
    if (terrainCache[kind]) return terrainCache[kind];
    const h = new Float64Array(T_COUNT);
    const rng = makeRng(99);
    let bump = 0;
    for (let i = 0; i < T_COUNT; i++) {
      const x = T_MIN + i * T_STEP, d = Math.max(0, x - 3);
      const ramp = Math.min(1, d / 25);           // obstacles grow with distance
      if (kind === 'hills') {
        h[i] = d === 0 ? 0 : (0.25 + 0.75 * ramp) * (0.55 * (1 - wave(d / 9 + 0.25)) + 0.2 * wave(d / 4.1));
      } else if (kind === 'stairs') {
        const n = Math.floor(d / 1.6), f = (d / 1.6 - n) * 1.6;
        h[i] = (n + clamp((f - 1.3) / 0.3, 0, 1)) * 0.22;
      } else if (kind === 'rubble') {
        if (i % 4 === 0) bump = rng.range(0, 0.1 + 0.32 * ramp);
        h[i] = d === 0 ? 0 : h[i - 1] + (bump - h[i - 1]) * 0.45;
      }
    }
    return (terrainCache[kind] = {
      kind, h,
      at(x) {
        const f = clamp((x - T_MIN) / T_STEP, 0, T_COUNT - 2), i = Math.floor(f);
        return h[i] + (h[i + 1] - h[i]) * (f - i);
      },
      slope(x) {
        const i = Math.floor(clamp((x - T_MIN) / T_STEP, 0, T_COUNT - 2));
        return (h[i + 1] - h[i]) / T_STEP;
      },
    });
  }

  // ---------- 4. One creature living in the physics world ----------
  class Sim {
    constructor(genome, cfg) {
      this.genome = genome;
      this.cfg = cfg;
      this.ground = makeTerrain(cfg.terrain);
      const N = (this.N = genome.nodes.length), L = (this.L = genome.links.length);
      const F = n => new Float64Array(n);
      this.x = F(N); this.y = F(N); this.px = F(N); this.py = F(N);
      this.grip = F(N); this.touch = F(N);
      this.a = new Int32Array(L); this.b = new Int32Array(L);
      this.rest = F(L); this.len = F(L); this.goal = F(L); this.stiff = F(L);
      this.max = F(L); this.pull = F(L);
      this.inp = F(G + N + L); this.hid = F(H); this.out = F(L);

      const at = new Map();
      genome.nodes.forEach((n, i) => {
        at.set(n.id, i);
        this.x[i] = n.x; this.y[i] = n.y; this.grip[i] = n.f * cfg.grip;
      });
      genome.links.forEach((l, i) => {
        const a = (this.a[i] = at.get(l.a)), b = (this.b[i] = at.get(l.b));
        const dx = this.x[a] - this.x[b], dy = this.y[a] - this.y[b];
        this.rest[i] = this.len[i] = this.goal[i] = Math.sqrt(dx * dx + dy * dy);
        this.stiff[i] = l.m ? 0.5 : 1;
        this.max[i] = l.m ? l.s * FORCE * DT * DT : 1e9;   // the most it can move a joint per step
      });

      let lift = -1e9;
      for (let i = 0; i < N; i++) lift = Math.max(lift, this.ground.at(this.x[i]) + R - this.y[i]);
      for (let i = 0; i < N; i++) { this.y[i] += lift; this.px[i] = this.x[i]; this.py[i] = this.y[i]; }

      this.t = -SETTLE; this.steps = Math.round(cfg.seconds / DT);
      this.energy = 0; this.peak = 0; this.tall = 0; this.dead = false;
      this.centre(); this.startX = this.cx; this.startH = Math.max(0.2, this.cy);
      this.ox = this.cx; this.oy = this.cy;
      this.bx = this.x.map(v => v - this.cx); this.by = this.y.map(v => v - this.cy);
      this.head = genome.nodes.reduce((m, n, i) => (n.y > genome.nodes[m].y ? i : m), 0);
      this.up = 1; this.lean = 0; this.fell = false;
    }

    // How far the whole body has turned from the pose it was born in.
    // up: 1 = upright, 0 = on its side, -1 = upside down.
    turn() {
      let c = 0, s = 0;
      for (let i = 0; i < this.N; i++) {
        const x = this.x[i] - this.cx, y = this.y[i] - this.cy;
        c += this.bx[i] * x + this.by[i] * y; s += this.bx[i] * y - this.by[i] * x;
      }
      const d = Math.sqrt(c * c + s * s) + 1e-9;
      this.up = c / d; this.lean = s / d;
    }

    centre() {
      let sx = 0, sy = 0;
      for (let i = 0; i < this.N; i++) { sx += this.x[i]; sy += this.y[i]; }
      this.cx = sx / this.N; this.cy = sy / this.N;
    }

    get done() { return this.dead || this.fell || this.t >= this.steps; }
    get distance() { return this.t <= 0 ? 0 : this.cx - this.startX; }

    // Senses -> hidden neurons -> muscle lengths.
    think() {
      const { genome: g, inp, hid, out, N, L } = this;
      const time = this.t * DT * g.freq, span = BRAIN_EVERY * DT;
      inp[0] = wave(time); inp[1] = wave(time + 0.25);
      inp[2] = clamp((this.cx - this.ox) / span / 3, -2, 2);
      inp[3] = clamp((this.cy - this.oy) / span / 3, -2, 2);
      inp[4] = clamp(this.cy - this.ground.at(this.cx), -1, 3) - 0.6;
      inp[5] = this.up; inp[6] = this.lean * 2;
      inp[7] = clamp(this.ground.slope(this.cx + 0.8), -1.5, 1.5);
      for (let i = 0; i < N; i++) inp[G + i] = this.touch[i];
      for (let i = 0; i < L; i++) inp[G + N + i] = (this.len[i] / this.rest[i] - 1) * 3;
      this.ox = this.cx; this.oy = this.cy;

      for (let k = 0; k < H; k++) {
        let s = g.hb[k] + g.hr[k] * hid[k];       // bias + a little memory
        for (let i = 0; i < G; i++) s += inp[i] * g.g[k * G + i];
        for (let i = 0; i < N; i++) s += inp[G + i] * g.nodes[i].w[k];
        for (let i = 0; i < L; i++) if (g.links[i].m) s += inp[G + N + i] * g.links[i].wi[k];
        hid[k] = squash(s * 1.5);
      }
      for (let i = 0; i < L; i++) {
        const l = g.links[i];
        if (!l.m) continue;
        let s = l.bo;
        for (let k = 0; k < H; k++) s += hid[k] * l.wo[k];
        out[i] = squash(s * 2);
        this.goal[i] = this.rest[i] * (1 + l.amp * out[i]);
      }
    }

    step() {
      if (this.done) return;
      const { x, y, px, py, a, b, len, max, pull, goal, rest, stiff, touch, grip, ground, N, L } = this;
      if (this.t === 0) {                          // settled: start the clock
        this.centre(); this.startX = this.cx; this.ox = this.cx; this.oy = this.cy;
        this.startH = Math.max(0.2, this.cy - ground.at(this.cx));
      }
      if (this.t >= 0 && this.t % BRAIN_EVERY === 0) this.think();

      // Muscles move towards their goal length at a limited speed.
      if (this.t >= 0) for (let i = 0; i < L; i++) {
        const lim = rest[i] * SPEED * DT, d = clamp(goal[i] - len[i], -lim, lim);
        len[i] += d;
        this.energy += (d < 0 ? -d : d) * this.genome.links[i].s;
      }

      // Verlet integration: next = now + (now - before) + gravity.
      const gy = this.cfg.gravity * DT * DT;
      for (let i = 0; i < N; i++) {
        const vx = (x[i] - px[i]) * 0.998, vy = (y[i] - py[i]) * 0.998;
        px[i] = x[i]; py[i] = y[i];
        x[i] += vx; y[i] += vy - gy;
        touch[i] = 0;
      }

      pull.fill(0);
      for (let n = 0; n < ITER; n++) {
        // Pull or push each pair of joints back to the right distance.
        for (let i = 0; i < L; i++) {
          const p = a[i], r = b[i];
          const dx = x[r] - x[p], dy = y[r] - y[p];
          const d = Math.sqrt(dx * dx + dy * dy) + 1e-9;
          // A muscle that has used up its strength for this step gives way.
          const want = clamp(pull[i] + (d - len[i]) * 0.5 * stiff[i], -max[i], max[i]);
          const k = (want - pull[i]) / d;
          pull[i] = want;
          x[p] += dx * k; y[p] += dy * k; x[r] -= dx * k; y[r] -= dy * k;
        }
        // Push joints out of the ground, then apply friction.
        for (let i = 0; i < N; i++) {
          const m = ground.slope(x[i]), c = 1 / Math.sqrt(1 + m * m);
          const deep = (ground.at(x[i]) + R - y[i]) * c;
          if (deep <= 0) continue;
          touch[i] = 1;
          x[i] -= m * c * deep; y[i] += c * deep;
          const slide = (x[i] - px[i]) * c + (y[i] - py[i]) * m * c;
          const hold = grip[i] * deep, s = slide < 0 ? -slide : slide;
          const f = s <= hold ? 1 : hold / s;      // Coulomb: stick or slip
          x[i] -= slide * f * c; y[i] -= slide * f * m * c;
        }
      }

      this.centre(); this.turn();
      this.t++;
      if (this.t > 0 && this.cfg.upright && this.up < 0) this.fell = true;
      // Standing tall means keeping your head off the ground.
      if (this.t > 0 && this.cfg.task === 'tall' && this.touch[this.head]) this.fell = true;
      if (this.t > 0) {
        let low = 1e9;
        for (let i = 0; i < N; i++) {
          const up = y[i] - R - ground.at(x[i]);
          if (up < low) low = up;
          const vx = x[i] - px[i], vy = y[i] - py[i];
          if (!(vx * vx + vy * vy < 0.36)) this.dead = true;   // glitch or NaN
        }
        if (low > this.peak) this.peak = low;
        this.tall += clamp((this.cy - ground.at(this.cx)) / this.startH, 0, 1);
      }
    }

    // One number that says how good the creature is. Evolution sees nothing else.
    fitness() {
      if (this.dead || this.t <= 0) return -5;
      const cost = this.energy * this.cfg.energy, d = this.distance;
      if (this.cfg.task === 'jump') return this.peak * 10 - cost * 0.2;
      if (this.cfg.task === 'tall') return d * (d > 0 ? (this.tall / this.t) ** 2 : 1) - cost;
      return d - cost;
    }
  }

  function evaluate(genome, cfg) {
    const s = new Sim(genome, cfg);
    while (!s.done) s.step();
    return { fit: s.fitness(), dist: s.dead ? 0 : s.distance, peak: s.dead ? 0 : s.peak };
  }

  // ---------- 5. Genomes: a body and a brain written as numbers ----------
  const weights = (rng, n, size) => Array.from({ length: n }, () => q(rng.bell() * size));
  const newNode = (rng, x, y) => ({ id: rng.id(), x: q(x), y: q(y), f: q(rng.range(0.6, 1.4)), w: weights(rng, H, 0.6) });
  const newLink = (rng, a, b, m) => ({
    id: rng.id(), a, b, m: m ? 1 : 0, s: q(rng.range(0.4, 0.9)), amp: q(rng.range(0.12, 0.35)),
    wi: weights(rng, H, 0.4), wo: weights(rng, H, 0.7), bo: q(rng.bell() * 0.2),
  });
  const newBrain = rng => ({
    freq: q(rng.range(0.7, 2.2)), g: weights(rng, H * G, 0.7), hb: weights(rng, H, 0.3), hr: weights(rng, H, 0.3),
  });
  const dist = (a, b) => Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
  const linked = (g, a, b) => g.links.some(l => (l.a === a && l.b === b) || (l.a === b && l.b === a));

  function valid(g) {
    const n = g.nodes.length;
    if (n < 3 || n > LIMIT.nodes || g.links.length < n - 1 || g.links.length > LIMIT.links) return false;
    if (!g.links.some(l => l.m)) return false;
    const by = new Map(g.nodes.map(v => [v.id, v]));
    const near = new Map(g.nodes.map(v => [v.id, []]));
    for (const l of g.links) {
      const a = by.get(l.a), b = by.get(l.b);
      if (!a || !b || a === b) return false;
      const d = dist(a, b);
      if (d < LIMIT.minLen || d > LIMIT.maxLen) return false;
      near.get(l.a).push(l.b); near.get(l.b).push(l.a);
    }
    const xs = g.nodes.map(v => v.x), ys = g.nodes.map(v => v.y);
    if (Math.max(...xs) - Math.min(...xs) > LIMIT.box || Math.max(...ys) - Math.min(...ys) > LIMIT.box) return false;
    const seen = new Set([g.nodes[0].id]), todo = [g.nodes[0].id];   // all in one piece?
    while (todo.length) for (const o of near.get(todo.pop())) if (!seen.has(o)) { seen.add(o); todo.push(o); }
    return seen.size === n;
  }

  function randomGenome(rng) {
    for (;;) {
      const g = Object.assign(newBrain(rng), { nodes: [], links: [] });
      const count = 3 + rng.int(4);
      for (let i = 0; i < count; i++) {
        const node = newNode(rng, rng.range(-0.9, 0.9), rng.range(0, 1.6));
        const near = g.nodes.slice().sort((p, r) => dist(p, node) - dist(r, node)).slice(0, i > 2 ? 3 : 2);
        g.nodes.push(node);
        near.forEach(o => g.links.push(newLink(rng, node.id, o.id, rng.chance(0.65))));
      }
      if (valid(g)) return g;
    }
  }

  // Turn a drawn body ({nodes:[{x,y}], links:[{a,b,m}]}, a and b are positions
  // in the list) into a genome with a fresh random brain.
  function fromBody(body, rng, ids) {
    const g = Object.assign(newBrain(rng), { nodes: [], links: [] });
    g.nodes = body.nodes.map((n, i) => Object.assign(newNode(rng, n.x, n.y), { id: ids + i, f: 1 }));
    g.links = body.links.map((l, i) => Object.assign(newLink(rng, ids + l.a, ids + l.b, l.m), { id: ids + 100 + i }));
    return g;
  }

  // ---------- 6. Mutation and crossover ----------
  const copy = g => ({
    freq: g.freq, g: g.g.slice(), hb: g.hb.slice(), hr: g.hr.slice(),
    nodes: g.nodes.map(n => ({ ...n, w: n.w.slice() })),
    links: g.links.map(l => ({ ...l, wi: l.wi.slice(), wo: l.wo.slice() })),
  });

  function mutate(parent, rng, cfg) {
    const g = copy(parent), rate = cfg.mutation;
    const p = clamp(0.12 * rate, 0, 0.9), size = 0.35 * Math.sqrt(rate);
    const nudge = list => {
      for (let i = 0; i < list.length; i++) if (rng.chance(p)) {
        list[i] = q(clamp(rng.chance(0.06) ? rng.bell() : list[i] + rng.bell() * size, -4, 4));
      }
    };
    nudge(g.g); nudge(g.hb); nudge(g.hr);
    g.nodes.forEach(n => nudge(n.w));
    g.links.forEach(l => {
      nudge(l.wi); nudge(l.wo);
      if (rng.chance(p)) l.bo = q(clamp(l.bo + rng.bell() * 0.2, -2, 2));
      if (rng.chance(p)) l.s = q(clamp(l.s + rng.bell() * 0.08, 0.1, 1));
      if (rng.chance(p)) l.amp = q(clamp(l.amp + rng.bell() * 0.05, 0.05, 0.4));
    });
    if (rng.chance(0.25 * rate)) g.freq = q(clamp(g.freq + rng.bell() * 0.2, 0.3, 4));
    if (cfg.lockBody) return g;

    // Body changes. Each is kept only if the creature is still in one piece.
    const attempt = (chance, change) => {
      if (!rng.chance(chance * rate)) return;
      const before = { nodes: g.nodes.map(n => ({ ...n })), links: g.links.slice() };
      change();
      if (!valid(g)) { g.nodes = before.nodes; g.links = before.links; }
    };
    attempt(0.3, () => { const n = rng.pick(g.nodes); n.x = q(n.x + rng.bell() * 0.12); n.y = q(n.y + rng.bell() * 0.12); });
    attempt(0.15, () => { const n = rng.pick(g.nodes); n.f = q(clamp(n.f + rng.bell() * 0.25, 0.1, 2)); });
    attempt(0.03, () => {
      const by = rng.pick(g.nodes);
      const node = newNode(rng, by.x + rng.range(-0.9, 0.9), by.y + rng.range(-0.9, 0.9));
      const near = g.nodes.slice().sort((a, b) => dist(a, node) - dist(b, node)).slice(0, 2);
      g.nodes.push(node);
      near.forEach(o => g.links.push(newLink(rng, node.id, o.id, rng.chance(0.65))));
    });
    attempt(0.02, () => {
      const id = rng.pick(g.nodes).id;
      g.nodes = g.nodes.filter(n => n.id !== id);
      g.links = g.links.filter(l => l.a !== id && l.b !== id);
    });
    attempt(0.04, () => {
      const a = rng.pick(g.nodes).id, b = rng.pick(g.nodes).id;
      if (a !== b && !linked(g, a, b)) g.links.push(newLink(rng, a, b, rng.chance(0.65)));
    });
    attempt(0.03, () => { g.links.splice(rng.int(g.links.length), 1); });
    attempt(0.03, () => { const i = rng.int(g.links.length); g.links[i] = { ...g.links[i], m: 1 - g.links[i].m }; });
    return g;
  }

  // The child gets the better parent's body. Genes both parents share (same id)
  // are taken from either one at random.
  function cross(best, other, rng) {
    const c = copy(best);
    const mix = (into, from) => { for (let i = 0; i < into.length; i++) if (rng.chance(0.5)) into[i] = from[i]; };
    mix(c.g, other.g); mix(c.hb, other.hb); mix(c.hr, other.hr);
    if (rng.chance(0.5)) c.freq = other.freq;
    const n2 = new Map(other.nodes.map(n => [n.id, n])), l2 = new Map(other.links.map(l => [l.id, l]));
    c.nodes.forEach(n => { const o = n2.get(n.id); if (o) mix(n.w, o.w); });
    c.links.forEach(l => { const o = l2.get(l.id); if (o) { mix(l.wi, o.wi); mix(l.wo, o.wo); } });
    return c;
  }

  // How different are two creatures? Different body parts count most.
  function difference(a, b) {
    const ids = new Set(a.nodes.map(n => n.id).concat(a.links.map(l => l.id)));
    const total = Math.max(ids.size, b.nodes.length + b.links.length);
    let shared = 0;
    b.nodes.forEach(n => { if (ids.has(n.id)) shared++; });
    b.links.forEach(l => { if (ids.has(l.id)) shared++; });
    let w = 0;
    for (let i = 0; i < a.g.length; i++) w += Math.abs(a.g[i] - b.g[i]);
    return 3 * (1 - shared / total) + 0.5 * (w / a.g.length);
  }

  // ---------- 7. The evolution loop, one generation at a time ----------
  class Evolution {
    constructor(cfg, body, seeds) {
      this.cfg = { ...DEFAULTS, ...cfg };
      this.rng = makeRng(this.cfg.seed);
      this.gen = 0; this.species = []; this.nextSpecies = 1; this.threshold = 0.9;
      this.champion = null; this.history = [];
      const n = this.cfg.pop;
      if (seeds && seeds.length) {
        this.pop = seeds.slice(0, n).map(copy);
        while (this.pop.length < n) this.pop.push(mutate(this.rng.pick(seeds), this.rng, this.cfg));
      } else if (body) {
        this.pop = Array.from({ length: n }, () => fromBody(body, this.rng, 1000));
      } else {
        this.pop = Array.from({ length: n }, () => randomGenome(this.rng));
      }
    }

    // Give me the scores for this.pop, and I build the next population.
    advance(results) {
      const { rng, cfg } = this;
      const all = this.pop.map((genome, i) => ({ genome, ...results[i] })).sort((a, b) => b.fit - a.fit);
      this.gen++;
      const top = all[0];
      const better = !this.champion || top.fit > this.champion.fit + 1e-9;
      if (better) this.champion = { ...top, gen: this.gen };

      // Sort creatures into species, so new body plans compete with their own kind.
      for (const s of this.species) s.members = [];
      for (const c of all) {
        let home = this.species.find(s => difference(s.rep, c.genome) < this.threshold);
        if (!home) {
          home = { id: this.nextSpecies++, rep: c.genome, members: [], best: -1e9, since: this.gen };
          this.species.push(home);
        }
        home.members.push(c);
      }
      this.species = this.species.filter(s => s.members.length);
      for (const s of this.species) {
        s.rep = s.members[0].genome;
        if (s.members[0].fit > s.best + 0.01) { s.best = s.members[0].fit; s.since = this.gen; }
      }
      const target = 8;
      this.threshold = clamp(this.threshold + (this.species.length > target ? 0.06 : this.species.length < target ? -0.04 : 0), 0.25, 3);

      const stats = {
        gen: this.gen, best: q(top.fit), median: q(all[all.length >> 1].fit), dist: q(top.dist), peak: q(top.peak),
        species: this.species.map(s => [s.id, s.members.length]),
        genome: better ? top.genome : null,
      };
      this.history.push(stats);

      // Species that stopped improving for 25 generations die out.
      this.species.sort((a, b) => b.members[0].fit - a.members[0].fit);
      const alive = this.species.filter((s, i) => i < 2 || this.gen - s.since < 25);
      const floor = all[Math.floor(all.length * 0.9)].fit;
      const share = alive.map(s => s.members.reduce((t, m) => t + Math.max(0, m.fit - floor), 0) / s.members.length + 0.01);
      const sum = share.reduce((a, b) => a + b, 0);

      const next = [copy(this.champion.genome)];    // never lose the champion
      alive.forEach((s, i) => {
        const room = Math.round((share[i] / sum) * cfg.pop);
        const parents = s.members.slice(0, Math.max(2, Math.ceil(s.members.length * 0.25)));
        const choose = () => parents[Math.min(rng.int(parents.length), rng.int(parents.length))];
        for (let k = 0; k < room && next.length < cfg.pop; k++) {
          if (k === 0 && s.members.length > 3) { next.push(copy(s.members[0].genome)); continue; }
          const a = choose(), b = choose();
          const child = a !== b && rng.chance(0.6) ? cross(a.fit >= b.fit ? a.genome : b.genome, a.fit >= b.fit ? b.genome : a.genome, rng) : a.genome;
          next.push(mutate(child, rng, cfg));
        }
      });
      while (next.length < cfg.pop) {
        next.push(!cfg.lockBody && rng.chance(0.3) ? randomGenome(rng) : mutate(rng.pick(all.slice(0, 20)).genome, rng, cfg));
      }
      this.pop = next;
      this.elite = all.slice(0, 24).map(c => c.genome);
      return stats;
    }

    save() {
      // Keep about 40 past champions, evenly spread, so saves stay small.
      const kept = this.history.filter(h => h.genome), gap = Math.max(1, kept.length / 40);
      const keep = new Set([kept[0], kept[kept.length - 1]]);
      for (let i = 0; i < kept.length; i += gap) keep.add(kept[Math.floor(i)]);
      return {
        format: 'evolution-simulator', version: 1, cfg: this.cfg, gen: this.gen,
        champion: this.champion, elite: (this.elite || []).slice(0, 12),
        history: this.history.map(h => (h.genome && !keep.has(h) ? { ...h, genome: null } : h)),
      };
    }

    static load(data) {
      check(data);
      const e = new Evolution({ ...data.cfg, seed: (data.cfg.seed + data.gen) >>> 0 }, null, [data.champion.genome].concat(data.elite));
      e.cfg.seed = data.cfg.seed;
      e.gen = data.gen; e.champion = data.champion; e.history = data.history.slice(); e.elite = data.elite;
      return e;
    }
  }

  // ---------- 8. Checking saves: never trust pasted text ----------
  function cleanConfig(c) {
    const o = { ...DEFAULTS }, n = (k, a, b) => { if (Number.isFinite(c[k])) o[k] = clamp(c[k], a, b); };
    if (['walk', 'tall', 'jump'].includes(c.task)) o.task = c.task;
    if (['flat', 'hills', 'stairs', 'rubble'].includes(c.terrain)) o.terrain = c.terrain;
    n('seconds', 5, 40); n('gravity', 1, 25); n('grip', 0.05, 2); n('pop', 40, 1500);
    n('mutation', 0.1, 4); n('energy', 0, 0.2); n('seed', 0, 4294967295);
    o.pop = Math.round(o.pop); o.seed = Math.floor(o.seed); o.lockBody = c.lockBody === true; o.upright = c.upright !== false;
    return o;
  }
  function check(d) {
    const bad = why => { throw new Error(why); };
    if (!d || d.format !== 'evolution-simulator') bad('This is not an evolution save.');
    const nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
    const genome = g => {
      if (!g || !Number.isFinite(g.freq) || !nums(g.g, H * G) || !nums(g.hb, H) || !nums(g.hr, H)) return false;
      if (!Array.isArray(g.nodes) || !Array.isArray(g.links)) return false;
      return g.nodes.every(n => n && nums([n.id, n.x, n.y, n.f], 4) && nums(n.w, H)) &&
        g.links.every(l => l && nums([l.id, l.a, l.b, l.m, l.s, l.amp, l.bo], 7) && nums(l.wi, H) && nums(l.wo, H)) && valid(g);
    };
    if (!d.champion || !genome(d.champion.genome) || !nums([d.champion.fit, d.champion.dist, d.champion.peak, d.champion.gen, d.gen], 5)) bad('The champion in this save is damaged.');
    if (!Array.isArray(d.elite) || !d.elite.every(genome)) bad('The population in this save is damaged.');
    if (!Array.isArray(d.history) || !d.history.length || !d.history[0].genome || !d.history.every(s => s && nums([s.gen, s.best, s.median, s.dist, s.peak], 5) &&
      Array.isArray(s.species) && s.species.every(p => nums(p, 2)) && (!s.genome || genome(s.genome)))) bad('The history in this save is damaged.');
    d.cfg = cleanConfig(d.cfg || {});
    return d;
  }

  return { DT, H, G, GLOBAL, R, SETTLE, LIMIT, DEFAULTS, Sim, Evolution, evaluate, makeTerrain, makeRng, randomGenome, fromBody, mutate, cross, difference, valid, check, cleanConfig, clamp, wave };
}
if (typeof module !== 'undefined') module.exports = EvoEngine;
