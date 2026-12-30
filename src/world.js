// 世界模拟：感知、移动、射击、伤害、复活、赛制
// 无 DOM 依赖，浏览器观战与 Node 训练共用
import { CFG, TEAMS, LETTERS } from './config.js';
import { MAP, SOLID } from './map.js';
import { Nav } from './nav.js';
import { mulberry32, gauss } from './rng.js';
import { DEG, clamp, wrapAngle, raycast, segmentClear, segmentCircleDist, resolveCircleRect } from './geom.js';
import { createGun, gunStep, startReload, finishReload, consumeRound, spreadNow } from './weapons.js';
import { buildFeatures } from './features.js';
import { quantize8 } from './rnn.js';

export class World {
  constructor(opts = {}) {
    this.seed = opts.seed != null ? opts.seed : 1;
    this.rng = mulberry32(this.seed);
    this.map = MAP;
    this.solid = SOLID;
    this.nav = opts.nav || new Nav(MAP, CFG.agent.radius + 0.05);
    this.brainFactories = opts.brains; // { red: (world, teamKey, idx) => brain, blue: ... }
    this.trackReward = !!opts.trackReward;
    this.startRoundIndex = opts.startRound || 0; // 直接从第 N 局开始（用于训练时覆盖换边后的分布）
    // 每角色独立装备：opts.loadouts = { red: ['AKS74U', ...5 个], blue: [...] }，不传则用阵营默认武器
    this.loadouts = opts.loadouts || null;
    this.events = [];
    this.time = 0;
    this.setupTeams();
    this.startMatch();
  }

  // ---------------- 初始化 ----------------
  setupTeams() {
    this.teams = {};
    this.agents = [];
    let id = 0;
    for (const key of ['red', 'blue']) {
      const def = TEAMS[key];
      const team = {
        key,
        name: def.name,
        color: def.color,
        weapon: def.weapon,
        side: key === 'red' ? 'left' : 'right',
        roundScore: 0,
        score: 0,
        roundWins: 0,
        kills: 0,
        deaths: 0,
        intel: new Map(), // 敌方 id -> {x, y, age}
        healed: 0, // 本局累计回血量（训练奖励的「净伤害差」用：抵消对方造成的伤害）
        agents: [],
      };
      this.teams[key] = team;
      for (let i = 0; i < CFG.rules.teamSize; i++) {
        const a = {
          id: id++,
          team: key,
          idx: i,
          spawnIndex: i,
          letter: LETTERS[i],
          name: def.short + LETTERS[i],
          weaponId: this.loadouts && this.loadouts[key] ? this.loadouts[key][i] : def.weapon, // 每角色各自一个武器 ID
          x: 0, y: 0, angle: 0,
          hp: def.hp, maxHp: def.hp,
          gun: createGun(def.weapon),
          invuln: 0,
          visible: [],
          sounds: [],
          hit: null,
          dmgRecent: 0,
          lastFiredAt: -99,
          lastHitTime: -99,
          blockedRatio: 0,
          intendedStep: 0,
          moving: false,
          movingSince: 0,
          wantFire: false,
          moveNoiseT: 0,
          regenning: false,
          stats: { kills: 0, deaths: 0, shots: 0, hits: 0, dmg: 0, reloads: 0, friendlyKills: 0 },
          rw: { coverTicks: 0, totalTicks: 0, idleTicks: 0, engagedTicks: 0, dmgDealt: 0, dmgTaken: 0, fireTicks: 0, blockedTicks: 0, obliviousTicks: 0, aimNoFireTicks: 0, openingHouseTicks: 0, reloadTicks: 0, reloadExposedTicks: 0, sprayShots: 0 },
          featBuf: new Float32Array(CFG.rnn.inputDim),
          brain: null,
        };
        team.agents.push(a);
        this.agents.push(a);
      }
    }
    // 脑子：每个角色一个独立实例（RNN 各自维护隐状态）
    for (const a of this.agents) {
      const f = this.brainFactories[a.team];
      if (typeof f === 'function') a.brain = f(this, a.team, a.idx);
      else if (Array.isArray(f)) a.brain = f[a.idx];
      else a.brain = null;
    }
  }

