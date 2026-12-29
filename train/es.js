#!/usr/bin/env node
// 阶段二：OpenAI-ES 自博弈微调（红蓝交替；对手 = 另一半场当前模型 / 脚本教师 混合；固定随机种子降噪）
// 用法：node train/es.js --gens 200 --pop 16 --sigma 0.04 --lr 0.01 --seconds 22 --seeds 2 --workers 8 --init models --out models
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { serializeModel, paramCount } from '../src/rnn.js';
import { mulberry32, gauss } from '../src/rng.js';

function parseArgs(argv) {
  const a = { gens: 100, pop: 16, sigma: 0.04, lr: 0.01, seconds: 22, seedN: 2, workers: Math.max(1, Math.min(8, os.cpus().length)), init: 'models', out: 'models', seed: 777, evalEvery: 0, lrDecay: 0.6, log: null, ckptEvery: 0 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--gens') { a.gens = parseInt(v, 10); i++; }
    else if (k === '--pop') { a.pop = parseInt(v, 10); i++; }
    else if (k === '--sigma') { a.sigma = parseFloat(v); i++; }
    else if (k === '--lr') { a.lr = parseFloat(v); i++; }
    else if (k === '--seconds') { a.seconds = parseFloat(v); i++; }
    else if (k === '--seeds') { a.seedN = parseInt(v, 10); i++; }
    else if (k === '--workers') { a.workers = parseInt(v, 10); i++; }
    else if (k === '--init') { a.init = v; i++; }
    else if (k === '--out') { a.out = v; i++; }
    else if (k === '--seed') { a.seed = parseInt(v, 10); i++; }
    else if (k === '--ckptEvery') { a.ckptEvery = parseInt(v, 10); i++; }
  }
  return a;
}

class Adam {
  constructor(n, lr) {
    this.m = new Float64Array(n);
    this.v = new Float64Array(n);
    this.t = 0;
    this.lr = lr;
  }
  // 按 OpenAI-ES 的写法：梯度已带 1/(2Pσ)
  step(theta, g) {
    const { m, v } = this;
    this.t++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const lr = this.lr * Math.sqrt(1 - Math.pow(b2, this.t)) / (1 - Math.pow(b1, this.t));
    for (let i = 0; i < theta.length; i++) {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      theta[i] += lr * m[i] / (Math.sqrt(v[i]) + eps);
    }
  }
}

