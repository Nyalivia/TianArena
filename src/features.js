// 观测向量（108 维）。全部在"朝向坐标系"内：x 轴 = 前方，y 轴 = 右方。
// 布局见 docs/PLAN.md §5.2
import { CFG } from './config.js';
import { spreadNorm } from './weapons.js';
import { DEG, clamp, wrapAngle, raycast, segmentClear } from './geom.js';

export const INPUT_DIM = CFG.rnn.inputDim;
export const WALL_ANGLES = [-160, -120, -80, -40, 0, 40, 80, 120, 160].map((d) => d * DEG);
export const NEAR_WALL_ANGLES = [0, 45, 90, 135, 180, -135, -90, -45].map((d) => d * DEG);
export const NEAR_WALL_RANGE = 3.5;
// 相对朝向的测距方向预先算好 cos/sin：射线方向 = 朝向旋转该角度（和角公式），每条射线省 2 次三角函数
const WALL_REL = WALL_ANGLES.map((b) => [Math.cos(b), Math.sin(b)]);
const NEAR_WALL_REL = NEAR_WALL_ANGLES.map((b) => [Math.cos(b), Math.sin(b)]);

export function swayPhaseOf(idx, time) {
  return 2 * Math.PI * CFG.agent.sway.freq * time + idx * CFG.agent.sway.phasePerIdx;
}

