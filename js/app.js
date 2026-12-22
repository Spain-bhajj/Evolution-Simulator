// APP: connects the engine, the drawing and the page.
{
const E = EvoEngine();
const $ = id => document.getElementById(id);
const KEY = 'evolution-simulator-run';
const store = {
  get() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } },
  set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- Background workers ----------
// Testing creatures is slow, so split it over the processor's cores. Results are
// put back by position, so the number of cores never changes the outcome.
const workers = [];
const cores = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
let jobs = new Map(), jobId = 0;
try {
  const code = `const E=(${EvoEngine})();onmessage=e=>{const d=e.data;postMessage({id:d.id,out:d.genomes.map(g=>E.evaluate(g,d.cfg))})}`;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  for (let i = 0; i < cores; i++) {
    const w = new Worker(url);
    w.onmessage = e => { const j = jobs.get(e.data.id); jobs.delete(e.data.id); if (j) j.done(e.data.out); };
    w.onerror = () => {                       // hand its work to the page instead
      workers.splice(workers.indexOf(w), 1);
      for (const [id, j] of [...jobs]) if (j.w === w) { jobs.delete(id); slow(j.genomes, j.cfg).then(j.done); }
    };
    workers.push(w);
  }
} catch { /* no workers here: slow() is used */ }

async function slow(genomes, cfg) {
  const out = [];
  let t = performance.now();
  for (const g of genomes) {
    out.push(E.evaluate(g, cfg));
    if (performance.now() - t > 12) { await new Promise(r => setTimeout(r)); t = performance.now(); }
  }
  return out;
}
function send(w, genomes, cfg) {
  return new Promise(done => { const id = ++jobId; jobs.set(id, { done, w, genomes, cfg }); w.postMessage({ id, genomes, cfg }); });
}
async function testAll(pop, cfg) {
  const size = Math.max(4, Math.ceil(pop.length / (cores * 4))), out = new Array(pop.length);
  let next = 0;
  const run = async w => {
    while (next < pop.length) {
      const at = next, part = pop.slice(at, (next += size));
      const res = workers.includes(w) ? await send(w, part, cfg) : await slow(part, cfg);
      res.forEach((r, i) => { out[at + i] = r; });
    }
  };
  await Promise.all(workers.length ? workers.slice().map(run) : [run(null)]);
  return out;
}

// ---------- The evolution loop ----------
let evo, previous = null, running = false, busy = false, version = 0, pace = 0, follow = true, watched = 1;

async function generation() {
  const mine = version, t = performance.now();
  const results = await testAll(evo.pop, evo.cfg);
  if (mine !== version) return;               // a new run began meanwhile
  evo.advance(results);
  const ms = performance.now() - t;
  pace = pace ? pace * 0.8 + ms * 0.2 : ms;
  if (follow) watched = evo.gen;
  if (evo.gen % 10 === 0) store.set(evo.save());
  refresh();
}
async function loop(once) {
  if (busy) return;
  busy = true;
  try { do await generation(); while (running && !once); } finally { busy = false; }
  if (running) loop();
}
function setRunning(on) {
  running = on;
  $('evolve').textContent = on ? 'Stop evolving' : 'Start evolving';
  $('one').disabled = on;
  if (on) loop(); else if (evo.gen) store.set(evo.save());
  refresh();
}
function begin(next, keep = true) {
  if (keep && evo && evo.gen) { previous = evo; $('undoRun').hidden = false; }
  evo = next; version++; pace = 0; follow = true; watched = evo.gen;
  showConfig(evo.cfg);
  refresh(); restart();
}

// ---------- The race ----------
let runners = [], cam = { x: 0, y: 0 }, playing = !matchMedia('(prefers-reduced-motion: reduce)').matches, owed = 0, rest = 0, last = 0, shown = null;

