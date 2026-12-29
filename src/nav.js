// 导航网格（1 格）+ A* + 直线可达 + 掩体点/探头点/接近点搜索
// 供脚本教师（bot.js）使用；RNN 只能通过观测里的墙体测距"看到"地形。
import { segmentClear } from './geom.js';

const DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

export class Nav {
  constructor(map, rClear = 0.95) {
    this.map = map;
    this.solid = map.rects;
    this.cs = 1;
    this.cols = Math.round(map.width / this.cs);
    this.rows = Math.round(map.height / this.cs);
    const n = this.cols * this.rows;
    this.walk = new Uint8Array(n);
    for (let j = 0; j < this.rows; j++) {
      for (let i = 0; i < this.cols; i++) {
        const x = (i + 0.5) * this.cs;
        const y = (j + 0.5) * this.cs;
        this.walk[j * this.cols + i] = this._free(x, y, rClear) ? 1 : 0;
      }
    }
    // A* 复用缓冲
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.mark = new Int32Array(n); // 0 未访问 / 1 开 / 2 闭（靠 stamp 失效）
    this.stamp = 1;
    this.heapIds = new Int32Array(n * 2);
    this.heapKeys = new Float32Array(n * 2);
  }

  _free(x, y, r) {
    for (let i = 0; i < this.solid.length; i++) {
      const q = this.solid[i];
      if (x > q.x - r && x < q.x + q.w + r && y > q.y - r && y < q.y + q.h + r) return false;
    }
    return true;
  }

