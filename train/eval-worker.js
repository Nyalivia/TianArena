// 对抗评估 worker：给定红蓝权重，打若干"先到 N 分"的短对局，返回每局的比分
import { parentPort } from 'node:worker_threads';
import { World } from '../src/world.js';
import { CFG } from '../src/config.js';
import { brainFactories } from '../src/engines.js';

parentPort.on('message', (task) => {
  const { id, spec, red, blue, seeds, maxSeconds } = task;
  const startRounds = task.startRounds || seeds.map(() => 0);
  const dt = 1 / CFG.tickRate;
  const maxTicks = Math.round(maxSeconds * CFG.tickRate);
  const out = [];
  for (let si = 0; si < seeds.length; si++) {
    const seed = seeds[si];
    const world = new World({ seed, startRound: startRounds[si], brains: brainFactories({ red: { rnn: { spec, weights: red } }, blue: { rnn: { spec, weights: blue } } }) });
    let ticks = 0;
    while (ticks < maxTicks && world.phase === 'playing') { world.step(dt); ticks++; }
    out.push({ seed, red: world.teams.red.roundScore, blue: world.teams.blue.roundScore, done: world.phase !== 'playing' });
  }
  parentPort.postMessage({ id, results: out });
});
