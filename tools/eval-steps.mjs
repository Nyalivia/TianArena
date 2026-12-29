// 评估 ES 各 checkpoint：每个 step 目录跑 2 个种子 × 2 个对位，报 RNN 场均击杀与命中率
import fs from 'node:fs';
import path from 'node:path';
import { runMatch } from './sim-cli.js';
const stepsDir = process.argv[2] || 'models/steps';
const baseDir = process.argv[3] || 'models';
const seeds = [901, 902];
function evalDir(dir) {
  const red = JSON.parse(fs.readFileSync(path.join(dir, 'red.json'), 'utf8'));
  const blue = JSON.parse(fs.readFileSync(path.join(dir, 'blue.json'), 'utf8'));
  let kr = 0, krDeaths = 0, kb = 0, kbDeaths = 0, accR = 0, accB = 0;
  for (const seed of seeds) {
    const s1 = runMatch({ red: { rnn: red }, blue: 'bot' }, { seed, maxTime: 1200 }).summary;
    kr += s1.red.kills; krDeaths += s1.blue.kills; accR += s1.red.acc;
    const s2 = runMatch({ red: 'bot', blue: { rnn: blue } }, { seed, maxTime: 1200 }).summary;
    kb += s2.blue.kills; kbDeaths += s2.red.kills; accB += s2.blue.acc;
  }
  return { red: kr / seeds.length, redDeaths: krDeaths / seeds.length, blue: kb / seeds.length, blueDeaths: kbDeaths / seeds.length, accR: accR / seeds.length, accB: accB / seeds.length };
}
const rows = [['init', evalDir(baseDir)]];
const steps = fs.existsSync(stepsDir) ? fs.readdirSync(stepsDir).sort((a, b) => parseInt(a.split('-')[1]) - parseInt(b.split('-')[1])) : [];
for (const st of steps) rows.push([st, evalDir(path.join(stepsDir, st))]);
for (const [name, r] of rows) {
  console.log(`${name.padEnd(12)} 红: 击杀 ${r.red.toFixed(1)} 死亡 ${r.redDeaths.toFixed(1)} 命中 ${(r.accR * 100).toFixed(0)}% | 蓝: 击杀 ${r.blue.toFixed(1)} 死亡 ${r.blueDeaths.toFixed(1)} 命中 ${(r.accB * 100).toFixed(0)}%`);
}
