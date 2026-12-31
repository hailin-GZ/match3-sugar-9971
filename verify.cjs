'use strict';
/* ============================================================================
 * 糖霜星盘 · 独立复算 verify.cjs（Node 内置模块，零第三方依赖）
 * 运行：node verify.cjs
 * ----------------------------------------------------------------------------
 * 独立性说明：
 *   · 本文件自带一整套「孪生实现」（Twin* / twin*）：PRNG、填盘、连段扫描、计分、
 *     消除-下落-补位、合法步枚举、洗牌、关卡对局——全部只依据 brief.md「统一口径」
 *     重新编码，结构上与 core.js 刻意不同（例如连段用「只从左/上邻不同色的格子起算」
 *     的起点法、下落用「幸存列 + 顶部新糖重排」法、取整用浮点 + 0.5 + ε、对局状态机
 *     独立写成一份纯函数循环）；
 *   · core.js 在本文件中只作为「被比对对象」：它的输出仅拿来与孪生结果逐字段比对，
 *     孪生计算从不把 core.js 的返回值当作输入；
 *   · data.js 只作为「被核对的数据」：关卡配置、规则表与 verified 参照值都由孪生
 *     重算一遍。
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const CORE = require('./core.js');
const DATA = require('./data.js');

let passed = 0;
function check(cond, msg) {
  assert.ok(cond, '独立复算失败: ' + msg);
  passed++;
}
function same(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  assert.strictEqual(a, e, '独立复算失败: ' + msg + '\n    孪生: ' + a + '\n    内核: ' + e);
  passed++;
}
function head(s) { console.log('\n' + s); }
const J = v => JSON.stringify(v);

/* ==========================================================================
 * 一、孪生实现（只依据 brief.md 口径重新编码）
 * ========================================================================== */

/* 1.1 孪生随机流：mulberry32，用「原型方法 + % 2^32」写法 */
function TwinRandom(seed) { this.a = seed >>> 0; }
TwinRandom.prototype.unit = function () {
  this.a = (this.a + 0x6d2b79f5) % 4294967296;
  const x = this.a;
  let y = Math.imul(x ^ (x >>> 15), x | 1);
  y = (y + Math.imul(y ^ (y >>> 7), y | 61)) ^ y;
  return ((y ^ (y >>> 14)) >>> 0) / 4294967296;
};
TwinRandom.prototype.pick = function (n) { return Math.floor(this.unit() * n); };
TwinRandom.prototype.fork = function () { const t = new TwinRandom(0); t.a = this.a; return t; };
// 只读取内核 rng 的当前状态，造一个处于同一位置的孪生随机流（之后全部由孪生自己取数）
function twinFromCore(coreRng) { const t = new TwinRandom(0); t.a = coreRng.state() >>> 0; return t; }

/* 1.2 孪生连段扫描：起点法（只从左邻 / 上邻不同色的格子起算，向右 / 向下延伸） */
function twinFind(board) {
  const runs = [];
  function pushRun(dir, row, col, len) {
    const type = board[row * 8 + col];
    const cells = [];
    for (let k = 0; k < len; k++) cells.push(dir === 'h' ? row * 8 + col + k : (row + k) * 8 + col);
    const kind = len >= 5 ? 'five' : (len === 4 ? 'four' : 'three');
    const extra = [];
    if (len === 4) {
      if (dir === 'h') {
        if (col > 0) extra.push(row * 8 + col - 1);
        if (col + 4 < 8) extra.push(row * 8 + col + 4);
      } else {
        if (row > 0) extra.push((row - 1) * 8 + col);
        if (row + 4 < 8) extra.push((row + 4) * 8 + col);
      }
    } else if (len >= 5) {
      for (let k = 0; k < 8; k++) {
        const id = dir === 'h' ? row * 8 + k : k * 8 + col;
        if (cells.indexOf(id) < 0) extra.push(id);
      }
    }
    extra.sort((p, q) => p - q);
    runs.push({ type: type, dir: dir, row: row, col: col, len: len, kind: kind, cells: cells, extra: extra });
  }
  // 横向：行 0→7，起点列 0→7
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const t = board[row * 8 + col];
      if (col > 0 && board[row * 8 + col - 1] === t) continue;
      let len = 1;
      while (col + len < 8 && board[row * 8 + col + len] === t) len++;
      if (len >= 3) pushRun('h', row, col, len);
    }
  }
  // 纵向：列 0→7，起点行 0→7
  for (let col = 0; col < 8; col++) {
    for (let row = 0; row < 8; row++) {
      const t = board[row * 8 + col];
      if (row > 0 && board[(row - 1) * 8 + col] === t) continue;
      let len = 1;
      while (row + len < 8 && board[(row + len) * 8 + col] === t) len++;
      if (len >= 3) pushRun('v', row, col, len);
    }
  }
  const inRuns = {}, inCleared = {};
  runs.forEach(r => {
    r.cells.forEach(id => { inRuns[id] = true; inCleared[id] = true; });
    r.extra.forEach(id => { inCleared[id] = true; });
  });
  const ids = o => Object.keys(o).map(Number).sort((p, q) => p - q);
  const matched = ids(inRuns);
  const cleared = ids(inCleared);
  const extras = cleared.filter(id => !inRuns[id]);
  return { runs: runs, matched: matched, cleared: cleared, extras: extras };
}

/* 1.3 孪生计分：倍率查表 + 浮点 0.5 向上 */
const TWIN_MULT = { 1: [1, 1], 2: [3, 2], 3: [2, 1], 4: [5, 2] };
function twinMult(chain) { return TWIN_MULT[Math.min(Math.max(chain, 1), 4)]; }
function twinGain(count, chain) {
  if (count <= 0) return 0;
  const m = twinMult(chain);
  // 10·n·num/den 在 den ∈ {1, 2} 时只可能是整数或 .5，+0.5+ε 再下取整 = 四舍五入（.5 向上）
  return Math.floor((10 * count * m[0]) / m[1] + 0.5 + 1e-12);
}

