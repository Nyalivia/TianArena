#!/usr/bin/env node
// 阶段一：行为克隆（脚本教师 → RNN），手写 BPTT + Adam，支持 DAgger 修正分布偏移
// 用法：node train/bc.js --iters 80 --episode 45 --batch 96 --lr 1.2e-3 --out models
import fs from 'node:fs';
import path from 'node:path';
import { World } from '../src/world.js';
import { CFG } from '../src/config.js';
import { INPUT_DIM } from '../src/features.js';
import { Rnn, DEFAULT_SPEC, paramCount, serializeModel } from '../src/rnn.js';
import { BotBrain } from '../src/bot.js';
import { mulberry32 } from '../src/rng.js';

const WEIGHTS = [1.0, 0.6, 0.6, 2.0, 1.0]; // turn, fwd, strafe, fire, reload
const POS_W = [0, 0, 0, 2.5, 4.0]; // 正样本加权（开火/换弹标签稀疏）
// 转向误差加权：对"瞄偏了"的状态（|sin(瞄准误差)| 大，特征 83）加大权重，让网络学会大幅转向
const TURN_BOOST = 5.0;
// 被阻挡加权：对"上一 tick 被墙挡住"的状态（特征 89）加大移动损失权重，教它绕开障碍而不是蹭墙
const BLOCK_BOOST = 0.0;
// 摆头加权：没有可见敌人（特征 19 = 0）时加大转向损失权重，教它"左右扫视找目标"
const SWAY_BOOST = 1.0;

export function parseArgs(argv) {
  const a = { iters: 80, episode: 45, batch: 96, lr: 1.2e-3, out: 'models', seed: 12345, daggerFrom: 0.45, truncL: 64, warmW: 32, resume: null, hidden: 32, noise: 0.1, turnGain: 4.5, rangeP: 0 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--iters') { a.iters = parseInt(v, 10); i++; }
    else if (k === '--episode') { a.episode = parseFloat(v); i++; }
    else if (k === '--batch') { a.batch = parseInt(v, 10); i++; }
    else if (k === '--lr') { a.lr = parseFloat(v); i++; }
    else if (k === '--out') { a.out = v; i++; }
    else if (k === '--seed') { a.seed = parseInt(v, 10); i++; }
    else if (k === '--daggerFrom') { a.daggerFrom = parseFloat(v); i++; }
    else if (k === '--resume') { a.resume = v; i++; }
    else if (k === '--hidden') { a.hidden = parseInt(v, 10); i++; }
    else if (k === '--noise') { a.noise = parseFloat(v); i++; }
    else if (k === '--turnGain') { a.turnGain = parseFloat(v); i++; }
    else if (k === '--rangeP') { a.rangeP = parseFloat(v); i++; }
  }
  return a;
}

// 靶子脑子：站着不动、不还手、慢慢转（给另一侧大量"发现敌人→转向→开火"的示范数据）
class DummyBrain {
  constructor() { this.t = 0; }
  reset() { this.t = 0; }
  act() { return { turn: 0.02, fwd: 0, strafe: 0, fire: false, reload: false }; }
}

// ---------- 数据采集 ----------
class RecordBrain {
  constructor(teacher, policy, agentId, store, maxT, blendP, rng, noiseP = 0, turnGain = 1) {
    this.turnGain = turnGain;
    this.teacher = teacher;
    this.policy = policy; // Rnn 实例（DAgger 时按概率自己走位），或 null（纯教师）
    this.id = agentId;
    this.store = store;
    this.maxT = maxT;
    this.blendP = blendP; // 执行 RNN 动作的概率（混合 DAgger，避免策略漂移后数据全是废状态）
    this.noiseP = noiseP; // 探索噪声：临时扰动"执行的动作"（DART 式），标签仍为教师动作
    this.rng = rng;
  }
  reset() {
    this.teacher.reset();
    if (this.policy) this.policy.reset();
  }
  act(feat, ctx) {
    const st = this.store;
    if (this.id === 0) {
      // world.step 按 agents 顺序调用：id 0 的 act 标志新 tick 开始
      st.tick = st.t;
      st.t++;
    }
    const t = st.tick;
    if (t >= this.maxT) return this.teacher.act(feat, ctx);
    st.feat[this.id].set(feat, t * INPUT_DIM);
    const ta = this.teacher.act(feat, ctx);
    const tg = st.tgt[this.id];
    tg[t * 5] = ta.turn / this.turnGain; // 解码端会乘回 turnGain

    tg[t * 5 + 1] = ta.fwd;
    tg[t * 5 + 2] = ta.strafe;
    tg[t * 5 + 3] = ta.fire ? 1 : 0;
    tg[t * 5 + 4] = ta.reload ? 1 : 0;
    if (!this.policy) return ta;
    const y = this.policy.forward(feat);
    let act = ta;
    if (this.blendP > 0 && this.rng() < this.blendP) {
      act = { turn: y[0], fwd: y[1], strafe: y[2], fire: y[3] > 0.5, reload: y[4] > 0.5 };
    }
    if (this.noiseP > 0 && this.rng() < this.noiseP) {
      const r = this.rng;
      act = {
        turn: r() * 2 - 1,
        fwd: r() < 0.5 ? r() * 2 - 1 : act.fwd,
        strafe: r() < 0.5 ? r() * 2 - 1 : act.strafe,
        fire: r() < 0.5 ? act.fire : r() < 0.5,
        reload: act.reload,
      };
    }
    return act;
  }
}

