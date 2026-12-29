#!/usr/bin/env node
// 评估：完整赛制（三局两胜）对比胜率
// 用法：
//   node train/eval.js --vs-bot --dir models --n 6            # models 里的红/蓝模型分别对脚本教师
//   node train/eval.js --red rnn:models/red.json --blue bot --n 6 --seed0 100
import { runMatch, loadEngine } from '../tools/sim-cli.js';

function parseArgs(argv) {
  const a = { red: null, blue: null, n: 6, seed0: 100, vsBot: false, dir: 'models', maxTime: 1200 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--red') { a.red = v; i++; }
    else if (k === '--blue') { a.blue = v; i++; }
    else if (k === '--n') { a.n = parseInt(v, 10); i++; }
    else if (k === '--seed0') { a.seed0 = parseInt(v, 10); i++; }
    else if (k === '--dir') { a.dir = v; i++; }
    else if (k === '--vs-bot') { a.vsBot = true; }
    else if (k === '--max-time') { a.maxTime = parseInt(v, 10); i++; }
  }
  return a;
}

function runSeries(name, redEng, blueEng, n, seed0, maxTime) {
  let rw = 0, bw = 0, dr = 0;
  let roundsRed = 0, roundsBlue = 0, redKills = 0, blueKills = 0, accR = 0, accB = 0;
  for (let i = 0; i < n; i++) {
    const { summary } = runMatch({ red: redEng, blue: blueEng }, { seed: seed0 + i, maxTime });
    if (summary.winner === 'red') rw++;
    else if (summary.winner === 'blue') bw++;
    else dr++;
    for (const h of summary.history) {
      if (h.winner === 'red') roundsRed++;
      else if (h.winner === 'blue') roundsBlue++;
    }
    redKills += summary.red.kills;
    blueKills += summary.blue.kills;
    accR += summary.red.acc;
    accB += summary.blue.acc;
  }
  console.log(`[${name}] 比赛 红胜 ${rw} / 蓝胜 ${bw} / 平 ${dr}（n=${n}）  小局 红 ${roundsRed} : 蓝 ${roundsBlue}`);
  console.log(`    场均击杀 红 ${(redKills / n).toFixed(1)} : 蓝 ${(blueKills / n).toFixed(1)}  命中率 红 ${(accR / n * 100).toFixed(1)}% / 蓝 ${(accB / n * 100).toFixed(1)}%`);
  return { rw, bw, dr, roundsRed, roundsBlue };
}

const args = parseArgs(process.argv);
const t0 = Date.now();
if (args.vsBot) {
  runSeries('红模型(红方) vs 教师(蓝方)', loadEngine(`rnn:${args.dir}/red.json`), 'bot', args.n, args.seed0, args.maxTime);
  runSeries('教师(红方) vs 蓝模型(蓝方)', 'bot', loadEngine(`rnn:${args.dir}/blue.json`), args.n, args.seed0, args.maxTime);
} else {
  runSeries(`${args.red} vs ${args.blue}`, loadEngine(args.red || 'bot'), loadEngine(args.blue || 'bot'), args.n, args.seed0, args.maxTime);
}
console.log(`eval 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