/* 1.4 孪生消除-下落-补位：幸存列重排法 */
function twinResolve(board, rng) {
  const steps = [];
  let chain = 0, totalGain = 0, clearedTotal = 0;
  const byType = [0, 0, 0, 0, 0, 0];
  for (;;) {
    const f = twinFind(board);
    if (f.cleared.length === 0) break;
    chain += 1;
    if (chain > 64) throw new Error('孪生复算：连锁超过 64 段');
    const beforeClear = board.slice();
    const stepType = [0, 0, 0, 0, 0, 0];
    f.cleared.forEach(id => { stepType[board[id]] += 1; byType[board[id]] += 1; });
    const gain = twinGain(f.cleared.length, chain);
    const hole = {};
    f.cleared.forEach(id => { hole[id] = true; });
    const afterClear = board.map((v, i) => (hole[i] ? -1 : v));

    const afterFall = afterClear.slice();
    const newPieces = [];
    for (let c = 0; c < 8; c++) {
      const survivors = [];
      for (let r = 0; r < 8; r++) if (afterClear[r * 8 + c] !== -1) survivors.push(afterClear[r * 8 + c]);
      const missing = 8 - survivors.length;
      const fresh = [];
      for (let k = 0; k < missing; k++) fresh.push(rng.pick(6));   // 先取到的落在最低的空位
      for (let r = 0; r < 8; r++) {
        afterFall[r * 8 + c] = r < missing ? fresh[missing - 1 - r] : survivors[r - missing];
      }
      for (let k = 0; k < missing; k++) newPieces.push({ cell: (missing - 1 - k) * 8 + c, type: fresh[k] });
    }
    for (let i = 0; i < 64; i++) board[i] = afterFall[i];

    steps.push({
      chain: chain,
      cleared: f.cleared.slice(),
      clearedCount: f.cleared.length,
      matchedCount: f.matched.length,
      clearedByType: stepType,
      gain: gain,
      newPieces: newPieces,
      beforeClear: beforeClear,
      afterClear: afterClear,
      afterFall: afterFall.slice()
    });
    totalGain += gain;
    clearedTotal += f.cleared.length;
  }
  return { steps: steps, chainCount: chain, totalGain: totalGain, clearedTotal: clearedTotal, clearedByType: byType, board: board };
}

/* 1.5 孪生合法步：复制棋盘试换 + 孪生连段扫描 */
function twinLegal(board, a, b) {
  if (board[a] === board[b]) return false;
  const c = board.slice();
  c[a] = board[b]; c[b] = board[a];
  const f = twinFind(c);
  return f.matched.indexOf(a) >= 0 || f.matched.indexOf(b) >= 0;
}
function twinMoves(board) {
  const out = [];
  for (let a = 0; a < 64; a++) {
    const row = Math.floor(a / 8), col = a % 8;
    if (col < 7 && twinLegal(board, a, a + 1)) out.push({ a: a, b: a + 1 });
    if (row < 7 && twinLegal(board, a, a + 8)) out.push({ a: a, b: a + 8 });
  }
  return out;
}

/* 1.6 孪生填盘与校验和 */
function twinFill(rng) {
  const b = [];
  for (let i = 0; i < 64; i++) {
    const r = Math.floor(i / 8), c = i % 8;
    let v = rng.pick(6);
    while ((c >= 2 && b[i - 1] === v && b[i - 2] === v) || (r >= 2 && b[i - 8] === v && b[i - 16] === v)) v = rng.pick(6);
    b.push(v);
  }
  return b;
}
function twinNewBoard(seed) {
  const rng = new TwinRandom(seed);
  let board;
  do { board = twinFill(rng); } while (twinMoves(board).length === 0);
  return { board: board, rng: rng };
}
function twinHash(board) {
  return board.reduce((h, v) => Math.imul(h ^ ((v + 1) & 0xff), 0x01000193) >>> 0, 0x811c9dc5);
}

/* 1.7 孪生洗牌：Fisher–Yates + 「无现成三连且至少 1 个合法步」验收 */
function twinReshuffle(board, seed) {
  if (twinMoves(board).length > 0) return { ok: true, shuffled: false, attempts: 0, board: board.slice() };
  const rng = new TwinRandom(seed);
  for (let t = 1; t <= 500; t++) {
    const p = board.slice();
    for (let i = 63; i > 0; i--) {
      const j = rng.pick(i + 1);
      const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
    }
    if (twinFind(p).cleared.length === 0 && twinMoves(p).length > 0) {
      return { ok: true, shuffled: true, attempts: t, board: p };
    }
  }
  return { ok: false, shuffled: false, attempts: 500, board: board.slice() };
}

/* 1.8 孪生关卡对局：独立状态机（打满 moves 步 → 结算目标与星评） */
function twinPlay(level, policy) {
  const nb = twinNewBoard(level.seed);
  const board = nb.board, rng = nb.rng;
  let score = 0, movesLeft = level.moves, movesUsed = 0, reshuffles = 0, chainMax = 0;
  const collected = [0, 0, 0, 0, 0, 0];
  while (movesLeft > 0) {
    const moves = twinMoves(board);
    if (moves.length === 0) throw new Error('孪生对局：轮到走棋时盘面无合法步（洗牌逻辑应当已处理）');
    let pick = moves[0];
    if (policy === 'last') pick = moves[moves.length - 1];
    if (policy === 'min' || policy === 'max') {
      let best = policy === 'max' ? -Infinity : Infinity;
      for (let k = 0; k < moves.length; k++) {
        const mv = moves[k];
        const cb = board.slice();
        cb[mv.a] = board[mv.b]; cb[mv.b] = board[mv.a];
        const g = twinResolve(cb, rng.fork()).totalGain;
        if (policy === 'max' ? g > best : g < best) { best = g; pick = mv; }
      }
    }
    { const keep = board[pick.a]; board[pick.a] = board[pick.b]; board[pick.b] = keep; }   // 先交换（选步时已确认合法）
    const res = twinResolve(board, rng);
    score += res.totalGain;
    movesLeft -= 1;
    movesUsed += 1;
    chainMax = Math.max(chainMax, res.chainCount);
    for (let t = 0; t < 6; t++) collected[t] += res.clearedByType[t];
    if (twinMoves(board).length === 0) {
      const rr = twinReshuffle(board, (level.seed + movesUsed * 7919) >>> 0);
      if (rr.ok && rr.shuffled) {
        for (let i = 0; i < 64; i++) board[i] = rr.board[i];
        reshuffles += 1;
      }
    }
  }
  const won = score >= level.target && (!level.collect || collected[level.collect.type] >= level.collect.need);
  const s = level.starScores;
  const rating = !won ? 0 : (score >= s[2] ? 3 : (score >= s[1] ? 2 : 1));
  return {
    status: won ? 'won' : 'lost', score: score, rating: rating, movesUsed: movesUsed,
    movesLeft: movesLeft, chainMax: chainMax, reshuffles: reshuffles, collected: collected
  };
}

