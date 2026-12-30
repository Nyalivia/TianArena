// 所有可调参数集中在此。数值依据见 docs/PLAN.md 与 README。
export const CFG = {
  tickRate: 60, // 仿真 tick 频率
  agent: {
    radius: 0.9, // 碰撞半径
    speed: 6.8, // 移动速度（单位/秒），无惯性
    maxTurnRate: 900, // 转向速度（度/秒），"转向不受限制" 的工程实现（可调）
    visionRange: 28, // 视野距离
    visionHalfAngle: 60, // 视野半角（度）→ 前方 120°
    // 头部摆动（没有可见敌人时左右扫视来扩大搜索范围）：教师执行，RNN 通过观测里的摆动时钟特征学
    sway: { freq: 0.4, ampMoveDeg: 40, ampScanDeg: 65, phasePerIdx: 0.7 },
    bodyHalfWidth: 1.0, // 三角形底宽的一半
    bodyLength: 4.0, // 三角形高（= 2 × 底）
    muzzleOffset: 1.5, // 枪口相对角色中心的前向距离
  },
  rules: {
    teamSize: 5,
    killScore: 1, // 每次击杀 1 分
    scoreCap: 20, // 一局 20 分
    roundTime: 180, // 一局 3 分钟
    roundsToWin: 2, // 三局两胜
    maxRounds: 3,
    roundBreak: 3.0, // 局间换边提示时长（秒）
    invulnTime: 3.0, // 复活无敌时间
    respawnDelay: 0, // 立即复活
    intelMemory: 8.0, // 队伍共享情报的保留时间（秒）
    hitBearingNoise: 7 * Math.PI / 180, // 受击方位误差（标准差近似）
    hitMemory: 1.5, // 受击方位记忆时长（秒）
    regenDelay: 5.0, // 脱战回血：距上次受伤 / 上次开火都 ≥ 该秒数才开始回血
    regenTime: 2.0, // 开始回血后线性回满需要的时间（秒）
  },
  audio: {
    memory: 1.2, // 声音记忆时长（秒）
    moveInterval: 0.35, // 移动噪声最小发射间隔（秒）
    bearingErrorBase: 0.1, // 声音方位误差：基础（弧度）
    bearingErrorRange: 0.35, // 声音方位误差：随距离占比放大（弧度）
    maxPerAgent: 6,
  },
  rnn: {
    inputDim: 108,
    hiddenDim: 32,
    outputDim: 5,
  },
};

// 阵营定义：颜色/武器/血量随阵营走，换边只换左右出生侧
export const TEAMS = {
  red: { key: 'red', name: '红方', short: '红', color: '#e0453a', dark: '#5a1712', weapon: 'AKS74U', hp: 120, noiseMul: 1.5 },
  blue: { key: 'blue', name: '蓝方', short: '蓝', color: '#2f7fe0', dark: '#123a63', weapon: 'COLT723', hp: 100, noiseMul: 1.0 },
};

export const LETTERS = ['A', 'B', 'C', 'D', 'E'];
