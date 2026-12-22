# Evolution-Simulator

Creatures made of joints, bones and muscles evolve to walk, hold their heads up or jump. Each one has a small neural network for a brain, and nobody programs how it moves. Everything runs in the browser, with no server and no dependencies.

## Run it

Download the repository and open `index.html`.

## What it does

- Races the current champion against champions of earlier generations
- Evolves bodies and brains together, using species, crossover and mutation
- Splits the work across processor cores with Web Workers
- Gives the same result every time for the same seed and settings
- Lets you draw your own creature, change gravity, grip and terrain, and save runs

## Tests

Needs Node.js 22 or newer.

```bash
node --test
```

See [GUIDE.md](GUIDE.md) for how it works and how to build it step by step.

Built with Claude Code.
