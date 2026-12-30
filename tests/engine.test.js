import test from 'node:test';
import assert from 'node:assert/strict';
import { World } from '../src/world.js';
import { CFG, TEAMS } from '../src/config.js';
import { MAP, SOLID } from '../src/map.js';
import { DEG, wrapAngle, resolveCircleRect } from '../src/geom.js';
import { WEAPONS, createGun, consumeRound, reloadKind, startReload, finishReload, gunTotal } from '../src/weapons.js';
import { buildFeatures, INPUT_DIM } from '../src/features.js';
import { Rnn, DEFAULT_SPEC, randomWeights, quantize8, paramCount } from '../src/rnn.js';
import { mulberry32 } from '../src/rng.js';

const nullBrain = () => ({ kind: 'null', reset() {}, act() { return { turn: 0, fwd: 0, strafe: 0, fire: false, reload: false }; } });
const makeWorld = (seed = 1) => new World({ seed, brains: { red: nullBrain, blue: nullBrain } });
const place = (a, x, y, deg) => { a.x = x; a.y = y; a.angle = deg * DEG; };

test('弹药：开局 31 发，战术换弹回到 31，空仓换弹只有 30 且更慢', () => {
  const g = createGun('AKS74U');
  assert.equal(gunTotal(g), 31);
  assert.ok(consumeRound(g));
  assert.equal(gunTotal(g), 30);
  assert.equal(reloadKind(g), 'tactical');
  assert.ok(startReload(g));
  assert.equal(g.reloadTotal, WEAPONS.AKS74U.reloadTactical);
  finishReload(g);
  assert.equal(gunTotal(g), 31);
  // 打空 31 发
  for (let i = 0; i < 31; i++) assert.ok(consumeRound(g), '第 ' + i + ' 发');
  assert.equal(gunTotal(g), 0);
  assert.equal(consumeRound(g), false);
  assert.equal(reloadKind(g), 'empty');
  assert.ok(startReload(g));
  assert.equal(g.reloadTotal, WEAPONS.AKS74U.reloadEmpty);
  assert.ok(WEAPONS.AKS74U.reloadEmpty > WEAPONS.AKS74U.reloadTactical);
  finishReload(g);
  assert.equal(gunTotal(g), 30);
  // COLT723 同理
  const m = createGun('COLT723');
  assert.equal(gunTotal(m), 31);
});

test('武器数值：红方噪声传播距离是蓝方的 150%', () => {
  assert.equal(WEAPONS.AKS74U.noiseFire * TEAMS.red.noiseMul, WEAPONS.COLT723.noiseFire * TEAMS.blue.noiseMul * 1.5);
  assert.equal(WEAPONS.AKS74U.noiseMove * TEAMS.red.noiseMul, WEAPONS.COLT723.noiseMove * TEAMS.blue.noiseMul * 1.5);
  assert.equal(TEAMS.red.hp, 120);
  assert.equal(TEAMS.blue.hp, 100);
  assert.equal(TEAMS.red.weapon, 'AKS74U');
  assert.equal(TEAMS.blue.weapon, 'COLT723');
});

test('视野：120° 前方锥形，有距离上限与墙体遮挡', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  // 59° 在视野内
  place(red, 7, 30, 0);
  place(blue, 7 + 9 * Math.cos(59 * DEG), 30 + 9 * Math.sin(59 * DEG), 180);
  w.perceive(1 / 60);
  assert.ok(red.visible.includes(blue), '59° 应可见');
  // 61° 在视野外
  place(blue, 7 + 9 * Math.cos(61 * DEG), 30 + 9 * Math.sin(61 * DEG), 180);
  w.perceive(1 / 60);
  assert.ok(!red.visible.includes(blue), '61° 应不可见');
  // 正前方但有墙（中心掩体箱）遮挡
  place(red, 40, 30, 0);
  place(blue, 56, 30, 180);
  w.perceive(1 / 60);
  assert.ok(!red.visible.includes(blue), '被掩体箱挡住不可见');
  // 挪到无遮挡处即可见
  place(blue, 46, 30, 180);
  w.perceive(1 / 60);
  assert.ok(red.visible.includes(blue), '无遮挡应可见');
  // 超过视野距离
  place(red, 7, 30, 0);
  place(blue, 7 + CFG.agent.visionRange + 1, 30, 180);
  w.perceive(1 / 60);
  assert.ok(!red.visible.includes(blue), '超出视野距离不可见');
});