function collectEpisode({ seed, seconds, useDagger, blendP = 0, noiseP = 0, weights, spec, rng, turnGain = 1, dummyTeam = null, startRound = 0 }) {
  const maxT = Math.ceil(seconds * CFG.tickRate) + 20;
  const store = { t: 0, tick: 0, feat: {}, tgt: {} };
  for (let id = 0; id < 10; id++) {
    store.feat[id] = new Float32Array(maxT * INPUT_DIM);
    store.tgt[id] = new Float32Array(maxT * 5);
  }
  const brains = { red: [], blue: [] };
  const activeTeams = [];
  for (const team of ['red', 'blue']) {
    if (dummyTeam === team) {
      for (let i = 0; i < 5; i++) brains[team].push(new DummyBrain());
      continue;
    }
    activeTeams.push(team);
    for (let i = 0; i < 5; i++) {
      const id = team === 'red' ? i : 5 + i;
      const teacher = new BotBrain({ team, idx: i });
      const policy = useDagger || noiseP > 0 ? new Rnn(spec, weights[team]) : null;
      brains[team].push(new RecordBrain(teacher, policy, id, store, maxT, blendP, rng, noiseP, turnGain));
    }
  }
  const w = new World({ seed, brains, startRound: startRound || 0 });
  const dt = 1 / CFG.tickRate;
  let ticks = 0;
  while (ticks < maxT && w.phase !== 'ended') {
    w.step(dt);
    ticks++;
  }
  return { T: Math.min(store.t, maxT), feat: store.feat, tgt: store.tgt, activeTeams };
}

// ---------- 单段 BPTT ----------
function makeScratch(net, L) {
  return {
    hs: new Float64Array(L * net.H),
    hp: new Float64Array(L * net.H),
    acts: new Float64Array(L * net.O),
    dH: new Float64Array(net.H),
    da: new Float64Array(net.H),
    dhNext: new Float64Array(net.H),
    x: new Float32Array(net.I),
  };
}