  walkableAt(x, y) {
    const i = Math.floor(x / this.cs);
    const j = Math.floor(y / this.cs);
    if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) return false;
    return this.walk[j * this.cols + i] === 1;
  }

  cellId(x, y) {
    const i = Math.max(0, Math.min(this.cols - 1, Math.floor(x / this.cs)));
    const j = Math.max(0, Math.min(this.rows - 1, Math.floor(y / this.cs)));
    return j * this.cols + i;
  }

  cellCenter(id) {
    const i = id % this.cols;
    const j = (id - i) / this.cols;
    return { x: (i + 0.5) * this.cs, y: (j + 0.5) * this.cs };
  }

  nearestWalkableCell(id) {
    if (this.walk[id]) return id;
    const ci = id % this.cols;
    const cj = (id - ci) / this.cols;
    for (let r = 1; r <= 20; r++) {
      for (let dj = -r; dj <= r; dj++) {
        for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) continue;
          const k = j * this.cols + i;
          if (this.walk[k]) return k;
        }
      }
    }
    return -1;
  }

  // 直线可达（在可通行网格上采样）
  gridLos(x0, y0, x1, y1) {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(d / 0.25));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (!this.walkableAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return false;
    }
    return true;
  }

  // A*：返回从起点之后开始的路点（含终点），寻路失败返回 []
  findPath(x0, y0, x1, y1) {
    const start = this.nearestWalkableCell(this.cellId(x0, y0));
    const goal = this.nearestWalkableCell(this.cellId(x1, y1));
    if (start < 0 || goal < 0) return [];
    if (start === goal) return [{ x: x1, y: y1 }];

    this.stamp++;
    const stamp = this.stamp;
    const { cols, rows, walk, g, came, mark } = this;
    let hn = 0;
    const push = (id, key) => {
      let i = hn++;
      this.heapIds[i] = id;
      this.heapKeys[i] = key;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.heapKeys[p] <= this.heapKeys[i]) break;
        const ti = this.heapIds[p]; this.heapIds[p] = this.heapIds[i]; this.heapIds[i] = ti;
        const tk = this.heapKeys[p]; this.heapKeys[p] = this.heapKeys[i]; this.heapKeys[i] = tk;
        i = p;
      }
    };
    const pop = () => {
      const top = this.heapIds[0];
      hn--;
      if (hn > 0) {
        this.heapIds[0] = this.heapIds[hn];
        this.heapKeys[0] = this.heapKeys[hn];
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < hn && this.heapKeys[l] < this.heapKeys[m]) m = l;
          if (r < hn && this.heapKeys[r] < this.heapKeys[m]) m = r;
          if (m === i) break;
          const ti = this.heapIds[m]; this.heapIds[m] = this.heapIds[i]; this.heapIds[i] = ti;
          const tk = this.heapKeys[m]; this.heapKeys[m] = this.heapKeys[i]; this.heapKeys[i] = tk;
          i = m;
        }
      }
      return top;
    };
    const gx = goal % cols;
    const gy = (goal - gx) / cols;
    const h = (id) => {
      const ix = id % cols;
      const iy = (id - ix) / cols;
      const dx = Math.abs(ix - gx);
      const dy = Math.abs(iy - gy);
      return (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy);
    };

    g[start] = 0;
    came[start] = -1;
    mark[start] = stamp * 2 + 1; // 开
    push(start, h(start));
    let found = false;
    while (hn > 0) {
      const cur = pop();
      if (mark[cur] !== stamp * 2 + 1) continue; // 过期条目
      mark[cur] = stamp * 2; // 闭
      if (cur === goal) { found = true; break; }
      const ci = cur % cols;
      const cj = (cur - ci) / cols;
      for (let k = 0; k < 8; k++) {
        const di = DIRS[k][0];
        const dj = DIRS[k][1];
        const ni = ci + di;
        const nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nid = nj * cols + ni;
        if (!walk[nid]) continue;
        if (di !== 0 && dj !== 0) {
          // 禁止斜穿墙角
          if (!walk[cj * cols + ni] || !walk[nj * cols + ci]) continue;
        }
        const m = mark[nid];
        if (m === stamp * 2) continue; // 已闭
        const ng = g[cur] + DIRS[k][2];
        if (m === stamp * 2 + 1 && ng >= g[nid]) continue;
        g[nid] = ng;
        came[nid] = cur;
        mark[nid] = stamp * 2 + 1;
        push(nid, ng + h(nid));
      }
    }
    if (!found) return [];
    const path = [];
    let cur = came[goal];
    while (cur !== -1 && cur !== start) {
      path.push(this.cellCenter(cur));
      cur = came[cur];
    }
    path.reverse();
    // 终点用真实目标点替换最后一个格子中心（若可达）
    if (path.length) path[path.length - 1] = { x: x1, y: y1 };
    else path.push({ x: x1, y: y1 });
    return path;
  }

  // 找掩体点：从 self 出发 maxR 范围内、可绕行到达、且从 threat 看不到的点
  // 评分偏向离自己近、离威胁远
  findCover(self, threat, maxR = 12, opts = {}) {
    let best = null;
    let bestScore = -Infinity;
    const step = opts.step != null ? opts.step : 1.5;
    const nAng = 16;
    const minR = opts.minR != null ? opts.minR : 1.6;
    const maxDistThreat = opts.maxDistThreat != null ? opts.maxDistThreat : Infinity;
    for (let r = minR; r <= maxR; r += step) {
      for (let k = 0; k < nAng; k++) {
        const ang = (k / nAng) * Math.PI * 2 + r * 0.7;
        const px = self.x + Math.cos(ang) * r;
        const py = self.y + Math.sin(ang) * r;
        if (!this.walkableAt(px, py)) continue;
        const dT = Math.hypot(px - threat.x, py - threat.y);
        if (dT > maxDistThreat) continue;
        if (segmentClear(this.solid, px, py, threat.x, threat.y)) continue; // 必须被墙挡住
        if (!this.gridLos(self.x, self.y, px, py)) continue;
        const score = dT * 0.45 - r * 0.8;
        if (score > bestScore) {
          bestScore = score;
          best = { x: px, y: py };
        }
      }
    }
    return best;
  }

  // 从 threat 的"我方一侧"找接近点（距 threat 一定距离、被墙遮挡、可到达），用于搜索/交战时逼近
  findApproach(self, threat, opts = {}) {
    const dMin = opts.dMin != null ? opts.dMin : 8;
    const dMax = opts.dMax != null ? opts.dMax : 16;
    const base = Math.atan2(self.y - threat.y, self.x - threat.x);
    let best = null;
    let bestScore = -Infinity;
    for (let r = dMin; r <= dMax; r += 2) {
      for (let k = -6; k <= 6; k++) {
        const ang = base + k * (Math.PI / 12);
        const px = threat.x + Math.cos(ang) * r;
        const py = threat.y + Math.sin(ang) * r;
        if (!this.walkableAt(px, py)) continue;
        if (segmentClear(this.solid, px, py, threat.x, threat.y)) continue;
        const dSelf = Math.hypot(px - self.x, py - self.y);
        const score = -dSelf * 0.6 + (opts.preferDist ? -Math.abs(r - opts.preferDist) : 0);
        if (score > bestScore) {
          bestScore = score;
          best = { x: px, y: py };
        }
      }
    }
    return best;
  }

  // 从掩体点找探头点：离掩体近、可走到、且能看到 threat
  findPeek(cover, threat) {
    let best = null;
    let bestD = Infinity;
    for (let r = 1.2; r <= 5; r += 0.8) {
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const px = cover.x + Math.cos(ang) * r;
        const py = cover.y + Math.sin(ang) * r;
        if (!this.walkableAt(px, py)) continue;
        if (!segmentClear(this.solid, px, py, threat.x, threat.y)) continue;
        if (!this.gridLos(cover.x, cover.y, px, py)) continue;
        const d = Math.hypot(px - cover.x, py - cover.y);
        if (d < bestD) {
          bestD = d;
          best = { x: px, y: py };
        }
      }
    }
    return best;
  }

  // 在 (x,y) 附近找一个可通行点（巡逻/散开用）
  randomWalkableNear(x, y, radius, rng) {
    for (let tries = 0; tries < 12; tries++) {
      const ang = rng() * Math.PI * 2;
      const r = 2 + rng() * (radius - 2);
      const px = x + Math.cos(ang) * r;
      const py = y + Math.sin(ang) * r;
      if (this.walkableAt(px, py) && this.gridLos(x, y, px, py)) return { x: px, y: py };
    }
    return { x, y };
  }
}