test('看到敌人后共享给队友（情报带时间戳）', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  place(red, 7, 30, 0);
  place(blue, 20, 30, 180);
  w.perceive(1 / 60);
  const rec = w.teams.red.intel.get(blue.id);
  assert.ok(rec, '红方情报中应有蓝方 A');
  assert.ok(Math.abs(rec.x - 20) < 1e-6);
  // 蓝方离开视野后，情报随时间老化并过期
  place(blue, 93, 54, 180);
  for (let i = 0; i < CFG.rules.intelMemory * 60 + 5; i++) w.perceive(1 / 60);
  assert.ok(!w.teams.red.intel.has(blue.id), '情报过期后应删除');
});

test('声音：只给敌人、带方位误差；红方噪声更远', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  // 红方开枪：蓝方 30 单位处能听到（39 > 30）
  place(red, 20, 30, 0);
  place(blue, 50, 30, 180);
  for (const a of w.agents) a.sounds.length = 0;
  w.emitSound(red.x, red.y, WEAPONS.AKS74U.noiseFire * TEAMS.red.noiseMul, 'fire', red);
  assert.equal(blue.sounds.length, 1);
  assert.ok(blue.sounds[0].loudness > 0 && blue.sounds[0].loudness < 1);
  assert.ok(Math.abs(wrapAngle(blue.sounds[0].bearing - Math.PI)) < 0.35, '方位大致正确且有误差');
  // 队友听不到
  assert.equal(w.teams.red.agents[1].sounds.length, 0);
  // 蓝方开枪：红方 30 单位处听不到（26 < 30）
  for (const a of w.agents) a.sounds.length = 0;
  w.emitSound(blue.x, blue.y, WEAPONS.COLT723.noiseFire * TEAMS.blue.noiseMul, 'fire', blue);
  assert.equal(red.sounds.length, 0);
  // 红方 20 单位处能听到蓝方
  place(red, 30, 30, 0);
  w.emitSound(blue.x, blue.y, WEAPONS.COLT723.noiseFire * TEAMS.blue.noiseMul, 'fire', blue);
  assert.equal(red.sounds.length, 1);
});

test('受击：知道开火者方位（有误差）、不知道坐标', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  place(red, 20, 30, 0);
  place(blue, 40, 30, 180);
  red.invuln = 0; blue.invuln = 0;
  const hp0 = red.hp;
  w.damage(red, 10, blue);
  assert.equal(red.hp, hp0 - 10);
  assert.ok(red.hit);
  const trueBearing = Math.atan2(blue.y - red.y, blue.x - red.x);
  assert.ok(Math.abs(wrapAngle(red.hit.bearing - trueBearing)) < 0.4);
  // 被看到之前 red.visible 为空 → 并没有获得坐标
  assert.equal(red.visible.length, 0);
  assert.ok(!w.teams.red.intel.has(blue.id));
});

test('无敌 3 秒：期间不受伤', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  w.respawn(red);
  assert.equal(red.invuln, CFG.rules.invulnTime);
  const hp0 = red.hp;
  w.damage(red, 50, blue);
  assert.equal(red.hp, hp0);
  red.invuln = 0;
  w.damage(red, 50, blue);
  assert.equal(red.hp, hp0 - 50);
});

test('击杀：+1 分，立即复活在固定出生点、满血满弹、无敌', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  place(blue, 40, 30, 180);
  blue.invuln = 0;
  blue.hp = 5;
  blue.gun.mag = 3;
  w.damage(blue, 10, red);
  assert.equal(red.stats.kills, 1);
  assert.equal(blue.stats.deaths, 1);
  assert.equal(w.teams.red.roundScore, 1);
  assert.equal(blue.hp, blue.maxHp);
  assert.equal(blue.invuln, CFG.rules.invulnTime);
  assert.equal(gunTotal(blue.gun), 31);
  const sp = MAP.spawns[w.teams.blue.side][blue.spawnIndex];
  assert.equal(blue.x, sp.x);
  assert.equal(blue.y, sp.y);
});