export function segmentStep(net, grads, feats, tgts, tStart, W, L, sc) {
  const { I, H, O, p } = net;
  net.reset();
  for (let t = tStart - W; t < tStart; t++) {
    sc.x.set(feats.subarray(t * I, (t + 1) * I));
    net.forward(sc.x);
  }
  let loss = 0;
  let fireOk = 0;
  let fireTgt = 0;
  for (let k = 0; k < L; k++) {
    const base = (tStart + k) * I;
    sc.x.set(feats.subarray(base, base + I));
    const a = net.forward(sc.x);
    sc.hs.set(net.h, k * H);
    sc.hp.set(net.hPrev, k * H);
    sc.acts.set(a, k * O);
    const aimMis = Math.abs(feats[base + 83]);
    const blocked = feats[base + 89];
    const noVis = 1 - feats[base + 19];
    for (let o = 0; o < O; o++) {
      const tgt = tgts[(tStart + k) * 5 + o];
      if (o < 3) {
        let wgt = WEIGHTS[o];
        if (o === 0) wgt *= 1 + TURN_BOOST * aimMis + SWAY_BOOST * noVis;
        else wgt *= 1 + BLOCK_BOOST * blocked;
        loss += 0.5 * (a[o] - tgt) * (a[o] - tgt) * wgt;
      }
      else {
        const wgt = WEIGHTS[o] * (tgt > 0.5 ? POS_W[o] : 1);
        const pr = Math.min(1 - 1e-6, Math.max(1e-6, a[o]));
        loss += -(tgt * Math.log(pr) + (1 - tgt) * Math.log(1 - pr)) * wgt;
      }
    }
    const ft = tgts[(tStart + k) * 5 + 3];
    if (ft > 0.5) fireTgt++;
    if ((a[3] > 0.5) === (ft > 0.5)) fireOk++;
  }
  sc.dhNext.fill(0);
  for (let k = L - 1; k >= 0; k--) {
    const acts = sc.acts.subarray(k * O, k * O + O);
    const h = sc.hs.subarray(k * H, k * H + H);
    const hp = sc.hp.subarray(k * H, k * H + H);
    const base = (tStart + k) * I;
    sc.dH.fill(0);
    const aimMis = Math.abs(feats[(tStart + k) * I + 83]);
    const blocked = feats[(tStart + k) * I + 89];
    const noVisB = 1 - feats[(tStart + k) * I + 19];
    for (let o = 0; o < O; o++) {
      const tgt = tgts[(tStart + k) * 5 + o];
      let dz;
      if (o < 3) {
        let wgt = WEIGHTS[o];
        if (o === 0) wgt *= 1 + TURN_BOOST * aimMis + SWAY_BOOST * noVisB;
        else wgt *= 1 + BLOCK_BOOST * blocked;
        dz = wgt * (acts[o] - tgt) * (1 - acts[o] * acts[o]);
      } else {
        dz = WEIGHTS[o] * (tgt > 0.5 ? POS_W[o] : 1) * (acts[o] - tgt);
      }
      grads[net.oBo + o] += dz;
      const ro = net.oWo + o * H;
      for (let j = 0; j < H; j++) {
        grads[ro + j] += dz * h[j];
        sc.dH[j] += dz * p[ro + j];
      }
    }
    for (let j = 0; j < H; j++) {
      const da = (sc.dH[j] + sc.dhNext[j]) * (1 - h[j] * h[j]);
      sc.da[j] = da;
      grads[net.oBh + j] += da;
      const rwx = net.oWx + j * I;
      const rwh = net.oWh + j * H;
      for (let i = 0; i < I; i++) grads[rwx + i] += da * feats[base + i];
      for (let m = 0; m < H; m++) grads[rwh + m] += da * hp[m];
    }
    sc.dhNext.fill(0);
    for (let m = 0; m < H; m++) {
      let s = 0;
      for (let j = 0; j < H; j++) s += sc.da[j] * p[net.oWh + j * H + m];
      sc.dhNext[m] = s;
    }
  }
  return { loss: loss / L, fireAcc: fireOk / L, fireRate: fireTgt / L };
}

// ---------- Adam ----------
class Adam {
  constructor(n, lr) {
    this.m = new Float64Array(n);
    this.v = new Float64Array(n);
    this.t = 0;
    this.lr = lr;
  }
  // 用累积梯度更新参数（params 原地修改），并清零梯度
  step(params, grads, scale = 1) {
    const { m, v } = this;
    this.t++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const lr = this.lr * Math.sqrt(1 - Math.pow(b2, this.t)) / (1 - Math.pow(b1, this.t));
    for (let i = 0; i < grads.length; i++) {
      const g = grads[i] * scale;
      m[i] = b1 * m[i] + (1 - b1) * g;
      v[i] = b2 * v[i] + (1 - b2) * g * g;
      params[i] -= lr * m[i] / (Math.sqrt(v[i]) + eps); // 最小化损失：梯度下降
      grads[i] = 0;
    }
    return lr;
  }
}

// 输入维度变大的热启动：旧 Wx 原样保留（旧特征还是同一段下标），新增特征列用小幅随机值初始化
function expandModel(json, spec, rng) {
  const old = json.spec;
  const oldNet = new Rnn(old, json.weights);
  if (old.inputDim === spec.inputDim && old.hiddenDim === spec.hiddenDim) return oldNet;
  const net = new Rnn(spec, null);
  const I0 = old.inputDim, I1 = spec.inputDim, H = spec.hiddenDim;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < I0; i++) net.p[net.oWx + j * I1 + i] = oldNet.p[oldNet.oWx + j * I0 + i];
    for (let i = I0; i < I1; i++) net.p[net.oWx + j * I1 + i] = (rng() * 2 - 1) * 0.03;
  }
  for (let k = 0; k < H * H; k++) net.p[net.oWh + k] = oldNet.p[oldNet.oWh + k];
  for (let k = 0; k < H; k++) net.p[net.oBh + k] = oldNet.p[oldNet.oBh + k];
  for (let k = 0; k < spec.outputDim * H; k++) net.p[net.oWo + k] = oldNet.p[oldNet.oWo + k];
  for (let k = 0; k < spec.outputDim; k++) net.p[net.oBo + k] = oldNet.p[oldNet.oBo + k];
  return net;
}