  startMatch() {
    this.roundIndex = 0;
    this.roundWins = { red: 0, blue: 0 };
    this.history = [];
    this.matchWinner = null;
    this.phase = 'playing';
    this.breakT = 0;
    this.timeLeft = CFG.rules.roundTime;
    this.teams.red.side = 'left';
    this.teams.blue.side = 'right';
    this.killLog = [];
    this.startRound();
    for (let k = 0; k < this.startRoundIndex; k++) {
      this.roundIndex++;
      this.startRound();
    }
  }

  startRound() {
    if (this.roundIndex > 0) this.swapSides();
    this.teams.red.roundScore = 0;
    this.teams.blue.roundScore = 0;
    this.timeLeft = CFG.rules.roundTime;
    this.phase = 'playing';
    this.breakT = 0;
    this.roundStartTime = this.time;
    for (const t of [this.teams.red, this.teams.blue]) t.intel.clear();
    for (const a of this.agents) this.respawn(a);
    this.emit({
      type: 'roundStart',
      round: this.roundIndex + 1,
      totalRounds: CFG.rules.maxRounds,
      redSide: this.teams.red.side,
      blueSide: this.teams.blue.side,
    });
  }

  swapSides() {
    const r = this.teams.red.side;
    this.teams.red.side = this.teams.blue.side;
    this.teams.blue.side = r;
  }

  spawnPoint(a) {
    const team = this.teams[a.team];
    return this.map.spawns[team.side][a.spawnIndex];
  }

  respawn(a) {
    const sp = this.spawnPoint(a);
    const team = this.teams[a.team];
    a.x = sp.x;
    a.y = sp.y;
    a.angle = team.side === 'left' ? 0 : Math.PI; // 朝向场地中央
    a.hp = a.maxHp;
    a.invuln = CFG.rules.invulnTime;
    a.gun = createGun(a.weaponId);
    a.visible.length = 0;
    a.sounds.length = 0;
    a.hit = null;
    a.dmgRecent = 0;
    a.lastFiredAt = -99;
    a.lastHitTime = -99;
    a.moving = false;
    a.wantFire = false;
    a.moveNoiseT = 0;
    a.regenning = false;
    if (a.brain) a.brain.reset();
  }

  // ---------------- 事件 ----------------
  emit(ev) {
    ev.t = this.time;
    this.events.push(ev);
    if (this.events.length > 600) this.events.splice(0, this.events.length - 600);
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ---------------- 感知 ----------------
  perceive(dt) {
    const V = CFG.agent.visionRange;
    const half = CFG.agent.visionHalfAngle * DEG;
    const R = CFG.rules;
    for (const a of this.agents) a.visible.length = 0;
    for (const a of this.agents) {
      const team = this.teams[a.team];
      for (const e of this.agents) {
        if (e.team === a.team) continue;
        const dx = e.x - a.x;
        const dy = e.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > V) continue;
        const ang = Math.atan2(dy, dx);
        if (Math.abs(wrapAngle(ang - a.angle)) > half) continue;
        if (!segmentClear(this.solid, a.x, a.y, e.x, e.y)) continue;
        a.visible.push(e);
        team.intel.set(e.id, { x: e.x, y: e.y, age: 0 });
      }
    }
    // 情报 / 声音 / 受击 记忆老化
    for (const key of ['red', 'blue']) {
      const t = this.teams[key];
      for (const [id, rec] of t.intel) {
        rec.age += dt;
        if (rec.age > R.intelMemory) t.intel.delete(id);
      }
    }
    for (const a of this.agents) {
      for (let i = a.sounds.length - 1; i >= 0; i--) {
        a.sounds[i].age += dt;
        if (a.sounds[i].age > CFG.audio.memory) a.sounds.splice(i, 1);
      }
      if (a.hit) {
        a.hit.age += dt;
        if (a.hit.age > R.hitMemory) a.hit = null;
      }
      if (a.dmgRecent > 0) a.dmgRecent = Math.max(0, a.dmgRecent - dt * 40);
    }
  }

