#!/usr/bin/env node
// 阶段式对抗训练（胜利驱动）：
//   每一阶段把「当前较弱的一方」当作进攻方，用 ES 微调它（对手 = 冻结的另一方），
//   直到它对该对手的胜率达到 --target（默认 0.9）或用完本阶段代数；然后换边。如此循环。
// 用法：node train/versus.js --model models --out models --rounds 4 --gens 40 --target 0.9
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { serializeModel, paramCount } from '../src/rnn.js';
import { mulberry32, gauss } from '../src/rng.js';

function parseArgs(argv) {
  const a = {
    model: 'models', out: 'models', rounds: 4, gens: 40, pop: 16, sigma: 0.03, lr: 0.0008,
    seconds: 22, seedN: 2, evalSeeds: 4, evalMaxSeconds: 50, evalEvery: 10, target: 0.9,
    workers: Math.max(1, Math.min(8, os.cpus().length)), seed: 4242, ckptEvery: 10, attacker: 'auto', teacherFrac: 0.5, only: null, vsTeacher: false, oppDir: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i]; const v = argv[i + 1];
    const num = () => parseFloat(v);
    if (k === '--model') { a.model = v; i++; }
    else if (k === '--out') { a.out = v; i++; }
    else if (k === '--rounds') { a.rounds = parseInt(v, 10); i++; }
    else if (k === '--gens') { a.gens = parseInt(v, 10); i++; }
    else if (k === '--pop') { a.pop = parseInt(v, 10); i++; }
    else if (k === '--sigma') { a.sigma = num(); i++; }
    else if (k === '--lr') { a.lr = num(); i++; }
    else if (k === '--seconds') { a.seconds = num(); i++; }
    else if (k === '--seeds') { a.seedN = parseInt(v, 10); i++; }
    else if (k === '--evalSeeds') { a.evalSeeds = parseInt(v, 10); i++; }
    else if (k === '--evalMaxSeconds') { a.evalMaxSeconds = num(); i++; }
    else if (k === '--evalEvery') { a.evalEvery = parseInt(v, 10); i++; }
    else if (k === '--target') { a.target = num(); i++; }
    else if (k === '--workers') { a.workers = parseInt(v, 10); i++; }
    else if (k === '--seed') { a.seed = parseInt(v, 10); i++; }
    else if (k === '--ckptEvery') { a.ckptEvery = parseInt(v, 10); i++; }
    else if (k === '--attacker') { a.attacker = v; i++; }
    else if (k === '--teacherFrac') { a.teacherFrac = num(); i++; }
    else if (k === '--only') { a.only = v; i++; }
    else if (k === '--vsTeacher') { a.vsTeacher = true; }
    else if (k === '--oppDir') { a.oppDir = v; i++; }
  }
  return a;
}

class Adam {
  constructor(n, lr) { this.m = new Float64Array(n); this.v = new Float64Array(n); this.t = 0; this.lr = lr; }
  step(theta, g) {
    const { m, v } = this; this.t++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const lr = this.lr * Math.sqrt(1 - Math.pow(b2, this.t)) / (1 - Math.pow(b1, this.t));
    for (let i = 0; i < theta.length; i++) {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      theta[i] += lr * m[i] / (Math.sqrt(v[i]) + eps);
    }
  }
}

// 通用 worker 池：每个 worker 是独立脚本（es-worker 算适应度 / eval-worker 算对局比分）
class Pool {
  constructor(n, workerUrl) {
    this.workers = [];
    for (let i = 0; i < n; i++) this.workers.push(new Worker(workerUrl));
  }
  run(tasks) {
    return new Promise((resolve) => {
      const results = new Array(tasks.length);
      let next = 0, done = 0;
      if (!tasks.length) return resolve(results);
      const dispatch = (w) => {
        if (next >= tasks.length) return;
        const idx = next++;
        const task = tasks[idx];
        const onMsg = (msg) => {
          if (msg.id !== task.id) return;
          w.off('message', onMsg);
          results[idx] = msg;
          done++;
          if (done === tasks.length) resolve(results); else dispatch(w);
        };
        w.on('message', onMsg);
        w.postMessage(task);
      };
      for (const w of this.workers) dispatch(w);
    });
  }
  close() { for (const w of this.workers) w.terminate(); }
}