test('友军误伤：击杀不加分', () => {
  const w = makeWorld();
  const r0 = w.teams.red.agents[0];
  const r1 = w.teams.red.agents[1];
  r1.invuln = 0;
  r1.hp = 3;
  w.damage(r1, 10, r0);
  assert.equal(w.teams.red.roundScore, 0);
  assert.equal(r1.stats.deaths, 1);
});

test('一局：先到 20 分拿下，随后换边进入下一局', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  w.teams.red.roundScore = 19;
  w.teams.blue.roundScore = 5;
  place(blue, 40, 30, 180);
  blue.invuln = 0;
  blue.hp = 1;
  w.damage(blue, 10, red);
  w.step(1 / 60);
  assert.equal(w.phase, 'break');
  assert.equal(w.history.length, 1);
  assert.equal(w.history[0].winner, 'red');
  assert.equal(w.history[0].reason, 'score');
  assert.equal(w.roundWins.red, 1);
  const sideBefore = w.teams.red.side;
  for (let i = 0; i < Math.round(CFG.rules.roundBreak * 60) + 3; i++) w.step(1 / 60);
  assert.equal(w.phase, 'playing');
  assert.equal(w.roundIndex, 1);
  assert.notEqual(w.teams.red.side, sideBefore, '换边');
  assert.equal(w.teams.red.roundScore, 0);
  assert.equal(w.teams.blue.roundScore, 0);
  assert.equal(w.history.length, 1);
});

test('超时：分高者胜，同分平局', () => {
  const w = makeWorld();
  w.teams.red.roundScore = 7;
  w.teams.blue.roundScore = 4;
  w.timeLeft = 0.001;
  w.step(1 / 60);
  assert.equal(w.phase, 'break');
  assert.equal(w.history[0].winner, 'red');
  assert.equal(w.history[0].reason, 'time');
  // 平局
  const w2 = makeWorld(2);
  w2.teams.red.roundScore = 3;
  w2.teams.blue.roundScore = 3;
  w2.timeLeft = 0.001;
  w2.step(1 / 60);
  assert.equal(w2.history[0].winner, null);
  assert.equal(w2.history[0].reason, 'time');
});

test('三局两胜：两胜直接结束，不再打第三局', () => {
  const w = makeWorld();
  const winRound = (team) => {
    w.teams[team].roundScore = 19;
    const loser = w.teams[team === 'red' ? 'blue' : 'red'].agents[0];
    const killer = w.teams[team].agents[0];
    loser.invuln = 0;
    loser.hp = 1;
    w.damage(loser, 10, killer);
    w.step(1 / 60);
    if (w.phase === 'break') {
      for (let i = 0; i < Math.round(CFG.rules.roundBreak * 60) + 3; i++) w.step(1 / 60);
    }
  };
  winRound('red');
  assert.equal(w.phase, 'playing');
  assert.equal(w.roundIndex, 1);
  winRound('red');
  assert.equal(w.phase, 'ended');
  assert.equal(w.matchWinner, 'red');
  assert.equal(w.history.length, 2);
  assert.equal(w.roundWins.red, 2);
  // 结束后 step 不再推进
  const t = w.time;
  w.step(1 / 60);
  assert.equal(w.time, t);
});

test('打满三局：1:1 后第三局定胜负', () => {
  const w = makeWorld();
  const winRound = (team) => {
    w.teams[team].roundScore = 19;
    const loser = w.teams[team === 'red' ? 'blue' : 'red'].agents[0];
    loser.invuln = 0;
    loser.hp = 1;
    w.damage(loser, 10, w.teams[team].agents[0]);
    w.step(1 / 60);
    if (w.phase === 'break') for (let i = 0; i < Math.round(CFG.rules.roundBreak * 60) + 3; i++) w.step(1 / 60);
  };
  winRound('red');
  winRound('blue');
  assert.equal(w.roundIndex, 2);
  assert.equal(w.teams.red.side, 'left', '第三局回到初始半场');
  winRound('blue');
  assert.equal(w.phase, 'ended');
  assert.equal(w.matchWinner, 'blue');
  assert.equal(w.history.length, 3);
});

