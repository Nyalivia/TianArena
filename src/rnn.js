// 自研 RNN 策略网络：Elman RNN  h_t = tanh(Wx x_t + Wh h_{t-1} + bh),  y_t = Wo h_t + bo
// 前 3 维输出 tanh（转向/前后/侧移），后 2 维 sigmoid（开火/换弹）
import { CFG } from './config.js';
import { DEG, wrapAngle } from './geom.js';
import { spreadNow } from './weapons.js';

export const DEFAULT_SPEC = { inputDim: CFG.rnn.inputDim, hiddenDim: CFG.rnn.hiddenDim, outputDim: CFG.rnn.outputDim };

export function paramCount(spec) {
  const { inputDim: I, hiddenDim: H, outputDim: O } = spec;
  return H * I + H * H + H + O * H + O;
}

export class Rnn {
  constructor(spec, weights) {
    this.spec = spec;
    const I = spec.inputDim;
    const H = spec.hiddenDim;
    const O = spec.outputDim;
    this.I = I; this.H = H; this.O = O;
    this.oWx = 0;
    this.oWh = H * I;
    this.oBh = this.oWh + H * H;
    this.oWo = this.oBh + H;
    this.oBo = this.oWo + O * H;
    this.nParams = this.oBo + O;
    this.p = weights ? Float64Array.from(weights) : new Float64Array(this.nParams);
    this.h = new Float64Array(H);
    this.hNext = new Float64Array(H);
    this.hPrev = new Float64Array(H);
    this.logits = new Float64Array(O);
    this.act = new Float64Array(O);
    // 转置权重缓存（forwardFast 用：按输入维遍历，连续内存 + 4 路展开，实测约快 2.6×）
    this.wxT = new Float64Array(H * I);
    this.whT = new Float64Array(H * H);
    this.fastReady = false;
    if (weights) this.syncFast();
  }

  reset() {
    this.h.fill(0);
  }

  // 从 p（行主序权重）重建转置缓存；p 被外部改动后需要重新调用
  syncFast() {
    const { I, H, p, oWx, oWh, wxT, whT } = this;
    for (let j = 0; j < H; j++) for (let i = 0; i < I; i++) wxT[i * H + j] = p[oWx + j * I + i];
    for (let j = 0; j < H; j++) for (let k = 0; k < H; k++) whT[k * H + j] = p[oWh + j * H + k];
    this.fastReady = true;
  }

  // 与 forward() 数学等价，只是累加顺序不同（误差 ~1e-16）
  // 布局：转置权重按 (输入维, 隐藏维) 连续存放；j 每 8 个一组，8 个标量累加器跑完整个 i/k 循环（省内存读写）
  forwardFast(x) {
    if (!this.fastReady) this.syncFast();
    const { I, H, O, p, h, hNext, hPrev, logits, act, wxT, whT, oBh, oWo, oBo } = this;
    hPrev.set(h);
    let j = 0;
    for (; j + 8 <= H; j += 8) {
      let s0 = p[oBh + j], s1 = p[oBh + j + 1], s2 = p[oBh + j + 2], s3 = p[oBh + j + 3];
      let s4 = p[oBh + j + 4], s5 = p[oBh + j + 5], s6 = p[oBh + j + 6], s7 = p[oBh + j + 7];
      for (let i = 0; i < I; i++) {
        const xi = x[i];
        const r = i * H + j;
        s0 += wxT[r] * xi; s1 += wxT[r + 1] * xi; s2 += wxT[r + 2] * xi; s3 += wxT[r + 3] * xi;
        s4 += wxT[r + 4] * xi; s5 += wxT[r + 5] * xi; s6 += wxT[r + 6] * xi; s7 += wxT[r + 7] * xi;
      }
      for (let k = 0; k < H; k++) {
        const hk = h[k];
        const r = k * H + j;
        s0 += whT[r] * hk; s1 += whT[r + 1] * hk; s2 += whT[r + 2] * hk; s3 += whT[r + 3] * hk;
        s4 += whT[r + 4] * hk; s5 += whT[r + 5] * hk; s6 += whT[r + 6] * hk; s7 += whT[r + 7] * hk;
      }
      hNext[j] = Math.tanh(s0); hNext[j + 1] = Math.tanh(s1); hNext[j + 2] = Math.tanh(s2); hNext[j + 3] = Math.tanh(s3);
      hNext[j + 4] = Math.tanh(s4); hNext[j + 5] = Math.tanh(s5); hNext[j + 6] = Math.tanh(s6); hNext[j + 7] = Math.tanh(s7);
    }
    for (; j < H; j++) {
      let s = p[oBh + j];
      for (let i = 0; i < I; i++) s += wxT[i * H + j] * x[i];
      for (let k = 0; k < H; k++) s += whT[k * H + j] * h[k];
      hNext[j] = Math.tanh(s);
    }
    h.set(hNext);
    for (let o = 0; o < O; o++) {
      let z = p[oBo + o];
      const ro = oWo + o * H;
      for (let m = 0; m < H; m++) z += p[ro + m] * h[m];
      logits[o] = z;
      act[o] = o < 3 ? Math.tanh(z) : 1 / (1 + Math.exp(-z));
    }
    return act;
  }