const champAt = gen => { let hit = null; for (const h of evo.history) { if (h.gen > gen) break; if (h.genome) hit = h; } return hit; };
function restart() {
  const main = champAt(watched);
  owed = rest = 0;
  if (!main) {                                // nothing tested yet: show a hopeful
    runners = evo.pop.length ? [{ sim: new E.Sim(evo.pop[0], evo.cfg), main: true, gen: 0 }] : [];
  } else {
    runners = [{ sim: new E.Sim(main.genome, evo.cfg), main: true, gen: main.gen }];
    if ($('ghosts').checked) for (const f of [0.5, 0.15, 0]) {
      const h = champAt(Math.max(1, Math.round(main.gen * f)));
      if (h && !runners.some(r => r.gen === h.gen)) runners.push({ sim: new E.Sim(h.genome, evo.cfg), gen: h.gen });
    }
  }
  shown = main;
  if (runners[0]) cam = { x: runners[0].sim.cx, y: 0 };
  draw();
}
function draw() {
  Paint.stage($('stage'), runners, cam);
  const r = runners[0];
  if (!r) return;
  Paint.brain($('brain'), r.sim, E);
  const jump = evo.cfg.task === 'jump';
  $('metres').textContent = (jump ? r.sim.peak : r.sim.distance).toFixed(1) + ' m';
  $('who').textContent = (r.gen ? `Champion of generation ${r.gen}` : 'Untested creature') + (jump ? ', best jump' : '') +
    (r.sim.fell ? ', fell over' : `, ${Math.max(0, r.sim.t * E.DT).toFixed(1)} of ${evo.cfg.seconds} s`);
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!playing || !runners[0]) return;
  owed += dt * $('rate').value;
  while (owed >= E.DT) {
    owed -= E.DT;
    for (const r of runners) r.sim.step();
    const s = runners[0].sim;
    cam.x += (s.cx - cam.x) * 0.08; cam.y += (s.ground.at(s.cx) - cam.y) * 0.05;
    if (s.done && (rest += E.DT) > 1.5) return restart();
  }
  draw();
}

// ---------- Numbers, chart and slider ----------
const HUES = ['#d9492f', '#2a7fa8', '#ffd23f', '#17313a', '#7fcfd6', '#f59a8b', '#8a5a9e', '#fff6e3'];
let queued = false;
function refresh() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paintLab(); }); } }

