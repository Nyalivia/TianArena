// 快速对战：RNN 红模型 vs 教师；教师 vs RNN 蓝模型；各一局，输出击杀/命中率
import fs from 'node:fs';
import { runMatch } from './sim-cli.js';
const dir = process.argv[2] || 'models';
const red = JSON.parse(fs.readFileSync(`${dir}/red.json`, 'utf8'));
const blue = JSON.parse(fs.readFileSync(`${dir}/blue.json`, 'utf8'));
for (const [name, spec] of [['RNN红 vs 教师蓝', { red: { rnn: red }, blue: 'bot' }], ['教师红 vs RNN蓝', { red: 'bot', blue: { rnn: blue } }]]) {
  let k = 0, kk = 0, rw = 0, bw = 0, rounds = 0, rr = 0, br = 0, acc = [0, 0], shots = [0, 0];
  for (const seed of [2, 3, 4]) {
    const { summary } = runMatch(spec, { seed, maxTime: 1200 });
    k += summary[name.startsWith('RNN') ? 'red' : 'blue'].kills; kk += summary[name.startsWith('RNN') ? 'blue' : 'red'].kills;
    acc[0] += summary.red.acc; acc[1] += summary.blue.acc;
    if (summary.winner === 'red') rw++; else if (summary.winner === 'blue') bw++;
    for (const h of summary.history) { rounds++; if (h.winner === 'red') rr++; else if (h.winner === 'blue') br++; }
  }
  console.log(`${name}: 场均击杀 RNN方 ${(k/3).toFixed(1)} : 教师方 ${(kk/3).toFixed(1)}  比赛 R ${rw}:B ${bw} 小局 ${rr}:${br}  命中率 红 ${(acc[0]/3*100).toFixed(0)}% 蓝 ${(acc[1]/3*100).toFixed(0)}%`);
}
