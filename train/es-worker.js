// ES 评估 worker：给定候选权重，跑若干短局，返回适应度
import { parentPort } from 'node:worker_threads';
import { World } from '../src/world.js';
import { CFG } from '../src/config.js';
import { brainFactories } from '../src/engines.js';

function episodeFitness(world, team) {
  const other = team === 'red' ? 'blue' : 'red';
  const diff = world.teams[team].roundScore - world.teams[other].roundScore;
  let dmgDiff = 0, cover = 0, idle = 0, n = 0;
  for (const a of world.teams[team].agents) {
    dmgDiff += a.rw.dmgDealt - a.rw.dmgTaken;
    cover += a.rw.coverTicks;
    idle += a.rw.idleTicks;
    n += a.rw.totalTicks;
  }
  return diff + 0.35 * (dmgDiff / 100) + 0.5 * (cover / Math.max(1, n)) - 0.1 * (idle / Math.max(1, n));
}

parentPort.on('message', (task) => {
  const { id, team, spec, weights, opponent, seeds, seconds } = task;
  const dt = 1 / CFG.tickRate;
  let total = 0;
  for (let i = 0; i < seeds.length; i++) {
    const oppSpec = opponent.kind === 'bot' ? 'bot' : { rnn: opponent.model };
    const mySpec = { rnn: { spec, weights: Array.from(weights) } };
    const spec2 = team === 'red' ? { red: mySpec, blue: oppSpec } : { red: oppSpec, blue: mySpec };
    const world = new World({ seed: seeds[i], brains: brainFactories(spec2), trackReward: true });
    const maxTicks = Math.round(seconds * CFG.tickRate);
    let ticks = 0;
    while (ticks < maxTicks && world.phase === 'playing') {
      world.step(dt);
      ticks++;
    }
    total += episodeFitness(world, team);
  }
  parentPort.postMessage({ id, fitness: total / seeds.length });
});
