// DRAWING: turns numbers into pictures. Reads the simulation, never changes it.
const Paint = (() => {
  const NAMES = ['sky', 'sky2', 'far', 'near', 'track', 'track2', 'line', 'ink', 'bone', 'flesh', 'flex', 'sun', 'panel', 'soft', 'text'];
  let C = {};

  // Canvas needs real colours, so ask the browser to resolve the CSS variables.
  function readColours() {
    const p = document.createElement('i');
    document.body.append(p);
    for (const n of NAMES) { p.style.color = `var(--${n})`; C[n] = getComputedStyle(p).color; }
    p.remove();
  }

  // Match the canvas's pixels to its size on screen.
  function fit(canvas) {
    const r = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) {
      canvas.width = Math.round(w * r); canvas.height = Math.round(h * r);
    }
    const c = canvas.getContext('2d');
    c.setTransform(r, 0, 0, r, 0, 0);
    return [c, w, h];
  }

  const disc = (c, x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, 7); };

  // px, py: functions from metres to pixels. s: pixels per metre.
  function creature(c, nodes, links, px, py, s, ghost) {
    c.lineCap = c.lineJoin = 'round';
    const line = l => { c.beginPath(); c.moveTo(px(nodes[l.a].x), py(nodes[l.a].y)); c.lineTo(px(nodes[l.b].x), py(nodes[l.b].y)); c.stroke(); };
    if (ghost) {
      c.globalAlpha = 0.34; c.strokeStyle = c.fillStyle = C.text;
      c.beginPath(); c.lineWidth = s * 0.1;
      links.forEach(l => { c.moveTo(px(nodes[l.a].x), py(nodes[l.a].y)); c.lineTo(px(nodes[l.b].x), py(nodes[l.b].y)); });
      c.stroke();
      c.globalAlpha = 1;
      return;
    }
    for (const l of links) if (l.m) {               // muscles: fatter and brighter when short
      const a = nodes[l.a], b = nodes[l.b], x1 = px(a.x), y1 = py(a.y), x2 = px(b.x), y2 = py(b.y);
      const d = Math.hypot(x2 - x1, y2 - y1) || 1, squeeze = Math.max(-1, Math.min(1, (1 - l.k) * 3));
      const w = s * (0.13 + 0.07 * squeeze), nx = (-(y2 - y1) / d) * w, ny = ((x2 - x1) / d) * w;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      c.beginPath(); c.moveTo(x1, y1);
      c.quadraticCurveTo(mx + nx * 1.6, my + ny * 1.6, x2, y2);
      c.quadraticCurveTo(mx - nx * 1.6, my - ny * 1.6, x1, y1);
      c.fillStyle = squeeze > 0.1 ? C.flex : C.flesh; c.fill();
      c.lineWidth = Math.max(1, s * 0.022); c.strokeStyle = C.ink; c.stroke();
    }
    for (const l of links) if (!l.m) {
      c.strokeStyle = C.ink; c.lineWidth = s * 0.15; line(l);
      c.strokeStyle = C.bone; c.lineWidth = s * 0.1; line(l);
    }
    const head = nodes.reduce((m, n, i) => (n.top > nodes[m].top ? i : m), 0);
    nodes.forEach((n, i) => {
      const x = px(n.x), y = py(n.y), r = s * (i === head ? 0.19 : 0.12);
      disc(c, x, y, r); c.fillStyle = i === head ? C.sun : C.bone; c.fill();
      c.lineWidth = Math.max(1.2, s * 0.026); c.strokeStyle = C.ink; c.stroke();
      if (i !== head) return;
      for (const o of [0, 0.13]) {
        disc(c, x + s * o, y - s * 0.04, s * 0.062); c.fillStyle = '#fff'; c.fill(); c.lineWidth = Math.max(0.8, s * 0.014); c.stroke();
        disc(c, x + s * (o + 0.022), y - s * 0.04, s * 0.028); c.fillStyle = '#111'; c.fill();
      }
    });
  }

  function poseOf(sim) {
    const ids = new Map(sim.genome.nodes.map((n, i) => [n.id, i]));
    return {
      nodes: sim.genome.nodes.map((n, i) => ({ x: sim.x[i], y: sim.y[i], top: n.y })),
      links: sim.genome.links.map((l, i) => ({ a: ids.get(l.a), b: ids.get(l.b), m: l.m, k: sim.len[i] / sim.rest[i] })),
    };
  }

  const hill = (x, k) => Math.sin(x * 0.9 + k) * 0.5 + Math.sin(x * 0.37 + k * 2) * 0.5;

  function stage(canvas, runners, cam) {
    const [c, w, h] = fit(canvas);
    const s = Math.min(h / 4.6, w / 5.2), gy = h * 0.72;
    const px = x => (x - cam.x) * s + w * 0.45, py = y => gy - (y - cam.y) * s;
    const sky = c.createLinearGradient(0, 0, 0, gy);
    sky.addColorStop(0, C.sky); sky.addColorStop(1, C.sky2);
    c.fillStyle = sky; c.fillRect(0, 0, w, h);
    disc(c, w * 0.8, h * 0.2, h * 0.085); c.fillStyle = C.sun; c.fill();
    [[C.far, 0.12, 0.17, 0.62, 1], [C.near, 0.3, 0.1, 0.72, 4]].forEach(([col, par, amp, base, k]) => {
      c.beginPath(); c.moveTo(0, h);
      for (let x = 0; x <= w + 8; x += 8) c.lineTo(x, h * base - hill((x + cam.x * s * par) / 170, k) * h * amp * 0.6);
      c.lineTo(w, h); c.fillStyle = col; c.fill();
    });
    if (!runners.length) return;

    const g = runners[0].sim.ground, x0 = cam.x - (w * 0.45) / s - 0.2, x1 = x0 + w / s + 0.5;
    const edge = off => { c.beginPath(); for (let x = Math.floor(x0 * 10) / 10; x < x1; x += 0.1) c.lineTo(px(x), py(g.at(x)) + off); };
    edge(0); c.lineTo(w, h + 5); c.lineTo(0, h + 5); c.fillStyle = C.track; c.fill();
    edge(s * 0.42); c.lineTo(w, h + 5); c.lineTo(0, h + 5); c.fillStyle = C.track2; c.fill();
    c.strokeStyle = C.line; c.lineWidth = Math.max(2, s * 0.045);
    edge(0); c.stroke();
    c.lineWidth = Math.max(1, s * 0.02); edge(s * 0.42); c.stroke();
    c.fillStyle = C.line; c.textAlign = 'center'; c.textBaseline = 'top';
    c.font = `700 ${Math.round(Math.max(16, s * 0.34))}px "Barlow Condensed", "Arial Narrow", sans-serif`;
    for (let m = Math.ceil(x0 / 5) * 5; m < x1; m += 5) {
      const y = py(g.at(m));
      c.fillRect(px(m) - 1.5, y, 3, s * 0.42);
      c.fillText(m === 0 ? 'Start' : m + ' m', px(m), y + s * 0.52);
    }

    runners.slice().reverse().forEach(r => {
      const p = poseOf(r.sim);
      creature(c, p.nodes, p.links, px, py, s, !r.main);
      if (r.main) return;
      const top = Math.max(...p.nodes.map(n => n.y)), x = px(r.sim.cx);
      if (x < -30 || x > w + 30) return;
      c.font = '600 14px Barlow, sans-serif'; c.fillStyle = C.text; c.textBaseline = 'bottom';
      c.fillText('Gen ' + r.gen, x, py(top) - s * 0.12);
    });
    // Arrows for rivals that fell out of view.
    const behind = runners.filter(r => !r.main && px(r.sim.cx) < -30);
    c.textAlign = 'left'; c.font = '600 14px Barlow, sans-serif'; c.fillStyle = C.text; c.textBaseline = 'alphabetic';
    behind.forEach((r, i) => c.fillText(`\u2190 Gen ${r.gen}, ${(runners[0].sim.cx - r.sim.cx).toFixed(0)} m back`, 16, gy - s * 0.35 - i * 20));
  }

  // The brain: senses on the left, hidden neurons, muscles on the right.
  function brain(canvas, sim, E) {
    const [c, w, h] = fit(canvas), g = sim.genome;
    c.clearRect(0, 0, w, h);
    const muscles = g.links.map((l, i) => [l, i]).filter(([l]) => l.m);
    const senses = E.GLOBAL.map((name, i) => ({ name, v: sim.inp[i], w: k => g.g[k * E.G + i] }))
      .concat(g.nodes.map((n, i) => ({ name: 'Touch ' + (i + 1), v: sim.inp[E.G + i], w: k => n.w[k] })));
    const col = (n, x) => Array.from({ length: n }, (_, i) => [x, 12 + ((i + 0.5) / n) * (h - 24)]);
    const A = col(senses.length, 82), B = col(E.H, w * 0.55), D = col(muscles.length, w - 92);
    const wire = (p, r, v) => {
      if (Math.abs(v) < 0.25) return;
      c.globalAlpha = Math.min(0.85, Math.abs(v) * 0.4); c.strokeStyle = v > 0 ? C.flesh : C.soft;
      c.lineWidth = Math.min(3, Math.abs(v) * 1.3);
      c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(r[0], r[1]); c.stroke();
    };
    senses.forEach((s, i) => B.forEach((b, k) => wire(A[i], b, s.w(k) * Math.min(1, 0.35 + Math.abs(s.v)))));
    muscles.forEach(([l], i) => B.forEach((b, k) => wire(b, D[i], l.wo[k] * (0.35 + Math.abs(sim.hid[k])))));
    c.globalAlpha = 1;
    const cell = (p, v, r) => {
      disc(c, p[0], p[1], r); c.fillStyle = C.panel; c.fill();
      disc(c, p[0], p[1], Math.max(1, r * Math.min(1, Math.abs(v)))); c.fillStyle = v > 0 ? C.flesh : C.soft; c.fill();
      disc(c, p[0], p[1], r); c.strokeStyle = C.text; c.lineWidth = 1.3; c.stroke();
    };
    c.font = '13px Barlow, sans-serif'; c.textBaseline = 'middle';
    c.textAlign = 'right'; senses.forEach((s, i) => { cell(A[i], s.v, 5.5); c.fillStyle = C.text; c.fillText(s.name, A[i][0] - 11, A[i][1]); });
    B.forEach((b, k) => cell(b, sim.hid[k], 9));
    c.textAlign = 'left'; muscles.forEach(([, i], n) => { cell(D[n], sim.out[i], 6.5); c.fillStyle = C.text; c.fillText('Muscle ' + (n + 1), D[n][0] + 13, D[n][1]); });
  }

  return { readColours, fit, creature, stage, brain, disc, get C() { return C; } };
})();
