// Makes js/starter.js, the example run the page opens with.
// Usage: node tools/train.js [generations] [body] [task] [seed] [out]
const fs = require('fs'), path = require('path');
const E = require('../js/engine.js')(), BODIES = require('../js/bodies.js');
const [gens = 120, name = 'Dog', task = 'tall', seed = 7, out = path.join(__dirname, '../js/starter.js')] = process.argv.slice(2);
const b = BODIES[name];
const body = b && { nodes: b.nodes.map(([x, y]) => ({ x, y })), links: b.links.map(([a, c, m]) => ({ a, b: c, m })) };
const e = new E.Evolution({ task, seed: +seed, pop: 160, lockBody: !!body }, body);
for (let i = 0; i < gens; i++) {
  const s = e.advance(e.pop.map(g => E.evaluate(g, e.cfg)));
  if (s.gen % 20 === 0) console.log(name, seed, 'gen', s.gen, 'best', s.best, 'm', s.dist, 'median', s.median);
}
fs.writeFileSync(out, '// Example run, made by tools/train.js. Do not edit by hand.\nconst STARTER = ' + JSON.stringify(e.save()) + ';\n');
