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
  for (const a of world.teams[team].agents) {
    dmgDiff += a.rw.dmgDealt - a.rw.dmgTaken;
    cover += a.rw.coverTicks;
    idle += a.rw.idleTicks;
    blocked += a.rw.blockedTicks;
    oblivious += a.rw.obliviousTicks;
    n += a.rw.totalTicks;
  }
  const nn = Math.max(1, n);
  // 蹭墙 / 静止 / "敌人在旁边却没发现" 都扣分：鼓励"流畅走位 + 主动找敌人 + 正常对枪"
  // 死亡权重压到 0.2（太怕死会学会不接战）
  return 1.0 * kills - 0.2 * deaths + 0.35 * (dmgDiff / 100) + 0.4 * (cover / nn) - 0.25 * (idle / nn) - 0.8 * (blocked / nn) - 0.5 * (oblivious / nn);
}

parentPort.on('message', (task) => {
  const { id, team, spec, weights, opponent, seeds, seconds } = task;
  const dt = 1 / CFG.tickRate;
  let total = 0;
  for (let i = 0; i < seeds.length; i++) {
    const oppSpec = opponent.kind === 'bot' ? 'bot' : { rnn: opponent.model };
    const mySpec = { rnn: { spec, weights: Array.from(weights) } };
    const spec2 = team === 'red' ? { red: mySpec, blue: oppSpec } : { red: oppSpec, blue: mySpec };
    const world = new World({ seed: seeds[i], brains: brainFactories(spec2), trackReward: true });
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
