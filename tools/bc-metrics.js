#!/usr/bin/env node
// 离线诊断：在教师（或指定引擎）生成的数据上评估 RNN 的模仿指标
// 用法：node tools/bc-metrics.js models --red rnn:models/red.json --blue bot --seed 4242 --seconds 30
import fs from 'node:fs';
import path from 'node:path';
import { World } from '../src/world.js';
import { CFG } from '../src/config.js';
import { Rnn, quantize8 } from '../src/rnn.js';
import { brainFactories } from '../src/engines.js';
import { loadEngine } from './sim-cli.js';
import { INPUT_DIM } from '../src/features.js';

const args = { dir: 'models', seconds: 30, seed: 4242, red: null };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (k === '--seconds') args.seconds = parseFloat(process.argv[++i]);
  else if (k === '--seed') args.seed = parseInt(process.argv[++i], 10);
  else if (k === '--dir') args.dir = process.argv[++i];
  else if (k === '--red') args.red = process.argv[++i];
}
const redJson = JSON.parse(fs.readFileSync(path.join(args.dir, 'red.json'), 'utf8'));
const blueJson = JSON.parse(fs.readFileSync(path.join(args.dir, 'blue.json'), 'utf8'));
const spec = redJson.spec;
const heads = { red: redJson.head || {}, blue: blueJson.head || {} };
const thr = { red: { fire: heads.red.fire ?? 0.5, reload: heads.red.reload ?? 0.5 }, blue: { fire: heads.blue.fire ?? 0.5, reload: heads.blue.reload ?? 0.5 } };

// 1) 用教师打一局，记录 RNN 在"教师轨迹"上的预测 vs 教师动作
const store = { feat: [], tgt: [] };
for (let i = 0; i < 10; i++) { store.feat.push([]); store.tgt.push([]); }

class EvalBrain {
  constructor(inner, agentId, rnn) { this.inner = inner; this.id = agentId; this.rnn = rnn; }
  reset() { this.inner.reset(); this.rnn.reset(); }
  act(feat, ctx) {
    const ta = this.inner.act(feat, ctx);
    const y = this.rnn.forward(feat);
    store.feat[this.id].push(Float32Array.from(feat));
    store.tgt[this.id].push([ta.turn, ta.fwd, ta.strafe, ta.fire ? 1 : 0, ta.reload ? 1 : 0]);
    store.pred = store.pred || [];
    store.pred[this.id] = store.pred[this.id] || [];
    store.pred[this.id].push([y[0], y[1], y[2], y[3], y[4]]);
    return ta; // 教师驱动
  }
}
const redEng = args.red || 'bot';
const brains = { red: [], blue: [] };
const engineSpec = { red: loadEngine(redEng), blue: 'bot' };
for (const team of ['red', 'blue']) {
  for (let i = 0; i < 5; i++) {
    const id = team === 'red' ? i : 5 + i;
    const inner = brainFactories({ red: engineSpec.red, blue: engineSpec.blue })[team](null, team, i);
    const rnn = team === 'red' ? new Rnn(spec, redJson.weights) : new Rnn(spec, blueJson.weights);
    brains[team].push(new EvalBrain(inner, id, rnn));
  }
}
const w = new World({ seed: args.seed, brains });
const dt = 1 / CFG.tickRate;
const maxTicks = Math.round(args.seconds * CFG.tickRate);
for (let t = 0; t < maxTicks && w.phase === 'playing'; t++) w.step(dt);

for (const team of ['red', 'blue']) {
  let mseMove = 0, maeTurn = 0, tp = 0, fp = 0, fn = 0, tn = 0, n = 0, rtp = 0, rfp = 0, rfn = 0;
  let dirOk = 0, dirN = 0;
  for (let i = 0; i < 5; i++) {
    const id = team === 'red' ? i : 5 + i;
    const nT = store.tgt[id].length;
    for (let t = 0; t < nT; t++) {
      const tg = store.tgt[id][t];
      const pr = store.pred[id][t];
      maeTurn += Math.abs(pr[0] - tg[0]);
      mseMove += (pr[1] - tg[1]) ** 2 + (pr[2] - tg[2]) ** 2;
      const tf = thr[team].fire, tr = thr[team].reload;
      if (tg[3] > 0.5 && pr[3] > tf) tp++; else if (tg[3] <= 0.5 && pr[3] > tf) fp++; else if (tg[3] > 0.5) fn++; else tn++;
      if (tg[4] > 0.5 && pr[4] > tr) rtp++; else if (tg[4] <= 0.5 && pr[4] > tr) rfp++; else if (tg[4] > 0.5) rfn++;
      const q1 = quantize8(pr[1], pr[2]), q2 = quantize8(tg[1], tg[2]);
      dirN++; if (q1.f === q2.f && q1.s === q2.s) dirOk++;
      n++;
    }
  }
  console.log(`${team}: n=${n}  moveMSE=${(mseMove / n).toFixed(3)}  turnMAE=${(maeTurn / n).toFixed(3)}  8dirAcc=${(dirOk / dirN * 100).toFixed(1)}%`);
  console.log(`      fire: P=${(tp / Math.max(1, tp + fp) * 100).toFixed(1)}% R=${(tp / Math.max(1, tp + fn) * 100).toFixed(1)}% (pos ${tp + fn}/${n} = ${((tp + fn) / n * 100).toFixed(1)}%)   reload: P=${(rtp / Math.max(1, rtp + rfp) * 100).toFixed(1)}% R=${(rtp / Math.max(1, rtp + rfn) * 100).toFixed(1)}%`);
}
