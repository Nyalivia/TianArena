// 可复现的随机数（mulberry32）与高斯近似
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 近似标准正态（Irwin–Hall，12 个均匀数求和，足够训练/噪声用）
export function gauss(rng) {
  let s = 0;
  for (let i = 0; i < 6; i++) s += rng();
  return (s - 3) * 1.41421356;
}

export function randRange(rng, a, b) {
  return a + (b - a) * rng();
}