function saveModel(file, net, meta, head) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const json = serializeModel(net, meta, head);
  fs.writeFileSync(file, JSON.stringify(json));
  return fs.statSync(file).size;
}

// 阈值标定：在教师驱动的验证局上，对 fire / reload 两个判别头按 F1 选最优阈值
function sweepThreshold(o, off, n) {
  let bestT = 0.5, bestF1 = -1;
  for (let ti = 5; ti <= 95; ti++) {
    const th = ti / 100;
    let tp = 0, fp = 0, fn = 0;
    for (let i = 0; i < n; i++) {
      const p = o[i * 4 + off];
      const y = o[i * 4 + off + 1];
      if (p > th) { if (y) tp++; else fp++; } else if (y) fn++;
    }
    const f1 = (2 * tp) / Math.max(1, 2 * tp + fp + fn);
    if (f1 > bestF1) { bestF1 = f1; bestT = th; }
  }
  return { th: bestT, f1: bestF1 };
}

function calibrateHead(spec, weights, seeds, seconds) {
  const outs = { red: [], blue: [] };
  for (const seed of seeds) {
    const brains = { red: [], blue: [] };
    for (const team of ['red', 'blue']) {
      for (let i = 0; i < 5; i++) {
        const teacher = new BotBrain({ team, idx: i });
        const rnn = new Rnn(spec, weights[team]);
        brains[team].push({
          reset() { teacher.reset(); rnn.reset(); },
          act(feat, ctx) {
            const y = rnn.forward(feat);
            const ta = teacher.act(feat, ctx);
            outs[team].push(y[3], ta.fire ? 1 : 0, y[4], ta.reload ? 1 : 0);
            return ta;
          },
        });
      }
    }
    const w = new World({ seed, brains });
    const dt = 1 / CFG.tickRate;
    const maxTicks = Math.round(seconds * CFG.tickRate);
    for (let t = 0; t < maxTicks && w.phase === 'playing'; t++) w.step(dt);
  }
  const res = {};
  for (const team of ['red', 'blue']) {
    const o = outs[team];
    const n = o.length / 4;
    const f = sweepThreshold(o, 0, n);
    const r = sweepThreshold(o, 2, n);
    res[team] = { fire: f.th, reload: r.th, fireF1: +f.f1.toFixed(3), reloadF1: +r.f1.toFixed(3) };
  }
  return res;
}

