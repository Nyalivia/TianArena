// 入口：菜单 / 设置 / 观战循环 / 状态面板
import { CFG, TEAMS, LETTERS } from './config.js';
import { MAP } from './map.js';
import { World } from './world.js';
import { Rnn, RnnBrain } from './rnn.js';
import { BotBrain } from './bot.js';
import { Renderer } from './render.js';
import { WEAPONS } from './weapons.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_SETTINGS = { ai: 'rnn', speed: 1, cones: false, sound: false, intel: true, labels: true, mode: '5v5-bor3', map: 'tictac-dock' };
const SETTINGS_KEY = 'arena-rnn-settings';

const settings = loadSettings();
const app = {
  screen: 'menu',
  world: null,
  renderer: null,
  paused: false,
  speed: settings.speed,
  lastTs: 0,
  acc: 0,
  cards: { red: [], blue: [] },
  heads: {},
  bannerTimer: 0,
  lastPanelTs: 0,
  useRnn: false,
};
let models = null;

function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* 忽略 */ }
}

// ---------------- 屏幕切换 ----------------
function showScreen(name) {
  app.screen = name;
  for (const s of document.querySelectorAll('.screen')) s.classList.remove('active');
  const el = $('screen-' + name);
  if (el) el.classList.add('active');
  if (name === 'game') requestAnimationFrame(() => app.renderer && app.renderer.resize());
}

// ---------------- 模型信息 ----------------
function renderModelInfo() {
  const menuInfo = $('menu-model-info');
  const setInfo = $('model-info');
  if (!models) {
    menuInfo.textContent = '未找到 models/red.json · blue.json（请用 npm start 启动本地服务器）';
    setInfo.textContent = '模型未加载：将通过 node server.js 启动后重试。当前可用引擎：脚本 AI。';
    return;
  }
  const r = models.red, b = models.blue;
  const m = r.meta || {};
  const shape = `${r.spec.inputDim}→${r.spec.hiddenDim}→${r.spec.outputDim}`;
  const params = (m.params || r.weights.length);
  const parts = [`Elman-RNN ${shape}（${params} 参数）`];
  if (m.iters) parts.push(`BC ${m.iters} 迭代`);
  if (m.esGens) parts.push(`ES ${m.esGens} 代`);
  if (m.versus) parts.push(`阶段式对抗 ${m.versus} 轮`);
  menuInfo.textContent = `模型：${parts.join(' · ')}`;
  const bm = (b.meta || {});
  const bparts = [`Elman-RNN ${shape}（${bm.params || b.weights.length} 参数）`];
  if (bm.iters) bparts.push(`BC ${bm.iters} 迭代`);
  if (bm.versus) bparts.push(`阶段式对抗 ${bm.versus} 轮`);
  setInfo.textContent = `红方模型：${parts.join(' · ')}\n蓝方模型：${bparts.join(' · ')}\n观测 108 维（视野/情报/声音/受击方位/墙体测距远+近/队友/比分时间/瞄准误差/分路目标/被挡/导航路点/到点/摆头时钟/peek 辅助）→ 动作 5 维（转向、前后、侧移、开火、换弹）`;
}

// ---------------- 设置页 ----------------
function syncSettingsUI() {
  $('set-mode').value = settings.mode;
  $('set-map').value = settings.map;
  $('set-ai').value = settings.ai;
  $('set-speed').value = String(settings.speed);
  $('set-cones').checked = !!settings.cones;
  $('set-sound').checked = !!settings.sound;
  $('set-intel').checked = !!settings.intel;
  $('set-labels').checked = settings.labels !== false;
}
function bindSettings() {
  $('set-mode').onchange = (e) => { settings.mode = e.target.value; saveSettings(); };
  $('set-map').onchange = (e) => { settings.map = e.target.value; saveSettings(); };
  $('set-ai').onchange = (e) => { settings.ai = e.target.value; saveSettings(); };
  $('set-speed').onchange = (e) => { settings.speed = parseInt(e.target.value, 10); app.speed = settings.speed; saveSettings(); syncSpeedButtons(); };
  $('set-cones').onchange = (e) => { settings.cones = e.target.checked; saveSettings(); };
  $('set-sound').onchange = (e) => { settings.sound = e.target.checked; saveSettings(); };
  $('set-intel').onchange = (e) => { settings.intel = e.target.checked; saveSettings(); };
  $('set-labels').onchange = (e) => { settings.labels = e.target.checked; saveSettings(); };
}