function paintLab() {
  const h = evo.history, end = h[h.length - 1], c = evo.champion, jump = evo.cfg.task === 'jump';
  const facts = [
    ['Generation', evo.gen.toLocaleString()],
    [jump ? 'Highest jump' : 'Best distance', c ? (jump ? c.peak : c.dist).toFixed(1) + ' m' : 'None yet'],
    ['Creatures tested', (evo.gen * evo.cfg.pop).toLocaleString()],
    ['Species alive', end ? end.species.length : 'None yet'],
  ];
  $('facts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  const using = workers.length ? `${workers.length} processor core${workers.length > 1 ? 's' : ''}` : 'the page itself, because background workers are blocked';
  $('status').textContent = running ? `Evolving on ${using}${pace ? `, ${(pace / 1000).toFixed(2)} s per generation` : ''}.`
    : evo.gen ? `Stopped at generation ${evo.gen}. Press Start evolving to continue.` : 'New run ready. Press Start evolving.';
  const slider = $('watch');
  slider.disabled = !evo.gen;
  slider.max = Math.max(1, evo.gen); slider.value = Math.max(1, watched);
  const seen = champAt(watched);
  $('watching').textContent = !seen ? 'No champion yet' : follow ? 'Watching the latest champion' : `Watching the champion of generation ${seen.gen}`;
  chart(h);
}

function chart(h) {
  const svg = $('chart'), W = svg.clientWidth, H = svg.clientHeight;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  if (!h.length) { svg.innerHTML = `<text x="0" y="40">The first scores appear after one generation.</text>`; return; }
  const L = 38, R = W - 62, T = 12, B = H - 92, first = h[0].gen, span = Math.max(1, h[h.length - 1].gen - first);
  const step = Math.max(1, Math.floor(h.length / (R - L)));       // about one point per pixel
  const pts = h.filter((_, i) => i % step === 0 || i === h.length - 1);
  const top = Math.max(1, ...pts.map(p => p.best)) * 1.06, low = Math.min(0, ...pts.map(p => Math.max(p.median, -top * 0.15)));
  const X = g => L + ((g - first) / span) * (R - L), Y = v => B - ((Math.max(v, low) - low) / (top - low)) * (B - T);
  const path = k => pts.map((p, i) => (i ? 'L' : 'M') + X(p.gen).toFixed(1) + ' ' + Y(p[k]).toFixed(1)).join('');
  const raw = top / 4, mag = 10 ** Math.floor(Math.log10(raw)), tick = [1, 2, 5, 10].map(m => m * mag).find(m => m >= raw);
  let s = '';
  for (let v = 0; v <= top; v += tick) s += `<line x1="${L}" x2="${R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--mute)" stroke-opacity=".3"/><text x="${L - 7}" y="${Y(v) + 4}" text-anchor="end">${+v.toFixed(2)}</text>`;
  // Species sizes: each column is one moment, split by share of the population.
  const cols = Math.min(pts.length, Math.floor((R - L) / 4)), cw = (R - L) / cols, sy = B + 16, sh = 44;
  for (let i = 0; i < cols; i++) {
    const p = pts[Math.floor((i / cols) * pts.length)], all = p.species.reduce((t, x) => t + x[1], 0);
    let y = sy;
    for (const [id, n] of p.species.slice().sort((a, b) => a[0] - b[0])) {
      const k = (n / all) * sh;
      if (k > 0.4) s += `<rect x="${(L + i * cw).toFixed(1)}" y="${y.toFixed(1)}" width="${(cw + 0.4).toFixed(1)}" height="${k.toFixed(1)}" fill="${HUES[id % HUES.length]}"/>`;
      y += k;
    }
  }
  const end = pts[pts.length - 1], yb = Y(end.best) + 4, ym = Math.max(yb + 17, Y(end.median) + 4);
  const at = X(Math.max(first, watched));
  s += `<path d="${path('median')}" fill="none" stroke="var(--soft)" stroke-width="2"/><path d="${path('best')}" fill="none" stroke="var(--track)" stroke-width="3.5" stroke-linejoin="round"/>
    <text x="${R + 7}" y="${yb}" style="fill:var(--text);font-weight:600">Best</text><text x="${R + 7}" y="${ym}">Median</text>
    <text x="${R + 7}" y="${sy + 26}">Species</text>
    <line x1="${at}" x2="${at}" y1="${T}" y2="${sy + sh}" stroke="var(--text)" stroke-width="1.5" stroke-dasharray="4 3"/>
    <text x="${L}" y="${H - 8}">Generation ${first}</text><text x="${R}" y="${H - 8}" text-anchor="end">${end.gen}</text>`;
  svg.innerHTML = s;
  svg.pick = clientX => Math.round(first + E.clamp((clientX - svg.getBoundingClientRect().left - L) / (R - L), 0, 1) * span);
}
function watch(gen) {
  watched = E.clamp(gen, 1, Math.max(1, evo.gen)); follow = watched >= evo.gen;
  refresh();
  if (champAt(watched) !== shown) restart();
}

// ---------- World form ----------
const RANGES = ['pop', 'seconds', 'gravity', 'grip', 'mutation', 'energy'];
const label = id => { document.querySelector(`output[for=${id}]`).textContent = $(id).value + ($(id).dataset.u || ''); };
function showConfig(c) {
  for (const k of [...RANGES, 'task', 'terrain', 'seed']) $(k).value = c[k];
  $('upright').checked = c.upright;
  RANGES.forEach(label);
}
function readConfig() {
  const c = { task: $('task').value, terrain: $('terrain').value, upright: $('upright').checked };
  for (const k of [...RANGES, 'seed']) c[k] = $(k).value === '' ? NaN : +$(k).value;
  return E.cleanConfig(c);
}
const goSee = () => $('race').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

// ---------- Body builder ----------
const TOOLS = {
  Joint: 'Tap an empty spot to add a joint.',
  Bone: 'Drag from one joint to another. Bones keep their length. Tap a muscle to turn it into a bone.',
  Muscle: 'Drag from one joint to another. Muscles change length. Tap a bone to turn it into a muscle.',
  Move: 'Drag a joint to move it.',
  Erase: 'Tap a joint, bone or muscle to remove it.',
};
const preset = name => ({
  nodes: BODIES[name].nodes.map(([x, y]) => ({ x, y })),
  links: BODIES[name].links.map(([a, b, m]) => ({ a, b, m })),
});
let body = preset('Dog'), tool = 'Joint', past = [], grab = null;
const bench = $('bench');
const view = () => { const w = bench.clientWidth, h = bench.clientHeight, s = w / 3; return { s, px: x => w / 2 + x * s, py: y => h - 0.35 * s - y * s, ix: p => (p - w / 2) / s, iy: p => (h - 0.35 * s - p) / s }; };
const remember = () => { past.push(JSON.stringify(body)); if (past.length > 60) past.shift(); };

function problem(b) {
  if (b.nodes.length < 3) return 'Add at least 3 joints.';
  if (!b.links.some(l => l.m)) return 'Add at least one muscle.';
  for (const l of b.links) {
    const d = Math.hypot(b.nodes[l.a].x - b.nodes[l.b].x, b.nodes[l.a].y - b.nodes[l.b].y);
    if (d < E.LIMIT.minLen) return 'One bone or muscle is too short. Move its joints apart.';
    if (d > E.LIMIT.maxLen) return 'One bone or muscle is too long. Move its joints closer.';
  }
  const seen = new Set([0]);
  for (let grew = true; grew;) { grew = false; for (const l of b.links) if (seen.has(l.a) !== seen.has(l.b)) { seen.add(l.a).add(l.b); grew = true; } }
  if (seen.size < b.nodes.length) return 'Some joints are not connected.';
  return E.valid(E.fromBody(b, E.makeRng(1), 1000)) ? '' : 'The body is too wide or too tall.';
}
function drawBench() {
  const [c, w, h] = Paint.fit(bench), v = view(), C = Paint.C;
  c.fillStyle = C.sky2; c.fillRect(0, 0, w, h);
  c.strokeStyle = C.near; c.lineWidth = 1; c.globalAlpha = 0.5;
  for (let g = -1.5; g <= 3; g += 0.25) { c.beginPath(); c.moveTo(v.px(g), 0); c.lineTo(v.px(g), h); c.moveTo(0, v.py(g)); c.lineTo(w, v.py(g)); c.stroke(); }
  c.globalAlpha = 1;
  c.fillStyle = C.track; c.fillRect(0, v.py(-E.R), w, h);
  Paint.creature(c, body.nodes.map(n => ({ ...n, top: n.y })), body.links.map(l => ({ ...l, k: 1 })), v.px, v.py, v.s);
  if (grab && grab.to) {
    const n = body.nodes[grab.i];
    c.setLineDash([7, 6]); c.lineWidth = 4; c.strokeStyle = C.ink;
    c.beginPath(); c.moveTo(v.px(n.x), v.py(n.y)); c.lineTo(v.px(grab.to.x), v.py(grab.to.y)); c.stroke(); c.setLineDash([]);
  }
  const why = problem(body);
  $('verdict').textContent = why || `Ready: ${body.nodes.length} joints, ${body.links.filter(l => !l.m).length} bones, ${body.links.filter(l => l.m).length} muscles.`;
  $('evolveBody').disabled = !!why;
  $('undo').disabled = !past.length;
}
function pick(e) {
  const r = bench.getBoundingClientRect(), v = view();
  const at = { x: E.clamp(v.ix(e.clientX - r.left - bench.clientLeft), -1.35, 1.35), y: E.clamp(v.iy(e.clientY - r.top - bench.clientTop), 0, 2.25) };
  const reach = Math.max(0.17, 22 / v.s);
  let i = -1, best = reach, k = -1, near = Math.max(0.1, 14 / v.s);
  body.nodes.forEach((n, j) => { const d = Math.hypot(n.x - at.x, n.y - at.y); if (d < best) { best = d; i = j; } });
  body.links.forEach((l, j) => {
    const a = body.nodes[l.a], b = body.nodes[l.b], dx = b.x - a.x, dy = b.y - a.y;
    const t = E.clamp(((at.x - a.x) * dx + (at.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    const d = Math.hypot(a.x + dx * t - at.x, a.y + dy * t - at.y);
    if (d < near) { near = d; k = j; }
  });
  return { at, i, k };
}
const tidy = n => Math.round(n * 100) / 100;
bench.addEventListener('pointerdown', e => {
  const { at, i, k } = pick(e);
  try { bench.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  if (tool === 'Joint' && i < 0) {
    if (body.nodes.length >= E.LIMIT.nodes) { $('verdict').textContent = `A body can have at most ${E.LIMIT.nodes} joints.`; return; }
    remember(); body.nodes.push({ x: tidy(at.x), y: tidy(at.y) });
  } else if (tool === 'Move' && i >= 0) { remember(); grab = { i, move: true }; }
  else if (tool === 'Erase' && (i >= 0 || k >= 0)) {
    remember();
    if (i >= 0) {
      body.nodes.splice(i, 1);
      body.links = body.links.filter(l => l.a !== i && l.b !== i).map(l => ({ ...l, a: l.a - (l.a > i), b: l.b - (l.b > i) }));
    } else body.links.splice(k, 1);
  } else if (tool === 'Bone' || tool === 'Muscle') {
    if (i >= 0) grab = { i, to: at };
    else if (k >= 0) { remember(); body.links[k].m = tool === 'Muscle' ? 1 : 0; }
  }
  drawBench();
});
bench.addEventListener('pointermove', e => {
  if (!grab) return;
  const { at } = pick(e);
  if (grab.move) Object.assign(body.nodes[grab.i], { x: tidy(at.x), y: tidy(at.y) }); else grab.to = at;
  drawBench();
});
bench.addEventListener('pointerup', e => {
  if (grab && !grab.move) {
    const { i } = pick(e), a = grab.i, m = tool === 'Muscle' ? 1 : 0;
    if (i >= 0 && i !== a) {
      const old = body.links.find(l => (l.a === a && l.b === i) || (l.a === i && l.b === a));
      if (old || body.links.length < E.LIMIT.links) { remember(); if (old) old.m = m; else body.links.push({ a, b: i, m }); }
    }
  }
  grab = null; drawBench();
});
bench.addEventListener('pointercancel', () => { grab = null; drawBench(); });
function setTool(t) {
  tool = t; $('tip').textContent = TOOLS[t];
  for (const b of $('toolset').children) b.setAttribute('aria-pressed', b.textContent === t);
}
$('toolset').innerHTML = Object.keys(TOOLS).map(t => `<button>${t}</button>`).join('');
$('ready').innerHTML = Object.keys(BODIES).map(t => `<button>${t}</button>`).join('');
$('toolset').onclick = e => { if (e.target.tagName === 'BUTTON') setTool(e.target.textContent); };
$('ready').onclick = e => { if (e.target.tagName === 'BUTTON') { remember(); body = preset(e.target.textContent); drawBench(); } };
$('undo').onclick = () => { if (past.length) body = JSON.parse(past.pop()); drawBench(); };
$('clear').onclick = () => { remember(); body = { nodes: [], links: [] }; drawBench(); };

// ---------- Buttons ----------
const newRun = next => { begin(next); setRunning(true); goSee(); };
$('evolve').onclick = () => setRunning(!running);
$('one').onclick = () => loop(true);
const setPlaying = on => { playing = on; $('play').textContent = on ? 'Pause race' : 'Play race'; };
$('play').onclick = () => setPlaying(!playing);
$('again').onclick = () => { restart(); setPlaying(true); };
$('ghosts').onchange = restart;
$('watch').oninput = e => watch(+e.target.value);
$('chart').onclick = e => { if (e.currentTarget.pick) watch(e.currentTarget.pick(e.clientX)); };
$('form').onsubmit = e => e.preventDefault();
RANGES.forEach(id => $(id).addEventListener('input', () => label(id)));
$('fresh').onclick = () => newRun(new E.Evolution(readConfig()));
$('carry').onclick = () => {
  const from = evo.champion ? [evo.champion.genome, ...(evo.elite || [])] : evo.pop;
  newRun(new E.Evolution({ ...readConfig(), lockBody: evo.cfg.lockBody }, null, from));
};
$('undoRun').onclick = () => { const p = previous; setRunning(false); begin(p); goSee(); };
$('evolveBody').onclick = () => newRun(new E.Evolution({ ...readConfig(), lockBody: !$('reshape').checked }, body));

const say = t => { $('saveinfo').textContent = t; };
$('copy').onclick = async () => {
  if (!evo.gen) return say('Nothing to save yet. Run at least one generation.');
  const text = JSON.stringify(evo.save());
  $('savetext').value = text;
  try { await navigator.clipboard.writeText(text); say(`Copied generation ${evo.gen}, ${Math.round(text.length / 1024)} KB.`); }
  catch { $('savetext').select(); say('Copying is blocked here. The text is selected, so press Ctrl+C or Cmd+C.'); }
};
$('load').onclick = () => {
  let next;
  try { next = E.Evolution.load(JSON.parse($('savetext').value)); }
  catch (err) { return say(err instanceof SyntaxError ? 'That text is not a complete save. Copy all of it and try again.' : err.message); }
  setRunning(false); begin(next); say(`Loaded generation ${evo.gen}.`); goSee();
};
$('example').onclick = () => { setRunning(false); begin(E.Evolution.load(structuredClone(STARTER))); say('Loaded the example run.'); goSee(); };

// ---------- Start ----------
function start(kept) {
  Paint.readColours();
  let first = null;
  for (const s of [kept && kept.run, store.get(), structuredClone(STARTER)]) {
    if (first || !s) continue;
    try { first = E.Evolution.load(s); } catch { /* damaged or old: try the next */ }
  }
  begin(first, false);
  if (kept && kept.body && Array.isArray(kept.body.nodes)) body = kept.body;
  setTool('Joint'); setPlaying(playing); drawBench();
  requestAnimationFrame(t => { last = t; frame(t); });
  if (kept && kept.running) setRunning(true);
}
const sizes = new ResizeObserver(() => { if (evo) { draw(); refresh(); drawBench(); } });
['stage', 'brain', 'chart', 'bench'].forEach(id => sizes.observe($(id)));
const recolour = () => { Paint.readColours(); if (evo) { draw(); drawBench(); } };
new MutationObserver(recolour).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);
addEventListener('pagehide', () => { if (evo && evo.gen) store.set(evo.save()); });

const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => ({ run: evo.gen ? evo.save() : null, body, running }));
if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
}
