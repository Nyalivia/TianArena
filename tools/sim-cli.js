#!/usr/bin/env node
// 终端跑一局：node tools/sim-cli.js --red bot --blue bot --seed 1
// 引擎写法：bot | rnn:models/red.json
import fs from 'node:fs';
import { World } from '../src/world.js';
import { brainFactories, summarizeTeam } from '../src/engines.js';
import { CFG } from '../src/config.js';

function parseArgs(argv) {
  const args = { red: 'bot', blue: 'bot', seed: 1, maxTime: 900, verbose: false };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--seed') args.seed = parseInt(argv[++i], 10);
    else if (k === '--red') args.red = argv[++i];
    else if (k === '--blue') args.blue = argv[++i];
    else if (k === '--max-time') args.maxTime = parseFloat(argv[++i]);
    else if (k === '--verbose') args.verbose = true;
  }
  return args;
}

export function loadEngine(str) {
  if (str === 'bot') return 'bot';
  if (str.startsWith('rnn:')) {
    const p = str.slice(4);
    return { rnn: JSON.parse(fs.readFileSync(p, 'utf8')) };
  }
  throw new Error('未知引擎：' + str);
}

export function runMatch(spec, opts = {}) {
  const world = new World({
    seed: opts.seed ?? 1,
    brains: brainFactories(spec),
    trackReward: !!opts.trackReward,
  });
  const dt = 1 / CFG.tickRate;
  const maxTicks = Math.round((opts.maxTime ?? 900) * CFG.tickRate);
  let ticks = 0;
  const onEvent = opts.onEvent;
  while (world.phase !== 'ended' && ticks < maxTicks) {
    world.step(dt);
    ticks++;
    if (onEvent) {
      const evs = world.drainEvents();
      for (const ev of evs) onEvent(ev, world);
    }
  }
  return { world, ticks, summary: summarize(world) };
}

export function summarize(world) {
  const red = summarizeTeam(world.teams.red);
  const blue = summarizeTeam(world.teams.blue);
  const perAgent = world.agents.map((a) => ({
    name: a.name,
    team: a.team,
    kills: a.stats.kills,
    deaths: a.stats.deaths,
    shots: a.stats.shots,
    hits: a.stats.hits,
    acc: a.stats.shots ? a.stats.hits / a.stats.shots : 0,
    dmg: Math.round(a.stats.dmg),
    reloads: a.stats.reloads,
    coverFrac: a.rw.totalTicks ? a.rw.coverTicks / a.rw.totalTicks : 0,
    idleFrac: a.rw.totalTicks ? a.rw.idleTicks / a.rw.totalTicks : 0,
  }));
  return {
    winner: world.matchWinner,
    roundWins: { ...world.roundWins },
    history: world.history,
    red,
    blue,
    perAgent,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv);
  const t0 = Date.now();
  const spec = { red: loadEngine(args.red), blue: loadEngine(args.blue) };
  const { world, ticks, summary } = runMatch(spec, {
    seed: args.seed,
    maxTime: args.maxTime,
    trackReward: true,
    onEvent: args.verbose
      ? (ev, w) => {
          if (ev.type === 'roundEnd') console.log(`  [第${ev.round}局结束] 红 ${ev.red} : ${ev.blue} 蓝  胜者=${ev.winner ?? '平'} (${ev.reason})`);
          if (ev.type === 'matchEnd') console.log(`  [比赛结束] 胜者=${ev.winner} 局分 ${ev.redWins}:${ev.blueWins}`);
        }
      : null,
  });
  console.log(`模拟 ${ticks} tick，用时 ${Date.now() - t0} ms`);
  console.log('每局：', summary.history.map((h) => `R${h.round} ${h.red}:${h.blue} → ${h.winner ?? 'draw'}(${h.reason}, 余 ${h.timeLeft.toFixed(0)}s)`).join(' | '));
  console.log(`比赛结果：胜者 ${summary.winner ?? '平局'}，局分 红 ${summary.roundWins.red} : ${summary.roundWins.blue} 蓝`);
  for (const k of ['red', 'blue']) {
    const s = summary[k];
    console.log(`  ${k}: 击杀 ${s.kills} 死亡 ${s.deaths} 命中率 ${(s.acc * 100).toFixed(1)}% 伤害 ${Math.round(s.dmg)} 换弹 ${s.reloads}`);
  }
  for (const a of summary.perAgent) {
    console.log(`   ${a.name} K/D ${a.kills}/${a.deaths} 射击 ${a.shots} 命中 ${a.hits} (${(a.acc * 100).toFixed(0)}%) 伤害 ${a.dmg} 换弹 ${a.reloads} 掩体 ${(a.coverFrac * 100).toFixed(0)}% 静止 ${(a.idleFrac * 100).toFixed(0)}%`);
  }
}