// ---------------- 顶栏 ----------------
function fmtTime(t) {
  const s = Math.max(0, Math.ceil(t));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function syncSpeedButtons() {
  for (const b of document.querySelectorAll('.spd')) b.classList.toggle('active', parseInt(b.dataset.speed, 10) === app.speed);
}
function setSpeed(v) {
  app.speed = v;
  settings.speed = v;
  saveSettings();
  syncSpeedButtons();
}
function setPaused(p) {
  app.paused = p;
  $('btn-pause').textContent = p ? '继续' : '暂停';
}
function updateHud(w) {
  $('tb-round').textContent = `第 ${w.roundIndex + 1} / ${CFG.rules.maxRounds} 局`;
  $('tb-red-score').textContent = w.teams.red.roundScore;
  $('tb-blue-score').textContent = w.teams.blue.roundScore;
  const pips = (n) => '●'.repeat(n) + '○'.repeat(Math.max(0, CFG.rules.roundsToWin - n));
  $('tb-red-wins').textContent = pips(w.roundWins.red);
  $('tb-blue-wins').textContent = pips(w.roundWins.blue);
  const clock = $('tb-time');
  clock.textContent = fmtTime(w.timeLeft);
  clock.classList.toggle('low', w.timeLeft <= 30);
}

// ---------------- 右侧状态面板 ----------------
function buildPanels() {
  app.cards = { red: [], blue: [] };
  app.heads = {};
  for (const key of ['red', 'blue']) {
    const def = TEAMS[key];
    const el = $('panel-' + key);
    el.className = 'team-panel ' + key;
    el.innerHTML =
      `<div class="panel-head" style="--tc:${def.color}">
         <span class="dot"></span><span class="pname">${def.name}</span><span class="pweapon">${(WEAPONS[def.weapon] || {}).name || def.weapon} · ${def.hp}HP</span>
         <span class="pks"></span><span class="pside"></span>
       </div>` +
      LETTERS.map((L, i) => `
        <div class="card" data-idx="${i}" style="--tc:${def.color}">
          <div class="c-row1">
            <span class="badge">${L}</span><span class="cname">${def.short}${L}</span>
            <span class="cstatus">待命</span>
            <span class="mag">30+1</span><span class="ckd">K 0 · D 0</span>
          </div>
          <div class="hp"><i></i><b></b></div>
          <div class="c-row2"><span class="rl"><i></i></span><span class="acc">命中 —</span></div>
        </div>`).join('');
    app.heads[key] = { ks: el.querySelector('.pks'), side: el.querySelector('.pside') };
    el.querySelectorAll('.card').forEach((c) => {
      app.cards[key].push({
        el: c,
        status: c.querySelector('.cstatus'),
        kd: c.querySelector('.ckd'),
        hp: c.querySelector('.hp'),
        hpFill: c.querySelector('.hp i'),
        hpText: c.querySelector('.hp b'),
        mag: c.querySelector('.mag'),
        rl: c.querySelector('.rl i'),
        acc: c.querySelector('.acc'),
      });
    });
  }
}

function updatePanels(w) {
  for (const key of ['red', 'blue']) {
    const team = w.teams[key];
    const head = app.heads[key];
    head.ks.textContent = '●'.repeat(team.roundWins) + '○'.repeat(Math.max(0, CFG.rules.roundsToWin - team.roundWins));
    head.side.textContent = team.side === 'left' ? '左路' : '右路';
    for (let i = 0; i < team.agents.length; i++) {
      const a = team.agents[i];
      const c = app.cards[key][i];
      const hpK = a.hp / a.maxHp;
      c.hpFill.style.width = (hpK * 100).toFixed(0) + '%';
      c.hp.classList.toggle('mid', hpK <= 0.55 && hpK > 0.25);
      c.hp.classList.toggle('low', hpK <= 0.25);
      c.hp.classList.toggle('healing', !!a.regenning); // 脱战回血中：血条冒绿光（CSS 动画）
      c.hpText.textContent = `${Math.max(0, Math.round(a.hp))} / ${a.maxHp}`;
      const g = a.gun;
      c.mag.textContent = g.reloading ? `${g.mag}+${g.chamber} ↻` : `${g.mag}+${g.chamber}`;
      c.mag.classList.toggle('low', g.mag + g.chamber <= 6);
      c.rl.style.width = g.reloading ? ((1 - g.reloadT / g.reloadTotal) * 100).toFixed(0) + '%' : '0%';
      c.kd.textContent = `K ${a.stats.kills} · D ${a.stats.deaths}`;
      c.acc.textContent = a.stats.shots ? `命中 ${Math.round((a.stats.hits / a.stats.shots) * 100)}%` : '命中 —';
      let st = '待命';
      const firing = w.time - a.lastFiredAt < 0.25;
      if (a.invuln > 0) st = `无敌 ${a.invuln.toFixed(1)}s`;
      else if (g.reloading) st = g.reloadType === 'empty' ? '空仓换弹中' : '战术换弹中';
      else if (firing) st = '开火';
      c.status.textContent = st;
      c.el.classList.toggle('invuln', a.invuln > 0);
      c.el.classList.toggle('reloading', g.reloading);
      c.el.classList.toggle('firing', firing);
    }
  }
}

// ---------------- 横幅 / 击杀播报 / 结算 ----------------
function showBanner(title, sub, ms = 2000, color) {
  const el = $('banner');
  el.innerHTML = `<div class="b-title" style="color:${color || '#fff'}">${title}</div><div class="b-sub">${sub || ''}</div>`;
  el.classList.add('show');
  clearTimeout(app.bannerTimer);
  app.bannerTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function agentName(w, id) {
  return id >= 0 && w.agents[id] ? w.agents[id].name : '？';
}
function addKillFeed(ev, w) {
  const kf = $('killfeed');
  const div = document.createElement('div');
  div.className = 'kf';
  const kName = ev.killer >= 0 ? agentName(w, ev.killer) : '环境';
  const kTeam = w.agents[ev.killer] ? w.agents[ev.killer].team : null;
  const vTeam = ev.victimTeam;
  div.innerHTML =
    `<span class="k-${kTeam}">${kName}</span><span class="k-arrow">▸</span><span class="k-${vTeam}">${agentName(w, ev.victim)}</span>` +
    (ev.friendly ? '<span class="k-arrow">(友伤)</span>' : '');
  kf.appendChild(div);
  while (kf.children.length > 6) kf.removeChild(kf.firstChild);
  setTimeout(() => div.classList.add('fade'), 2600);
  setTimeout(() => div.remove(), 3100);
}

function hideResult() {
  $('result').classList.add('hidden');
}
function showResult(ev) {
  const el = $('result');
  const title = ev.winner ? `${TEAMS[ev.winner].name} 获胜` : '平局';
  const color = ev.winner ? TEAMS[ev.winner].color : '#ffffff';
  el.innerHTML = `<div class="result-card">
      <div class="r-title" style="color:${color}">${title}</div>
      <div class="r-sub">局分 红 ${ev.redWins} : ${ev.blueWins} 蓝 · ${app.useRnn ? 'RNN 模型' : '脚本 AI'}</div>
      <div class="r-rounds">${ev.history.map((h) => `<span>第 ${h.round} 局 · 红 ${h.red} : ${h.blue} 蓝 · ${h.winner ? TEAMS[h.winner].name + '胜' : '平局'} · ${h.reason === 'score' ? '先到 20 分' : '时间到'} · 余 ${Math.max(0, Math.round(h.timeLeft))}s</span>`).join('')}</div>
      <div class="r-actions"><button class="btn primary" id="btn-again">再来一局</button><button class="btn" id="btn-result-menu">返回菜单</button></div>
    </div>`;
  el.classList.remove('hidden');
  $('btn-again').onclick = () => startGame();
  $('btn-result-menu').onclick = () => goMenu();
}

function handleEvents(events, w) {
  for (const ev of events) {
    if (ev.type === 'roundStart') {
      showBanner(`第 ${ev.round} 局`, `红方 ${ev.redSide === 'left' ? '左路' : '右路'} · 蓝方 ${ev.blueSide === 'left' ? '左路' : '右路'} · 先取 ${CFG.rules.scoreCap} 分`, 1800, '#bfd8ff');
      $('killfeed').innerHTML = '';
    } else if (ev.type === 'roundEnd') {
      const t = ev.winner ? `${TEAMS[ev.winner].name} 拿下第 ${ev.round} 局` : `第 ${ev.round} 局 平局`;
      showBanner(t, `红 ${ev.red} : ${ev.blue} 蓝 · ${ev.reason === 'score' ? '先到 ' + CFG.rules.scoreCap + ' 分' : '时间到'}`, 2300, ev.winner ? TEAMS[ev.winner].color : '#fff');
    } else if (ev.type === 'kill') {
      addKillFeed(ev, w);
    } else if (ev.type === 'matchEnd') {
      showResult(ev);
    }
  }
}

// ---------------- 游戏流程 ----------------
function makeBrains() {
  const useRnn = settings.ai === 'rnn' && models && models.red && models.blue;
  app.useRnn = useRnn;
  if (useRnn) {
    return {
      red: () => new RnnBrain(new Rnn(models.red.spec, models.red.weights), models.red.head),
      blue: () => new RnnBrain(new Rnn(models.blue.spec, models.blue.weights), models.blue.head),
    };
  }
  return {
    red: (w, t, i) => new BotBrain({ team: t, idx: i }),
    blue: (w, t, i) => new BotBrain({ team: t, idx: i }),
  };
}

function startGame() {
  const seed = ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) || 1;
  app.world = new World({ seed, brains: makeBrains() });
  app.acc = 0;
  setPaused(false);
  hideResult();
  $('killfeed').innerHTML = '';
  $('banner').classList.remove('show');
  buildPanels();
  showScreen('game');
  syncSpeedButtons();
  updateHud(app.world);
  updatePanels(app.world);
}

function goMenu() {
  app.world = null;
  setPaused(false);
  hideResult();
  showScreen('menu');
  renderModelInfo();
}

// ---------------- 主循环 ----------------
function frame(ts) {
  requestAnimationFrame(frame);
  const now = ts || 0;
  const dtReal = Math.min(0.1, Math.max(0, (now - app.lastTs) / 1000));
  app.lastTs = now;
  const w = app.world;
  if (!w || app.screen !== 'game') return;
  if (!app.paused) {
    app.acc += dtReal * app.speed;
    const stepDt = 1 / CFG.tickRate;
    let n = 0;
    while (app.acc >= stepDt && n < 30) {
      w.step(stepDt);
      app.acc -= stepDt;
      n++;
    }
    if (app.acc > stepDt * 30) app.acc = 0;
  }
  const events = w.drainEvents();
  handleEvents(events, w);
  app.renderer.push(events);
  app.renderer.update(app.paused ? 0 : dtReal * app.speed);
  app.renderer.draw(w, { cones: settings.cones, sound: settings.sound, intel: settings.intel, labels: settings.labels !== false });
  updateHud(w);
  if (now - app.lastPanelTs > 90) {
    app.lastPanelTs = now;
    updatePanels(w);
  }
}

// ---------------- 启动 ----------------
function bindUI() {
  $('btn-start').onclick = () => startGame();
  $('btn-settings').onclick = () => { syncSettingsUI(); renderModelInfo(); showScreen('settings'); };
  $('btn-exit').onclick = () => {
    // Android WebView 套壳里由原生层关闭 Activity
    if (window.Android && typeof window.Android.exit === 'function') { window.Android.exit(); return; }
    showScreen('exit');
    try { window.close(); } catch (e) { /* 忽略 */ }
  };
  $('btn-settings-back').onclick = () => showScreen('menu');
  $('btn-exit-back').onclick = () => showScreen('menu');
  $('btn-menu').onclick = () => goMenu();
  $('btn-restart').onclick = () => startGame();
  $('btn-pause').onclick = () => setPaused(!app.paused);
  for (const b of document.querySelectorAll('.spd')) b.onclick = () => setSpeed(parseInt(b.dataset.speed, 10));
  window.addEventListener('keydown', (e) => {
    if (app.screen !== 'game') {
      if (e.key === 'Escape' && app.screen === 'settings') showScreen('menu');
      return;
    }
    if (e.key === ' ') { e.preventDefault(); setPaused(!app.paused); }
    else if (e.key === '1') setSpeed(1);
    else if (e.key === '2') setSpeed(2);
    else if (e.key === '3') setSpeed(4);
    else if (e.key === 'Escape') goMenu();
  });
}

async function init() {
  app.renderer = new Renderer($('view'));
  bindUI();
  bindSettings();
  syncSettingsUI();
  syncSpeedButtons();
  const stage = $('stage');
  if (window.ResizeObserver) new ResizeObserver(() => app.renderer.resize()).observe(stage);
  window.addEventListener('resize', () => app.renderer.resize());
  try {
    const [red, blue] = await Promise.all([
      fetch('models/red.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('red'); return r.json(); }),
      fetch('models/blue.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('blue'); return r.json(); }),
    ]);
    models = { red, blue };
  } catch (e) {
    models = null;
  }
  renderModelInfo();
  // 调试/截图用：?autostart=1&speed=2&ai=bot&ff=25&cones=1
  const q = new URLSearchParams(location.search);
  if (q.get('ai')) { settings.ai = q.get('ai'); syncSettingsUI(); }
  if (q.get('speed')) { setSpeed(parseInt(q.get('speed'), 10) || 1); }
  if (q.get('cones')) settings.cones = true;
  if (q.get('sound')) settings.sound = true;
  if (q.get('intel')) settings.intel = true;
  requestAnimationFrame(frame);
  if (q.get('screen') === 'settings') { syncSettingsUI(); showScreen('settings'); }
  if (q.get('screen') === 'exit') showScreen('exit');
  if (q.get('autostart')) {
    startGame();
    const ff = parseFloat(q.get('ff') || '0');
    if (ff > 0) {
      // 快进若干秒（截图/调试用，跳过后面的渲染帧）
      const stepDt = 1 / CFG.tickRate;
      const n = Math.round(ff * CFG.tickRate);
      let matchEnd = null;
      const tail = [];
      for (let i = 0; i < n && app.world && app.world.phase !== 'ended'; i++) {
        app.world.step(stepDt);
        for (const ev of app.world.drainEvents()) {
          if (ev.type === 'matchEnd') matchEnd = ev;
          if (ev.type === 'kill') { tail.push(ev); if (tail.length > 3) tail.shift(); }
        }
      }
      if (app.world) app.world.drainEvents();
      for (const ev of tail) addKillFeed(ev, app.world);
      if (matchEnd) showResult(matchEnd);
      app.acc = 0;
    }
  }
}

init();