  // ---------------- 导航提示（下一个路点） ----------------
  updateNavHints(dt) {
    for (const a of this.agents) {
      a.navT = (a.navT || 0) - dt;
      if (a.navT > 0 && a.navTarget) continue;
      a.navT = 0.25;
      const team = this.teams[a.team];
      let obj = this.map.objectives[team.side][a.idx];
      // 有队伍共享情报（看不见但知道敌人最近位置）→ 导航目标改为情报位置（否则"追踪"阶段只能直线撞墙）
      let best = null;
      for (const rec of team.intel.values()) if (!best || rec.age < best.age) best = rec;
      if (best) obj = best;
      const path = this.nav.findPath(a.x, a.y, obj.x, obj.y);
      let target = null;
      let acc = 0;
      let px = a.x;
      let py = a.y;
      for (const p of path) {
        acc += Math.hypot(p.x - px, p.y - py);
        px = p.x;
        py = p.y;
        if (acc >= 2.5) { target = p; break; }
      }
      if (!target) target = path.length ? path[path.length - 1] : obj;
      a.navTarget = target;
    }
  }

  // ---------------- 动作执行 ----------------
  applyAction(a, act, dt) {
    const maxTurn = CFG.agent.maxTurnRate * DEG * dt;
    if (act.turn) a.angle = wrapAngle(a.angle + clamp(act.turn, -1, 1) * maxTurn);
    // 内联 quantize8（八方向量化），避免每 tick 每个角色分配临时对象
    const qf0 = act.fwd || 0;
    const qs0 = act.strafe || 0;
    let f = 0, s = 0;
    if (Math.hypot(qf0, qs0) >= 0.3) {
      const k = Math.round(Math.atan2(qs0, qf0) / (Math.PI / 4));
      const th = k * (Math.PI / 4);
      f = Math.round(Math.cos(th) * 1e6) / 1e6;
      s = Math.round(Math.sin(th) * 1e6) / 1e6;
    }
    const fx = Math.cos(a.angle);
    const fy = Math.sin(a.angle);
    const rx = -fy;
    const ry = fx;
    const step = CFG.agent.speed * dt;
    a.x += (f * fx + s * rx) * step;
    a.y += (f * fy + s * ry) * step;
    a.moving = f !== 0 || s !== 0;
    a.intendedStep = a.moving ? step : 0;
    a.wantFire = !!act.fire;
    if (act.reload) this.tryReload(a);
  }

  tryReload(a) {
    const g = a.gun;
    if (g.reloading) return;
    if (startReload(g)) {
      this.emit({ type: 'reloadStart', agent: a.id, kind: g.reloadType, dur: g.reloadTotal, x: a.x, y: a.y });
    }
  }

  resolveCollisions() {
    const R = CFG.agent.radius;
    const solid = this.solid;
    for (let iter = 0; iter < 2; iter++) {
      for (const a of this.agents) {
        for (let i = 0; i < solid.length; i++) {
          const res = resolveCircleRect(a.x, a.y, R, solid[i]);
          if (res) { a.x = res.x; a.y = res.y; }
        }
      }
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        for (let j = i + 1; j < this.agents.length; j++) {
          const b = this.agents[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          const min = 2 * R;
          if (d < min) {
            if (d < 1e-6) { dx = 1; dy = 0; d = 1; }
            const nx = dx / d;
            const ny = dy / d;
            const push = (min - d) * 0.5;
            a.x -= nx * push; a.y -= ny * push;
            b.x += nx * push; b.y += ny * push;
          }
        }
      }
    }
    for (const a of this.agents) {
      for (let i = 0; i < solid.length; i++) {
        const res = resolveCircleRect(a.x, a.y, R, solid[i]);
        if (res) { a.x = res.x; a.y = res.y; }
      }
    }
  }

