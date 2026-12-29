// 地图：田字格码头（100 × 60）
// 外墙（4 条）+ 四大块集装箱墙 + 5 个掩体箱，左右/上下镜像对称（换边后完全公平）
// kind: 'wall' 外墙 | 'container' 大块墙 | 'crate' 掩体箱

function buildRects() {
  const W = 100;
  const H = 60;
  const T = 2; // 外墙厚
  const rects = [];
  rects.push({ x: 0, y: 0, w: W, h: T, kind: 'wall' });
  rects.push({ x: 0, y: H - T, w: W, h: T, kind: 'wall' });
  rects.push({ x: 0, y: 0, w: T, h: H, kind: 'wall' });
  rects.push({ x: W - T, y: 0, w: T, h: H, kind: 'wall' });

  // 四大块墙（集装箱块）——构成"田字格"的四个格子
  const blocks = [
    { x: 14, y: 7, w: 29, h: 18 }, // 左上
    { x: 57, y: 7, w: 29, h: 18 }, // 右上
    { x: 14, y: 35, w: 29, h: 18 }, // 左下
    { x: 57, y: 35, w: 29, h: 18 }, // 右下
  ];
  for (const b of blocks) rects.push({ ...b, kind: 'container' });

  // 掩体箱：中心 1 个（十字路口），竖走廊两侧对称 4 个
  const crates = [
    { x: 47, y: 27.5, w: 6, h: 5 },
    { x: 43.5, y: 12, w: 3, h: 3 },
    { x: 53.5, y: 12, w: 3, h: 3 },
    { x: 43.5, y: 44.5, w: 3, h: 3 },
    { x: 53.5, y: 44.5, w: 3, h: 3 },
  ];
  for (const c of crates) rects.push({ ...c, kind: 'crate' });
  return rects;
}

export const MAP = {
  id: 'tictac-dock',
  name: '田字格码头',
  width: 100,
  height: 60,
  // 固定出生点：左路 / 右路，各 5 个（每人专属）
  spawns: {
    left: [
      { x: 7, y: 8 },
      { x: 7, y: 19 },
      { x: 7, y: 30 },
      { x: 7, y: 41 },
      { x: 7, y: 52 },
    ],
    right: [
      { x: 93, y: 8 },
      { x: 93, y: 19 },
      { x: 93, y: 30 },
      { x: 93, y: 41 },
      { x: 93, y: 52 },
    ],
  },
  // 分路推进目标点（按字母 A~E 分配）——左路出发点，右路镜像
  objectives: {
    left: [
      { x: 26, y: 4.5 }, // A: 上路
      { x: 30, y: 30 }, // B: 横走廊
      { x: 26, y: 55.5 }, // C: 下路
      { x: 48, y: 12 }, // D: 竖走廊上段
      { x: 48, y: 48 }, // E: 竖走廊下段
    ],
    right: [
      { x: 74, y: 4.5 },
      { x: 70, y: 30 },
      { x: 74, y: 55.5 },
      { x: 52, y: 12 },
      { x: 52, y: 48 },
    ],
  },
  rects: buildRects(),
};

// 实体（参与碰撞/挡弹/挡视野）矩形
export const SOLID = MAP.rects;
