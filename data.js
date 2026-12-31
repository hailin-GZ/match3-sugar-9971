/* ============================================================================
 * 糖霜星盘 · 输入素材 data.js（UMD：浏览器 window.CANDY_DATA / Node module.exports）
 * ----------------------------------------------------------------------------
 * 本文件是「可替换的素材层」：糖种外观、规则常量、三个关卡（种子 / 步数 / 目标 / 星评门槛）
 * 以及每关的「已核实参照值」（verified）。规则内核 core.js 不读取本文件，
 * 只在创建关卡状态时由界面或测试把 LEVELS 传进去。
 *
 * verified 里的每个数字都来自 core.js 的实际运行（node check.cjs 会逐项复核），
 * 并由 verify.cjs 的独立复算器重新算一遍。
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CANDY_DATA = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 1. 作品元信息
   * ------------------------------------------------------------------ */
  const META = {
    title: '糖霜星盘',
    en: 'Frosting Astrolabe',
    version: '1.0.0',
    genre: '消除解谜 · 三消',
    tagline: '交换相邻糖块，凑出三连；四连向两端延展，五连横贯整行整列。',
    client: '星夜甜品屋（虚构）',
    author: '原创虚构 · 仅供本任务展示与评测'
  };

  /* ------------------------------------------------------------------ *
   * 2. 六种糖（id 即盘面里的数字 0..5；形状与颜色双通道区分，不只靠颜色）
   * ------------------------------------------------------------------ */
  const GEMS = [
    { id: 0, key: 'berry',  name: '草莓糖', color: '#ff4f7e', light: '#ffa9c0', dark: '#a81f4a', shape: 'berry',   note: '心形莓果，酸甜开场' },
    { id: 1, key: 'orange', name: '蜜橘糖', color: '#ffa23a', light: '#ffd79a', dark: '#b05e0c', shape: 'drop',    note: '圆形橘糖，第 2 关的收集目标' },
    { id: 2, key: 'lemon',  name: '柠檬星', color: '#ffe14d', light: '#fff6ad', dark: '#b3910a', shape: 'star',    note: '四角星糖，酸得发亮' },
    { id: 3, key: 'mint',   name: '薄荷糖', color: '#3fdca0', light: '#a9f6d6', dark: '#12835a', shape: 'lozenge', note: '菱形薄荷，清凉收尾' },
    { id: 4, key: 'blue',   name: '蓝莓糖', color: '#4fa8ff', light: '#b3d9ff', dark: '#1a5fae', shape: 'hex',     note: '六角蓝莓，夜空同款' },
    { id: 5, key: 'grape',  name: '葡萄糖', color: '#b07cff', light: '#dcc4ff', dark: '#5f2fae', shape: 'grape',   note: '水滴葡萄，星盘底色' }
  ];

  /* ------------------------------------------------------------------ *
   * 3. 规则常量（与 core.js 的导出常量逐项一致，verify.cjs 会核对）
   * ------------------------------------------------------------------ */
  const RULES = {
    size: 8,                 // 盘面 8×8
    types: 6,                // 糖 6 种
    minRun: 3,               // 连段最短长度
    fourRunExtend: 1,        // 四连：沿连线两端各多清 1 格
    fiveRunSweep: true,      // 五连及以上：清空整行 / 整列
    baseScore: 10,           // 每清除 1 格的基础分
    roundMode: 'half-up',    // 计分取整：四舍五入（.5 向上）
    // 连锁倍率（有理数写法，避免浮点）：chain 为第几段连锁
    chainMultipliers: [
      { chain: 1,      num: 1, den: 1, text: '×1' },
      { chain: 2,      num: 3, den: 2, text: '×1.5' },
      { chain: 3,      num: 2, den: 1, text: '×2' },
      { chain: 4,      num: 5, den: 2, text: '×2.5（第 4 段及以后都按 ×2.5）' }
    ],
    // 四连合计 4 + 至多 2 = 6 格（贴边 5 格）；五连横贯固定 8 格；三连 3 格
    clearSizes: { three: 3, fourMax: 6, five: 8 },
    shuffleStride: 7919,     // 死局洗牌种子步进
    maxShuffleAttempts: 500
  };

  /* ------------------------------------------------------------------ *
   * 4. 三个关卡
   *    · 种子 seed：决定初始盘面与之后全部补位（同一条 mulberry32 流）
   *    · 步数 moves：每关固定打满，步数用尽的那一刻结算胜负与星评
   *    · 目标分 target 与收集目标 collect（可空）
   *    · 星评门槛 starScores：1★ = 目标分，2★ / 3★ 依次更高
   *    · verified：core.js 实跑的参照值（4 种确定性棋手都打满全部步数）
   *        max   = 每步选「即时得分最高」的合法步（参照棋手）
   *        first = 每步照 hint 走行主序第一步（「只会照提示走」的棋手）
   *        last  = 每步走行主序最后一步合法步
   *        min   = 每步选「即时得分最低」的合法步（最差棋手）
   * ------------------------------------------------------------------ */
  const LEVELS = [
    {
      id: 1,
      name: '霜降初试',
      subtitle: '星盘初醒，薄霜落在糖纸边缘',
      story: '第一次转动星盘，先学会看三连、四连与五连。20 步里拿到 1200 分，就算和星盘对上了暗号。',
      tip: '三连得 30 分；四连会向两端各多清 1 格；五连直接把整行或整列清空。',
      seed: 1072,
      moves: 20,
      target: 1200,
      collect: null,
      starScores: [1200, 1500, 1800],
      verified: {
        initialHash: '0x198e8d5b',
        legalMoves: 23,
        hint: { a: 2, b: 10 },
        bestMove: { a: 50, b: 58 },
        bestGain: 375,
        runs: {
          max:   { status: 'won',  score: 2605, rating: 3, chainMax: 4, reshuffles: 0, collected: [26, 31, 22, 38, 34, 34] },
          first: { status: 'won',  score: 1200, rating: 1, chainMax: 4, reshuffles: 0, collected: [12, 12, 13, 19, 18, 19] },
          last:  { status: 'won',  score: 2065, rating: 3, chainMax: 7, reshuffles: 0, collected: [21, 23, 21, 24, 21, 27] },
          min:   { status: 'lost', score: 690,  rating: 0, chainMax: 2, reshuffles: 0, collected: [9, 12, 9, 12, 15, 9] }
        }
      }
    },
    {
      id: 2,
      name: '蜜橘星约',
      subtitle: '星约写着：除了分数，还要亲手收齐蜜橘',
      story: '星约有两行小字：18 步内拿到 1800 分，并且清掉至少 12 颗蜜橘糖（橙色圆形糖）。只满足一半，星盘不会亮。',
      tip: '蜜橘糖是橙色的圆形糖。四连延展与连锁奖励能让收集更快。',
      seed: 1365,
      moves: 18,
      target: 1800,
      collect: { type: 1, need: 12 },
      starScores: [1800, 2200, 2700],
      verified: {
        initialHash: '0x33aa2cb8',
        legalMoves: 6,
        hint: { a: 5, b: 13 },
        bestMove: { a: 51, b: 52 },
        bestGain: 75,
        runs: {
          max:   { status: 'won',  score: 2670, rating: 2, chainMax: 5, reshuffles: 1, collected: [21, 26, 27, 39, 31, 33] },
          first: { status: 'lost', score: 675,  rating: 0, chainMax: 2, reshuffles: 0, collected: [6, 6, 9, 9, 18, 15] },
          last:  { status: 'lost', score: 975,  rating: 0, chainMax: 3, reshuffles: 0, collected: [15, 15, 12, 16, 14, 10] },
          min:   { status: 'lost', score: 585,  rating: 0, chainMax: 2, reshuffles: 0, collected: [6, 9, 9, 9, 12, 12] }
        },
        // 参照棋手（max）第 4 步（交换 14↔22，得 75 分）结算后盘面无合法步 → 洗牌：
        // 洗牌种子 = (1365 + 4 × 7919) mod 2³² = 33041，第 7 次尝试成功
        reshuffleExample: {
          move: 4,
          pick: { a: 14, b: 22 },
          gain: 75,
          seed: 33041,
          attempts: 7,
          deadlockHash: '0x68556e31',
          afterHash: '0xe52efdf9',
          legalAfter: 14
        }
      }
    },
    {
      id: 3,
      name: '星盘终章',
      subtitle: '星盘转到最后一格，16 步定胜负',
      story: '没有额外条件，只有分数：16 步里拿到 2000 分。看似宽松，但平均每一步都要接近 125 分——只会找三连的人走不到这里。',
      tip: '先算连锁再落子：一次高收益的起手，往往能带出两段以上的连锁，把倍率滚到 ×2 甚至 ×2.5。',
      seed: 1046,
      moves: 16,
      target: 2000,
      collect: null,
      starScores: [2000, 2500, 3000],
      verified: {
        initialHash: '0x1e8d9972',
        legalMoves: 19,
        hint: { a: 1, b: 2 },
        bestMove: { a: 16, b: 17 },
        bestGain: 80,
        runs: {
          max:   { status: 'won',  score: 2500, rating: 2, chainMax: 5, reshuffles: 0, collected: [19, 31, 19, 34, 29, 26] },
          first: { status: 'lost', score: 1365, rating: 0, chainMax: 4, reshuffles: 0, collected: [16, 19, 9, 25, 14, 13] },
          last:  { status: 'lost', score: 1480, rating: 0, chainMax: 4, reshuffles: 0, collected: [18, 22, 13, 20, 16, 14] },
          min:   { status: 'lost', score: 555,  rating: 0, chainMax: 2, reshuffles: 0, collected: [6, 15, 3, 14, 9, 6] }
        }
      }
    }
  ];

  /* ------------------------------------------------------------------ *
   * 5. 界面文案（按钮 / 状态提示；界面只从这里取静态文案，动态数字仍由 core 计算）
   * ------------------------------------------------------------------ */
  const COPY = {
    goalScore: '目标分数',
    goalCollect: '收集目标',
    moves: '剩余步数',
    score: '当前得分',
    rating: '星评',
    hint: '提示',
    restart: '重新开始',
    next: '下一关',
    again: '再来一次',
    replay: '回到第 1 关',
    winTitle: '星盘点亮！',
    loseTitle: '星糖用尽',
    goalMet: '目标已达成，继续冲星！',
    goalPending: '目标尚未达成',
    idle: '点选一块糖，再点它相邻的糖交换位置；凑出三连即可消除。',
    selected: '已选中，请再点一块相邻的糖。',
    invalid: '这两块糖换不出三连，已换回原位。',
    hintNone: '此刻没有可用步，星盘正在重新洗牌。',
    reshuffled: '星盘走入死局，已按确定性规则重新洗牌（糖块总数不变）。',
    starNames: ['未得星', '一星', '二星', '三星']
  };

  return { META, GEMS, RULES, LEVELS, COPY };
});