  // ---------------- 射击 ----------------
  tryFire(a) {
    const g = a.gun;
    const def = g.def;
    if (g.reloading || g.cooldown > 0) return;
    const total = g.mag + g.chamber;
    if (total <= 0) {
      this.emit({ type: 'dryfire', agent: a.id, x: a.x, y: a.y });
      g.cooldown = 0.25; // 空仓扳机声，避免每帧刷事件
      return;
    }
    g.cooldown += 60 / def.rpm; // 允许负值结转，平均射速精确
    if (g.cooldown > 60 / def.rpm) g.cooldown = 60 / def.rpm;
    consumeRound(g);
    a.stats.shots++;
    a.lastFiredAt = this.time;

    const spreadDeg = spreadNow(g);
    if (this.trackReward && def.spreadMode === 'burst' && spreadDeg > def.burst.startDeg + 2.5) a.rw.sprayShots++; // 已经打散了还在扫（burst 前 5 发之外继续扫）
    if (def.spreadMode === 'burst') {
      g.shotsInBurst++;
      g.sinceShot = 0;
    } else {
      g.bloom = Math.min(def.spread.maxBloomDeg, g.bloom + def.spread.bloomPerShotDeg);
    }
    const dev = (this.rng() + this.rng() - 1) * spreadDeg * DEG; // 三角分布 ±spreadDeg
    const ang = a.angle + dev;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const mx = a.x + Math.cos(a.angle) * CFG.agent.muzzleOffset;
    const my = a.y + Math.sin(a.angle) * CFG.agent.muzzleOffset;

    let maxD = def.range;
    const wallD = raycast(this.solid, mx, my, dx, dy, def.range);
    if (wallD < maxD) maxD = wallD;

    // 命中路径上第一个角色（无敌角色不受伤也不挡弹）
    let hitA = null;
    let hitD = maxD;
    for (const e of this.agents) {
      if (e === a) continue;
      if (e.invuln > 0) continue;
      const d = segmentCircleDist(mx, my, dx, dy, e.x, e.y, CFG.agent.radius, hitD);
      if (d < hitD) { hitD = d; hitA = e; }
    }
    const ex = mx + dx * hitD;
    const ey = my + dy * hitD;
    this.emit({ type: 'shot', agent: a.id, team: a.team, x0: mx, y0: my, x1: ex, y1: ey, hit: hitA ? hitA.id : -1 });
    if (hitA) {
      let dmg = def.damage;
      if (def.falloff && hitD > def.falloff.start) {
        const t = clamp((hitD - def.falloff.start) / (def.range - def.falloff.start), 0, 1);
        dmg = dmg * (1 - t * (1 - def.falloff.minMul));
      }
      a.stats.hits++;
      this.damage(hitA, dmg, a);
    }
    // 枪声（阵营 noiseMul：红方 ×1.5）
    this.emitSound(a.x, a.y, def.noiseFire * TEAMS[a.team].noiseMul, 'fire', a);
    this.emit({ type: 'muzzle', agent: a.id, x: mx, y: my, ang: a.angle });
  }

