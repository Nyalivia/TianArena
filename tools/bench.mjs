#!/usr/bin/env node
// 训练速度基准：固定种子跑若干短局，输出 ticks/s（单线程吞吐）与 ms/tick
// 用法：node tools/bench.mjs [--dir models] [--maxTime 30] [--seeds 3]
import fs from 'node:fs';
import { runMatch } from './sim-cli.js';

const args = { dir: 'models', maxTime: 30, seeds: 3 };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (k === '--dir') args.dir = process.argv[++i];
  else if (k === '--maxTime') args.maxTime = parseFloat(process.argv[++i]);
  else if (k === '--seeds') args.seeds = parseInt(process.argv[++i], 10);
}
const red = JSON.parse(fs.readFileSync(`${args.dir}/red.json`, 'utf8'));
const blue = JSON.parse(fs.readFileSync(`${args.dir}/blue.json`, 'utf8'));

function bench(name, spec) {
  runMatch(spec, { seed: 1, maxTime: 5 }); // 预热 JIT
  let ticks = 0;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < args.seeds; i++) ticks += runMatch(spec, { seed: 101 + i * 17, maxTime: args.maxTime }).ticks;
  const dt = Number(process.hrtime.bigint() - t0) / 1e9;
  console.log(`${name.padEnd(12)} ${String(ticks).padStart(6)} ticks / ${dt.toFixed(2)}s = ${(ticks / dt).toFixed(0)} ticks/s  (${((dt / ticks) * 1000).toFixed(3)} ms/tick)`);
  return ticks;
}

const rnnSpec = { red: { rnn: red }, blue: { rnn: blue } };
bench('rnn-vs-rnn', rnnSpec);
bench('bot-vs-bot', { red: 'bot', blue: 'bot' });
bench('rnn-vs-bot', { red: { rnn: red }, blue: 'bot' });