class WorkerPool {
  constructor(n) {
    this.workers = [];
    for (let i = 0; i < n; i++) {
      this.workers.push(new Worker(new URL('./es-worker.js', import.meta.url)));
    }
  }
  run(tasks) {
    return new Promise((resolve) => {
      const results = new Array(tasks.length);
      let next = 0;
      let done = 0;
      if (tasks.length === 0) return resolve(results);
      const dispatch = (w) => {
        if (next >= tasks.length) return;
        const idx = next++;
        const task = tasks[idx];
        const handler = (msg) => {
          if (msg.id !== task.id) return;
          w.off('message', handler);
          results[idx] = msg.fitness;
          done++;
          if (done === tasks.length) resolve(results);
          else dispatch(w);
        };
        w.on('message', handler);
        w.postMessage(task);
      };
      for (const w of this.workers) dispatch(w);
    });
  }
  close() {
    for (const w of this.workers) w.terminate();
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const redJson = JSON.parse(fs.readFileSync(path.join(args.init, 'red.json'), 'utf8'));
  const blueJson = JSON.parse(fs.readFileSync(path.join(args.init, 'blue.json'), 'utf8'));
  const spec = redJson.spec;
  const nP = paramCount(spec);
  const theta = { red: Float64Array.from(redJson.weights), blue: Float64Array.from(blueJson.weights) };
  const adam = { red: new Adam(nP, args.lr), blue: new Adam(nP, args.lr) };
  const meta = { red: { ...(redJson.meta || {}) }, blue: { ...(blueJson.meta || {}) } };
  // 保留 BC 标定出来的输出头（fire/reload 阈值、turnGain），不要被 ES 覆盖成默认值
  const heads = { red: { ...(redJson.head || {}) }, blue: { ...(blueJson.head || {}) } };
  const rng = mulberry32(args.seed);
  const pool = new WorkerPool(args.workers);
  const P = args.pop >> 1; // 对偶采样对数
  const seeds = [];
  for (let i = 0; i < args.seedN; i++) seeds.push(1000 + i * 37); // 每代相同种子（common random numbers）
  const t0 = Date.now();
  let gensDone = 0;

  for (let gen = 0; gen < args.gens; gen++) {
    const team = gen % 2 === 0 ? 'red' : 'blue';
    const other = team === 'red' ? 'blue' : 'red';
    // 噪声
    const noises = [];
    for (let i = 0; i < P; i++) {
      const e = new Float64Array(nP);
      for (let k = 0; k < nP; k++) e[k] = gauss(rng);
      noises.push(e);
    }
    const base = theta[team];
    // 每个候选（+ε / -ε）跑 seedN 局：s=0 对脚本教师，s>=1 对另一半场当前模型
    const finalTasks = [];
    for (let i = 0; i < P; i++) {
      for (let sgn = 0; sgn < 2; sgn++) {
        const sign = sgn === 0 ? 1 : -1;
        const c = i * 2 + sgn;
        const w = new Float64Array(nP);
        for (let k = 0; k < nP; k++) w[k] = base[k] + sign * args.sigma * noises[i][k];
        for (let s = 0; s < args.seedN; s++) {
          finalTasks.push({
            id: c * 100 + s,
            team,
            spec,
            weights: w,
            opponent: s === 0 ? { kind: 'bot' } : { kind: 'rnn', model: { spec, weights: Array.from(theta[other]) } },
            seeds: [seeds[s] + gen],
            seconds: args.seconds,
            startRound: (gen + s) % 3,
          });
        }
      }
    }
    const res = await pool.run(finalTasks);
    const F = new Array(P * 2).fill(0);
    for (let c = 0; c < P * 2; c++) {
      let sum = 0;
      for (let s = 0; s < args.seedN; s++) sum += res[c * args.seedN + s]; // res 按 finalTasks 顺序排列
      F[c] = sum / args.seedN;
    }
    // 标准化（z-score）
    const mean = F.reduce((a, b) => a + b, 0) / F.length;
    const std = Math.sqrt(F.reduce((a, b) => a + (b - mean) * (b - mean), 0) / F.length) + 1e-8;
    const g = new Float64Array(nP);
    for (let i = 0; i < P; i++) {
      const fp = (F[i * 2] - mean) / std;
      const fm = (F[i * 2 + 1] - mean) / std;
      const d = fp - fm;
      const e = noises[i];
      for (let k = 0; k < nP; k++) g[k] += d * e[k];
    }
    const scale = 1 / (2 * P * args.sigma);
    for (let k = 0; k < nP; k++) g[k] *= scale;
    adam[team].step(theta[team], g);
    gensDone++;
    const hasNaN = theta[team].some((v) => !Number.isFinite(v));
    if (hasNaN) { console.error('NaN in theta, abort'); break; }
    if (gen % 5 === 0 || gen === args.gens - 1) {
      const el = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`gen ${gen + 1}/${args.gens} team=${team} meanF=${mean.toFixed(3)} stdF=${std.toFixed(2)} best=${Math.max(...F).toFixed(2)} worst=${Math.min(...F).toFixed(2)} ${el}s`);
    }
    if ((gen + 1) % 10 === 0 || gen === args.gens - 1) {
      const mk = (t) => ({ ...meta[t], stage: 'es', esGens: (meta[t].esGens || 0) + 1, esSteps: gensDone, updatedAt: new Date().toISOString() });
      fs.mkdirSync(args.out, { recursive: true });
      const redJsonOut = JSON.stringify(serializeModel({ spec, p: theta.red, nParams: nP }, mk('red'), heads.red));
      const blueJsonOut = JSON.stringify(serializeModel({ spec, p: theta.blue, nParams: nP }, mk('blue'), heads.blue));
      fs.writeFileSync(path.join(args.out, 'red.json'), redJsonOut);
      fs.writeFileSync(path.join(args.out, 'blue.json'), blueJsonOut);
      if (args.ckptEvery > 0 && (gen + 1) % args.ckptEvery === 0) {
        const d = path.join(args.out, 'steps', 'step-' + (gen + 1));
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'red.json'), redJsonOut);
        fs.writeFileSync(path.join(d, 'blue.json'), blueJsonOut);
      }
    }
  }
  pool.close();
  console.log('done', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