  damage(victim, dmg, attacker) {
    if (victim.invuln > 0) return;
    victim.hp -= dmg;
    victim.lastHitTime = this.time;
    victim.dmgRecent = Math.min(60, victim.dmgRecent + dmg);
    if (attacker && attacker !== victim) {
      // 受击即可知开火者方位（带误差），但不知道坐标
      victim.hit = {
        bearing: Math.atan2(attacker.y - victim.y, attacker.x - victim.x) + gauss(this.rng) * CFG.rules.hitBearingNoise,
        intensity: clamp(dmg / 30, 0, 1),
        age: 0,
      };
      if (attacker.team === victim.team) attacker.stats.friendlyDmg = (attacker.stats.friendlyDmg || 0) + dmg;
      else { attacker.stats.dmg += dmg; attacker.rw.dmgDealt += dmg; }
      victim.rw.dmgTaken += dmg;
    }
    this.emit({ type: 'hit', x: victim.x, y: victim.y, victim: victim.id, dmg, team: attacker ? attacker.team : null });
    if (victim.hp <= 0) this.kill(victim, attacker);
  }

  kill(victim, killer) {
    victim.stats.deaths++;
    this.teams[victim.team].deaths++;
    let killEvent = { type: 'kill', victim: victim.id, victimTeam: victim.team, killer: killer ? killer.id : -1, killerTeam: killer ? killer.team : null, x: victim.x, y: victim.y, friendly: false };
    if (killer && killer !== victim) {
      if (killer.team !== victim.team) {
        killer.stats.kills++;
        const kt = this.teams[killer.team];
        kt.roundScore += CFG.rules.killScore;
        kt.score += CFG.rules.killScore;
        kt.kills++;
      } else {
        killer.stats.friendlyKills++;
        killEvent.friendly = true;
      }
    }
    // 击杀时间线（训练奖励用：首杀 / 击杀间隔）
    if (killer && killer !== victim && killer.team !== victim.team) {
      this.killLog.push({ t: this.time, team: killer.team, round: this.roundIndex });
    }
    killEvent.redScore = this.teams.red.roundScore;
    killEvent.blueScore = this.teams.blue.roundScore;
    this.emit(killEvent);
    this.respawn(victim);
  }

  emitSound(x, y, radius, kind, src) {
    this.emit({ type: 'sound', kind, x, y, radius, team: src.team });
    const A = CFG.audio;
    for (const l of this.agents) {
      if (l.team === src.team) continue; // 只让敌人听到（队友的声音没有信息量）
      const dx = x - l.x;
      const dy = y - l.y;
      const d = Math.hypot(dx, dy);
      if (d > radius) continue;
      const err = (this.rng() * 2 - 1) * (A.bearingErrorBase + A.bearingErrorRange * (d / radius));
      l.sounds.push({ bearing: Math.atan2(dy, dx) + err, loudness: 1 - d / radius, kind, age: 0 });
      if (l.sounds.length > A.maxPerAgent) l.sounds.shift();
    }
  }

  // ---------------- 计时器 ----------------
  updateTimers(dt) {
    const R = CFG.rules;
    for (const a of this.agents) {
      if (a.invuln > 0) a.invuln = Math.max(0, a.invuln - dt);
      gunStep(a.gun, dt);
      const g = a.gun;
      if (g.reloading) {
        g.reloadT -= dt;
        if (g.reloadT <= 0) {
          finishReload(g);
          a.stats.reloads++;
          this.emit({ type: 'reloadEnd', agent: a.id, kind: g.reloadType, x: a.x, y: a.y });
        }
      }
      // 脱战回血：距上次受伤 ≥ regenDelay 且 距上次开火 ≥ regenDelay 时开始，线性 regenTime 秒回满
      // （中途受伤或开火立刻中断；回血不提供无敌；复活本身满血不变）
      if (a.hp < a.maxHp && this.time - a.lastHitTime >= R.regenDelay && this.time - a.lastFiredAt >= R.regenDelay) {
        const rate = a.maxHp / R.regenTime;
        const heal = Math.min(a.maxHp - a.hp, rate * dt);
        a.hp = Math.min(a.maxHp, a.hp + heal);
        this.teams[a.team].healed += heal;
        if (!a.regenning) {
          a.regenning = true;
          this.emit({ type: 'regenStart', agent: a.id, x: a.x, y: a.y });
        }
      } else if (a.regenning) {
        a.regenning = false;
      }
      // 移动噪声
      if (a.moving) {
        a.moveNoiseT -= dt;
        if (a.moveNoiseT <= 0) {
          a.moveNoiseT = CFG.audio.moveInterval;
          this.emitSound(a.x, a.y, g.def.noiseMove * TEAMS[a.team].noiseMul, 'move', a);
        }
      } else {
        a.moveNoiseT = 0;
      }
    }
  }

