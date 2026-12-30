// ES 评估 worker：给定候选权重，跑若干短局，返回适应度
import { parentPort } from 'node:worker_threads';
import { World } from '../src/world.js';
import { CFG } from '../src/config.js';
import { brainFactories } from '../src/engines.js';

// 适应度：击杀给 +1、死亡只扣 0.35 → "打得出击杀"严格优于"躲着不动（0 分）"，避免 ES 塌缩成消极龟缩
// + 伤害差、掩体利用（被墙遮挡且近期交过火）、静止惩罚
function episodeFitness(world, team) {
  const other = team === 'red' ? 'blue' : 'red';
  const kills = world.teams[team].roundScore;
  const deaths = world.teams[other].roundScore;
  let dmgDiff = 0, cover = 0, idle = 0, blocked = 0, oblivious = 0, n = 0;
  let aimNoFire = 0, openingHouse = 0, reloadTicks = 0, reloadExposed = 0, sprayShots = 0, shotsTotal = 0;
  for (const a of world.teams[team].agents) {
    dmgDiff += a.rw.dmgDealt - a.rw.dmgTaken;
    cover += a.rw.coverTicks;
    idle += a.rw.idleTicks;
    blocked += a.rw.blockedTicks;
    oblivious += a.rw.obliviousTicks;
    aimNoFire += a.rw.aimNoFireTicks;
    openingHouse += a.rw.openingHouseTicks;
    reloadTicks += a.rw.reloadTicks;
    reloadExposed += a.rw.reloadExposedTicks;
    sprayShots += a.rw.sprayShots;
    shotsTotal += a.stats.shots;
    n += a.rw.totalTicks;
  }
  const nn = Math.max(1, n);
  // 净伤害差：回血规则下「打出去但被对方回血抹掉」的伤害不算功劳
  const healedByOpp = world.teams[other].healed || 0;
  // 击杀间隔 / 首杀
  const logs = world.killLog || [];
  const myKills = logs.filter((k) => k.team === team).map((k) => k.t - world.roundStartTime);
  const firstBlood = logs.length && logs[0].team === team ? 1 : 0;
  let intervalBonus = 0;
  if (myKills.length >= 2) {
    let sum = 0;
    for (let i = 1; i < myKills.length; i++) sum += myKills[i] - myKills[i - 1];
    const meanInterval = sum / (myKills.length - 1);
    intervalBonus = Math.max(0, Math.min(1, 1 - meanInterval / 14)); // 平均 14 秒内每提前 1 秒加分一点
  }
  const roundLen = Math.max(1, world.time - world.roundStartTime);
  const lastKill = myKills.length ? myKills[myKills.length - 1] : 0;
  const noKillFrac = kills === 0 ? 1 : Math.max(0, Math.min(1, (roundLen - lastKill) / roundLen));

  return 1.0 * kills - 0.2 * deaths + 0.35 * ((dmgDiff - healedByOpp) / 100) + 0.4 * (cover / nn) - 0.25 * (idle / nn) - 0.8 * (blocked / nn) - 0.5 * (oblivious / nn)
    - 0.6 * (aimNoFire / nn)        // 瞄着人不开火
    - 0.5 * (openingHouse / nn)     // 开局窝在出生点不冲
    - 0.3 * noKillFrac              // 长时间没有击杀
    + 0.4 * firstBlood              // 每局首杀
    + 0.3 * intervalBonus           // 击杀间隔短
    - 0.4 * (reloadExposed / Math.max(1, reloadTicks))   // 换弹时暴露当靶子
    - 1.0 * (sprayShots / Math.max(1, shotsTotal));      // burst 打散了还在扫（该短点射）
}

parentPort.on('message', (task) => {
  const { id, team, spec, weights, opponent, seeds, seconds } = task;
  const startRound = task.startRound || 0;
  const dt = 1 / CFG.tickRate;
  let total = 0;
  for (let i = 0; i < seeds.length; i++) {
    const oppSpec = opponent.kind === 'bot' ? 'bot' : { rnn: opponent.model };
    const mySpec = { rnn: { spec, weights: Array.from(weights) } };
    const spec2 = team === 'red' ? { red: mySpec, blue: oppSpec } : { red: oppSpec, blue: mySpec };
    const world = new World({ seed: seeds[i], brains: brainFactories(spec2), trackReward: true, startRound });
    const maxTicks = Math.round(seconds * CFG.tickRate);
    let ticks = 0;
    while (ticks < maxTicks && world.phase === 'playing') {
      world.step(dt);
      ticks++;
    }
    total += episodeFitness(world, team);
  }
  parentPort.postMessage({ id, fitness: total / seeds.length });
});