  forward(x) {
    const { I, H, O, p, h, hNext, hPrev, logits, act } = this;
    const oWx = this.oWx;
    const oWh = this.oWh;
    const oBh = this.oBh;
    const oWo = this.oWo;
    const oBo = this.oBo;
    hPrev.set(h);
    for (let j = 0; j < H; j++) {
      let s = p[oBh + j];
      const rw = oWx + j * I;
      for (let i = 0; i < I; i++) s += p[rw + i] * x[i];
      const rwh = oWh + j * H;
      for (let k = 0; k < H; k++) s += p[rwh + k] * h[k];
      hNext[j] = Math.tanh(s);
    }
    h.set(hNext);
    for (let o = 0; o < O; o++) {
      let z = p[oBo + o];
      const ro = oWo + o * H;
      for (let k = 0; k < H; k++) z += p[ro + k] * h[k];
      logits[o] = z;
      act[o] = o < 3 ? Math.tanh(z) : 1 / (1 + Math.exp(-z));
    }
    return act;
  }
}

export function randomWeights(spec, rng) {
  const n = paramCount(spec);
  const w = new Float64Array(n);
  const { inputDim: I, hiddenDim: H, outputDim: O } = spec;
  const sIn = 0.6 / Math.sqrt(I);
  const sH = 0.35 / Math.sqrt(H);
  const sOut = 0.5 / Math.sqrt(H);
  let k = 0;
  for (let i = 0; i < H * I; i++) w[k++] = (rng() * 2 - 1) * sIn * 1.7;
  for (let i = 0; i < H * H; i++) w[k++] = (rng() * 2 - 1) * sH * 1.7;
  for (let i = 0; i < H; i++) w[k++] = 0;
  for (let i = 0; i < O * H; i++) w[k++] = (rng() * 2 - 1) * sOut * 1.7;
  for (let i = 0; i < O; i++) w[k++] = i < 3 ? 0 : -1.2; // 初始默认不开火/不换弹
  return w;
}

export function serializeModel(rnn, meta, head) {
  return {
    format: 'arena-rnn/v1',
    architecture: 'elman-rnn',
    spec: rnn.spec,
    head: {
      fire: head && head.fire != null ? head.fire : 0.5,
      reload: head && head.reload != null ? head.reload : 0.5,
      turnGain: head && head.turnGain != null ? head.turnGain : 1,
    },
    meta: meta || {},
    weights: Array.from(rnn.p, (v) => Math.round(v * 1e5) / 1e5),
  };
}

export function deserializeModel(json) {
  return new Rnn(json.spec, json.weights);
}

// 由网络输出解码动作；head 为逐输出阈值（在校准集上按 F1 标定）
export function decodeAction(act, head) {
  const tf = head && head.fire != null ? head.fire : 0.5;
  const tr = head && head.reload != null ? head.reload : 0.5;
  const tg = head && head.turnGain != null ? head.turnGain : 1;
  return {
    turn: Math.max(-1, Math.min(1, act[0] * tg)),
    fwd: act[1],
    strafe: act[2],
    fire: act[3] > tf,
    reload: act[4] > tr,
    raw: act,
  };
}