/* ==========================================================================
 * 二、核对用输入
 * ========================================================================== */

const LATIN_ROWS = ['01234501', '12345012', '23450123', '34501234', '45012345', '50123450', '01234501', '12345012'];
function toBoard(rows) { return rows.join('').split('').map(Number); }
function withEdits(rows, edits) {
  const a = toBoard(rows);
  Object.keys(edits).forEach(k => { a[Number(k)] = edits[k]; });
  return a;
}
const CHIPS = {
  LATIN: toBoard(LATIN_ROWS),
  H3: withEdits(LATIN_ROWS, { 33: 5, 34: 5, 35: 5 }),
  V3: withEdits(LATIN_ROWS, { 21: 1, 29: 1, 37: 1 }),
  H4_MID: withEdits(LATIN_ROWS, { 50: 3, 51: 3, 52: 3, 53: 3 }),
  H4_LEFT: withEdits(LATIN_ROWS, { 16: 4, 17: 4, 18: 4, 19: 4 }),
  V4_TOP: withEdits(LATIN_ROWS, { 3: 2, 11: 2, 19: 2, 27: 2 }),
  V4_MID: withEdits(LATIN_ROWS, { 18: 0, 26: 0, 34: 0, 42: 0 }),
  H5: withEdits(LATIN_ROWS, { 9: 0, 10: 0, 11: 0, 12: 0, 13: 0 }),
  V6: withEdits(LATIN_ROWS, { 14: 2, 22: 2, 30: 2, 38: 2, 46: 2, 54: 2 }),
  LSHAPE: withEdits(LATIN_ROWS, { 26: 1, 27: 1, 28: 1, 43: 1 }),
  TSHAPE: withEdits(LATIN_ROWS, { 17: 5, 18: 5, 19: 5, 34: 5 }),
  CROSS8: withEdits(LATIN_ROWS, { 24: 2, 25: 2, 26: 2, 27: 2, 28: 2, 29: 2, 30: 2, 31: 2, 4: 2, 12: 2, 20: 2, 36: 2, 44: 2, 52: 2, 60: 2 }),
  TWO_RUNS: withEdits(LATIN_ROWS, { 8: 3, 9: 3, 10: 3, 54: 5, 62: 5 }),
  H4_MERGE: withEdits(LATIN_ROWS, { 34: 1, 35: 1, 36: 1, 37: 1, 38: 5, 30: 5 }),
  SWAP_A: withEdits(LATIN_ROWS, { 2: 0, 9: 0 }),
  DEADLOCK_L2: toBoard(['00141544', '45103314', '35241502', '31035323', '44521253', '01010412', '13554330', '23422334'])
};
const CHIP_NAMES = Object.keys(CHIPS);

/* ==========================================================================
 * 三、逐项核对
 * ========================================================================== */

