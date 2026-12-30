// Canvas 2D 上帝视角渲染
import { CFG, TEAMS, LETTERS } from './config.js';
import { MAP, SOLID } from './map.js';
import { raycast } from './geom.js';

const RECT_STYLE = {
  wall: { fill: '#b7c2d0', stroke: '#98a7b9' },
  container: { fill: '#ccd6e2', stroke: '#9fb0c5' },
  crate: { fill: '#dbe3ec', stroke: '#aebccd' },
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.shots = [];
    this.sparks = [];
    this.muzzles = [];
    this.rings = [];
    this.flash = new Map(); // agentId -> t
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cssW = 0;
    this.cssH = 0;
    this.scale = 1;
    this.ox = 0;
    this.oy = 0;
    this.resize();
  }

  resize() {
    const parent = this.canvas.parentElement;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w === 0 || h === 0) return;
    this.cssW = w;
    this.cssH = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.scale = Math.min(w / MAP.width, h / MAP.height);
    this.ox = (w - MAP.width * this.scale) / 2;
    this.oy = (h - MAP.height * this.scale) / 2;
  }

  sx(x) { return this.ox + x * this.scale; }
  sy(y) { return this.oy + y * this.scale; }

  push(events) {
    for (const ev of events) {
      if (ev.type === 'shot') {
        this.shots.push({ x0: ev.x0, y0: ev.y0, x1: ev.x1, y1: ev.y1, team: ev.team, hit: ev.hit >= 0, life: 0.12 });
        this.sparks.push({ x: ev.x1, y: ev.y1, life: 0.16, color: ev.hit ? '#ffd27a' : '#9fb3cc', r: ev.hit ? 0.55 : 0.3 });
      } else if (ev.type === 'muzzle') {
        this.muzzles.push({ x: ev.x, y: ev.y, ang: ev.ang, life: 0.05 });
      } else if (ev.type === 'hit') {
        const a = ev.victim;
        this.flash.set(a, 0.18);
      } else if (ev.type === 'sound') {
        this.rings.push({ x: ev.x, y: ev.y, r: ev.radius, kind: ev.kind, team: ev.team, life: ev.kind === 'fire' ? 0.5 : 0.28, max: ev.kind === 'fire' ? 0.5 : 0.28 });
      } else if (ev.type === 'reloadStart' || ev.type === 'reloadEnd') {
        this.rings.push({ x: ev.x, y: ev.y, r: 2.2, kind: 'reload', team: ev.agent < 5 ? 'red' : 'blue', life: 0.35, max: 0.35 });
      }
    }
    if (this.shots.length > 400) this.shots.splice(0, this.shots.length - 400);
    if (this.rings.length > 200) this.rings.splice(0, this.rings.length - 200);
  }

  update(dt) {
    const dec = (arr, k = 'life') => {
      for (let i = arr.length - 1; i >= 0; i--) {
        arr[i][k] -= dt;
        if (arr[i][k] <= 0) arr.splice(i, 1);
      }
    };
    dec(this.shots);
    dec(this.sparks);
    dec(this.muzzles);
    dec(this.rings);
    for (const [k, v] of this.flash) {
      const n = v - dt;
      if (n <= 0) this.flash.delete(k);
      else this.flash.set(k, n);
    }
  }

  draw(world, opts = {}) {
    const ctx = this.ctx;
    const s = this.scale;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // 背景
    ctx.fillStyle = '#f3f6fa';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    ctx.save();
    ctx.translate(this.ox, this.oy);
    ctx.scale(s, s);

    // 码头地面
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, MAP.width, MAP.height);
    // 地面网格
    ctx.strokeStyle = 'rgba(60, 90, 130, 0.09)';
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    for (let x = 0; x <= MAP.width; x += 4) { ctx.moveTo(x, 0); ctx.lineTo(x, MAP.height); }
    for (let y = 0; y <= MAP.height; y += 4) { ctx.moveTo(0, y); ctx.lineTo(MAP.width, y); }
    ctx.stroke();

    // 出生区
    for (const teamKey of ['red', 'blue']) {
      const side = world.teams[teamKey].side;
      const col = TEAMS[teamKey].color;
      const x0 = side === 'left' ? 2 : MAP.width - 14;
      ctx.fillStyle = hexA(col, 0.07);
      ctx.fillRect(x0, 2, 12, MAP.height - 4);
      ctx.strokeStyle = hexA(col, 0.25);
      ctx.setLineDash([1.2, 1.0]);
      ctx.lineWidth = 0.15;
      ctx.strokeRect(x0, 2, 12, MAP.height - 4);
      ctx.setLineDash([]);
    }

    // 墙体/集装箱/掩体
    for (const r of SOLID) {
      const st = RECT_STYLE[r.kind] || RECT_STYLE.wall;
      ctx.fillStyle = st.fill;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 0.18;
      ctx.strokeRect(r.x + 0.09, r.y + 0.09, r.w - 0.18, r.h - 0.18);
      if (r.kind === 'container') {
        // 集装箱纹理
        ctx.strokeStyle = 'rgba(40,60,90,0.16)';
        ctx.lineWidth = 0.12;
        ctx.beginPath();
        for (let x = r.x + 2; x < r.x + r.w - 1; x += 2) { ctx.moveTo(x, r.y + 0.5); ctx.lineTo(x, r.y + r.h - 0.5); }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.strokeRect(r.x + 0.8, r.y + 0.8, r.w - 1.6, r.h - 1.6);
      }
    }

    // 视野扇形（按射线裁剪：被墙挡住，画出来的扇形与 AI 实际能看到的一致）
    if (opts.cones) {
      const half = CFG.agent.visionHalfAngle * Math.PI / 180;
      const R = CFG.agent.visionRange;
      const NRAY = 28;
      for (const a of world.agents) {
        const col = TEAMS[a.team].color;
        ctx.fillStyle = hexA(col, 0.09);
        ctx.strokeStyle = hexA(col, 0.22);
        ctx.lineWidth = 0.07;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        for (let k = 0; k <= NRAY; k++) {
          const ang = a.angle - half + (2 * half * k) / NRAY;
          const dx = Math.cos(ang);
          const dy = Math.sin(ang);
          const d = raycast(world.solid, a.x, a.y, dx, dy, R);
          ctx.lineTo(a.x + dx * d, a.y + dy * d);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    // 声波
    if (opts.sound) {
      for (const rg of this.rings) {
        const t = 1 - rg.life / rg.max;
        const rad = rg.kind === 'reload' ? rg.r : rg.r * (0.25 + 0.75 * t);
        const col = rgbaOf(rg.team);
        ctx.strokeStyle = rgbaOf(rg.team, (1 - t) * (rg.kind === 'fire' ? 0.5 : 0.25));
        ctx.lineWidth = rg.kind === 'fire' ? 0.25 : 0.12;
        ctx.beginPath();
        ctx.arc(rg.x, rg.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // AI 情报标记（共享的敌人最后已知位置）
    if (opts.intel) {
      for (const teamKey of ['red', 'blue']) {
        const t = world.teams[teamKey];
        const col = TEAMS[teamKey].color;
        for (const [, rec] of t.intel) {
          const ageK = Math.min(1, rec.age / CFG.rules.intelMemory);
          const alpha = (1 - ageK) * 0.8;
          if (alpha <= 0.03) continue;
          const sz = 1.1;
          ctx.strokeStyle = hexA(col, alpha);
          ctx.lineWidth = 0.22;
          ctx.beginPath();
          ctx.moveTo(rec.x, rec.y - sz);
          ctx.lineTo(rec.x + sz, rec.y);
          ctx.lineTo(rec.x, rec.y + sz);
          ctx.lineTo(rec.x - sz, rec.y);
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle = hexA(col, alpha);
          ctx.font = `${sz * 1.2}px system-ui`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('?', rec.x, rec.y + 0.1);
        }
      }
    }

    // 曳光
    ctx.lineCap = 'round';
    for (const sh of this.shots) {
      const k = sh.life / 0.12;
      ctx.strokeStyle = hexA(sh.team === 'red' ? '#ffb04d' : '#8fd8ff', 0.85 * k);
      ctx.lineWidth = 0.14;
      ctx.beginPath();
      ctx.moveTo(sh.x0, sh.y0);
      ctx.lineTo(sh.x1, sh.y1);
      ctx.stroke();
    }
    // 枪口火光
    for (const m of this.muzzles) {
      const k = m.life / 0.05;
      ctx.fillStyle = `rgba(255, 220, 140, ${0.8 * k})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, 0.5 + 0.3 * k, 0, Math.PI * 2);
      ctx.fill();
    }
    // 命中火花
    for (const sp of this.sparks) {
      const k = sp.life / 0.16;
      ctx.fillStyle = hexA(sp.color, 0.9 * k);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.r * k, 0, Math.PI * 2);
      ctx.fill();
    }

    // 角色三角
    const bw = CFG.agent.bodyHalfWidth * 2; // 底
    const bh = bw * 2; // 高 = 2 × 底
    for (const a of world.agents) {
      const def = TEAMS[a.team];
      const col = def.color;
      const flash = this.flash.get(a.id) || 0;
      // 无敌环
      if (a.invuln > 0) {
        const pulse = 0.55 + 0.45 * Math.sin(world.time * 10 + a.id);
        ctx.strokeStyle = `rgba(255,255,255,${0.35 + 0.35 * pulse})`;
        ctx.lineWidth = 0.16;
        ctx.beginPath();
        ctx.arc(a.x, a.y, CFG.agent.radius + 0.55, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.angle);
      // 以重心为原点：顶点在 2/3 高，底在 -1/3 高
      ctx.beginPath();
      ctx.moveTo((bh * 2) / 3, 0);
      ctx.lineTo(-bh / 3, -bw / 2);
      ctx.lineTo(-bh / 3, bw / 2);
      ctx.closePath();
      ctx.fillStyle = flash > 0 ? '#ffffff' : col;
      ctx.fill();
      ctx.lineWidth = 0.16;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.stroke();
      ctx.restore();

      // 换弹进度弧
      if (a.gun.reloading) {
        const p = 1 - a.gun.reloadT / a.gun.reloadTotal;
        ctx.strokeStyle = '#ffd166';
        ctx.lineWidth = 0.28;
        ctx.beginPath();
        ctx.arc(a.x, a.y, CFG.agent.radius + 1.0, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
        ctx.stroke();
      }

      // 血条
      const hpK = a.hp / a.maxHp;
      if (hpK < 1) {
        const w = 3.2;
        const x = a.x - w / 2;
        const y = a.y - 2.4;
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillRect(x - 0.15, y - 0.15, w + 0.3, 0.82);
        ctx.fillStyle = a.regenning ? '#4fe58a' : hpK > 0.5 ? '#5ddc7a' : hpK > 0.25 ? '#ffc94a' : '#ff5757';
        ctx.fillRect(x, y, w * hpK, 0.52);
        if (a.regenning) {
          // 脱战回血中：血条冒绿光（脉动）
          const pulse = 0.55 + 0.45 * Math.sin(world.time * 14 + a.id);
          ctx.strokeStyle = `rgba(80, 235, 140, ${(0.45 + 0.45 * pulse).toFixed(3)})`;
          ctx.lineWidth = 0.22;
          ctx.strokeRect(x - 0.26, y - 0.26, w + 0.52, 1.04);
        }
      }
    }
    ctx.restore();

    // 屏幕空间文字
    if (opts.labels !== false) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const a of world.agents) {
        const x = this.sx(a.x);
        const y = this.sy(a.y);
        const fs = Math.max(10, Math.min(16, 1.9 * s));
        ctx.font = `700 ${fs}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(a.letter, x, y + 1);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(a.letter, x, y + 1);
      }
    }

    // 出生区文字
    ctx.font = `600 ${Math.max(10, 0.95 * s * 2)}px system-ui`;
    ctx.textAlign = 'center';
    for (const teamKey of ['red', 'blue']) {
      const side = world.teams[teamKey].side;
      const x = side === 'left' ? 8 : MAP.width - 8;
      ctx.save();
      ctx.translate(this.sx(x), this.oy + MAP.height * s - 6);
      ctx.fillStyle = hexA(TEAMS[teamKey].color, 0.55);
      ctx.fillText(`${TEAMS[teamKey].short}方出生区`, 0, 0);
      ctx.restore();
    }
  }
}

function hexA(hex, a) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}
function rgbaOf(team, a = 1) {
  const c = TEAMS[team] ? TEAMS[team].color : '#ffffff';
  const r = parseInt(c.slice(1, 3), 16);
  const g = parseInt(c.slice(3, 5), 16);
  const b = parseInt(c.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${a})`;
}