async function main() {
  const args = parseArgs(process.argv);
  const redJson = JSON.parse(fs.readFileSync(path.join(args.model, 'red.json'), 'utf8'));
  const blueJson = JSON.parse(fs.readFileSync(path.join(args.model, 'blue.json'), 'utf8'));
  const spec = redJson.spec;
  const nP = paramCount(spec);
  const theta = { red: Float64Array.from(redJson.weights), blue: Float64Array.from(blueJson.weights) };
  const heads = { red: { ...(redJson.head || {}) }, blue: { ...(blueJson.head || {}) } };
  const meta = { red: { ...(redJson.meta || {}) }, blue: { ...(blueJson.meta || {}) } };
  // --oppDir：对手用另一个目录里的（冻结的）旧模型——用来做“新模型 vs 旧模型”的对抗训练
  const oppTheta = args.oppDir ? {
    red: Float64Array.from(JSON.parse(fs.readFileSync(path.join(args.oppDir, 'red.json'), 'utf8')).weights),
    blue: Float64Array.from(JSON.parse(fs.readFileSync(path.join(args.oppDir, 'blue.json'), 'utf8')).weights),
  } : null;
  const rng = mulberry32(args.seed);
  const esPool = new Pool(args.workers, new URL('./es-worker.js', import.meta.url));
  const evalPool = new Pool(args.workers, new URL('./eval-worker.js', import.meta.url));
  const P = args.pop >> 1;
  const evalSeeds = [];
  for (let i = 0; i < args.evalSeeds; i++) evalSeeds.push(5000 + i * 13);
  const esSeeds = [];
  for (let i = 0; i < args.seedN; i++) esSeeds.push(1000 + i * 37);

  const saveModel = (team) => {
    fs.mkdirSync(args.out, { recursive: true });
    const m = { ...meta[team], stage: 'bc+es', versus: (meta[team].versus || 0) + 1, updatedAt: new Date().toISOString() };
    meta[team] = m;
    fs.writeFileSync(path.join(args.out, team + '.json'), JSON.stringify(serializeModel({ spec, p: theta[team], nParams: nP }, m, heads[team])));
  };

  async function winRate(attacker) {
    // 评估也要覆盖换边后的第 2/3 局：seeds 与 startRounds 一一对应
    const startRounds = evalSeeds.map((_, i) => i % 3);
    const eng = (side) => {
      if (attacker === side) return { rnn: { spec, weights: Float64Array.from(theta[side]) } };
      if (args.vsTeacher) return 'bot';
      return { rnn: { spec, weights: Float64Array.from((oppTheta || theta)[side]) } }; // 默认对手=当前另一方；--oppDir 时=旧模型
    };
    const redEng = eng('red');
    const blueEng = eng('blue');
    // 每个种子一个任务 → 评估也能吃满所有 worker（之前 18 个种子挤在一个任务里，是单线程串行的）
    const tasks = evalSeeds.map((seed, i) => ({
      id: i, red: redEng, blue: blueEng, seeds: [seed], startRounds: [startRounds[i]], maxSeconds: args.evalMaxSeconds,
    }));
    const res = await evalPool.run(tasks);
    let w = 0, k = 0, kd = 0;
    const detail = [];
    for (const t of res) {
      for (const r of t.results) {
        detail.push(r);
        k += r.red; kd += r.blue;
        const s = attacker === 'red' ? r.red - r.blue : r.blue - r.red;
        if (s > 0) w++;
      }
    }
    return { wr: w / evalSeeds.length, kills: k / evalSeeds.length, kd: kd / evalSeeds.length, detail };
  }

  const t0 = Date.now();
  for (let round = 0; round < args.rounds; round++) {
    const wrRed = await winRate('red');
    console.log(`\n=== 第 ${round + 1} 轮：当前 红胜率 ${(wrRed.wr * 100).toFixed(0)}%（比分 ${wrRed.kills.toFixed(1)} : ${wrRed.kd.toFixed(1)}）`);
    for (const attacker of (args.only ? [args.only] : ['red', 'blue'])) {
      const defender = attacker === 'red' ? 'blue' : 'red';
      let cur = await winRate(attacker);
      console.log(`-- 进攻方 ${attacker}：对 ${defender} 胜率 ${(cur.wr * 100).toFixed(0)}%（均分 ${cur.kills.toFixed(1)} : ${cur.kd.toFixed(1)}）`);
      if (cur.wr >= args.target) { console.log(`   已达到目标 ${(args.target * 100).toFixed(0)}%，跳过本阶段`); saveModel(attacker); continue; }
      const adam = new Adam(nP, args.lr);
      // 阶段开始时先存一份当前权重（保证 out 里至少是"不差于输入"的版本），之后只在胜率刷新时覆盖
      saveModel(attacker);
      let bestWr = cur.wr;
      for (let gen = 0; gen < args.gens; gen++) {
        const noises = [];
        for (let i = 0; i < P; i++) {
          const e = new Float64Array(nP);
          for (let k = 0; k < nP; k++) e[k] = gauss(rng);
          noises.push(e);
        }
        const base = theta[attacker];
        const tasks = [];
        const nBot = Math.max(0, Math.round(args.seedN * args.teacherFrac)); // 训练 episode 里对手是脚本教师的比例
        const oppW = Float64Array.from((oppTheta || theta)[defender]); // 对手权重每代只拷一次（typed array 的 structured clone 是 memcpy）
        const oppModel = { spec, weights: oppW };
        for (let i = 0; i < P; i++) {
          for (let sgn = 0; sgn < 2; sgn++) {
            const sign = sgn === 0 ? 1 : -1;
            const c = i * 2 + sgn;
            const w = new Float64Array(nP);
            for (let k = 0; k < nP; k++) w[k] = base[k] + sign * args.sigma * noises[i][k];
            for (let s = 0; s < args.seedN; s++) {
              tasks.push({
                id: c * 100 + s, team: attacker, spec, weights: w,
                opponent: (args.vsTeacher || s < nBot) ? { kind: 'bot' } : { kind: 'rnn', model: oppModel },
                seeds: [esSeeds[s] + gen * 7 + round * 131], seconds: args.seconds, startRound: (gen + s + round) % 3,
              });
            }
          }
        }
        const res = await esPool.run(tasks);
        const F = new Array(P * 2).fill(0);
        for (let c = 0; c < P * 2; c++) {
          let sum = 0;
          for (let s = 0; s < args.seedN; s++) sum += res[c * args.seedN + s].fitness;
          F[c] = sum / args.seedN;
        }
        const mean = F.reduce((a, b) => a + b, 0) / F.length;
        const std = Math.sqrt(F.reduce((a, b) => a + (b - mean) ** 2, 0) / F.length) + 1e-8;
        const g = new Float64Array(nP);
        for (let i = 0; i < P; i++) {
          const d = ((F[i * 2] - mean) - (F[i * 2 + 1] - mean)) / std;
          const e = noises[i];
          for (let k = 0; k < nP; k++) g[k] += d * e[k];
        }
        for (let k = 0; k < nP; k++) g[k] /= 2 * P * args.sigma;
        adam.step(theta[attacker], g);
        if ((gen + 1) % args.evalEvery === 0 || gen === args.gens - 1) {
          cur = await winRate(attacker);
          console.log(`   [${attacker}] gen ${gen + 1}/${args.gens}  胜率 ${(cur.wr * 100).toFixed(0)}%（均分 ${cur.kills.toFixed(1)} : ${cur.kd.toFixed(1)}）  meanF ${mean.toFixed(2)}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
          if (cur.wr >= bestWr) { bestWr = cur.wr; saveModel(attacker); fs.mkdirSync(path.join(args.out, 'steps'), { recursive: true }); fs.writeFileSync(path.join(args.out, 'steps', `${attacker}-r${round + 1}-g${gen + 1}.json`), fs.readFileSync(path.join(args.out, attacker + '.json'))); }
          if (cur.wr >= args.target) { console.log(`   ✔ ${attacker} 达到目标胜率`); break; }
        }
      }
    }
  }
  const fin = await winRate('red');
  console.log(`\n训练结束：红胜率 ${(fin.wr * 100).toFixed(0)}%（均分 ${fin.kills.toFixed(1)} : ${fin.kd.toFixed(1)}），用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  esPool.close(); evalPool.close();
}
main();
