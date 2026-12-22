// Run with: node --test
const test = require('node:test'), assert = require('node:assert');
const E = require('../js/engine.js')(), BODIES = require('../js/bodies.js');
const cfg = { ...E.DEFAULTS, pop: 40, seconds: 5 };
const grow = (e, n) => { for (let i = 0; i < n; i++) e.advance(e.pop.map(g => E.evaluate(g, e.cfg))); return e; };
const bodyOf = b => ({ nodes: b.nodes.map(([x, y]) => ({ x, y })), links: b.links.map(([a, c, m]) => ({ a, b: c, m })) });

test('with no ground or gravity a creature cannot push itself along', () => {
  const rng = E.makeRng(5);
  for (let n = 0; n < 20; n++) {
    const s = new E.Sim(E.randomGenome(rng), { ...cfg, gravity: 0, upright: false });
    for (let i = 0; i < s.N; i++) { s.y[i] += 500; s.py[i] += 500; }
    s.centre();
    const x = s.cx, y = s.cy;
    while (!s.done) s.step();
    assert.ok(!s.dead && Math.hypot(s.cx - x, s.cy - y) < 1e-6);
  }
});
test('a falling body follows gravity', () => {
  const s = new E.Sim(E.randomGenome(E.makeRng(1)), cfg);
  for (let i = 0; i < s.N; i++) { s.y[i] += 100; s.py[i] += 100; }
  s.centre();
  const y = s.cy;
  for (let i = 0; i < 60; i++) s.step();
  assert.ok(Math.abs(y - s.cy - 4.9) < 0.35, `fell ${y - s.cy} m in 1 s`);
});
test('same seed gives the same evolution, another seed does not', () => {
  const run = seed => JSON.stringify(grow(new E.Evolution({ ...cfg, seed }), 6).save());
  assert.equal(run(1), run(1));
  assert.notEqual(run(1), run(2));
});
test('mutation and crossover always give valid creatures', () => {
  const rng = E.makeRng(3);
  let pool = Array.from({ length: 30 }, () => E.randomGenome(rng));
  for (let i = 0; i < 3000; i++) {
    const c = E.mutate(E.cross(rng.pick(pool), rng.pick(pool), rng), rng, { ...cfg, mutation: 4 });
    assert.ok(E.valid(c));
    pool[rng.int(30)] = c;
  }
});
test('the best score never goes down, and evolution improves it', () => {
  for (const task of ['walk', 'tall', 'jump']) for (const terrain of ['flat', 'hills', 'stairs', 'rubble']) {
    const h = grow(new E.Evolution({ ...cfg, task, terrain }), 15).history;
    for (let i = 1; i < h.length; i++) assert.ok(h[i].best >= h[i - 1].best);
    assert.ok(h[14].best > h[0].best, `${task} ${terrain}`);
  }
});
test('locked bodies keep their shape, and every ready-made body is valid', () => {
  for (const name in BODIES) {
    const b = bodyOf(BODIES[name]), e = new E.Evolution({ ...cfg, lockBody: true }, b);
    assert.ok(E.valid(e.pop[0]), name);
    grow(e, 5);
    assert.deepEqual(e.champion.genome.nodes.map(n => [n.x, n.y]), BODIES[name].nodes);
  }
});
test('a save survives a round trip and replays exactly', () => {
  const e = grow(new E.Evolution(cfg), 8), l = E.Evolution.load(JSON.parse(JSON.stringify(e.save())));
  assert.equal(E.evaluate(l.champion.genome, l.cfg).fit, e.champion.fit);
  assert.equal(l.gen, 8);
  grow(l, 3);
  assert.ok(l.champion.fit >= e.champion.fit);
});
test('damaged saves are refused', () => {
  const good = JSON.stringify(grow(new E.Evolution(cfg), 2).save());
  const breaks = [d => { d.format = 'x'; }, d => { d.champion.genome.g[0] = null; }, d => { d.champion.genome.links[0].a = 1; },
    d => { d.history = []; }, d => { d.history[0].species = [['<b>', 1]]; }, d => { d.elite = 'no'; }, d => { delete d.champion; }];
  for (const f of breaks) { const d = JSON.parse(good); f(d); assert.throws(() => E.Evolution.load(d)); }
  assert.throws(() => E.Evolution.load(null));
});
