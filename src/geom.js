// 基础几何工具：角度、圆-矩形推出、线段-矩形(slab)、raycast、线段-圆
export const DEG = Math.PI / 180;

export function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

export function wrapAngle(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

export function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

// 若圆与矩形相交，返回把圆推出矩形后的圆心；否则返回 null
export function resolveCircleRect(cx, cy, r, rect) {
  const nx = clamp(cx, rect.x, rect.x + rect.w);
  const ny = clamp(cy, rect.y, rect.y + rect.h);
  let dx = cx - nx;
  let dy = cy - ny;
  const d2 = dx * dx + dy * dy;
  if (d2 > r * r) return null;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    return { x: nx + (dx / d) * r, y: ny + (dy / d) * r };
  }
  // 圆心在矩形内部：沿最近的边推出
  const left = cx - rect.x;
  const right = rect.x + rect.w - cx;
  const top = cy - rect.y;
  const bottom = rect.y + rect.h - cy;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return { x: rect.x - r, y: cy };
  if (m === right) return { x: rect.x + rect.w + r, y: cy };
  if (m === top) return { x: cx, y: rect.y - r };
  return { x: cx, y: rect.y + rect.h + r };
}

// 线段 (x0,y0)->(x1,y1) 与矩形首次相交的参数 t∈[0,1]；不相交返回 Infinity
export function segmentRectT(x0, y0, x1, y1, rect) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tmin = 0;
  let tmax = 1;
  // X 轴
  if (Math.abs(dx) < 1e-12) {
    if (x0 < rect.x || x0 > rect.x + rect.w) return Infinity;
  } else {
    let t1 = (rect.x - x0) / dx;
    let t2 = (rect.x + rect.w - x0) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  // Y 轴
  if (Math.abs(dy) < 1e-12) {
    if (y0 < rect.y || y0 > rect.y + rect.h) return Infinity;
  } else {
    let t1 = (rect.y - y0) / dy;
    let t2 = (rect.y + rect.h - y0) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return Infinity;
  }
  return tmin;
}

// 射线 (ox,oy)+t*(dx,dy)（dx,dy 为单位向量）与所有实体矩形最近交点距离，超过 maxDist 返回 maxDist
// 热路径：内联 slab 测试 + 每射线只做一次除法（预计算 1/dx、1/dy）
export function raycast(rects, ox, oy, dx, dy, maxDist) {
  let best = maxDist;
  const ddx = dx * maxDist;
  const ddy = dy * maxDist;
  const invx = Math.abs(ddx) < 1e-12 ? Infinity : 1 / ddx;
  const invy = Math.abs(ddy) < 1e-12 ? Infinity : 1 / ddy;
  for (let i = 0; i < rects.length; i++) {
    const q = rects[i];
    let tmin = 0;
    let tmax = 1;
    if (invx === Infinity) {
      if (ox < q.x || ox > q.x + q.w) continue;
    } else {
      let t1 = (q.x - ox) * invx;
      let t2 = (q.x + q.w - ox) * invx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    if (invy === Infinity) {
      if (oy < q.y || oy > q.y + q.h) continue;
    } else {
      let t1 = (q.y - oy) * invy;
      let t2 = (q.y + q.h - oy) * invy;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    if (tmin < 1) {
      const d = tmin * maxDist;
      if (d < best) best = d;
    }
  }
  return best;
}

// 两点之间是否无墙遮挡
export function segmentClear(rects, x0, y0, x1, y1) {
  const ddx = x1 - x0;
  const ddy = y1 - y0;
  const invx = Math.abs(ddx) < 1e-12 ? Infinity : 1 / ddx;
  const invy = Math.abs(ddy) < 1e-12 ? Infinity : 1 / ddy;
  for (let i = 0; i < rects.length; i++) {
    const q = rects[i];
    let tmin = 0;
    let tmax = 1;
    if (invx === Infinity) {
      if (x0 < q.x || x0 > q.x + q.w) continue;
    } else {
      let t1 = (q.x - x0) * invx;
      let t2 = (q.x + q.w - x0) * invx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    if (invy === Infinity) {
      if (y0 < q.y || y0 > q.y + q.h) continue;
    } else {
      let t1 = (q.y - y0) * invy;
      let t2 = (q.y + q.h - y0) * invy;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    if (tmin <= 1) return false;
  }
  return true;
}

// 射线与圆首次相交的距离（限制在 maxDist 内），不相交返回 Infinity
export function segmentCircleDist(ox, oy, dx, dy, cx, cy, r, maxDist) {
  const fx = ox - cx;
  const fy = oy - cy;
  const b = fx * dx + fy * dy;
  const c = fx * fx + fy * fy - r * r;
  if (c > 0 && b > 0) return Infinity; // 起点在圆外且朝远离方向
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  let t = -b - Math.sqrt(disc);
  if (t < 0) t = 0;
  if (t > maxDist) return Infinity;
  return t;
}

// 点到线段的距离（教师避免穿过队友开枪用）
export function pointSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function pointInRect(px, py, rect) {
  return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}
