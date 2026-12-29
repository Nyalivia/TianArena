// 把"引擎描述"变成 World 可用的脑子工厂，供 CLI / 评估 / 训练 / 浏览器共用
import { BotBrain } from './bot.js';
import { RnnBrain, Rnn } from './rnn.js';

// spec 形如 { red: 'bot' | {rnn: modelJson} | {rnnModel: Rnn}, blue: ... }
function makeBrain(spec, world, team, idx) {
  if (spec === 'bot' || spec == null) return new BotBrain({ team, idx });
  if (spec.rnnModel) {
    const model = spec.rnnModel;
    // 每个角色独立一份网络（独立隐状态）
    return new RnnBrain(new Rnn(model.spec, model.p), spec.head);
  }
  if (spec.rnn) return new RnnBrain(new Rnn(spec.rnn.spec, spec.rnn.weights), spec.rnn.head);
  throw new Error('未知的引擎描述: ' + JSON.stringify(spec));
}

export function brainFactories(spec) {
  return {
    red: (w, team, idx) => makeBrain(spec.red, w, team, idx),
    blue: (w, team, idx) => makeBrain(spec.blue, w, team, idx),
  };
}

export function summarizeTeam(t) {
  let shots = 0, hits = 0, dmg = 0, kills = 0, deaths = 0, reloads = 0;
  for (const a of t.agents) {
    shots += a.stats.shots; hits += a.stats.hits; dmg += a.stats.dmg; kills += a.stats.kills; deaths += a.stats.deaths; reloads += a.stats.reloads;
  }
  return { kills, deaths, shots, hits, dmg, reloads, acc: shots ? hits / shots : 0 };
}