// 八方向量化（以朝向为 +Y 的平面直角坐标系：fwd 前 / strafe 右）
export function quantize8(fwd, strafe, deadzone = 0.3) {
  const m = Math.hypot(fwd, strafe);
  if (m < deadzone) return { f: 0, s: 0 };
  const k = Math.round(Math.atan2(strafe, fwd) / (Math.PI / 4));
  const th = k * (Math.PI / 4);
  const f = Math.round(Math.cos(th) * 1e6) / 1e6;
  const s = Math.round(Math.sin(th) * 1e6) / 1e6;
  return { f, s };
}

// 观察者模式：把模型包成"脑子"
export class RnnBrain {
  constructor(model, head) {
    this.kind = 'rnn';
    this.model = model; // Rnn
    this.head = {
      fire: head && head.fire != null ? head.fire : 0.5,
      reload: head && head.reload != null ? head.reload : 0.5,
      turnGain: head && head.turnGain != null ? head.turnGain : 1,
    };
    this.actCount = 0;
  }
  reset() {
    this.model.reset();
  }
  act(feat, ctx) {
    const y = this.model.forwardFast ? this.model.forwardFast(feat) : this.model.forward(feat);
    this.actCount++;
    // 复用同一个动作对象（调用方只在本 tick 内读取字段），省掉每 tick 每角色的对象分配
    const a = this._act || (this._act = { turn: 0, fwd: 0, strafe: 0, fire: false, reload: false, raw: y });
    a.turn = y[0] * this.head.turnGain; if (a.turn > 1) a.turn = 1; else if (a.turn < -1) a.turn = -1;
    a.fwd = y[1];
    a.strafe = y[2];
    a.fire = y[3] > this.head.fire;
    a.reload = y[4] > this.head.reload;
    a.raw = y;
    if (ctx && ctx.agent) {
      const ag = ctx.agent;
      const world = ctx.world;
      const g = ag.gun;
      // 固定安全反射：枪内 0 发时必换弹（"随时换弹"的兜底；战术换弹时机由 RNN 自己学）
      if (g.mag + g.chamber === 0) a.reload = true;
      // 开火反射（固定层，与 RNN 的 fire 头取"或"）：
      //  ① 看到敌人且准星已经压上去（≤6°）→ 立刻开火，不等 fire 头慢慢升温
      const spreadOk = spreadNow(g) <= 3.5; // burst 打散了就别再强制开火（交给 RNN 学“停火等回落”）
      // 短点射纪律反射：burst 武器打满前 firstShots 发后，歇够 resetTime 之前不再开火（保证"短点射"节奏）
      if (g.def.spreadMode === 'burst' && g.shotsInBurst >= g.def.burst.firstShots && g.sinceShot < g.def.burst.resetTime) a.fire = false;
      if (!g.reloading && g.mag + g.chamber > 0) {
        let sightFire = false;
        if (ag.visible && ag.visible.length) {
          for (const e of ag.visible) {
            const ang = Math.atan2(e.y - ag.y, e.x - ag.x);
            if (Math.abs(wrapAngle(ang - ag.angle)) < 6 * DEG) { sightFire = true; break; }
          }
        }
        if (sightFire && spreadOk) a.fire = true;
        //  ② 拐角提前枪：看不到人，但对"最后已知敌人位置"有新鲜情报、正朝它靠近、枪口已对准那个方向 → 点射覆盖
        else if (!a.fire && ag.visible && ag.visible.length === 0 && world && world.teams) {
          const intel = world.teams[ag.team].intel;
          let fresh = null;
          for (const [, rec] of intel) if (!fresh || rec.age < fresh.age) fresh = rec;
          if (fresh && fresh.age < 2.2) {
            const d = Math.hypot(fresh.x - ag.x, fresh.y - ag.y);
            const ang = Math.atan2(fresh.y - ag.y, fresh.x - ag.x);
            if (spreadOk && d > 4 && d < 16 && ag.moving && Math.abs(wrapAngle(ang - ag.angle)) < 7 * DEG && Math.sin(world.time * 22 + ag.id) > 0.25) {
              a.fire = true;
            }
          }
        }
      }
    }
    return a;
  }
}
