// 脚本 AI（"经典 AI"）：A* 寻路 + 掩体/探头 + 距离带侧移对枪 + 情报/声音搜索 + 分路推进
// 作用：① 行为克隆的教师 ② 训练对练基线 ③ 设置页可切换的"脚本 AI"引擎
import { CFG, TEAMS } from './config.js';
import { DEG, clamp, wrapAngle, raycast, pointSegmentDist } from './geom.js';
import { spreadNow } from './weapons.js';
import { swayPhaseOf } from './features.js';

export class BotBrain {
  constructor(opts = {}) {
    this.kind = 'bot';
    this.opts = opts;
    this.reset();
  }

  reset() {
    this.coverCache = null;
    this.approachCache = null;
    this.path = null;
    this.pathGoal = null;
    this.pathI = 0;
    this.repathT = 0;
    this.strafeDir = 1;
    this.strafeT = 0;
    this.spotT = 0;
    this.peeking = false;
    this.peekT = 0;
    this.patrolT = 0;
    this.patrolGoal = null;
    this.noTargetT = 0;
  }

  act(feat, ctx) {
    return this.think(ctx.agent, ctx.world, ctx.dt);
  }

  // ---------------- 缓存式工具 ----------------
  _coverSpot(a, w, threat, maxR) {
    const c = this.coverCache;
    if (c && c.t > 0 && Math.hypot(c.tx - threat.x, c.ty - threat.y) < 2.0) return c.p;
    const p = w.nav.findCover(a, threat, maxR);
    this.coverCache = { p, tx: threat.x, ty: threat.y, t: 0.35 };
    return p;
  }

  _approachSpot(a, w, threat) {
    const c = this.approachCache;
    if (c && c.t > 0 && Math.hypot(c.tx - threat.x, c.ty - threat.y) < 2.5) return c.p;
    const p = w.nav.findApproach(a, threat);
    this.approachCache = { p, tx: threat.x, ty: threat.y, t: 0.6 };
    return p;
  }