async function main() {
  const args = parseArgs(process.argv);
  const spec = { ...DEFAULT_SPEC, hiddenDim: args.hidden };
  const rng = mulberry32(args.seed);
  let netR, netB;
  let iterStart = 0;
  if (args.resume) {
    const jr = JSON.parse(fs.readFileSync(path.join(args.resume, 'red.json'), 'utf8'));
    const jb = JSON.parse(fs.readFileSync(path.join(args.resume, 'blue.json'), 'utf8'));
    netR = expandModel(jr, spec, rng);
    netB = expandModel(jb, spec, rng);
    iterStart = jr.meta && jr.meta.iters ? jr.meta.iters : 0;
    console.log(`resume from ${args.resume}: iters=${iterStart}, inputDim ${jr.spec.inputDim} -> ${spec.inputDim}`);
  } else {
    netR = new Rnn(spec, null);
    netB = new Rnn(spec, null);
    const w = new Float64Array(paramCount(spec));
    // 小幅随机初始化
    for (let i = 0; i < w.length; i++) w[i] = (rng() * 2 - 1) * 0.08;
    for (let o = 3; o < spec.outputDim; o++) w[netR.oBo + o] = -1.0;
    netR.p.set(w);
    netB.p.set(w);
  }
  const nets = { red: netR, blue: netB };
  const opt = { red: new Adam(netR.nParams, args.lr), blue: new Adam(netB.nParams, args.lr) };
  const grads = { red: new Float64Array(netR.nParams), blue: new Float64Array(netB.nParams) };
  const sc = { red: makeScratch(netR, args.truncL), blue: makeScratch(netB, args.truncL) };
  const W = args.warmW, L = args.truncL;

  const t0 = Date.now();
  let totalSamples = 0;
  for (let it = iterStart; it < iterStart + args.iters; it++) {
    const prog = (it - iterStart) / args.iters;
    const useDagger = prog >= args.daggerFrom;
    const blendP = useDagger ? 0.15 + 0.55 * (prog - args.daggerFrom) / Math.max(1e-6, 1 - args.daggerFrom) : 0;
    // 打靶/陪练：一定比例的 episode 把某一侧换成"靶子"（站着不还手），给另一侧密集的"发现→转向→开火"样本
    let dummyTeam = null;
    if (args.rangeP > 0 && rng() < args.rangeP) dummyTeam = rng() < 0.5 ? 'red' : 'blue';
    const ep = collectEpisode({
      seed: args.seed * 31 + it * 7 + 1,
      seconds: args.episode,
      useDagger,
      blendP,
      noiseP: args.noise,
      weights: { red: netR.p, blue: netB.p },
      spec,
      rng,
      turnGain: args.turnGain,
      dummyTeam,
      startRound: Math.floor(rng() * 3),   // 覆盖第 1/2/3 局（换边后的观测分布）
    });
    const T = ep.T;
    if (T < W + L + 5) { console.log('episode too short, skip'); continue; }
    let lossSum = 0, accSum = 0, rateSum = 0, n = 0;
    for (let b = 0; b < args.batch; b++) {
      for (const team of ep.activeTeams) {
        const id = (team === 'red' ? 0 : 5) + Math.floor(rng() * 5);
        const tStart = W + Math.floor(rng() * (T - W - L - 2));
        const r = segmentStep(nets[team], grads[team], ep.feat[id], ep.tgt[id], tStart, W, L, sc[team]);
        lossSum += r.loss; accSum += r.fireAcc; rateSum += r.fireRate; n++;
      }
    }
    // 学习率：最后 20% 衰减
    const lrScale = prog > 0.8 ? 0.3 : 1;
    opt.red.lr = args.lr * lrScale;
    opt.blue.lr = args.lr * lrScale;
    opt.red.step(netR.p, grads.red, 1 / (n * L));
    opt.blue.step(netB.p, grads.blue, 1 / (n * L));
    totalSamples += T * 10;
    if (it % 2 === 0 || it === iterStart + args.iters - 1) {
      const el = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`it ${it + 1}  dagger=${blendP.toFixed(2)}  T=${T}  loss=${(lossSum / n).toFixed(4)}  fireAcc=${(accSum / n * 100).toFixed(1)}%  fireLabel=${(rateSum / n * 100).toFixed(1)}%  samples=${totalSamples}  ${el}s`);
    }
    if ((it + 1) % 20 === 0 || it === iterStart + args.iters - 1) {
      const meta = { stage: 'bc', iters: it + 1, samples: totalSamples, loss: +(lossSum / n).toFixed(4), fireAcc: +(accSum / n).toFixed(4), seed: args.seed, lr: args.lr, daggerFrom: args.daggerFrom, episode: args.episode, batch: args.batch };
      saveModel(path.join(args.out, 'red.json'), netR, meta);
      saveModel(path.join(args.out, 'blue.json'), netB, meta);
    }
  }
  // 最终：阈值标定 + 保存
  const cal = calibrateHead(spec, { red: netR.p, blue: netB.p }, [args.seed + 9001, args.seed + 9002, args.seed + 9003], 60);
  const metaFinal = {
    stage: 'bc',
    iters: iterStart + args.iters,
    samples: totalSamples,
    seed: args.seed,
    lr: args.lr,
    daggerFrom: args.daggerFrom,
    episode: args.episode,
    batch: args.batch,
    hidden: args.hidden,
    noise: args.noise,
    turnGain: args.turnGain,
    rangeP: args.rangeP,
    params: netR.nParams,
    calibrated: cal,
    updatedAt: new Date().toISOString(),
  };
  // 转向增益：RNN 的 tanh 转向输出偏"软"，在自博弈 rollout 上扫描一个固定增益（等效于转向灵敏度标定）
  saveModel(path.join(args.out, 'red.json'), netR, metaFinal, { fire: cal.red.fire, reload: cal.red.reload, turnGain: args.turnGain });
  saveModel(path.join(args.out, 'blue.json'), netB, metaFinal, { fire: cal.blue.fire, reload: cal.blue.reload, turnGain: args.turnGain });
  console.log('calibrated:', JSON.stringify(cal));
  console.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
