#!/usr/bin/env node
// 头对头（head-to-head）评估：A 目录的红/蓝模型 对 B 目录的旧模型，打完整三局两胜赛制
// 用法：node tools/h2h.mjs <dirA> <dirB> [--n 20] [--seed0 500]
import fs from 'node:fs';
import path from 'node:path';
import { runMatch } from './sim-cli.js';

const a = process.argv[2] || 'models', b = process.argv[3] || 'models_old';
let n = 20, seed0 = 500;
for (let i = 4; i < process.argv.length; i++) {
  if (process.argv[i] === '--n') n = parseInt(process.argv[++i], 10);
  else if (process.argv[i] === '--seed0') seed0 = parseInt(process.argv[++i], 10);
}
const load = (d) => ({ red: JSON.parse(fs.readFileSync(path.join(d, 'red.json'), 'utf8')), blue: JSON.parse(fs.readFileSync(path.join(d, 'blue.json'), 'utf8')) });
const A = load(a), B = load(b);

function series(label, redEng, blueEng, aIsRed) {
  let aW = 0, bW = 0, aRounds = 0, bRounds = 0, aK = 0, bK = 0, aAcc = 0, bAcc = 0;
  for (let i = 0; i < n; i++) {
    const { summary } = runMatch({ red: redEng, blue: blueEng }, { seed: seed0 + i, maxTime: 1200 });
    if (summary.winner === null) { /* 平局 */ } else if (summary.winner === (aIsRed ? 'red' : 'blue')) aW++; else bW++;
    for (const h of summary.history) { if (h.winner === (aIsRed ? 'red' : 'blue')) aRounds++; else if (h.winner) bRounds++; }
    const aSide = aIsRed ? summary.red : summary.blue, bSide = aIsRed ? summary.blue : summary.red;
    aK += aSide.kills; bK += bSide.kills; aAcc += aSide.acc; bAcc += bSide.acc;
  }
  console.log(`${label}\n  比赛: A 胜 ${aW} / B 胜 ${bW}（n=${n}）  A 胜率 ${(aW / n * 100).toFixed(0)}%  小局 A ${aRounds} : B ${bRounds}\n  场均击杀 A ${(aK / n).toFixed(1)} : B ${(bK / n).toFixed(1)}  命中率 A ${(aAcc / n * 100).toFixed(1)}% / B ${(bAcc / n * 100).toFixed(1)}%`);
  return { aW, bW };
}
console.log(`A=${a}  vs  B=${b}（n=${n}, seed0=${seed0}）`);
series('① 新红(A.red) vs 旧蓝(B.blue)：', { rnn: A.red }, { rnn: B.blue }, true);
series('② 旧红(B.red) vs 新蓝(A.blue)：', { rnn: B.red }, { rnn: A.blue }, false);