test('碰撞：角色不会卡进墙里', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  place(red, 20, 15, 0); // 左上集装箱内部
  w.step(1 / 60);
  for (const r of SOLID) {
    assert.equal(resolveCircleRect(red.x, red.y, CFG.agent.radius, r), null, '不应与矩形重叠');
  }
});

test('射击：弹道被墙挡住，命中路径上第一个角色，扣血', () => {
  const w = makeWorld();
  const red = w.teams.red.agents[0];
  const blue = w.teams.blue.agents[0];
  // 正前方 10 单位有敌人 → 命中
  place(red, 20, 30, 0);
  place(blue, 30, 30, 180);
  red.invuln = 0; blue.invuln = 0;
  red.angle = 0;
  const hp0 = blue.hp;
  // 直接调用 tryFire（通过 applyAction 设定 wantFire 也行）
  red.wantFire = true;
  w.tryFire(red);
  assert.equal(gunTotal(red.gun), 30, '开一枪消耗 1 发');
  assert.ok(blue.hp < hp0, '命中扣血');
  // 敌人躲到墙后（中心掩体）→ 不扣血
  w.respawn(blue);
  blue.invuln = 0;
  place(blue, 56, 30, 180);
  red.angle = 0;
  const hp1 = blue.hp;
  red.gun.cooldown = 0;
  red.gun.bloom = 0;
  red.wantFire = true;
  w.tryFire(red);
  assert.equal(blue.hp, hp1);
});

test('散布：红方 AKS74U 比蓝方 柯尔特723 大', () => {
  assert.ok(WEAPONS.AKS74U.spread.baseDeg > WEAPONS.COLT723.spread.baseDeg);
  assert.ok(WEAPONS.AKS74U.rpm > WEAPONS.COLT723.rpm);
  assert.ok(WEAPONS.AKS74U.spread.maxBloomDeg > WEAPONS.COLT723.spread.maxBloomDeg);
});

test('观测向量 84 维且数值有限、范围合理', () => {
  const w = makeWorld();
  const a = w.teams.red.agents[0];
  const feat = buildFeatures(a, w);
  assert.equal(feat.length, INPUT_DIM);
  assert.equal(INPUT_DIM, 108);
  for (let i = 0; i < feat.length; i++) {
    assert.ok(Number.isFinite(feat[i]), 'finite @' + i);
    assert.ok(Math.abs(feat[i]) <= 1.0001, 'range @' + i + ' = ' + feat[i]);
  }
});

test('RNN：参数个数、前向输出范围、八方向量化', () => {
  assert.equal(paramCount(DEFAULT_SPEC), 108 * 32 + 32 * 32 + 32 + 5 * 32 + 5);
  const rng = mulberry32(7);
  const net = new Rnn(DEFAULT_SPEC, randomWeights(DEFAULT_SPEC, rng));
  const x = new Float32Array(INPUT_DIM);
  for (let i = 0; i < 200; i++) {
    for (let k = 0; k < x.length; k++) x[k] = rng() * 2 - 1;
    const y = net.forward(x);
    assert.equal(y.length, 5);
    for (let k = 0; k < 3; k++) assert.ok(y[k] > -1 && y[k] < 1);
    for (let k = 3; k < 5; k++) assert.ok(y[k] > 0 && y[k] < 1);
  }
  net.reset();
  assert.ok(net.h.every((v) => v === 0));
  assert.deepEqual(quantize8(0.9, 0.0), { f: 1, s: 0 });
  assert.deepEqual(quantize8(0.0, -0.8), { f: 0, s: -1 });
  assert.deepEqual(quantize8(0.0, 0.0), { f: 0, s: 0 });
  assert.deepEqual(quantize8(0.2, 0.2), { f: 0, s: 0 });
  const d = quantize8(0.7, 0.7);
  assert.ok(Math.abs(d.f - Math.SQRT1_2) < 1e-5 && Math.abs(d.s - Math.SQRT1_2) < 1e-5);
});