/* ---------- [1] 素材不变量（孪生侧独立判断） ---------- */
head('[1] data.js 素材不变量（由孪生侧独立检查）');
{
  const G = DATA.GEMS, R = DATA.RULES, L = DATA.LEVELS;
  check(Array.isArray(G) && G.length === 6, 'GEMS 长度为 6');
  check(G.every((g, i) => g.id === i && g.key && g.name && /^#[0-9a-f]{6}$/i.test(g.color) && /^#[0-9a-f]{6}$/i.test(g.light) && /^#[0-9a-f]{6}$/i.test(g.dark) && g.shape && g.note), '6 种糖字段齐全、id 为 0..5、色值格式正确');
  check(new Set(G.map(g => g.shape)).size === 6, '6 种糖形状两两不同');
  check(new Set(G.map(g => g.color)).size === 6, '6 种糖主色两两不同');
  check(new Set(G.map(g => g.name)).size === 6, '6 种糖中文名两两不同');
  check(R.size === 8 && R.types === 6 && R.minRun === 3 && R.baseScore === 10, 'RULES：8×8、6 种糖、最短连段 3、基础分 10');
  check(R.fourRunExtend === 1, 'RULES：四连向两端各延展 1 格');
  check(R.fiveRunSweep === true, 'RULES：五连及以上横贯整行 / 整列');
  check(R.roundMode === 'half-up', 'RULES：取整口径 half-up');
  check(J(R.clearSizes) === J({ three: 3, fourMax: 6, five: 8 }), 'RULES.clearSizes = { three: 3, fourMax: 6, five: 8 }（三连 3 格、四连至多 6 格、五连 8 格）');
  check(R.shuffleStride === 7919 && R.maxShuffleAttempts === 500, 'RULES：洗牌种子步进 7919、最大尝试 500 次');
  check(R.chainMultipliers.length === 4 && R.chainMultipliers.every((m, i) => m.chain === i + 1 && m.num === twinMult(i + 1)[0] && m.den === twinMult(i + 1)[1]), 'RULES.chainMultipliers 四档 = 孪生倍率表 1/1、3/2、2/1、5/2');
  check(Array.isArray(L) && L.length === 3, 'LEVELS 长度为 3');
  check(J(L.map(l => l.id)) === J([1, 2, 3]), '关卡 id = [1, 2, 3]');
  check(new Set(L.map(l => l.seed)).size === 3, '三关种子互不相同');
  check(L.every(l => Number.isInteger(l.moves) && l.moves > 0 && Number.isInteger(l.target) && l.target > 0), '三关步数与目标分均为正整数');
  check(L.every(l => Array.isArray(l.starScores) && l.starScores.length === 3 && l.starScores[0] === l.target && l.starScores[0] < l.starScores[1] && l.starScores[1] < l.starScores[2]), '三关 starScores 严格递增且 1★ 门槛 = 目标分');
  check(L[0].collect === null && L[2].collect === null && J(L[1].collect) === J({ type: 1, need: 12 }), '仅第 2 关带收集目标：糖 1（蜜橘糖）12 颗');
  check(L[1].collect.type === G[1].id && G[1].name === '蜜橘糖', '第 2 关收集目标的糖种 id 与名称对应 GEMS[1]（蜜橘糖）');
  check(L[0].target / L[0].moves < L[1].target / L[1].moves && L[1].target / L[1].moves < L[2].target / L[2].moves, '每步平均所需分数逐关升高（60 → 100 → 125）');
  check(L.every(l => typeof l.name === 'string' && l.name.length >= 2 && typeof l.story === 'string' && l.story.length >= 20 && typeof l.tip === 'string' && l.tip.length >= 12), '三关的名称 / 故事 / 提示文案齐全');
  // 目标分可达性：任何单步的清除格数 ≤ 15 + 8×2？不设上限，但要求每关目标分 ≤ 单步最大理论得分 × 步数（粗上界：单步最多连锁 8 段 × 每段 ≤ 15 格 × 25 分 = 3000）
  check(L.every(l => l.target <= 3000 * l.moves), '目标分低于理论上界（每步 3000 分 × 步数）');
}

/* ---------- [2] 孪生 PRNG 对比内核 PRNG ---------- */
head('[2] 孪生随机流 vs core.createRng');
{
  [1, 2026, 1072, 1365, 1046, 4294967295].forEach(seed => {
    const t = new TwinRandom(seed), c = CORE.createRng(seed);
    const ta = [], ca = [];
    for (let i = 0; i < 24; i++) { ta.push(t.unit()); ca.push(c.next()); }
    same(ta, ca, '种子 ' + seed + '：前 24 个随机数逐项相同');
    same(t.a >>> 0, c.state() >>> 0, '种子 ' + seed + '：推进 24 步后的内部状态相同（' + (t.a >>> 0) + '）');
  });
  const t2 = new TwinRandom(424242), c2 = CORE.createRng(424242);
  const ti = [], ci = [];
  for (let i = 0; i < 200; i++) { ti.push(t2.pick(6)); ci.push(c2.int(6)); }
  check(J(ti) === J(ci), '种子 424242：200 次 int(6) / pick(6) 序列逐项相同');
  check(ti.every(v => Number.isInteger(v) && v >= 0 && v <= 5), 'pick(6) 只产生 0..5 的整数');
  same(0.45540769933722913, new TwinRandom(2026).unit(), '孪生流 mulberry32(2026) 首个输出 = 0.45540769933722913（与口径参考值一致）');
}

/* ---------- [3] 初始盘面：孪生填盘 vs core.newBoard ---------- */
head('[3] 孪生填盘 vs core.newBoard（23 个种子）');
{
  const seeds = DATA.LEVELS.map(l => l.seed).concat([1, 2, 3, 7, 13, 42, 99, 255, 1000, 2026, 4096, 9999, 123456, 65535, 777777, 1000000, 1071, 1073, 1364, 1047]);
  seeds.forEach(seed => {
    const t = twinNewBoard(seed), c = CORE.newBoard(seed);
    same(t.board, c.board, '种子 ' + seed + '：盘面逐格相同（校验和 ' + CORE.hex32(twinHash(t.board)) + '）');
    same(t.rng.a >>> 0, c.rng.state() >>> 0, '种子 ' + seed + '：填盘结束后的 rng 状态相同');
    same(twinHash(t.board), c.hash, '种子 ' + seed + '：盘面校验和（孪生 FNV-1a vs core.boardHash）相同');
    check(twinFind(t.board).cleared.length === 0 && twinMoves(t.board).length > 0, '种子 ' + seed + '：孪生扫描确认无现成三连且至少 1 个合法步');
  });
}

/* ---------- [4] 连段识别：孪生起点法 vs core.findMatches（16 张手工盘面） ---------- */
head('[4] 孪生连段扫描 vs core.findMatches（16 张手工盘面）');
{
  CHIP_NAMES.forEach(name => {
    const b = CHIPS[name];
    const t = twinFind(b), c = CORE.findMatches(b);
    same(t, c, name + '：runs / matched / cleared / extras 与内核完全一致（' + c.runs.length + ' 段，清 ' + c.cleared.length + ' 格）');
  });
  // 几处手算结论（孪生侧独立断言，不读取内核）
  same(twinFind(CHIPS.H4_MID).cleared, [49, 50, 51, 52, 53, 54], 'H4_MID：四连清 6 格 49..54');
  same(twinFind(CHIPS.H4_LEFT).cleared, [16, 17, 18, 19, 20], 'H4_LEFT：贴左边界四连清 5 格 16..20');
  same(twinFind(CHIPS.H5).cleared, [8, 9, 10, 11, 12, 13, 14, 15], 'H5：五连清整行 8 格');
  same(twinFind(CHIPS.V6).cleared, [6, 14, 22, 30, 38, 46, 54, 62], 'V6：六连清整列 8 格');
  same(twinFind(CHIPS.LSHAPE).cleared.length, 5, 'LSHAPE：L 形并集 5 格');
  same(twinFind(CHIPS.CROSS8).cleared.length, 15, 'CROSS8：十字并集 15 格');
  same(twinFind(CHIPS.H4_MERGE).extras, [33], 'H4_MERGE：extras 只有 33（38 属于另一连段自身）');
  same(twinFind(CHIPS.LATIN).cleared, [], 'LATIN：无连段');
}

/* ---------- [5] 合法步枚举：孪生试换法 vs core.findLegalMoves / hint ---------- */
head('[5] 孪生合法步枚举 vs core.findLegalMoves / hint（手工盘面 + 关卡初始盘面）');
{
  CHIP_NAMES.forEach(name => {
    const b = CHIPS[name];
    const tm = twinMoves(b), cm = CORE.findLegalMoves(b);
    same(tm, cm, name + '：合法步列表（含顺序）与内核一致（' + cm.length + ' 步）');
    const th = tm.length ? tm[0] : null;
    same(th, CORE.hint(b), name + '：hint 与孪生列表第一步一致（' + J(th) + '）');
  });
  DATA.LEVELS.forEach((lv, ix) => {
    const c = CORE.createLevelState(DATA.LEVELS, ix);
    const tm = twinMoves(c.board);
    same(tm, CORE.findLegalMoves(c.board), '第 ' + lv.id + ' 关初始盘面：合法步列表与内核一致（' + tm.length + ' 步）');
    check(tm.length === lv.verified.legalMoves, '第 ' + lv.id + ' 关初始盘面：合法步数 = data.verified.legalMoves（' + lv.verified.legalMoves + '）');
    same(tm[0], lv.verified.hint, '第 ' + lv.id + ' 关：hint = data.verified.hint（' + J(tm[0]) + '）');
    // 最佳步：用孪生试换法 + 孪生结算逐歩试算即时得分
    let bestGain = -1, bestMv = null;
    tm.forEach(mv => {
      const cb = c.board.slice();
      cb[mv.a] = c.board[mv.b]; cb[mv.b] = c.board[mv.a];
      const g = twinResolve(cb, twinFromCore(c.rng)).totalGain;   // 只借内核 rng 的当前状态，结算全程由孪生完成
      if (g > bestGain) { bestGain = g; bestMv = mv; }
    });
    check(bestGain === lv.verified.bestGain && J(bestMv) === J(lv.verified.bestMove), '第 ' + lv.id + ' 关：最佳步 ' + J(bestMv) + ' 即时得分 ' + bestGain + ' = data.verified');
  });
}

/* ---------- [6] 计分：孪生浮点取整 vs core.gainFor ---------- */
head('[6] 计分表：孪生 twinGain vs core.gainFor');
{
  let cnt = 0;
  for (let n = 0; n <= 16; n++) for (let ch = 1; ch <= 6; ch++) {
    if (twinGain(n, ch) !== CORE.gainFor(n, ch)) check(false, 'gainFor(' + n + ', ' + ch + ') 孪生=' + twinGain(n, ch) + ' 内核=' + CORE.gainFor(n, ch));
    cnt++;
  }
  check(cnt === 17 * 6, 'n = 0..16 × 连锁 1..6 共 ' + cnt + ' 组：孪生与内核得分逐项相同');
  // 手算参照
  same([twinGain(3, 1), twinGain(3, 2), twinGain(3, 3), twinGain(3, 4), twinGain(3, 5)], [30, 45, 60, 75, 75], '清 3 格 × 连锁 1..5 = 30 / 45 / 60 / 75 / 75（手算）');
  same([twinGain(6, 1), twinGain(6, 2), twinGain(6, 3), twinGain(6, 4)], [60, 90, 120, 150], '清 6 格 × 连锁 1..4 = 60 / 90 / 120 / 150（手算）');
  same([twinGain(8, 1), twinGain(8, 2), twinGain(8, 3), twinGain(8, 4)], [80, 120, 160, 200], '清 8 格 × 连锁 1..4 = 80 / 120 / 160 / 200（手算）');
  same([twinGain(5, 2), twinGain(15, 2), twinGain(15, 4), twinGain(1, 4)], [75, 225, 375, 25], '杂项：5 格×1.5=75、15 格×1.5=225、15 格×2.5=375、1 格×2.5=25（手算）');
  same([CORE.gainFor(3, 2), CORE.gainFor(15, 4), CORE.gainFor(1, 4)], [45, 375, 25], 'core.gainFor 同几组手算值一致');
}

/* ---------- [7] 逐步复算：四张手工盘面 × 指定随机流种子，逐段逐字段比对 ---------- */
head('[7] 逐步连锁复算：孪生 twinResolve vs core.resolve（手工盘面 + 指定种子）');
{
  const CASES = [
    { name: 'H3', seed: 1, chain: 1, gains: [30], total: 30, hash: '0xdf85989b' },
    { name: 'H3', seed: 7, chain: 2, gains: [30, 45], total: 75, hash: '0x353287e7' },
    { name: 'H3', seed: 23, chain: 3, gains: [30, 45, 60], total: 135, hash: '0xc2cbb3b4' },
    { name: 'H3', seed: 449, chain: 4, gains: [30, 45, 60, 75], total: 210, hash: '0xc0888662' },
    { name: 'H4_MID', seed: 82, chain: 3, gains: [60, 45, 60], total: 165, hash: '0x5e79532c' },
    { name: 'CROSS8', seed: 11, chain: 3, gains: [150, 75, 100], total: 325, hash: '0x6571bf03' },
    { name: 'H4_MERGE', seed: 113, chain: 3, gains: [80, 45, 160], total: 285, hash: '0xceb48081' },
    { name: 'LSHAPE', seed: 8, chain: 4, gains: [50, 45, 60, 75], total: 230, hash: '0xdc984a97' }
  ];
  CASES.forEach(cs => {
    const tb = CHIPS[cs.name].slice(), cb = CHIPS[cs.name].slice();
    const trng = new TwinRandom(cs.seed), crng = CORE.createRng(cs.seed);
    const tr = twinResolve(tb, trng);
    const cr = CORE.resolve(cb, crng);
    const label = cs.name + '@seed' + cs.seed;
    check(tr.chainCount === cs.chain, label + '：孪生连锁段数 = ' + cs.chain + '（手算/预期）');
    same(tr.steps.map(s => s.gain), cs.gains, label + '：各段得分 = ' + cs.gains.join(' + ') + '（手算）');
    same(tr.totalGain, cs.total, label + '：总得分 = ' + cs.total + '（手算）');
    same(CORE.hex32(twinHash(tb)), cs.hash, label + '：孪生终盘校验和 = ' + cs.hash + '（预期）');
    same(tr.chainCount, cr.chainCount, label + '：连锁段数 孪生 = 内核');
    same(tr.totalGain, cr.totalGain, label + '：总得分 孪生 = 内核');
    same(tr.clearedTotal, cr.clearedTotal, label + '：清除总格数 孪生 = 内核');
    same(tr.clearedByType, cr.clearedByType, label + '：按糖种计数 孪生 = 内核');
    same(tb, cb, label + '：终盘逐格相同');
    same(tb, cr.board, label + '：内核返回的 board 与孪生终盘相同');
    same(trng.a >>> 0, crng.state() >>> 0, label + '：结束后的 rng 状态相同（' + (trng.a >>> 0) + '）');
    check(tr.steps.length === cr.steps.length, label + '：steps 长度相同（' + cr.steps.length + '）');
    for (let k = 0; k < cs.chain; k++) {
      const ts = tr.steps[k], cs2 = cr.steps[k];
      same(ts.chain, cs2.chain, label + ' 第 ' + (k + 1) + ' 段：chain 序号');
      same(ts.cleared, cs2.cleared, label + ' 第 ' + (k + 1) + ' 段：清除集合 ' + J(cs2.cleared));
      same(ts.clearedCount, cs2.clearedCount, label + ' 第 ' + (k + 1) + ' 段：清除格数 ' + cs2.clearedCount);
      same(ts.matchedCount, cs2.matchedCount, label + ' 第 ' + (k + 1) + ' 段：连段自身格数 ' + cs2.matchedCount);
      same(ts.clearedByType, cs2.clearedByType, label + ' 第 ' + (k + 1) + ' 段：按糖种计数');
      same(ts.gain, cs2.gain, label + ' 第 ' + (k + 1) + ' 段：得分 ' + cs2.gain);
      same(ts.newPieces, cs2.newPieces, label + ' 第 ' + (k + 1) + ' 段：补位记录（' + cs2.newPieces.length + ' 颗）');
      same(ts.beforeClear, cs2.beforeClear, label + ' 第 ' + (k + 1) + ' 段：消除前盘面');
      same(ts.afterClear, cs2.afterClear, label + ' 第 ' + (k + 1) + ' 段：消除后盘面（空位 -1）');
      same(ts.afterFall, cs2.afterFall, label + ' 第 ' + (k + 1) + ' 段：补位后盘面');
      // 孪生自检：afterClear 的空位集合 = 清除集合；新糖都落在 afterFall 对应的位置
      const holes = [];
      ts.afterClear.forEach((v, i) => { if (v === -1) holes.push(i); });
      check(J(holes) === J(ts.cleared), label + ' 第 ' + (k + 1) + ' 段：afterClear 的空位恰好是被清除的格子');
      check(ts.newPieces.every(p => ts.afterFall[p.cell] === p.type), label + ' 第 ' + (k + 1) + ' 段：每颗新糖都出现在补位后盘面的记录位置上');
      check(ts.newPieces.length === ts.clearedCount, label + ' 第 ' + (k + 1) + ' 段：补位颗数 = 清除格数（' + ts.clearedCount + '）');
    }
    // 三段连锁手工推演（H3@23）的文字核对
    if (cs.name === 'H3' && cs.seed === 23) {
      same(tr.steps.map(s => s.cleared), [[33, 34, 35], [0, 1, 2], [0, 1, 2]], 'H3@23 手工推演：三段依次清 33,34,35 → 0,1,2 → 0,1,2');
      same(tr.steps.map(s => s.newPieces), [
        [{ cell: 1, type: 0 }, { cell: 2, type: 0 }, { cell: 3, type: 3 }],
        [{ cell: 0, type: 1 }, { cell: 1, type: 1 }, { cell: 2, type: 1 }],
        [{ cell: 0, type: 3 }, { cell: 1, type: 5 }, { cell: 2, type: 4 }]
      ], 'H3@23 手工推演：三段补位糖种 (0,0,3) → (1,1,1) → (3,5,4)');
      same(tr.clearedByType, [3, 3, 0, 0, 0, 3], 'H3@23 手工推演：累计清掉糖 0 三颗、糖 1 三颗、糖 5 三颗');
    }
    // 无连段盘面：孪生与内核都不动
    if (cs.name === 'H3') {
      const t0 = CHIPS.LATIN.slice(), c0 = CHIPS.LATIN.slice();
      const tz = twinResolve(t0, new TwinRandom(cs.seed)), cz = CORE.resolve(c0, CORE.createRng(cs.seed));
      same([tz.chainCount, tz.totalGain, tz.steps.length], [cz.chainCount, cz.totalGain, cz.steps.length], 'LATIN@seed' + cs.seed + '：无连段盘面 resolve 结果一致（0 段 / 0 分 / 0 步）');
      same(t0, c0, 'LATIN@seed' + cs.seed + '：无连段盘面 resolve 后逐格不变');
    }
  });
}

/* ---------- [8] 三关初始盘面：孪生填盘 + 孪生校验和 vs data.verified / core ---------- */
head('[8] 三关初始盘面：孪生重算 vs data.verified 与 core.createLevelState');
{
  DATA.LEVELS.forEach((lv, ix) => {
    const nb = twinNewBoard(lv.seed);
    const cs = CORE.createLevelState(DATA.LEVELS, ix);
    same(nb.board, cs.board, '第 ' + lv.id + ' 关：孪生初始盘面与 core 状态逐格相同');
    same(CORE.hex32(twinHash(nb.board)), lv.verified.initialHash, '第 ' + lv.id + ' 关：孪生初始盘面校验和 = data.verified.initialHash（' + lv.verified.initialHash + '）');
    same(cs.initialHash, twinHash(nb.board), '第 ' + lv.id + ' 关：core 状态的 initialHash 与孪生校验和一致');
    same([cs.seed, cs.movesTotal, cs.movesLeft, cs.target, cs.score, cs.status], [lv.seed, lv.moves, lv.moves, lv.target, 0, 'playing'], '第 ' + lv.id + ' 关：core 初始状态字段（种子 / 步数 / 目标 / 分数 / 状态）与 data 一致');
    same([cs.starScores, cs.collect], [lv.starScores, lv.collect], '第 ' + lv.id + ' 关：core 初始状态的星评门槛与收集目标与 data 一致');
  });
}

/* ---------- [9] 整局复算：3 关 × 4 种棋手，孪生对局 vs core.autoPlay vs data.verified ---------- */
head('[9] 整局复算：3 关 × 4 种棋手（孪生状态机 vs core.autoPlay vs data.verified）');
{
  const policies = ['first', 'max', 'last', 'min'];
  DATA.LEVELS.forEach((lv, ix) => {
    policies.forEach(p => {
      const t = twinPlay(lv, p);
      const s = CORE.createLevelState(DATA.LEVELS, ix);
      const c = CORE.autoPlay(s, p);
      const v = lv.verified.runs[p];
      const label = '第 ' + lv.id + ' 关 ' + p;
      same([t.status, t.score, t.rating, t.movesUsed, t.movesLeft, t.chainMax, t.reshuffles, t.collected],
        [c.status, c.score, c.rating, c.movesUsed, c.movesLeft, c.chainMax, c.reshuffles, c.collected],
        label + '：孪生整局结果 与 core.autoPlay 完全一致（' + t.status + ' / ' + t.score + ' 分 / ' + t.rating + '★）');
      same([t.status, t.score, t.rating, t.chainMax, t.reshuffles, t.collected], [v.status, v.score, v.rating, v.chainMax, v.reshuffles, v.collected],
        label + '：孪生整局结果 与 data.verified 完全一致');
    });
  });
}

/* ---------- [10] 死局盘面与洗牌：孪生 vs core ---------- */
head('[10] 死局盘面与洗牌：孪生 twinReshuffle vs core.reshuffle');
{
  const dl = CHIPS.DEADLOCK_L2;
  check(twinFind(dl).cleared.length === 0 && twinMoves(dl).length === 0, 'DEADLOCK_L2：孪生确认无现成三连且 0 个合法步');
  same([33041, 1, 2, 3, 7, 2026].map(seed => {
    const r = twinReshuffle(dl, seed);
    return { seed: seed, ok: r.ok, shuffled: r.shuffled, attempts: r.attempts, hash: CORE.hex32(twinHash(r.board)) };
  }), [33041, 1, 2, 3, 7, 2026].map(seed => {
    const r = CORE.reshuffle(dl, seed);
    return { seed: seed, ok: r.ok, shuffled: r.shuffled, attempts: r.attempts, hash: CORE.hex32(CORE.boardHash(r.board)) };
  }), 'DEADLOCK_L2 用 6 个种子洗牌：attempts / 结果校验和 孪生 = 内核');
  [33041, 1, 2, 3, 7, 2026].forEach(seed => {
    const t = twinReshuffle(dl, seed), c = CORE.reshuffle(dl, seed);
    same(t.board, c.board, '种子 ' + seed + '：洗出的盘面逐格相同（第 ' + c.attempts + ' 次尝试成功，校验和 ' + CORE.hex32(CORE.boardHash(c.board)) + '）');
    const ts = t.board.slice().sort((a, b) => a - b), ds = dl.slice().sort((a, b) => a - b);
    check(J(ts) === J(ds), '种子 ' + seed + '：洗后盘面多重集与原盘相同');
    check(twinFind(t.board).cleared.length === 0 && twinMoves(t.board).length > 0, '种子 ' + seed + '：洗后无现成三连且至少 1 个合法步');
  });
  const r33041 = twinReshuffle(dl, 33041);
  check(r33041.attempts === 7 && CORE.hex32(twinHash(r33041.board)) === '0xe52efdf9' && twinMoves(r33041.board).length === 14, 'DEADLOCK_L2@33041：孪生第 7 次尝试成功，校验和 0xe52efdf9，14 个合法步');
  // 已有合法步的盘面：原样返回
  const live = twinNewBoard(1072).board;
  const tl = twinReshuffle(live, 33041), cl = CORE.reshuffle(live, 33041);
  same([tl.ok, tl.shuffled, tl.attempts, tl.board], [cl.ok, cl.shuffled, cl.attempts, cl.board], '已有合法步的盘面（种子 1072 初始盘）：孪生与内核都原样返回（shuffled=false / attempts=0）');
  // 退化盘面
  const mono = new Array(64).fill(3);
  const tm = twinReshuffle(mono, 1), cm = CORE.reshuffle(mono, 1);
  same([tm.ok, tm.shuffled, tm.attempts, tm.board], [cm.ok, cm.shuffled, cm.attempts, cm.board], '退化盘面（64 格全同）：孪生与内核都尝试 500 次后返回 ok:false 与原盘');
}

/* ---------- [11] 真实死局链：第 2 关 max 棋手第 4 步（孪生重放 vs data.verified.reshuffleExample） ---------- */
head('[11] 真实死局链复核：第 2 关 max 棋手前 4 步（孪生重放 vs data.verified.reshuffleExample）');
{
  const lv = DATA.LEVELS[1], ex = lv.verified.reshuffleExample;
  const nb = twinNewBoard(lv.seed);
  const board = nb.board, rng = nb.rng;
  const log = [];
  for (let step = 1; step <= ex.move; step++) {
    const moves = twinMoves(board);
    let pick = moves[0], best = -1;
    moves.forEach(mv => {
      const cb = board.slice();
      cb[mv.a] = board[mv.b]; cb[mv.b] = board[mv.a];
      const g = twinResolve(cb, rng.fork()).totalGain;
      if (g > best) { best = g; pick = mv; }
    });
    { const keep = board[pick.a]; board[pick.a] = board[pick.b]; board[pick.b] = keep; }
    const res = twinResolve(board, rng);
    let reshuffled = false, attempts = 0;
    if (twinMoves(board).length === 0) {
      const rr = twinReshuffle(board, (lv.seed + step * 7919) >>> 0);
      reshuffled = rr.ok && rr.shuffled; attempts = rr.attempts;
      for (let i = 0; i < 64; i++) board[i] = rr.board[i];
    }
    log.push({ step: step, a: pick.a, b: pick.b, gain: res.totalGain, chain: res.chainCount, reshuffled: reshuffled, attempts: attempts });
  }
  same(log.map(x => [x.a, x.b, x.gain]), [[51, 52, 75], [20, 21, 75], [53, 54, 75], [14, 22, 75]], '孪生重放前 4 步：依次走 (51,52)、(20,21)、(53,54)、(14,22)，每步都得 75 分（各含一段连锁 2）');
  same(log[3].reshuffled, true, '孪生重放第 4 步：结算后盘面无合法步 → 触发洗牌');
  same([log[3].attempts, log[3].step], [ex.attempts, ex.move], '孪生重放第 4 步：第 ' + ex.attempts + ' 次洗牌尝试成功 = data.verified.reshuffleExample.attempts');
  same([(lv.seed + ex.move * 7919) >>> 0, ex.seed], [ex.seed, 33041], '洗牌种子 = (1365 + 4 × 7919) mod 2³² = 33041 = data.verified');
  same(CORE.hex32(twinHash(board)), ex.afterHash, '孪生重放 4 步（含洗牌）后的盘面校验和 = data.verified.reshuffleExample.afterHash（' + ex.afterHash + '）');
  same(twinMoves(board).length, ex.legalAfter, '孪生重放 4 步后的合法步数 = data.verified.reshuffleExample.legalAfter（' + ex.legalAfter + '）');
  // 死局盘面本身的校验和
  same(CORE.hex32(twinHash(CHIPS.DEADLOCK_L2)), ex.deadlockHash, '手工死局常量 DEADLOCK_L2 的校验和 = data.verified.reshuffleExample.deadlockHash（' + ex.deadlockHash + '）');
}

/* ---------- [12] 对局过程中的合法步动态对账（第 2 关 max 棋手：每步走前走后的合法步列表） ---------- */
head('[12] 对局过程中的合法步动态对账（孪生 vs core，取样 3 关 × 首 6 步）');
{
  DATA.LEVELS.forEach((lv, ix) => {
    const s = CORE.createLevelState(DATA.LEVELS, ix);
    const nb = twinNewBoard(lv.seed);
    const tb = nb.board, trng = nb.rng;
    let expectScore = 0, expectResh = 0;
    for (let k = 0; k < 6; k++) {
      same(twinMoves(tb), CORE.findLegalMoves(s.board), '第 ' + lv.id + ' 关第 ' + (k + 1) + ' 步之前：合法步列表 孪生 = 内核（' + twinMoves(tb).length + ' 步）');
      // 内核：用 max 策略走一步
      const moves = CORE.findLegalMoves(s.board);
      let pick = moves[0], best = -1;
      moves.forEach(mv => { const g = CORE.previewGain(s.board, s.rng, mv.a, mv.b).gain; if (g > best) { best = g; pick = mv; } });
      const r = CORE.applyMove(s, pick.a, pick.b);
      // 孪生：同样走一步
      { const keep = tb[pick.a]; tb[pick.a] = tb[pick.b]; tb[pick.b] = keep; }
      const tRes = twinResolve(tb, trng);
      if (twinMoves(tb).length === 0) {
        const rr = twinReshuffle(tb, (lv.seed + (k + 1) * 7919) >>> 0);
        for (let i = 0; i < 64; i++) tb[i] = rr.board[i];
        if (rr.ok && rr.shuffled) expectResh += 1;
      }
      same([r.totalGain, r.chainCount, r.clearedTotal], [tRes.totalGain, tRes.chainCount, tRes.clearedTotal], '第 ' + lv.id + ' 关第 ' + (k + 1) + ' 步（' + J(pick) + '）：得分 / 连锁 / 清除数 孪生 = 内核（' + r.totalGain + ' 分 / ' + r.chainCount + ' 段）');
      same(s.board, tb, '第 ' + lv.id + ' 关第 ' + (k + 1) + ' 步之后：盘面逐格相同（校验和 ' + CORE.hex32(CORE.boardHash(s.board)) + '）');
      expectScore += r.totalGain;
      same(s.score, expectScore, '第 ' + lv.id + ' 关第 ' + (k + 1) + ' 步：内核 state.score 累计 = ' + expectScore + '（= 孪生逐步得分之和）');
      same([s.movesLeft, s.movesUsed, s.reshuffles], [lv.moves - (k + 1), k + 1, expectResh], '第 ' + lv.id + ' 关第 ' + (k + 1) + ' 步：剩余步数 / 已用步数 / 累计洗牌次数与孪生重放一致（洗牌 ' + expectResh + ' 次）');
    }
  });
}

/* ---------- 收尾 ---------- */
console.log('\n' + passed + ' independent checks passed');