  _follow(a, w, goal, dt) {
    this.repathT -= dt;
    const goalFar = !this.pathGoal || Math.hypot(this.pathGoal.x - goal.x, this.pathGoal.y - goal.y) > 1.2;
    const need = !this.path || this.pathI >= this.path.length || goalFar;
    if (need && (this.repathT <= 0 || !this.path || goalFar)) {
      this.path = w.nav.findPath(a.x, a.y, goal.x, goal.y);
      this.pathGoal = { x: goal.x, y: goal.y };
      this.pathI = 0;
      this.repathT = 0.35;
    }
    while (this.path && this.pathI < this.path.length) {
      const p = this.path[this.pathI];
      if (Math.hypot(p.x - a.x, p.y - a.y) < 1.15) this.pathI++;
      else break;
    }
    if (!this.path || this.pathI >= this.path.length) {
      const dx = goal.x - a.x;
      const dy = goal.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d < 0.7) return null;
      return { x: dx / d, y: dy / d };
    }
    const p = this.path[this.pathI];
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    return { x: dx / d, y: dy / d };
  }

  // ---------------- 单帧决策 ----------------
  think(a, w, dt) {
    const def = a.gun.def;
    const gun = a.gun;
    const nav = w.nav;
    const team = w.teams[a.team];
    const side = team.side;
    const fx = Math.cos(a.angle);
    const fy = Math.sin(a.angle);
    const rx = -fy;
    const ry = fx;
    if (this.coverCache) this.coverCache.t -= dt;
    if (this.approachCache) this.approachCache.t -= dt;

    // ---- 目标选择：可见敌人（精确坐标）> 队伍情报 > 最近枪声 ----
    let target = null;
    let tDist = Infinity;
    for (const e of a.visible) {
      const d = Math.hypot(e.x - a.x, e.y - a.y);
      if (d < tDist) { tDist = d; target = e; }
    }
    let threat = null;
    let threatKind = 'none';
    if (target) {
      threat = { x: target.x, y: target.y };
      threatKind = 'visible';
    } else {
      let best = null;
      for (const [, rec] of team.intel) if (!best || rec.age < best.age) best = rec;
      if (best) {
        threat = { x: best.x, y: best.y };
        threatKind = 'intel';
      } else {
        // 枪声最优先；其次是脚步声（移动噪声）——听到就转过去/上前查看
        let bs = null;
        for (const s of a.sounds) if (s.kind === 'fire' && (!bs || s.age < bs.age)) bs = s;
        if (bs && bs.age < 0.8) {
          threat = { x: a.x + Math.cos(bs.bearing) * 14, y: a.y + Math.sin(bs.bearing) * 14 };
          threatKind = 'sound';
        } else {
          let ms = null;
          for (const s of a.sounds) if (s.kind === 'move' && s.age < 0.55 && (!ms || s.age < ms.age)) ms = s;
          if (ms) {
            // 响度 ≈ 1 - d/R（R 取 11 作估计），给一个大约的距离
            const d = Math.min(12, Math.max(2.5, 11 * (1 - ms.loudness)));
            threat = { x: a.x + Math.cos(ms.bearing) * d, y: a.y + Math.sin(ms.bearing) * d };
            threatKind = 'sound';
          }
        }
      }
    }

    const ammo = gun.mag + gun.chamber;
    const hpFrac = a.hp / a.maxHp;
    const reloading = gun.reloading;

    let desiredAngle = a.angle;
    let mvx = 0;
    let mvy = 0;
    let fire = false;
    let reload = false;
    let scan = false;

    // ---- 换弹决策 ----
    if (target) this.noTargetT = 0;
    else this.noTargetT += dt;
    // 注意：换弹期间也保持 reload=true（给行为克隆更密集的"该换弹"标签；tryReload 对重复请求是幂等的）
    if (ammo <= 0) reload = true;
    else if (ammo <= 12 && (!target || tDist > 14)) reload = true;
    // 战斗间隙主动补弹：非空仓 → 战术换弹，回到 31 发
    else if (!target && this.noTargetT > 0.35 && ammo < 24) reload = true;

    // 点射纪律：burst 武器打满 firstShots 发后停火等扩散回落（短点射 → 精度回到几乎无散布）
    const burstHold = def.spreadMode === 'burst' && gun.shotsInBurst >= def.burst.firstShots && gun.sinceShot < def.burst.resetTime;

    if (target) {
      // ========== 交火 ==========
      this.peeking = false;
      desiredAngle = Math.atan2(target.y - a.y, target.x - a.x);
      const aimErr = Math.abs(wrapAngle(desiredAngle - a.angle));
      const tolDeg = spreadNow(gun) * 0.6 + 0.8 + (tDist < 8 ? 1.5 : 0);
      if (!reloading && !burstHold && aimErr < tolDeg * DEG && tDist <= def.range * 0.92 && ammo > 0) {
        fire = true;
        // 队友挡在枪线上就不开火（避免误伤）
        for (const m of team.agents) {
          if (m === a) continue;
          if (pointSegmentDist(m.x, m.y, a.x, a.y, target.x, target.y) < 1.5) { fire = false; break; }
        }
      }

      if (hpFrac < 0.45 || reloading) {
        // 低血/换弹：退到掩体
        const cp = this._coverSpot(a, w, threat, 12);
        if (cp) {
          const dir = this._follow(a, w, cp, dt);
          if (dir) { mvx = dir.x; mvy = dir.y; }
        } else {
          const dx = a.x - threat.x;
          const dy = a.y - threat.y;
          const d = Math.hypot(dx, dy) || 1;
          mvx = dx / d; mvy = dy / d;
        }
      } else {
        // 侧移对枪 + 距离带控制
        this.strafeT -= dt;
        if (this.strafeT <= 0) {
          this.strafeT = 0.5 + w.rng() * 1.0;
          this.strafeDir = w.rng() < 0.5 ? -1 : 1;
        }
        let sdx = rx * this.strafeDir;
        let sdy = ry * this.strafeDir;
        if (raycast(w.solid, a.x, a.y, sdx, sdy, 3.2) < 2.4 || !nav.walkableAt(a.x + sdx * 1.7, a.y + sdy * 1.7)) {
          this.strafeDir *= -1;
          this.strafeT = 0.7;
          sdx = -sdx; sdy = -sdy;
        }
        const wantMin = def.id === 'AKS74U' ? 5 : 12;
        const wantMax = def.id === 'AKS74U' ? 12 : 22;
        let fwdAmt = 0;
        if (tDist < wantMin) fwdAmt = -0.9;
        else if (tDist > wantMax) fwdAmt = 0.9;
        if (hpFrac < 0.4) fwdAmt -= 0.6;
        const tx = Math.cos(desiredAngle);
        const ty = Math.sin(desiredAngle);
        mvx = sdx + tx * fwdAmt;
        mvy = sdy + ty * fwdAmt;
        const ml = Math.hypot(mvx, mvy) || 1;
        if (raycast(w.solid, a.x, a.y, mvx / ml, mvy / ml, 2.2) < 1.5) { mvx = sdx * 0.8; mvy = sdy * 0.8; }
      }
    } else if (threat) {
      // ========== 有敌情但看不见：接近掩体 → 探头 ==========
      const spot = this._approachSpot(a, w, threat);
      if (spot) {
        const d = Math.hypot(spot.x - a.x, spot.y - a.y);
        if (d > 1.3) {
          this.spotT = 0;
          this.peeking = false;
          desiredAngle = Math.atan2(spot.y - a.y, spot.x - a.x);
          const dir = this._follow(a, w, spot, dt);
          if (dir) { mvx = dir.x; mvy = dir.y; }
        } else {
          desiredAngle = Math.atan2(threat.y - a.y, threat.x - a.x);
          if (reloading) {
            this.spotT = 0;
            this.peeking = false;
          } else if (this.peeking) {
            this.peekT += dt;
            const dx = threat.x - a.x;
            const dy = threat.y - a.y;
            const d2 = Math.hypot(dx, dy) || 1;
            mvx = dx / d2; mvy = dy / d2;
            // 拐角提前枪：探出去之前枪口已经碰到威胁方向 → 短点射（每 0.35s 打一小串）
            const angT = Math.atan2(dy, dx);
            if (!reloading && !burstHold && ammo > 0 && Math.abs(wrapAngle(angT - a.angle)) < 8 * DEG && (w.time % 0.35) < 0.13) fire = true;
            if (this.peekT > 0.8) { this.peeking = false; this.spotT = 0; }
          } else {
            this.spotT += dt;
            if (this.spotT > 1.0) { this.peeking = true; this.peekT = 0; }
          }
        }
      } else {
        // 没有掩体可用：直接压过去
        const dir = this._follow(a, w, threat, dt);
        if (dir) { mvx = dir.x; mvy = dir.y; }
        desiredAngle = Math.atan2(mvy || Math.sin(a.angle), mvx || Math.cos(a.angle));
      }
    } else {
      // ========== 无敌情：分路推进目标点，到了之后小范围巡逻 + 扫视 ==========
      this.peeking = false;
      this.spotT = 0;
      const obj = w.map.objectives[side][a.idx];
      const dObj = Math.hypot(obj.x - a.x, obj.y - a.y);
      if (dObj > 1.8) {
        const dir = this._follow(a, w, obj, dt);
        if (dir) { mvx = dir.x; mvy = dir.y; desiredAngle = Math.atan2(mvy, mvx); }
        this.patrolT = 0;
        this.patrolGoal = null;
      } else {
        // 到达分路目标点：原地警戒 + 缓慢扫视。
        // 注意：这里以前是"随机巡逻点"——对行为克隆来说标签是纯噪声（学习器不知道随机目标），
        // 学出来就是"在目标点附近乱晃、蹭墙"。改成确定性行为后 RNN 才学得会。
        scan = true;
      }
    }

    // ---- 头部摆动（找视野）：没有可见敌人时，视线在前进/警戒方向上左右扫（±40°~±65°）----
    // 有可见敌人时不摆（直接瞄准）；"扫视"相位由 w.time 决定，并已作为特征 104/105 提供给 RNN
    if (!target) {
      const amp = (scan ? CFG.agent.sway.ampScanDeg : CFG.agent.sway.ampMoveDeg) * DEG;
      desiredAngle += amp * Math.sin(swayPhaseOf(a.idx, w.time));
    }

    // ---- 队友分离 ----
    for (const m of team.agents) {
      if (m === a) continue;
      const dx = a.x - m.x;
      const dy = a.y - m.y;
      const d = Math.hypot(dx, dy);
      if (d < 2.2 && d > 1e-3) {
        const k = ((2.2 - d) / 2.2) * 0.9;
        mvx += (dx / d) * k;
        mvy += (dy / d) * k;
      }
    }

    // ---- 输出到朝向坐标系 ----
    let fwd = mvx * fx + mvy * fy;
    let strafe = mvx * rx + mvy * ry;
    const ml = Math.hypot(fwd, strafe);
    if (ml > 1) { fwd /= ml; strafe /= ml; }

    const maxTurnPerTick = CFG.agent.maxTurnRate * DEG * dt;
    const turn = clamp(wrapAngle(desiredAngle - a.angle) / maxTurnPerTick, -1, 1);
    return { turn, fwd, strafe, fire, reload };
  }
}