test('地图：矩形与出生点都在场内且不重叠；左右/上下对称', () => {
  for (const r of SOLID) {
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= MAP.width && r.y + r.h <= MAP.height);
  }
  const cells = new Set();
  for (let c = 0; c < MAP.width; c += 0.5) {
    for (let d = 0; d < MAP.height; d += 0.5) {
      let inside = 0;
      let wallOnly = true;
      for (const r of SOLID) {
        if (c > r.x && c < r.x + r.w && d > r.y && d < r.y + r.h) {
          inside++;
          if (r.kind !== 'wall') wallOnly = false;
        }
      }
      // 外墙在四角允许互相重叠；其余任何重叠都算错误
      if (inside > 1 && !wallOnly) cells.add(`${c},${d}`);
    }
  }
  assert.equal(cells.size, 0, '矩形不应重叠');
  for (const p of MAP.spawns.left) {
    assert.ok(SOLID.every((r) => !(p.x > r.x - 1 && p.x < r.x + r.w + 1 && p.y > r.y - 1 && p.y < r.y + r.h + 1)));
  }
  // 镜像对称：每个矩形的水平/垂直镜像仍是某个矩形
  for (const r of SOLID) {
    const mir = (x, y, w, h) => SOLID.some((q) => Math.abs(q.x - x) < 1e-6 && Math.abs(q.y - y) < 1e-6 && Math.abs(q.w - w) < 1e-6 && Math.abs(q.h - h) < 1e-6);
    assert.ok(mir(MAP.width - r.x - r.w, r.y, r.w, r.h), '左右对称');
    assert.ok(mir(r.x, MAP.height - r.y - r.h, r.w, r.h), '上下对称');
  }
});

test('脱战回血：距上次受伤 / 开火满 5 秒后开始，2 秒线性回满，中途开火或受伤会中断', () => {
  const dt = 1 / 60;
  const w = makeWorld(3);
  const a = w.teams.red.agents[0];
  const enemy = w.teams.blue.agents[0];
  a.hp = 30;
  a.lastHitTime = w.time; // 刚受伤 → 要等 5 秒
  a.lastFiredAt = -99;
  for (let i = 0; i < Math.round(4.8 / dt); i++) w.step(dt);
  assert.equal(a.hp, 30, '5 秒内不该回血');
  for (let i = 0; i < Math.round(0.5 / dt); i++) w.step(dt);
  assert.ok(a.hp > 30 && a.hp < 60, `5 秒后应开始回血，当前 ${a.hp}`);
  assert.equal(a.invuln, 0, '回血不给无敌');
  assert.ok(a.regenning);
  const hpMid = a.hp;
  for (let i = 0; i < Math.round(1.0 / dt); i++) w.step(dt);
  assert.ok(Math.abs(a.hp - hpMid - 60) < 3, `回血速率应为 满血/2 秒（60/s），1 秒涨了 ${a.hp - hpMid}`);
  for (let i = 0; i < Math.round(1.5 / dt); i++) w.step(dt);
  assert.equal(a.hp, a.maxHp, '应回满且不超过上限');
  assert.ok(w.teams.red.healed > 0, '应累计回血量（净伤害差用）');

  // 开火打断：距上次开火 < 5 秒不回血
  a.hp = 40;
  a.lastHitTime = -99;
  a.lastFiredAt = w.time;
  for (let i = 0; i < Math.round(3.0 / dt); i++) w.step(dt);
  assert.equal(a.hp, 40, '刚开火 3 秒内不该回血');
  a.lastFiredAt = w.time;
  for (let i = 0; i < Math.round(4.9 / dt); i++) w.step(dt);
  assert.equal(a.hp, 40);

  // 受伤打断：正在回血时挨打 → 立即停止并重新计时
  a.lastHitTime = w.time - 6;
  a.lastFiredAt = -99;
  for (let i = 0; i < Math.round(0.2 / dt); i++) w.step(dt);
  assert.ok(a.hp > 40, '应已开始回血');
  const hpBefore = a.hp;
  w.damage(a, 5, enemy);
  assert.ok(a.hp < hpBefore);
  for (let i = 0; i < Math.round(2.0 / dt); i++) w.step(dt);
  assert.ok(Math.abs(a.hp - (hpBefore - 5)) < 1e-9, '受伤后 5 秒内应停止回血');
});
