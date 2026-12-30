// RNN 前向内核（WASM，无 libc 依赖）：与 src/rnn.js 的 forward() 数学等价
//   一次调用 = 一个角色的一步： h <- tanh(Wx x + Wh h + bh); act <- [tanh(y0..2), sigmoid(y3..4)]
//   w 布局同 JS：Wx(H*I) | Wh(H*H) | bh(H) | Wo(O*H) | bo(O)，行主序
//   x 为 float（与 JS 的 Float32Array 特征一致），h / act 为 double，原地更新
// 编译：见 build.sh（clang --target=wasm32 -O3 -msimd128 -nostdlib）
typedef unsigned long long u64;
typedef unsigned int u32;

// 2^k，k ∈ [-1022, 1023]
static double ldexp2(int k) {
  union { u64 u; double d; } v;
  v.u = ((u64)(k + 1023)) << 52;
  return v.d;
}

// e^x（double 精度约 1e-16；不依赖 libm）
static double expd(double x) {
  if (x > 709.782712893384) return 1.7976931348623157e308;
  if (x < -745.1332191019412) return 0.0;
  const double LN2 = 0.6931471805599453094172321;
  const double INV_LN2 = 1.4426950408889634073599247;
  double t = x * INV_LN2;
  int k = (int)(t >= 0 ? t + 0.5 : t - 0.5);
  double r = x - k * LN2;
  double p = 1.0 + r * (1.0 + r * (0.5 + r * (1.6666666666666666e-1 + r * (4.1666666666666664e-2
    + r * (8.3333333333333332e-3 + r * (1.3888888888888889e-3 + r * (1.9841269841269841e-4
    + r * (2.4801587301587302e-5 + r * (2.7557319223985893e-6 + r * (2.7557319223985893e-7
    + r * (2.5052108385441720e-8 + r * 2.0876756987868100e-9)))))))))));
  return p * ldexp2(k);
}

static double tanhd(double x) {
  double a = x < 0 ? -x : x;
  if (a < 0.5) {
    double x2 = x * x;
    // |x|<0.5 用泰勒展开，避免 (e^{2x}-1) 相消
    double p = 1.0 + x2 * (-1.0 / 3.0 + x2 * (2.0 / 15.0 + x2 * (-17.0 / 315.0
      + x2 * (62.0 / 2835.0 + x2 * (-1382.0 / 155925.0 + x2 * (21844.0 / 6081075.0))))));
    return x * p;
  }
  if (a > 20.0) return x < 0 ? -1.0 : 1.0;
  double e = expd(2.0 * a);
  double t = (e - 1.0) / (e + 1.0);
  return x < 0 ? -t : t;
}


// 编译器可能生成对 memcpy/memset 的调用（-nostdlib 下自己提供，避免 env 导入）
void *memcpy(void *dst, const void *src, unsigned long n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s2 = (const unsigned char *)src;
  for (unsigned long i = 0; i < n; i++) d[i] = s2[i];
  return dst;
}
void *memset(void *dst, int c, unsigned long n) {
  unsigned char *d = (unsigned char *)dst;
  for (unsigned long i = 0; i < n; i++) d[i] = (unsigned char)c;
  return dst;
}

extern unsigned char __heap_base;
static unsigned char *heap_ptr;

__attribute__((export_name("alloc")))
int wasm_alloc(int bytes) {
  if (!heap_ptr) heap_ptr = &__heap_base;
  unsigned char *p = heap_ptr;
  heap_ptr += (bytes + 15) & ~15;
  unsigned need = (unsigned)(heap_ptr - (unsigned char *)0);
  unsigned have = __builtin_wasm_memory_size(0) * 65536u;
  if (need > have) {
    unsigned pages = (need - have + 65535u) / 65536u;
    __builtin_wasm_memory_grow(0, pages);
  }
  return (int)(p - (unsigned char *)0);
}

__attribute__((export_name("reset")))
void wasm_reset(void) { heap_ptr = &__heap_base; }

__attribute__((export_name("forward")))
void rnn_forward(const double *w, double *h, const float *x, double *act, int I, int H, int O) {
  const double *Wx = w;
  const double *Wh = w + (long)I * H;
  const double *bh = Wh + (long)H * H;
  const double *Wo = bh + H;
  const double *bo = Wo + (long)O * H;
  double hn[128];
  for (int j = 0; j < H; j++) {
    double s = bh[j];
    const double *r = Wx + (long)j * I;
    for (int i = 0; i < I; i++) s += r[i] * (double)x[i];
    const double *rh = Wh + (long)j * H;
    for (int k = 0; k < H; k++) s += rh[k] * h[k];
    hn[j] = tanhd(s);
  }
  for (int j = 0; j < H; j++) h[j] = hn[j];
  for (int o = 0; o < O; o++) {
    double z = bo[o];
    const double *ro = Wo + (long)o * H;
    for (int k = 0; k < H; k++) z += ro[k] * h[k];
    act[o] = o < 3 ? tanhd(z) : 1.0 / (1.0 + expd(-z));
  }
}