export function buildFeatures(a, w, out) {
  const f = out || a.featBuf || (a.featBuf = new Float32Array(INPUT_DIM));
  f.fill(0);
  const A = CFG.agent;
  const R = CFG.rules;
  const g = a.gun;
  const def = g.def;
  const team = w.teams[a.team];
  const enemyTeam = w.teams[a.team === 'red' ? 'blue' : 'red'];
  const fx = Math.cos(a.angle);
  const fy = Math.sin(a.angle);
  const rx = -fy;
  const ry = fx;

  // 最"新鲜"的共享情报（下面多处用到：情报槽、peek 辅助特征）
  let bestIntel = null;
  for (const rec of team.intel.values()) if (!bestIntel || rec.age < bestIntel.age) bestIntel = rec;

  // ---- 自身 / 对局（0..17）----
  f[0] = a.hp / a.maxHp;
  f[1] = (g.mag + g.chamber) / (def.magSize + 1);
  f[2] = g.chamber;
  f[3] = g.reloading ? 1 : 0;
  f[4] = g.reloading && g.reloadTotal > 0 ? 1 - g.reloadT / g.reloadTotal : 0;
  f[5] = clamp(g.cooldown / (60 / def.rpm), 0, 1);
  f[6] = a.invuln / R.invulnTime;
  f[7] = a.moving ? 1 : 0;
  f[8] = a.x / w.map.width;
  f[9] = a.y / w.map.height;
  f[10] = team.side === 'left' ? -1 : 1;
  f[11] = team.roundScore / R.scoreCap;
  f[12] = enemyTeam.roundScore / R.scoreCap;
  f[13] = w.timeLeft / R.roundTime;
  f[14] = w.roundIndex / Math.max(1, R.maxRounds - 1);
  f[15] = spreadNorm(g); // 当前散布（归一化 0..1）：burst 武器用来学“打几发该歇一下”
  f[16] = clamp(a.dmgRecent / 40, 0, 1);
  f[17] = w.time - a.lastFiredAt < 0.2 ? 1 : 0;

  // ---- 视野中的敌人（19..30，3 个槽，按距离取最近的）----
  const vis = a.visible;
  let nearDx = 0, nearDy = 0, nearDist = -1;
  const visN = Math.min(3, vis.length);
  const used = a._visUsed || (a._visUsed = [false, false, false, false, false]);
  used.fill(false);
  const base19 = 19;
  for (let s = 0; s < visN; s++) {
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i < vis.length; i++) {
      if (used[i]) continue;
      const e = vis[i];
      const d = Math.hypot(e.x - a.x, e.y - a.y);
      if (d < bd) { bd = d; bi = i; }
    }
    if (bi < 0) break;
    used[bi] = true;
    const e = vis[bi];
    const dx = e.x - a.x;
    const dy = e.y - a.y;
    const o = base19 + s * 4;
    f[o] = 1;
    f[o + 1] = clamp((dx * fx + dy * fy) / A.visionRange, -1, 1);
    f[o + 2] = clamp((dx * rx + dy * ry) / A.visionRange, -1, 1);
    f[o + 3] = clamp(bd / A.visionRange, 0, 1);
    if (s === 0) { nearDx = dx; nearDy = dy; nearDist = bd; }
  }
  // ---- 瞄准辅助特征（83..85）：最近可见敌人的瞄准误差 sin/cos、距离 ----
  if (nearDist > 0) {
    const aimErr = wrapAngle(Math.atan2(nearDy, nearDx) - a.angle);
    f[83] = Math.sin(aimErr);
    f[84] = Math.cos(aimErr);
    f[85] = clamp(nearDist / A.visionRange, 0, 1);
  }

  // ---- 被阻挡比例（89）：上一 tick 想移动但被墙/角色挡住的程度（0 = 全部走到了，1 = 完全卡住）----
  f[89] = clamp(a.blockedRatio || 0, 0, 1);

  // ---- 短距墙体测距（92..99）：8 个方向（相对朝向），距离 / 3.5 截断 ----
  // 长距测距（58..66）只到 10 单位、分辨率 0.1/单位；贴着墙时靠这组短距特征才能"感觉"到墙有多近
  for (let i = 0; i < NEAR_WALL_REL.length; i++) {
    const cb = NEAR_WALL_REL[i][0];
    const sb = NEAR_WALL_REL[i][1];
    const d = raycast(w.solid, a.x, a.y, fx * cb - fy * sb, fy * cb + fx * sb, NEAR_WALL_RANGE);
    f[92 + i] = clamp(d / NEAR_WALL_RANGE, 0, 1);
  }

  // ---- 导航路点方向（100..102）：局部寻路（A* 到分路目标）给出的"下一个路点"方位与距离 ----
  // 只有直线目标方向（86..88）时，RNN 遇到集装箱只能直直撞上去再沿墙滑；给出下一个路点等于告诉它"该绕了"
  if (a.navTarget) {
    const ndx = a.navTarget.x - a.x;
    const ndy = a.navTarget.y - a.y;
    const navErr = wrapAngle(Math.atan2(ndy, ndx) - a.angle);
    f[100] = Math.sin(navErr);
    f[101] = Math.cos(navErr);
    f[102] = clamp(Math.hypot(ndx, ndy) / 10, 0, 1);
  }

  // ---- 分路目标指令（86..88）：模式给定的本路推进点方位（"长官给的方向"），及距离 ----
  const obj = w.map.objectives[team.side][a.idx];
  const odx = obj.x - a.x;
  const ody = obj.y - a.y;
  const objErr = wrapAngle(Math.atan2(ody, odx) - a.angle);
  f[86] = Math.sin(objErr);
  f[87] = Math.cos(objErr);
  f[88] = clamp(Math.hypot(odx, ody) / 60, 0, 1);
  // 103：是否已到目标点（1 = 距离 ≤ 0 附近，用来区分"赶路"与"原地警戒/扫视"）
  f[103] = clamp(1 - Math.hypot(odx, ody) / 2.5, 0, 1);

  // ---- Peek 辅助（106..107）：对"最后已知敌人位置"我是否被掩体挡住（1=挡住，可以去探头）、到该点的距离 ----
  if (bestIntel) {
    f[106] = segmentClear(w.solid, a.x, a.y, bestIntel.x, bestIntel.y) ? 0 : 1;
    f[107] = clamp(Math.hypot(bestIntel.x - a.x, bestIntel.y - a.y) / 20, 0, 1);
  }

  // ---- 摆动时钟（104..105）：没有可见敌人时"左右扫视"的相位，教师按这个相位摆动头部，RNN 可直接照抄 ----
  const swayPhase = swayPhaseOf(a.idx, w.time);
  f[104] = Math.sin(swayPhase);
  f[105] = Math.cos(swayPhase);

  // ---- 队伍共享情报（31..40，2 个槽，不含当前可见的，按新鲜度）----
  let n = 0;
  const cand = a._intelCand || (a._intelCand = []);
  cand.length = 0;
  for (const id of team.intel.keys()) {
    let seen = false;
    for (let i = 0; i < vis.length; i++) if (vis[i].id === id) { seen = true; break; }
    if (seen) continue;
    cand.push(team.intel.get(id));
  }
  cand.sort((p, q) => p.age - q.age);
  n = Math.min(2, cand.length);
  for (let s = 0; s < n; s++) {
    const rec = cand[s];
    const dx = rec.x - a.x;
    const dy = rec.y - a.y;
    const o = 31 + s * 5;
    f[o] = 1;
    f[o + 1] = clamp((dx * fx + dy * fy) / 40, -1, 1);
    f[o + 2] = clamp((dx * rx + dy * ry) / 40, -1, 1);
    f[o + 3] = clamp(Math.hypot(dx, dy) / 40, 0, 1);
    f[o + 4] = clamp(rec.age / R.intelMemory, 0, 1);
  }

  // ---- 声音（41..52，2 个槽，按响度）----
  const snd = a.sounds;
  const sc = a._sndCand || (a._sndCand = []);
  sc.length = 0;
  for (let i = 0; i < snd.length; i++) sc.push(snd[i]);
  sc.sort((p, q) => q.loudness - p.loudness);
  const sn = Math.min(2, sc.length);
  for (let s = 0; s < sn; s++) {
    const e = sc[s];
    const rel = wrapAngle(e.bearing - a.angle);
    const o = 41 + s * 6;
    f[o] = 1;
    f[o + 1] = Math.sin(rel);
    f[o + 2] = Math.cos(rel);
    f[o + 3] = clamp(e.loudness, 0, 1);
    f[o + 4] = clamp(e.age / CFG.audio.memory, 0, 1);
    f[o + 5] = e.kind === 'move' ? 1 : 0;
  }

  // ---- 受击方位（53..57）----
  if (a.hit) {
    const rel = wrapAngle(a.hit.bearing - a.angle);
    f[53] = 1;
    f[54] = Math.sin(rel);
    f[55] = Math.cos(rel);
    f[56] = clamp(a.hit.intensity, 0, 1);
    f[57] = clamp(a.hit.age / R.hitMemory, 0, 1);
  }

  // ---- 墙体测距（58..66）----
  for (let i = 0; i < WALL_REL.length; i++) {
    const cb = WALL_REL[i][0];
    const sb = WALL_REL[i][1];
    const d = raycast(w.solid, a.x, a.y, fx * cb - fy * sb, fy * cb + fx * sb, 10);
    f[58 + i] = clamp(d / 10, 0, 1);
  }

  // ---- 队友（67..82，按字母顺序的其他 4 人）----
  let slot = 0;
  for (const m of team.agents) {
    if (m === a) continue;
    const dx = m.x - a.x;
    const dy = m.y - a.y;
    const o = 67 + slot * 4;
    f[o] = 1;
    f[o + 1] = clamp((dx * fx + dy * fy) / 30, -1, 1);
    f[o + 2] = clamp((dx * rx + dy * ry) / 30, -1, 1);
    f[o + 3] = m.hp / m.maxHp;
    slot++;
    if (slot >= 4) break;
  }
  return f;
}