  // ---------------- 规则 ----------------
  checkRoundEnd() {
    const R = CFG.rules;
    const rs = this.teams;
    let winner = null;
    let reason = null;
    if (rs.red.roundScore >= R.scoreCap || rs.blue.roundScore >= R.scoreCap) {
      winner = rs.red.roundScore >= R.scoreCap ? 'red' : 'blue';
      reason = 'score';
    } else if (this.timeLeft <= 0) {
      reason = 'time';
      if (rs.red.roundScore > rs.blue.roundScore) winner = 'red';
      else if (rs.blue.roundScore > rs.red.roundScore) winner = 'blue';
      else winner = null; // 平局
    }
    if (reason) this.finishRound(winner, reason);
  }

  finishRound(winner, reason) {
    const R = CFG.rules;
    const entry = {
      round: this.roundIndex + 1,
      winner,
      red: this.teams.red.roundScore,
      blue: this.teams.blue.roundScore,
      reason,
      timeLeft: Math.max(0, this.timeLeft),
      redSide: this.teams.red.side,
      blueSide: this.teams.blue.side,
    };
    this.history.push(entry);
    if (winner) this.roundWins[winner]++;
    this.emit({ type: 'roundEnd', ...entry, redWins: this.roundWins.red, blueWins: this.roundWins.blue });

    if (this.roundWins.red >= R.roundsToWin || this.roundWins.blue >= R.roundsToWin) {
      this.matchWinner = this.roundWins.red > this.roundWins.blue ? 'red' : 'blue';
      this.phase = 'ended';
      this.emit({ type: 'matchEnd', winner: this.matchWinner, redWins: this.roundWins.red, blueWins: this.roundWins.blue, history: this.history });
      return;
    }
    if (this.roundIndex + 1 >= R.maxRounds) {
      if (this.roundWins.red > this.roundWins.blue) this.matchWinner = 'red';
      else if (this.roundWins.blue > this.roundWins.red) this.matchWinner = 'blue';
      else {
        const tr = this.history.reduce((s, h) => s + h.red, 0);
        const tb = this.history.reduce((s, h) => s + h.blue, 0);
        this.matchWinner = tr > tb ? 'red' : tb > tr ? 'blue' : null;
      }
      this.phase = 'ended';
      this.emit({ type: 'matchEnd', winner: this.matchWinner, redWins: this.roundWins.red, blueWins: this.roundWins.blue, history: this.history });
      return;
    }
    this.roundIndex++;
    this.phase = 'break';
    this.breakT = R.roundBreak;
    this.emit({ type: 'breakStart', nextRound: this.roundIndex + 1, dur: R.roundBreak, redNextSide: this.teams.blue.side, blueNextSide: this.teams.red.side });
  }

