// 武器数据表与弹药状态机。数据驱动，便于以后加经济/爆破/穿透等扩展。
import { CFG } from './config.js';

// 说明：
// - spread：基础散布 + 连发扩散（bloom），单位为度（三角分布 ±）
// - chamberSize：膛内容量；noBoltHoldOpen=true 时，战术换弹（膛内有弹）后弹匣 30 + 膛内 1 = 31 发
// - penetration：预留（当前两把枪都是 0，命中第一个角色后停止）
// - price / classes / armorPen 等预留字段方便后续模式扩展
export const WEAPONS = {
  AKS74U: {
    id: 'AKS74U',
    name: 'AKS-74U',
    faction: 'red',
    classes: ['smg'],
    price: 2100,
    damage: 17,
    rpm: 900,
    range: 65,
    falloff: { start: 30, minMul: 0.7 },
    magSize: 30,
    chamberSize: 1,
    noBoltHoldOpen: true,
    spread: { baseDeg: 3.4, bloomPerShotDeg: 1.0, maxBloomDeg: 7.0, decayDegPerSec: 8.0, moveMul: 1.35 },
    recoil: 0, // 预留
    penetration: 0, // 预留：穿透角色数/穿墙
    reloadTactical: 1.9,
    reloadEmpty: 2.5,
    noiseFire: 26, // 基础噪声半径（再乘阵营 noiseMul：红方 ×1.5）
    noiseMove: 9,
    tracer: '#ffb04d',
  },
  M4A1: {
    id: 'M4A1',
    name: 'M4A1',
    faction: 'blue',
    classes: ['rifle'],
    price: 2900,
    damage: 19,
    rpm: 620,
    range: 80,
    falloff: { start: 60, minMul: 0.8 },
    magSize: 30,
    chamberSize: 1,
    noBoltHoldOpen: true,
    spread: { baseDeg: 1.0, bloomPerShotDeg: 0.3, maxBloomDeg: 2.6, decayDegPerSec: 6.0, moveMul: 1.3 },
    recoil: 0,
    penetration: 0,
    reloadTactical: 2.1,
    reloadEmpty: 2.9,
    noiseFire: 26,
    noiseMove: 9,
    tracer: '#7fd0ff',
  },
};

// 开局/复活：膛内 1 + 弹匣 30 = 31 发
export function createGun(weaponId) {
  const def = WEAPONS[weaponId];
  return {
    def,
    mag: def.magSize,
    chamber: def.chamberSize,
    reloading: false,
    reloadT: 0,
    reloadTotal: 0,
    reloadType: null, // 'tactical' | 'empty'
    cooldown: 0,
    bloom: 0,
    shotsInBurst: 0,
  };
}

export function gunTotal(gun) {
  return gun.mag + gun.chamber;
}

export function gunIsFull(gun) {
  return gun.mag === gun.def.magSize && gun.chamber === gun.def.chamberSize;
}

export function gunStep(gun, dt) {
  if (gun.cooldown > 0) gun.cooldown -= dt;
  if (gun.bloom > 0) {
    gun.bloom = Math.max(0, gun.bloom - gun.def.spread.decayDegPerSec * dt);
  }
}

// 是否可以开始换弹；返回换弹类型或 null
export function reloadKind(gun) {
  if (gun.reloading) return null;
  if (gunIsFull(gun)) return null;
  // 膛内有弹 → 战术换弹（快，之后 31 发）；膛内无弹 → 空仓换弹（慢，之后 30 发）
  return gun.chamber > 0 ? 'tactical' : 'empty';
}

export function startReload(gun) {
  const kind = reloadKind(gun);
  if (!kind) return false;
  gun.reloading = true;
  gun.reloadType = kind;
  gun.reloadTotal = kind === 'tactical' ? gun.def.reloadTactical : gun.def.reloadEmpty;
  gun.reloadT = gun.reloadTotal;
  return true;
}

export function finishReload(gun) {
  const def = gun.def;
  if (!gun.reloading) return;
  gun.reloading = false;
  if (gun.reloadType === 'tactical') {
    if (def.noBoltHoldOpen) {
      // 膛内那发保留 → 30 + 1 = 31
      gun.mag = def.magSize;
      gun.chamber = def.chamberSize;
    } else {
      // 有空仓挂机：换弹时会释放枪机，膛内旧弹被退掉再上膛 → 只有 30
      gun.mag = def.magSize - def.chamberSize;
      gun.chamber = def.chamberSize;
    }
  } else {
    // 空仓换弹：新弹匣 30 发，拉栓上膛占 1 发 → 30
    gun.mag = def.magSize - def.chamberSize;
    gun.chamber = def.chamberSize;
  }
  gun.bloom = 0;
  gun.shotsInBurst = 0;
}

// 消耗一发子弹（开火前调用）；返回 false 表示打空（枪内已无弹）
// 模型：膛内 1 发 + 弹匣 30 发；每开一枪，枪机自动从弹匣顶上下一发（只要弹匣还有弹）
export function consumeRound(gun) {
  const cs = gun.def.chamberSize;
  if (gun.chamber <= 0) {
    if (gun.mag <= 0) return false;
    // 手动拉栓：把弹匣里一发顶上膛
    gun.chamber = cs;
    gun.mag -= cs;
  }
  gun.chamber -= 1;
  // 自动循环上膛
  if (gun.chamber === 0 && gun.mag > 0) {
    gun.chamber = cs;
    gun.mag -= cs;
  }
  return true;
}