  // ---------------- 训练用回报统计 ----------------
  updateRewardStats(dt) {
    for (const a of this.agents) {
      const rw = a.rw;
      rw.totalTicks++;
      if (!a.moving) rw.idleTicks++;
      if (a.moving && a.blockedRatio > 0.5) rw.blockedTicks++; // 想走却被墙挡住（蹭墙）
      // 茫然：10 单位内有敌人，但自己看不见、队伍也还没有情报（该转头去找）
      if (a.visible.length === 0 && this.teams[a.team].intel.size === 0) {
        for (const e of this.agents) {
          if (e.team !== a.team && Math.hypot(e.x - a.x, e.y - a.y) < 10) { rw.obliviousTicks++; break; }
        }
      }
      // 瞄着人不开火：看得见敌人 + 已经对准(<8°) + 有弹 + 没在换弹，却 0.4s 没扣扳机
      if (a.visible.length > 0 && !a.gun.reloading && a.gun.mag + a.gun.chamber > 0 && this.time - a.lastFiredAt > 0.4) {
        for (const e of a.visible) {
          const ang = Math.atan2(e.y - a.y, e.x - a.x);
          if (Math.abs(wrapAngle(ang - a.angle)) < 8 * DEG) { rw.aimNoFireTicks++; break; }
        }
      }
      // 开局不冲：每局前 6 秒仍窝在出生点 12 单位内
      if (this.time - this.roundStartTime < 6) {
        const sp = this.spawnPoint(a);
        if (Math.hypot(a.x - sp.x, a.y - sp.y) < 12) rw.openingHouseTicks++;
      }
      // 换弹时暴露在敌人视野里
      if (a.gun.reloading) {
        rw.reloadTicks++;
        if (this._seenByEnemy(a)) rw.reloadExposedTicks++;
      }
      if (this.time - a.lastFiredAt < 3.0) rw.fireTicks++;
      // 掩体利用：附近 2.5 内有墙 + 没有被任何敌人直接看到 + 最近 3 秒开过火或被打过
      const enemySeeing = this._seenByEnemy(a);
      if (!enemySeeing && (this.time - a.lastFiredAt < 3.0 || a.rw.dmgTaken > 0 && this.time - a.lastHitTime < 3.0)) {
        if (this._nearWall(a, 2.5)) rw.coverTicks++;
      }
    }
  }

  _seenByEnemy(a) {
    for (const e of this.agents) {
      if (e.team === a.team) continue;
      const dx = a.x - e.x;
      const dy = a.y - e.y;
      const d = Math.hypot(dx, dy);
      if (d > CFG.agent.visionRange) continue;
      const ang = Math.atan2(dy, dx);
      if (Math.abs(wrapAngle(ang - e.angle)) > CFG.agent.visionHalfAngle * DEG) continue;
      if (segmentClear(this.solid, e.x, e.y, a.x, a.y)) return true;
    }
    return false;
  }

  _nearWall(a, r) {
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      if (raycast(this.solid, a.x, a.y, Math.cos(ang), Math.sin(ang), r) < r) return true;
    }
    return false;
  }

  // ---------------- 主步进 ----------------
  step(dt) {
    if (this.phase === 'ended') return;
    if (this.phase === 'break') {
      this.breakT -= dt;
      if (this.breakT <= 0) {
        this.timeLeft = CFG.rules.roundTime;
        this.phase = 'playing';
        this.startRound();
      }
      return;
    }
    this.time += dt;
    this.perceive(dt);
    this.updateNavHints(dt);
    const ctx = this._ctx || (this._ctx = { agent: null, world: this, dt: 0 });
    ctx.world = this;
    ctx.dt = dt;
    for (const a of this.agents) {
      a.prevX = a.x;
      a.prevY = a.y;
      const feat = buildFeatures(a, this);
      ctx.agent = a;
      const act = a.brain.act(feat, ctx);
      this.applyAction(a, act, dt);
    }
    this.resolveCollisions();
    // 被阻挡比例：想走的距离 vs 碰撞后实际走的距离
    for (const a of this.agents) {
      if (a.intendedStep > 1e-6) {
        const d = Math.hypot(a.x - a.prevX, a.y - a.prevY);
        a.blockedRatio = clamp(1 - d / a.intendedStep, 0, 1);
      } else {
        a.blockedRatio = 0;
      }
    }
    for (const a of this.agents) {
      if (a.wantFire) this.tryFire(a);
    }
    this.updateTimers(dt);
    this.timeLeft -= dt;
    if (this.timeLeft < 0) this.timeLeft = 0;
    this.checkRoundEnd();
    if (this.trackReward) this.updateRewardStats(dt);
  }
}
