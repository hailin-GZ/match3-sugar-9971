'use strict';
/* ============================================================================
 * 糖霜星盘 · 基础断言 check.cjs（Node 内置模块，零第三方依赖）
 * 运行：node check.cjs
 * 覆盖：A 源码洁净度 / B PRNG 与校验和 / C 初始盘面 / D 连段识别（手工盘面）/
 *       E 交换与「换回」/ F 计分与倍率 / G 消除-下落-补位-连锁 / H 合法步·提示·死局洗牌 /
 *       I 关卡状态机 / J 三关参照对局与 data.js verified 对账 / K 素材不变量与交付文件 / L 性能
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const C = require('./core.js');
const D = require('./data.js');

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, '失败: ' + msg);
  passed++;
  console.log('  ok  ' + msg);
}
function eq(actual, expected, msg) {
  assert.strictEqual(actual, expected, '失败: ' + msg + '（实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）');
  passed++;
  console.log('  ok  ' + msg);
}
function deep(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, '失败: ' + msg + '（实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected) + '）');
  passed++;
  console.log('  ok  ' + msg);
}
function throws(fn, msg) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; }
  assert.ok(threw, '失败: ' + msg + '（应当抛错）');
  passed++;
  console.log('  ok  ' + msg);
}
function section(t) { console.log('\n[' + t + ']'); }
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const hex = C.hex32;

/* ------------------------------------------------------------------ *
 * 手工盘面工具：8 行 × 8 位数字字符串；LATIN 是「无连段、无合法步」的拉丁方阵底盘
 * ------------------------------------------------------------------ */
const LATIN_ROWS = ['01234501', '12345012', '23450123', '34501234', '45012345', '50123450', '01234501', '12345012'];
function toBoard(rows) { return rows.join('').split('').map(Number); }
function withEdits(rows, edits) {
  const a = toBoard(rows);
  Object.keys(edits).forEach(k => { a[Number(k)] = edits[k]; });
  return a;
}
function sortedCopy(b) { return b.slice().sort((x, y) => x - y); }

// 手工构造的盘面（每张都在下方 D 节逐项核对连段；构造思路见 brief.md「手工盘面」）
const B = {
  LATIN: toBoard(LATIN_ROWS),
  H3: withEdits(LATIN_ROWS, { 33: 5, 34: 5, 35: 5 }),                              // 第 4 行第 1–3 列：横向三连（糖 5）
  V3: withEdits(LATIN_ROWS, { 21: 1, 29: 1, 37: 1 }),                              // 第 5 列第 2–4 行：纵向三连（糖 1）
  H4_MID: withEdits(LATIN_ROWS, { 50: 3, 51: 3, 52: 3, 53: 3 }),                   // 第 6 行第 2–5 列：横向四连 → 两端 49、54
  H4_LEFT: withEdits(LATIN_ROWS, { 16: 4, 17: 4, 18: 4, 19: 4 }),                  // 第 2 行第 0–3 列：贴左边界四连 → 只有右端 20
  V4_TOP: withEdits(LATIN_ROWS, { 3: 2, 11: 2, 19: 2, 27: 2 }),                    // 第 3 列第 0–3 行：贴上边界四连 → 只有下端 35
  V4_MID: withEdits(LATIN_ROWS, { 18: 0, 26: 0, 34: 0, 42: 0 }),                   // 第 2 列第 2–5 行：纵向四连 → 两端 10、50
  H5: withEdits(LATIN_ROWS, { 9: 0, 10: 0, 11: 0, 12: 0, 13: 0 }),                 // 第 1 行第 1–5 列：横向五连 → 清空整行 8..15
  V6: withEdits(LATIN_ROWS, { 14: 2, 22: 2, 30: 2, 38: 2, 46: 2, 54: 2 }),         // 第 6 列第 1–6 行：纵向六连（≥5）→ 清空整列 6..62
  LSHAPE: withEdits(LATIN_ROWS, { 26: 1, 27: 1, 28: 1, 43: 1 }),                   // L 形：横三连 (3,2..4) + 竖三连 (3..5,3)，共 5 格
  TSHAPE: withEdits(LATIN_ROWS, { 17: 5, 18: 5, 19: 5, 34: 5 }),                   // T 形：横三连 (2,1..3) + 竖三连 (2..4,2)，共 5 格
  CROSS8: withEdits(LATIN_ROWS, { 24: 2, 25: 2, 26: 2, 27: 2, 28: 2, 29: 2, 30: 2, 31: 2, 4: 2, 12: 2, 20: 2, 36: 2, 44: 2, 52: 2, 60: 2 }), // 十字：第 3 行八连 + 第 4 列八连 → 15 格
  TWO_RUNS: withEdits(LATIN_ROWS, { 8: 3, 9: 3, 10: 3, 54: 5, 62: 5 }),            // 两段互不相干的连段：横三连 (1,0..2) + 竖三连 (5..7,6)
  H4_MERGE: withEdits(LATIN_ROWS, { 34: 1, 35: 1, 36: 1, 37: 1, 38: 5, 30: 5 }),   // 横向四连 (4,2..5) 的右端奖励格 38 恰好属于竖三连 (3..5,6)
  SWAP_A: withEdits(LATIN_ROWS, { 2: 0, 9: 0 }),                                   // 无现成连段；交换 (1, 9) 后第 0 行 0,1,2 凑成三连
  // 第 2 关参照对局第 4 步结算后的真实死局盘面（无连段、无合法步）
  DEADLOCK_L2: toBoard(['00141544', '45103314', '35241502', '31035323', '44521253', '01010412', '13554330', '23422334'])
};

/* ================================================================== */
section('A. 源码洁净度（无随机源、无时钟、无外链、无第三方）');
{
  const core = read('core.js');
  ok(!/Math\.random\s*\(/.test(core), 'core.js 不含 Math.random(');
  ok(!/Date\.now\s*\(|new Date\s*\(|performance\.now\s*\(/.test(core), 'core.js 不读取系统时钟');
  ok(!/\bfetch\s*\(|XMLHttpRequest|require\s*\(/.test(core), 'core.js 不发起网络请求、不 require 任何模块');
  const data = read('data.js');
  ok(!/Math\.random\s*\(/.test(data), 'data.js 不含 Math.random(');
  const html = read('index.html');
  ok(!/Math\.random\s*\(/.test(html), 'index.html 不含 Math.random(');
  ok(!/\bfetch\s*\(|XMLHttpRequest|@import|<link\b|@font-face/.test(html), 'index.html 无网络请求、无外链样式 / 字体');
  const urls = html.match(/https?:\/\/[^\s"'<>)]+/g) || [];
  ok(urls.length > 0 && urls.every(u => u === 'http://www.w3.org/2000/svg'), 'index.html 里仅有的 http 字样是 SVG 命名空间（' + urls.length + ' 处），没有任何资源外链');
  const standalone = read('standalone.html');
  ok(!/Math\.random\s*\(/.test(standalone), 'standalone.html 不含 Math.random(');
  ok(!/<script[^>]*\bsrc\s*=/.test(standalone), 'standalone.html 没有外部 script 引用');
  ok(/root\.CandyCore\s*=\s*factory\(\)/.test(standalone) && /root\.CANDY_DATA\s*=\s*factory\(\)/.test(standalone) && /CLEAR_MS/.test(standalone),
    'standalone.html 已内联 core.js（CandyCore）、data.js（CANDY_DATA）与界面脚本');
  const ui = read('index.html');
  ok(!/Date\.now\s*\(|performance\.now\s*\(|new Date\s*\(/.test(ui), 'index.html 不把系统时钟用于任何逻辑判断');
}

/* ================================================================== */
section('B. 确定性随机 createRng（mulberry32）与盘面校验和');
{
  eq(C.createRng(2026).next(), 0.45540769933722913, 'createRng(2026) 首个输出等于参考值 0.45540769933722913');
  const a = C.createRng(2026), b = C.createRng(2026), c = C.createRng(2027);
  const sa = [], sb = [], sc = [];
  for (let i = 0; i < 32; i++) { sa.push(a.next()); sb.push(b.next()); sc.push(c.next()); }
  ok(sa.every((v, i) => v === sb[i]), '同种子 2026 的随机流前 32 项逐项相同');
  ok(sa.some((v, i) => v !== sc[i]), '种子 2027 的随机流与 2026 不同');
  ok(sa.every(v => v >= 0 && v < 1), 'next() 输出全部落在 [0, 1)');
  const r = C.createRng(7);
  const ints = []; for (let i = 0; i < 500; i++) ints.push(r.int(6));
  ok(ints.every(v => Number.isInteger(v) && v >= 0 && v < 6), 'int(6) 连续 500 次都落在 0..5 的整数');
  ok(new Set(ints).size === 6, 'int(6) 连续 500 次覆盖全部 6 种取值');
  const r1 = C.createRng(99); r1.next(); r1.next(); r1.next();
  eq(C.createRng(99).clone().state(), C.createRng(99).state(), 'clone() 复制当前状态而非回到起点');
  const r2 = C.createRng(99); r2.next(); r2.next(); r2.next();
  eq(r1.state(), r2.state(), '同种子推进 3 步后的内部状态相同');
  const cl = r1.clone(); const x1 = r1.next(), x2 = cl.next();
  eq(x1, x2, 'clone() 之后的随机流与原流继续逐项相同，且互不影响');
  eq(C.boardHash(B.H3), 0xc81a60b0, 'B.H3 盘面校验和 = 0xc81a60b0');
  eq(C.boardHash(B.LATIN), 0xc94c11bb, 'B.LATIN 盘面校验和 = 0xc94c11bb');
  eq(C.boardHash(B.DEADLOCK_L2), 0x68556e31, '第 2 关死局盘面校验和 = 0x68556e31');
  eq(hex(0), '0x00000000', 'hex32(0) = 0x00000000');
  eq(hex(0xffffffff), '0xffffffff', 'hex32(0xffffffff) = 0xffffffff');
  ok(C.boardHash(B.H3.slice()) === C.boardHash(B.H3), '同一盘面两次求校验和结果一致');
  const alt = B.H3.slice(); alt[0] = (alt[0] + 1) % 6;
  ok(C.boardHash(alt) !== C.boardHash(B.H3), '改动任意一格，校验和随之改变');
  ok(C.areAdjacent(0, 1) && C.areAdjacent(1, 0) && C.areAdjacent(0, 8) && C.areAdjacent(8, 0), 'areAdjacent：左右 / 上下相邻为真（与顺序无关）');
  ok(!C.areAdjacent(0, 2) && !C.areAdjacent(0, 9) && !C.areAdjacent(7, 8) && !C.areAdjacent(5, 5) && !C.areAdjacent(0, 64) && !C.areAdjacent(-1, 0),
    'areAdjacent：隔一格、斜对角、同一格、越界均为假（7 与 8 跨行不算相邻）');
}

/* ================================================================== */
section('C. newBoard(seed)：8×8、无现成三连、固定种子可复现');
{
  D.LEVELS.forEach((lv) => {
    const nb = C.newBoard(lv.seed);
    ok(nb.board.length === 64 && nb.board.every(v => Number.isInteger(v) && v >= 0 && v < 6), '种子 ' + lv.seed + '：64 格全部是 0..5 的整数');
    ok(C.findMatches(nb.board).cleared.length === 0, '种子 ' + lv.seed + '：初始盘面没有任何三连（清除集合为空）');
    ok(nb.retries === 0, '种子 ' + lv.seed + '：一次填盘即得到合法盘面（retries = 0）');
    ok(C.findLegalMoves(nb.board).length > 0, '种子 ' + lv.seed + '：初始盘面至少有一个合法步（实测 ' + C.findLegalMoves(nb.board).length + ' 个）');
    ok(nb.rng instanceof Object && nb.rng.state() !== lv.seed >>> 0, '种子 ' + lv.seed + '：返回的 rng 已推进到填盘结束之后（可直接续用同一条随机流）');
    eq(hex(nb.hash), lv.verified.initialHash, '种子 ' + lv.seed + '：初始盘面校验和 = ' + lv.verified.initialHash);
    deep(nb.board, C.newBoard(lv.seed).board, '种子 ' + lv.seed + '：两次 newBoard 得到逐格相同的盘面');
    eq(C.newBoard(lv.seed).rng.state(), nb.rng.state(), '种子 ' + lv.seed + '：两次 newBoard 结束后的 rng 状态相同');
  });
  ok(JSON.stringify(C.newBoard(1072).board) !== JSON.stringify(C.newBoard(1365).board), '种子 1072 与 1365 的初始盘面不同');
  ok(C.newBoard(1072).hash !== C.newBoard(1073).hash, '种子 1072 与相邻种子 1073 的盘面校验和不同');
  // 批量：300 个连续种子全部无现成三连、全部有合法步
  let allClean = true, allPlayable = true;
  for (let s = 1; s <= 300; s++) {
    const nb = C.newBoard(s);
    if (C.findMatches(nb.board).cleared.length !== 0) allClean = false;
    if (C.findLegalMoves(nb.board).length === 0) allPlayable = false;
  }
  ok(allClean, '批量验证：种子 1..300 的初始盘面全部没有现成三连');
  ok(allPlayable, '批量验证：种子 1..300 的初始盘面全部至少有一个合法步');
  // 填盘拒绝规则白盒：第 0 行前两格相同是允许的（只有「凑成三连」才重抽），但前三格绝不相同
  let noFirstTriple = true;
  for (let s = 1; s <= 200; s++) {
    const b = C.newBoard(s).board;
    if (b[0] === b[1] && b[1] === b[2]) noFirstTriple = false;
  }
  ok(noFirstTriple, '批量验证：种子 1..200 的盘面首行前三格从不三连（重抽规则生效）');
  throws(() => C.createLevelState(D.LEVELS, 3), 'createLevelState 关卡下标越界（3）时抛错');
  throws(() => C.createLevelState(D.LEVELS, -1), 'createLevelState 关卡下标为负（-1）时抛错');
}

/* ================================================================== */
section('D. findMatches：三连 / 四连延展 / 五连横贯 / 重叠合并（手工盘面）');
{
  // 底盘：无连段、无合法步
  {
    const m = C.findMatches(B.LATIN);
    deep([m.runs.length, m.matched, m.cleared, m.extras], [0, [], [], []], 'LATIN 底盘：0 个连段、清除集合为空');
    eq(C.findLegalMoves(B.LATIN).length, 0, 'LATIN 底盘：0 个合法步');
    eq(C.hint(B.LATIN), null, 'LATIN 底盘：hint 返回 null');
  }
  // 横向三连
  {
    const m = C.findMatches(B.H3);
    eq(m.runs.length, 1, 'H3：恰好 1 个连段');
    const r = m.runs[0];
    deep([r.dir, r.type, r.len, r.kind, r.row, r.col], ['h', 5, 3, 'three', 4, 1], 'H3：横向、糖 5、长 3、档位 three、起点 (4,1)');
    deep(r.cells, [33, 34, 35], 'H3：连段格子 = 33,34,35');
    deep(r.extra, [], 'H3：三连没有奖励格');
    deep([m.matched, m.cleared, m.extras], [[33, 34, 35], [33, 34, 35], []], 'H3：matched = cleared = 33,34,35');
  }
  // 纵向三连
  {
    const m = C.findMatches(B.V3);
    eq(m.runs.length, 1, 'V3：恰好 1 个连段');
    const r = m.runs[0];
    deep([r.dir, r.type, r.len, r.kind, r.row, r.col], ['v', 1, 3, 'three', 2, 5], 'V3：纵向、糖 1、长 3、起点 (2,5)');
    deep(r.cells, [21, 29, 37], 'V3：连段格子 = 21,29,37');
  }
  // 横向四连（中段）：两端各延展 1 格
  {
    const m = C.findMatches(B.H4_MID);
    eq(m.runs.length, 1, 'H4_MID：恰好 1 个连段');
    const r = m.runs[0];
    deep([r.dir, r.type, r.len, r.kind, r.row, r.col], ['h', 3, 4, 'four', 6, 2], 'H4_MID：横向、糖 3、长 4、档位 four、起点 (6,2)');
    deep(r.cells, [50, 51, 52, 53], 'H4_MID：连段自身 4 格 = 50..53');
    deep(r.extra, [49, 54], 'H4_MID：四连延展的两格 = 49（左端）与 54（右端）');
    deep(m.cleared, [49, 50, 51, 52, 53, 54], 'H4_MID：清除集合 = 6 格（4 + 2 延展）');
    deep([m.matched, m.extras], [[50, 51, 52, 53], [49, 54]], 'H4_MID：matched 只含连段自身 4 格，extras = 2 个奖励格');
  }
  // 横向四连贴左边界：只有右端可延展
  {
    const m = C.findMatches(B.H4_LEFT);
    const r = m.runs[0];
    deep([r.dir, r.len, r.kind, r.row, r.col], ['h', 4, 'four', 2, 0], 'H4_LEFT：起点 (2,0) 的四连');
    deep(r.extra, [20], 'H4_LEFT：贴左边界时只有右端 1 个奖励格（20）');
    deep(m.cleared, [16, 17, 18, 19, 20], 'H4_LEFT：清除 5 格（4 + 1）');
  }
  // 纵向四连贴上边界
  {
    const m = C.findMatches(B.V4_TOP);
    const r = m.runs[0];
    deep([r.dir, r.len, r.row, r.col], ['v', 4, 0, 3], 'V4_TOP：起点 (0,3) 的纵向四连');
    deep(r.extra, [35], 'V4_TOP：贴上边界时只有下端 1 个奖励格（35）');
    deep(m.cleared, [3, 11, 19, 27, 35], 'V4_TOP：清除 5 格');
  }
  // 纵向四连（中段）
  {
    const m = C.findMatches(B.V4_MID);
    const r = m.runs[0];
    deep([r.dir, r.len, r.kind, r.row, r.col], ['v', 4, 'four', 2, 2], 'V4_MID：起点 (2,2) 的纵向四连');
    deep(r.cells, [18, 26, 34, 42], 'V4_MID：连段自身 = 18,26,34,42');
    deep(r.extra, [10, 50], 'V4_MID：上下两端各延展 1 格 = 10 与 50');
    deep(m.cleared, [10, 18, 26, 34, 42, 50], 'V4_MID：清除 6 格（升序）');
  }
  // 横向五连：清空整行（8 格）
  {
    const m = C.findMatches(B.H5);
    eq(m.runs.length, 1, 'H5：恰好 1 个连段');
    const r = m.runs[0];
    deep([r.dir, r.type, r.len, r.kind, r.row, r.col], ['h', 0, 5, 'five', 1, 1], 'H5：横向、糖 0、长 5、档位 five、起点 (1,1)');
    deep(r.cells, [9, 10, 11, 12, 13], 'H5：连段自身 5 格 = 9..13');
    deep(r.extra, [8, 14, 15], 'H5：横贯整行的其余 3 格 = 8,14,15');
    deep(m.cleared, [8, 9, 10, 11, 12, 13, 14, 15], 'H5：清除第 1 行整行 8 格（8..15）');
    ok(m.cleared.every(id => C.rowOf(id) === 1), 'H5：清除的 8 格全部位于同一行');
  }
  // 纵向六连（≥5 一律横贯整列）
  {
    const m = C.findMatches(B.V6);
    eq(m.runs.length, 1, 'V6：恰好 1 个连段');
    const r = m.runs[0];
    deep([r.dir, r.type, r.len, r.kind, r.row, r.col], ['v', 2, 6, 'five', 1, 6], 'V6：纵向、糖 2、长 6 → 档位 five（长 6 仍按五连档）');
    deep(r.cells, [14, 22, 30, 38, 46, 54], 'V6：连段自身 6 格 = 14,22,30,38,46,54');
    deep(r.extra, [6, 62], 'V6：整列的其余 2 格 = 6（第 0 行）与 62（第 7 行）');
    deep(m.cleared, [6, 14, 22, 30, 38, 46, 54, 62], 'V6：清除第 6 列整列 8 格');
    ok(m.cleared.every(id => C.colOf(id) === 6), 'V6：清除的 8 格全部位于同一列');
  }
  // L 形：横竖三连共享一格 → 5 格
  {
    const m = C.findMatches(B.LSHAPE);
    eq(m.runs.length, 2, 'LSHAPE：识别出 2 个连段（横向 + 纵向）');
    deep(m.runs.map(r => [r.dir, r.kind, r.len, r.row, r.col]), [['h', 'three', 3, 3, 2], ['v', 'three', 3, 3, 3]], 'LSHAPE：先横（3,2 起）后纵（3,3 起），均为三连');
    deep(m.matched, [26, 27, 28, 35, 43], 'LSHAPE：共享格 27 只计一次 → matched 5 格');
    deep(m.cleared, [26, 27, 28, 35, 43], 'LSHAPE：cleared 与 matched 相同（都无奖励格）');
  }
  // T 形
  {
    const m = C.findMatches(B.TSHAPE);
    eq(m.runs.length, 2, 'TSHAPE：识别出 2 个连段');
    deep(m.runs.map(r => [r.dir, r.len, r.row, r.col]), [['h', 3, 2, 1], ['v', 3, 2, 2]], 'TSHAPE：横三连 (2,1 起) 与竖三连 (2,2 起)');
    deep(m.matched, [17, 18, 19, 26, 34], 'TSHAPE：共享格 18 只计一次 → matched 5 格');
  }
  // 十字：第 3 行八连 + 第 4 列八连
  {
    const m = C.findMatches(B.CROSS8);
    eq(m.runs.length, 2, 'CROSS8：识别出 2 个连段');
    deep(m.runs.map(r => [r.dir, r.len, r.kind, r.row, r.col]), [['h', 8, 'five', 3, 0], ['v', 8, 'five', 0, 4]], 'CROSS8：横八连 (3,0 起) 与竖八连 (0,4 起)，档位均为 five');
    deep(m.matched, [4, 12, 20, 24, 25, 26, 27, 28, 29, 30, 31, 36, 44, 52, 60], 'CROSS8：matched = 行 ∪ 列 = 8 + 8 − 1 = 15 格（交点 28 只计一次）');
    deep(m.extras, [], 'CROSS8：两段都已横贯整线，没有额外奖励格');
    eq(m.cleared.length, 15, 'CROSS8：cleared 共 15 格');
  }
  // 两段互不相干的连段：顺序与并集
  {
    const m = C.findMatches(B.TWO_RUNS);
    eq(m.runs.length, 2, 'TWO_RUNS：识别出 2 个连段');
    deep(m.runs.map(r => [r.dir, r.type, r.row, r.col]), [['h', 3, 1, 0], ['v', 5, 5, 6]], 'TWO_RUNS：横三连（糖 3）在前、竖三连（糖 5）在后');
    deep(m.cleared, [8, 9, 10, 46, 54, 62], 'TWO_RUNS：两段并集按升序 = 8,9,10,46,54,62');
  }
  // 四连的奖励格恰好属于另一段连段：并集去重
  {
    const m = C.findMatches(B.H4_MERGE);
    eq(m.runs.length, 2, 'H4_MERGE：识别出 2 个连段（横向四连 + 纵向三连）');
    deep(m.runs.map(r => [r.dir, r.type, r.len, r.row, r.col]), [['h', 1, 4, 4, 2], ['v', 5, 3, 3, 6]], 'H4_MERGE：横向四连（糖 1）与纵向三连（糖 5）');
    deep(m.runs[0].extra, [33, 38], 'H4_MERGE：四连奖励格 = 33 与 38');
    deep(m.matched, [30, 34, 35, 36, 37, 38, 46], 'H4_MERGE：matched = 两段自身格子并集（38 同时是奖励格与竖连段格子）');
    deep(m.extras, [33], 'H4_MERGE：extras 只含不属于任何连段自身的 33（38 已是竖三连的格子）');
    deep(m.cleared, [30, 33, 34, 35, 36, 37, 38, 46], 'H4_MERGE：cleared = 8 格（4+2 + 3 − 1 重复）');
  }
  // findMatches 不修改盘面
  {
    const snapshot = B.H4_MERGE.slice();
    C.findMatches(B.H4_MERGE);
    deep(B.H4_MERGE, snapshot, 'findMatches 是纯函数：调用后盘面逐格不变');
  }
}

/* ================================================================== */
section('E. swap：相邻 + 换出三连才合法，否则原样「换回」');
{
  // 合法：SWAP_A 交换 (1, 9)
  {
    const b = B.SWAP_A.slice();
    eq(C.findMatches(b).cleared.length, 0, 'SWAP_A 初始盘面没有现成连段');
    const r = C.swap(b, 1, 9);
    eq(r.ok, true, 'SWAP_A：swap(1, 9) 合法（第 0 行三格同糖）');
    eq(b[1], 0, 'SWAP_A：交换后格 1 = 0（原格 9 的糖）');
    eq(b[9], 1, 'SWAP_A：交换后格 9 = 1（原格 1 的糖）');
    const m = C.findMatches(b);
    deep(m.matched, [0, 1, 2], 'SWAP_A：交换后新连段 = 第 0 行 0,1,2（包含格 1）');
    eq(r.reason, undefined, 'SWAP_A：合法交换不携带 reason');
  }
  // 合法且方向反过来也成立（三连只包含参数 b 的情况）
  {
    const b = B.SWAP_A.slice();
    const r = C.swap(b, 9, 1);
    eq(r.ok, true, 'SWAP_A：swap(9, 1) 反序调用同样合法（新三连包含参数 b = 1）');
  }
  // 非法：交换后无三连 → 换回
  {
    const b = B.SWAP_A.slice();
    const snap = b.slice();
    const r = C.swap(b, 0, 1);
    eq(r.ok, false, 'SWAP_A：swap(0, 1) 换不出三连 → 不合法');
    eq(r.reason, 'no-match', 'SWAP_A：不合法原因 = no-match');
    deep(b, snap, 'SWAP_A：不合法交换后盘面逐格不变（已换回）');
  }
  // 非法：盘面别处已有三连，但这次交换没有产生包含 a 或 b 的新连段 → 仍判不合法
  {
    const b = B.H3.slice();
    const snap = b.slice();
    const r = C.swap(b, 0, 1);
    eq(r.ok, false, 'H3：盘面别处已有三连，但 swap(0, 1) 与它无关 → 仍判不合法');
    eq(r.reason, 'no-match', 'H3：原因 = no-match（合法性只认包含被交换两格的连段）');
    deep(b, snap, 'H3：不合法交换后盘面不变');
  }
  // 非法：同种糖
  {
    const b = B.H3.slice();
    const snap = b.slice();
    const r = C.swap(b, 33, 34);
    eq(r.ok, false, 'H3：swap(33, 34) 两格同为糖 5 → 不合法（即使它们已在连段里）');
    eq(r.reason, 'same-piece', 'H3：原因 = same-piece');
    deep(b, snap, 'H3：同种糖交换后盘面不变');
  }
  // 非法：不相邻
  {
    const b = B.LATIN.slice();
    const snap = b.slice();
    deep([C.swap(b, 0, 2).reason, C.swap(b, 0, 9).reason, C.swap(b, 7, 8).reason, C.swap(b, 5, 5).reason],
      ['not-adjacent', 'not-adjacent', 'not-adjacent', 'not-adjacent'],
      '不相邻（隔一格 / 斜对角 / 跨行首尾 / 同一格）→ reason 均为 not-adjacent');
    deep([C.swap(b, -1, 0).reason, C.swap(b, 0, 64).reason, C.swap(b, 0.5, 1).reason, C.swap(b, '1', 2).reason],
      ['out-of-range', 'out-of-range', 'out-of-range', 'out-of-range'],
      '越界 / 非整数格子编号 → reason 均为 out-of-range');
    deep(b, snap, '上述 8 次非法交换后盘面逐格不变');
  }
  // isLegalSwap 与 swap 结论一致，且不改变盘面
  {
    const b = B.SWAP_A.slice();
    const snap = b.slice();
    eq(C.isLegalSwap(b, 1, 9), true, 'isLegalSwap(SWAP_A, 1, 9) = true');
    eq(C.isLegalSwap(b, 0, 1), false, 'isLegalSwap(SWAP_A, 0, 1) = false');
    eq(C.isLegalSwap(b, 33, 34), false, 'isLegalSwap：同种糖（此处盘面两格同为 0? 以盘面实际为准）判 false');
    eq(C.isLegalSwap(b, 0, 2), false, 'isLegalSwap：不相邻判 false');
    deep(b, snap, 'isLegalSwap 不修改盘面');
  }
}

/* ================================================================== */
section('F. 计分：连锁倍率与「.5 向上取整」');
{
  deep([C.chainMultiplier(0), C.chainMultiplier(1)], [{ num: 1, den: 1 }, { num: 1, den: 1 }], '连锁 0 / 1 的倍率 = 1/1');
  deep(C.chainMultiplier(2), { num: 3, den: 2 }, '连锁 2 的倍率 = 3/2（×1.5）');
  deep(C.chainMultiplier(3), { num: 2, den: 1 }, '连锁 3 的倍率 = 2/1（×2）');
  deep([C.chainMultiplier(4), C.chainMultiplier(5), C.chainMultiplier(9)], [{ num: 5, den: 2 }, { num: 5, den: 2 }, { num: 5, den: 2 }], '连锁 4 / 5 / 9 的倍率都是 5/2（×2.5）');
  // roundHalfUp：p/q 四舍五入、恰好 .5 向上
  const rhu = [[1, 2, 1], [3, 2, 2], [5, 2, 3], [4, 2, 2], [1, 3, 0], [2, 3, 1], [7, 10, 1], [10, 4, 3], [15, 10, 2], [25, 2, 13], [0, 3, 0], [9, 10, 1], [11, 10, 1]];
  rhu.forEach(([p, q, want]) => eq(C.roundHalfUp(p, q), want, 'roundHalfUp(' + p + ', ' + q + ') = ' + want));
  eq(C.roundHalfUp(10, 4), 3, 'roundHalfUp(10, 4)：2.5 → 3（.5 向上，不是银行家舍入的 2）');
  // gainFor 表
  const table = [
    [3, [30, 45, 60, 75, 75]],
    [4, [40, 60, 80, 100, 100]],
    [5, [50, 75, 100, 125, 125]],
    [6, [60, 90, 120, 150, 150]],
    [8, [80, 120, 160, 200, 200]],
    [15, [150, 225, 300, 375, 375]]
  ];
  table.forEach(([n, wants]) => {
    const got = [1, 2, 3, 4, 5].map(ch => C.gainFor(n, ch));
    deep(got, wants, 'gainFor：清 ' + n + ' 格 × 连锁 1..5 → ' + wants.join(' / '));
  });
  eq(C.gainFor(0, 1), 0, 'gainFor：清 0 格得 0 分');
  eq(C.gainFor(7, 2), 105, 'gainFor：清 7 格 × 连锁 2（×1.5）= 105（非整数倍也取整正确）');
  eq(C.gainFor(1, 2), 15, 'gainFor：清 1 格 × 连锁 2 = 15');
  eq(C.gainFor(1, 4), 25, 'gainFor：清 1 格 × 连锁 4（×2.5）= 25');
  let allInt = true;
  for (let n = 0; n <= 64; n++) for (let ch = 1; ch <= 8; ch++) {
    const g = C.gainFor(n, ch);
    if (!Number.isInteger(g) || g < 0) allInt = false;
    const manual = Math.floor((2 * 10 * n * C.chainMultiplier(ch).num + C.chainMultiplier(ch).den) / (2 * C.chainMultiplier(ch).den));
    if (g !== manual) allInt = false;
  }
  ok(allInt, 'gainFor 在 n = 0..64 × 连锁 1..8 共 520 组输入上全部为整数，且与 floor((2·10·n·num + den) / (2·den)) 逐项一致');
  ok(C.gainFor(3, 1) < C.gainFor(3, 2) && C.gainFor(3, 2) < C.gainFor(3, 3) && C.gainFor(3, 3) < C.gainFor(3, 4), '同格数下倍率严格递增：×1 < ×1.5 < ×2 < ×2.5');
  eq(C.gainFor(3, 4), C.gainFor(3, 7), '连锁 4 与连锁 7 的倍率相同（第 4 段起一律 ×2.5）');
}

/* ================================================================== */
section('G. resolve：消除 → 下落 → 补位 → 连锁（手工盘面 + 指定随机流种子）');
{
  // 无连段的盘面：什么都不做
  {
    const b = B.LATIN.slice();
    const rng = C.createRng(5);
    const s0 = rng.state();
    const r = C.resolve(b, rng);
    deep([r.chainCount, r.totalGain, r.clearedTotal, r.steps.length], [0, 0, 0, 0], '无连段盘面：resolve 返回 0 段连锁、0 分、0 格');
    deep(b, B.LATIN, '无连段盘面：棋盘逐格不变');
    eq(rng.state(), s0, '无连段盘面：rng 状态不被推进');
    eq(hex(C.boardHash(r.board)), '0xc94c11bb', '无连段盘面：返回值 board 即原盘');
  }

  // 单段：H3 + 种子 1 → 30 分
  {
    const b = B.H3.slice();
    const rng = C.createRng(1);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 1, 'H3@seed1：连锁 1 段');
    eq(r.steps.length, 1, 'H3@seed1：steps 长度 1');
    deep(r.steps.map(s => s.gain), [30], 'H3@seed1：得分 30');
    deep(r.steps[0].cleared, [33, 34, 35], 'H3@seed1：清除 33,34,35');
    deep(r.steps[0].clearedByType, [0, 0, 0, 0, 0, 3], 'H3@seed1：按糖种计数 = 糖 5 共 3 颗');
    eq(r.totalGain, 30, 'H3@seed1：totalGain = 30');
    eq(r.clearedTotal, 3, 'H3@seed1：clearedTotal = 3');
    eq(hex(C.boardHash(r.board)), '0xdf85989b', 'H3@seed1：终盘校验和 = 0xdf85989b');
    eq(hex(C.boardHash(b)), '0xdf85989b', 'H3@seed1：传入的 board 被原地更新为终盘');
    deep(r.steps[0].newPieces, [{ cell: 1, type: 3 }, { cell: 2, type: 0 }, { cell: 3, type: 3 }], 'H3@seed1：3 颗新糖按「列 1 → 列 2 → 列 3」顺序落在 (0,1)=3、(0,2)=0、(0,3)=3');
    const probe = C.createRng(1); probe.next(); probe.next(); probe.next();
    eq(rng.state(), probe.state(), 'H3@seed1：补 3 颗糖恰好消耗 3 次 rng.next()');
    eq(C.findMatches(r.board).cleared.length, 0, 'H3@seed1：终盘没有任何现成连段');
  }

  // 两段连锁：H3 + 种子 7 → 30 + 45 = 75
  {
    const b = B.H3.slice();
    const rng = C.createRng(7);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 2, 'H3@seed7：连锁 2 段');
    deep(r.steps.map(s => s.gain), [30, 45], 'H3@seed7：各段得分 30、45（第二段 ×1.5）');
    deep(r.steps.map(s => s.cleared), [[33, 34, 35], [0, 1, 2]], 'H3@seed7：第一段清 33,34,35；新糖在顶行凑成 0,1,2 的横向三连');
    deep(r.steps[1].clearedByType, [3, 0, 0, 0, 0, 0], 'H3@seed7：第二段清掉 3 颗糖 0');
    deep(r.clearedByType, [3, 0, 0, 0, 0, 3], 'H3@seed7：整步累计按糖种 = [3,0,0,0,0,3]');
    eq(r.totalGain, 75, 'H3@seed7：totalGain = 75');
    eq(hex(C.boardHash(r.board)), '0x353287e7', 'H3@seed7：终盘校验和 = 0x353287e7');
    eq(r.steps[1].multiplier.num + '/' + r.steps[1].multiplier.den, '3/2', 'H3@seed7：第二段倍率记为 3/2');
  }

  // 三段连锁：H3 + 种子 23 → 30 + 45 + 60 = 135（verify.cjs 也用它做逐步复算）
  {
    const b = B.H3.slice();
    const rng = C.createRng(23);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 3, 'H3@seed23：连锁 3 段');
    deep(r.steps.map(s => s.gain), [30, 45, 60], 'H3@seed23：各段得分 30、45、60（×1、×1.5、×2）');
    deep(r.steps.map(s => s.cleared), [[33, 34, 35], [0, 1, 2], [0, 1, 2]], 'H3@seed23：三段依次清 33,34,35 → 0,1,2 → 0,1,2');
    deep(r.steps.map(s => s.clearedByType), [[0, 0, 0, 0, 0, 3], [3, 0, 0, 0, 0, 0], [0, 3, 0, 0, 0, 0]], 'H3@seed23：三段分别清 3 颗糖 5、3 颗糖 0、3 颗糖 1');
    deep(r.steps.map(s => s.runs.map(x => x.dir + x.len + '@' + x.row + ',' + x.col)), [['h3@4,1'], ['h3@0,0'], ['h3@0,0']], 'H3@seed23：三段连段依次为 h3@(4,1)、h3@(0,0)、h3@(0,0)');
    deep(r.steps.map(s => s.newPieces), [
      [{ cell: 1, type: 0 }, { cell: 2, type: 0 }, { cell: 3, type: 3 }],
      [{ cell: 0, type: 1 }, { cell: 1, type: 1 }, { cell: 2, type: 1 }],
      [{ cell: 0, type: 3 }, { cell: 1, type: 5 }, { cell: 2, type: 4 }]
    ], 'H3@seed23：逐段补位记录（位置 + 糖种）与手算一致');
    deep(r.clearedByType, [3, 3, 0, 0, 0, 3], 'H3@seed23：整步累计按糖种 = [3,3,0,0,0,3]');
    deep([r.totalGain, r.clearedTotal], [135, 9], 'H3@seed23：totalGain = 135，clearedTotal = 9');
    eq(rng.state(), 3599190452, 'H3@seed23：resolve 后 rng 内部状态 = 3599190452（9 颗新糖 = 9 次取数）');
    eq(hex(C.boardHash(r.board)), '0xc2cbb3b4', 'H3@seed23：终盘校验和 = 0xc2cbb3b4');
    deep(r.board, toBoard(['35434501', '11235012', '22340123', '33451234', '44502345', '50123450', '01234501', '12345012']), 'H3@seed23：终盘逐格等于手算结果');
    eq(C.findMatches(r.board).cleared.length, 0, 'H3@seed23：终盘稳定（无连段）');

    // 下落结构（第一段）：afterClear 只有被清格子为 -1；afterFall 无空位；幸存糖相对顺序不变且沉底
    const st = r.steps[0];
    let afterClearOk = true;
    for (let i = 0; i < 64; i++) {
      if (st.cleared.indexOf(i) >= 0) { if (st.afterClear[i] !== -1) afterClearOk = false; }
      else if (st.afterClear[i] !== st.beforeClear[i]) afterClearOk = false;
    }
    ok(afterClearOk, 'H3@seed23 第一段：afterClear 恰好在 33,34,35 三格为 -1，其余 61 格与 beforeClear 相同');
    ok(st.afterFall.every(v => v >= 0 && v < 6), 'H3@seed23 第一段：afterFall 64 格全部有糖（无 -1 残留）');
    ok(st.beforeClear[35] === 5 && st.afterFall[3] === 3 && st.afterFall[11] === st.beforeClear[3] && st.afterFall[19] === st.beforeClear[11] && st.afterFall[27] === st.beforeClear[19] && st.afterFall[35] === st.beforeClear[27] && st.afterFall[43] === st.beforeClear[43],
      'H3@seed23 第一段：列 3 只清掉第 4 行的 1 格 → 原第 0–3 行（3,4,5,0）整体下移 1 格到第 1–4 行（格 11/19/27/35 依次 = 3/4/5/0），新糖 3 落在 (0,3)');
    let gravityOk = true;
    for (let c = 0; c < 8; c++) {
      const survivors = [];
      for (let rr = 0; rr < 8; rr++) { const id = rr * 8 + c; if (st.cleared.indexOf(id) < 0) survivors.push(st.beforeClear[id]); }
      const k = survivors.length;
      for (let j = 0; j < k; j++) if (st.afterFall[(8 - k + j) * 8 + c] !== survivors[j]) gravityOk = false;
      const fresh = st.newPieces.filter(p => (p.cell % 8) === c).sort((x, y) => y.cell - x.cell);
      if (fresh.length !== 8 - k) gravityOk = false;
      for (let j = 0; j < fresh.length; j++) {
        const row = 7 - k - j;                       // 补充顺序：从最低的空位向上
        if (fresh[j].cell !== row * 8 + c) gravityOk = false;
        if (st.afterFall[row * 8 + c] !== fresh[j].type) gravityOk = false;
      }
    }
    ok(gravityOk, 'H3@seed23 第一段：逐列核对「幸存糖保持上下顺序并沉到底部，新糖从最低空位向上依次填入」');
  }

  // 四段连锁：H3 + 种子 449 → 30 + 45 + 60 + 75 = 210（第 4 段倍率 ×2.5）
  {
    const b = B.H3.slice();
    const rng = C.createRng(449);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 4, 'H3@seed449：连锁 4 段');
    deep(r.steps.map(s => s.gain), [30, 45, 60, 75], 'H3@seed449：各段得分 30、45、60、75（第 4 段 ×2.5）');
    deep(r.steps.map(s => s.chain), [1, 2, 3, 4], 'H3@seed449：每段的 chain 序号 = 1,2,3,4');
    eq(r.totalGain, 210, 'H3@seed449：totalGain = 210');
    eq(rng.state(), 503953725, 'H3@seed449：resolve 后 rng 内部状态 = 503953725');
    eq(hex(C.boardHash(r.board)), '0xc0888662', 'H3@seed449：终盘校验和 = 0xc0888662');
    deep(r.steps[3].multiplier, { num: 5, den: 2 }, 'H3@seed449：第 4 段倍率记为 5/2');
  }

  // 带四连延展的三段连锁：H4_MID + 种子 82 → 60 + 45 + 60 = 165
  {
    const b = B.H4_MID.slice();
    const rng = C.createRng(82);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 3, 'H4_MID@seed82：连锁 3 段');
    deep(r.steps.map(s => s.clearedCount), [6, 3, 3], 'H4_MID@seed82：三段依次清除 6、3、3 格');
    deep(r.steps.map(s => s.matchedCount), [4, 3, 3], 'H4_MID@seed82：第一段连段自身只有 4 格（另 2 格是延展奖励）');
    deep(r.steps.map(s => s.gain), [60, 45, 60], 'H4_MID@seed82：各段得分 60（6 格×10）、45（×1.5）、60（×2）');
    deep(r.steps[0].cleared, [49, 50, 51, 52, 53, 54], 'H4_MID@seed82：第一段清 49..54 共 6 格');
    deep(r.steps[1].cleared, [3, 4, 5], 'H4_MID@seed82：第二段清顶行 3,4,5');
    deep(r.steps[2].cleared, [4, 5, 6], 'H4_MID@seed82：第三段清顶行 4,5,6');
    deep(r.clearedByType, [1, 1, 3, 7, 0, 0], 'H4_MID@seed82：累计按糖种计数 = [1,1,3,7,0,0]（奖励格 49=糖1、54=糖0 按各自糖种计）');
    deep([r.totalGain, r.clearedTotal], [165, 12], 'H4_MID@seed82：totalGain = 165，clearedTotal = 12');
    eq(hex(C.boardHash(r.board)), '0x5e79532c', 'H4_MID@seed82：终盘校验和 = 0x5e79532c');
  }

  // 带「四连 + 五连」的三段连锁：H4_MERGE + 种子 113 → 80 + 45 + 160 = 285
  {
    const b = B.H4_MERGE.slice();
    const rng = C.createRng(113);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 3, 'H4_MERGE@seed113：连锁 3 段');
    deep(r.steps.map(s => s.gain), [80, 45, 160], 'H4_MERGE@seed113：各段得分 80（8 格）、45、160（第 3 段 6 连横贯整行 8 格 ×2）');
    deep(r.steps[0].cleared, [30, 33, 34, 35, 36, 37, 38, 46], 'H4_MERGE@seed113：第一段清 8 格（横四连 + 延展 + 竖三连）');
    deep([r.steps[2].runs[0].len, r.steps[2].runs[0].kind, r.steps[2].clearedCount, r.steps[2].matchedCount], [6, 'five', 8, 6], 'H4_MERGE@seed113：第三段是长 6 的横连段（档位 five）→ 清空整行 8 格');
    deep(r.steps[2].cleared, [0, 1, 2, 3, 4, 5, 6, 7], 'H4_MERGE@seed113：第三段清第 0 行整行 0..7');
    deep([r.totalGain, r.clearedTotal], [285, 19], 'H4_MERGE@seed113：totalGain = 285，clearedTotal = 19');
    eq(hex(C.boardHash(r.board)), '0xceb48081', 'H4_MERGE@seed113：终盘校验和 = 0xceb48081');
  }

  // 十字八连 + 连锁：CROSS8 + 种子 11 → 150 + 75 + 100 = 325
  {
    const b = B.CROSS8.slice();
    const rng = C.createRng(11);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 3, 'CROSS8@seed11：连锁 3 段');
    deep(r.steps.map(s => s.clearedCount), [15, 5, 5], 'CROSS8@seed11：三段依次清除 15、5、5 格');
    deep(r.steps.map(s => s.gain), [150, 75, 100], 'CROSS8@seed11：三段得分 150、75（5 格×1.5）、100（5 格×2）');
    deep(r.steps[1].runs.map(x => [x.dir, x.len, x.kind, x.row, x.col]), [['h', 4, 'four', 0, 0]], 'CROSS8@seed11：第二段是一个贴左边界的横向四连（4 格 + 右端 1 格 = 5 格）');
    deep(r.clearedByType, [0, 0, 20, 4, 0, 1], 'CROSS8@seed11：累计按糖种 = [0,0,20,4,0,1]');
    deep([r.totalGain, r.clearedTotal], [325, 25], 'CROSS8@seed11：totalGain = 325，clearedTotal = 25');
    eq(hex(C.boardHash(r.board)), '0x6571bf03', 'CROSS8@seed11：终盘校验和 = 0x6571bf03');
  }

  // 四段连锁（L 形起手）：LSHAPE + 种子 8 → 50 + 45 + 60 + 75 = 230
  {
    const b = B.LSHAPE.slice();
    const rng = C.createRng(8);
    const r = C.resolve(b, rng);
    eq(r.chainCount, 4, 'LSHAPE@seed8：连锁 4 段');
    deep(r.steps.map(s => s.gain), [50, 45, 60, 75], 'LSHAPE@seed8：各段得分 50（L 形 5 格）、45、60、75');
    deep([r.totalGain, r.clearedTotal], [230, 14], 'LSHAPE@seed8：totalGain = 230，clearedTotal = 14');
    eq(r.steps[0].clearedCount, 5, 'LSHAPE@seed8：起手 L 形共享格只清一次 → 5 格');
    eq(hex(C.boardHash(r.board)), '0xdc984a97', 'LSHAPE@seed8：终盘校验和 = 0xdc984a97');
  }

  // 确定性：同盘同种子两次 resolve 逐字段相同；换种子第一步相同、后续不同
  {
    const run = seed => { const b = B.H3.slice(); const rng = C.createRng(seed); const r = C.resolve(b, rng); return { r, b, state: rng.state() }; };
    const a1 = run(23), a2 = run(23), a3 = run(24);
    eq(JSON.stringify(a1.r.steps), JSON.stringify(a2.r.steps), 'resolve(H3, 23) 两次调用：steps 全部字段逐项相同（含 beforeClear / afterClear / afterFall / newPieces）');
    deep(a1.b, a2.b, 'resolve(H3, 23) 两次调用：终盘逐格相同');
    eq(a1.state, a2.state, 'resolve(H3, 23) 两次调用：结束后的 rng 状态相同');
    deep(a1.r.steps[0].cleared, a3.r.steps[0].cleared, 'resolve(H3, 24)：第一步消除集合与种子 23 相同（第一步只由盘面决定）');
    ok(hex(C.boardHash(a3.r.board)) !== hex(C.boardHash(a1.r.board)), 'resolve(H3, 24)：终盘校验和与种子 23 不同（补位由种子决定）');
    ok(a3.r.steps.length >= 1, 'resolve(H3, 24)：至少完成第一段');
  }
}

/* ================================================================== */
section('H. 合法步枚举、提示与死局洗牌 reshuffle');
{
  // 顺序：行主序，先右邻后下邻
  {
    const moves = C.findLegalMoves(B.SWAP_A);
    ok(moves.length >= 1, 'SWAP_A：至少 1 个合法步');
    deep(C.hint(B.SWAP_A), moves[0], 'hint(SWAP_A) 等于枚举结果的第一步');
    let ordered = true;
    for (let i = 1; i < moves.length; i++) {
      const p = moves[i - 1], q = moves[i];
      const kp = p.a * 16 + (p.b - p.a), kq = q.a * 16 + (q.b - q.a);
      if (!(kp < kq)) ordered = false;
    }
    ok(ordered, 'findLegalMoves 严格按「a 升序；同一 a 先右邻 (b=a+1) 后下邻 (b=a+8)」排列（' + moves.length + ' 步）');
    ok(C.findLegalMoves(B.SWAP_A).every(mv => C.isLegalSwap(B.SWAP_A, mv.a, mv.b)), 'findLegalMoves 返回的每一步都通过 isLegalSwap');
    ok(moves.every(mv => C.areAdjacent(mv.a, mv.b)), 'findLegalMoves 返回的每一步两格都相邻');
  }
  // 三关初始盘面的提示
  D.LEVELS.forEach((lv) => {
    const st = C.createLevelState(D.LEVELS, D.LEVELS.indexOf(lv));
    const mv = C.hint(st.board);
    deep(mv, lv.verified.hint, '第 ' + lv.id + ' 关初始盘面：hint = ' + JSON.stringify(lv.verified.hint));
    eq(C.findLegalMoves(st.board).length, lv.verified.legalMoves, '第 ' + lv.id + ' 关初始盘面：合法步总数 = ' + lv.verified.legalMoves);
    ok(C.isLegalSwap(st.board, mv.a, mv.b), '第 ' + lv.id + ' 关：hint 给出的是真正合法的交换');
    const best = lv.verified.bestMove;
    const gains = C.findLegalMoves(st.board).map(m => C.previewGain(st.board, st.rng, m.a, m.b).gain);
    eq(C.previewGain(st.board, st.rng, best.a, best.b).gain, lv.verified.bestGain, '第 ' + lv.id + ' 关：最佳步 ' + JSON.stringify(best) + ' 的即时得分 = ' + lv.verified.bestGain);
    eq(Math.max.apply(null, gains), lv.verified.bestGain, '第 ' + lv.id + ' 关：最佳步的即时得分确实是全部合法步中的最大值（' + gains.length + ' 步逐一试算）');
    eq(gains[0], 30, '第 ' + lv.id + ' 关：hint 那一步的即时得分 = 30（提示只保证「能消三连」，不保证最优）');
  });
  // previewGain 不改动原盘与原 rng
  {
    const st = C.createLevelState(D.LEVELS, 0);
    const snap = st.board.slice(); const rs = st.rng.state();
    const pg = C.previewGain(st.board, st.rng, 50, 58);
    deep([pg.ok, pg.gain], [true, 375], 'previewGain(第 1 关初始盘, 50↔58) = 375 分');
    ok(pg.chainCount >= 1, 'previewGain 同时给出连锁段数（' + pg.chainCount + ' 段）');
    deep(st.board, snap, 'previewGain 不修改传入盘面');
    eq(st.rng.state(), rs, 'previewGain 不推进传入的 rng');
    deep(C.previewGain(st.board, st.rng, 0, 2), { ok: false, gain: 0, chainCount: 0 }, 'previewGain 对不相邻的两格返回 ok:false');
  }
  // 真实死局盘面（第 2 关第 4 步后）
  {
    const dl = B.DEADLOCK_L2.slice();
    deep([C.findMatches(dl).cleared.length, C.findLegalMoves(dl).length, C.hint(dl)], [0, 0, null], 'DEADLOCK_L2：无连段、0 合法步、hint 为 null');
  }
  // 洗牌
  {
    const dl = B.DEADLOCK_L2.slice();
    const snap = dl.slice();
    const r1 = C.reshuffle(dl, 33041);
    deep(dl, snap, 'reshuffle 不修改传入的盘面');
    deep([r1.ok, r1.shuffled, r1.attempts, r1.seed], [true, true, 7, 33041], 'reshuffle(DEADLOCK_L2, 33041)：第 7 次尝试成功（ok / shuffled / attempts / seed）');
    eq(hex(C.boardHash(r1.board)), '0xe52efdf9', 'reshuffle(DEADLOCK_L2, 33041)：洗后盘面校验和 = 0xe52efdf9');
    deep(sortedCopy(r1.board), sortedCopy(dl), '洗后盘面与原盘「多重集」完全相同（64 格糖种排序后逐项相等）');
    eq(C.findMatches(r1.board).cleared.length, 0, '洗后盘面没有现成三连');
    eq(C.findLegalMoves(r1.board).length, 14, '洗后盘面有 14 个合法步（≥ 1）');
    ok(C.isLegalSwap(r1.board, C.hint(r1.board).a, C.hint(r1.board).b), '洗后盘面的 hint 是合法交换');
    const r2 = C.reshuffle(dl, 33041);
    deep(r2.board, r1.board, '同种子 33041 再洗一次：得到逐格相同的盘面');
    ok(JSON.stringify(C.reshuffle(dl, 33042).board) !== JSON.stringify(r1.board), '换种子 33042：洗出的盘面不同');
    let allOk = true, maxAttempts = 0;
    for (let s = 1; s <= 40; s++) {
      const rr = C.reshuffle(dl, s);
      if (!rr.ok || !rr.shuffled || C.findLegalMoves(rr.board).length === 0 || C.findMatches(rr.board).cleared.length > 0) allOk = false;
      if (rr.attempts > maxAttempts) maxAttempts = rr.attempts;
      if (JSON.stringify(sortedCopy(rr.board)) !== JSON.stringify(sortedCopy(dl))) allOk = false;
    }
    ok(allOk, '种子 1..40 各洗一次：全部成功、都无现成三连、都有合法步、多重集守恒');
    ok(maxAttempts <= 40, '种子 1..40 的尝试次数最大值 = ' + maxAttempts + '（≤ 40，远小于上限 500）');
    // 已有合法步的盘面：原样返回
    const live = C.newBoard(1072).board;
    const liveCopy = live.slice();
    const r3 = C.reshuffle(live, 1);
    deep([r3.ok, r3.shuffled, r3.attempts], [true, false, 0], '对已有合法步的盘面调用 reshuffle：shuffled = false、attempts = 0');
    deep(r3.board, liveCopy, '对已有合法步的盘面：返回原盘副本');
    // LATIN 底盘也是死局，可正常洗出
    const r4 = C.reshuffle(B.LATIN, 2026);
    ok(r4.ok && r4.shuffled && C.findLegalMoves(r4.board).length > 0 && C.findMatches(r4.board).cleared.length === 0, 'LATIN 底盘（死局）用种子 2026 洗牌后：无现成三连且至少 1 个合法步');
    // 退化多重集：64 格全同 → 没有任何合法步，reshuffle 如实返回 ok:false 且不改盘面
    const mono = new Array(64).fill(3);
    deep([C.findLegalMoves(mono).length, C.hint(mono)], [0, null], '退化盘面（64 格全为糖 3）：无合法步、hint 为 null（同种糖交换不算合法步）');
    const r5 = C.reshuffle(mono, 1);
    deep([r5.ok, r5.shuffled, r5.attempts], [false, false, C.MAX_SHUFFLE_ATTEMPTS], '退化盘面 reshuffle：尝试 ' + C.MAX_SHUFFLE_ATTEMPTS + ' 次后如实返回 ok:false（不谎称成功）');
    deep(r5.board, mono, '退化盘面 reshuffle 失败时返回原盘副本');
  }
}

/* ================================================================== */
section('I. 关卡状态机：createLevelState / isWin / isLose / ratingFor / applyMove');
{
  // 初始状态
  {
    const s = C.createLevelState(D.LEVELS, 0);
    deep([s.levelIndex, s.levelId, s.name, s.seed], [0, 1, '霜降初试', 1072], '第 1 关状态：下标 0、id 1、名称「霜降初试」、种子 1072');
    deep([s.score, s.movesLeft, s.movesTotal, s.movesUsed, s.status, s.rating], [0, 20, 20, 0, 'playing', 0], '第 1 关初始：0 分、20 步、进行中、0 星');
    deep([s.target, s.collect, s.starScores], [1200, null, [1200, 1500, 1800]], '第 1 关初始：目标 1200、无收集目标、星评门槛 [1200,1500,1800]');
    deep(s.collected, [0, 0, 0, 0, 0, 0], '第 1 关初始：六种糖的收集计数均为 0');
    eq(hex(s.initialHash), '0x198e8d5b', '第 1 关初始盘面校验和 = 0x198e8d5b');
    eq(C.boardHash(s.board), s.initialHash, '第 1 关状态里的 board 与 initialHash 对应同一盘面');
    eq(C.findMatches(s.board).cleared.length, 0, '第 1 关初始盘面没有现成三连');
    const s2 = C.createLevelState(D.LEVELS, 1);
    deep([s2.levelId, s2.seed, s2.movesTotal, s2.target, s2.collect], [2, 1365, 18, 1800, { type: 1, need: 12 }], '第 2 关初始：种子 1365、18 步、目标 1800、收集目标 = 蜜橘糖（糖 1）12 颗');
    ok(s2.collect !== D.LEVELS[1].collect, '第 2 关状态的 collect 是副本（不与 data.js 共享引用）');
    const s3 = C.createLevelState(D.LEVELS, 2);
    deep([s3.levelId, s3.seed, s3.movesTotal, s3.target, s3.collect, s3.starScores], [3, 1046, 16, 2000, null, [2000, 2500, 3000]], '第 3 关初始：种子 1046、16 步、目标 2000、无收集目标、星评门槛 [2000,2500,3000]');
    eq(hex(s3.initialHash), '0x1e8d9972', '第 3 关初始盘面校验和 = 0x1e8d9972');
  }
  // 纯函数判定
  {
    const s = C.createLevelState(D.LEVELS, 0);
    s.score = 1199; s.movesLeft = 0;
    deep([C.isWin(s), C.isLose(s), C.ratingFor(s)], [false, true, 0], '第 1 关：1199 分 + 步数用尽 → 未达标、判负、0 星');
    s.score = 1200;
    deep([C.isWin(s), C.isLose(s), C.ratingFor(s)], [true, false, 1], '第 1 关：恰好 1200 分 → 达标（不判负）、1 星');
    s.movesLeft = 5;
    deep([C.isWin(s), C.isLose(s), C.ratingFor(s)], [true, false, 1], '第 1 关：1200 分且还有 5 步 → 已达标但不判负，星评 1 星');
    s.score = 1499; eq(C.ratingFor(s), 1, '第 1 关：1499 分 → 1 星（距 2★ 差 1 分）');
    s.score = 1500; eq(C.ratingFor(s), 2, '第 1 关：恰好 1500 分 → 2 星');
    s.score = 1799; eq(C.ratingFor(s), 2, '第 1 关：1799 分 → 2 星');
    s.score = 1800; eq(C.ratingFor(s), 3, '第 1 关：恰好 1800 分 → 3 星');
    s.score = 9999; eq(C.ratingFor(s), 3, '第 1 关：9999 分 → 仍是 3 星（封顶）');
    s.score = 1100; s.movesLeft = 3;
    deep([C.isWin(s), C.isLose(s), C.ratingFor(s)], [false, false, 0], '第 1 关：1100 分且还有 3 步 → 未达标、未判负、0 星');

    const s2 = C.createLevelState(D.LEVELS, 1);
    s2.score = 1800; s2.collected[1] = 11;
    deep([C.isWin(s2), C.ratingFor(s2)], [false, 0], '第 2 关：1800 分但蜜橘糖只清 11 颗 → 未达标、0 星');
    s2.collected[1] = 12;
    deep([C.isWin(s2), C.ratingFor(s2)], [true, 1], '第 2 关：1800 分 + 蜜橘糖 12 颗 → 达标、1 星');
    s2.collected[0] = 99; s2.collected[2] = 99;
    s2.score = 2600;
    deep([C.isWin(s2), C.ratingFor(s2)], [true, 2], '第 2 关：其他糖种清得再多也不算数；2600 分 → 2 星（3★ 门槛 2700）');
    s2.collected[1] = 5;
    deep([C.isWin(s2), C.isLose(s2), C.ratingFor(s2)], [false, false, 0], '第 2 关：2600 分但蜜橘糖被改成 5 颗 → 未达标（两个条件缺一不可）');
    s2.movesLeft = 0;
    deep([C.isWin(s2), C.isLose(s2)], [false, true], '第 2 关：步数用尽且收集未达标 → 判负');
  }
  // applyMove：非法操作不改动任何状态
  {
    const s = C.createLevelState(D.LEVELS, 0);
    const snapBoard = s.board.slice(), snapRng = s.rng.state();
    const r1 = C.applyMove(s, 2, 5);
    deep([r1.ok, r1.reason], [false, 'not-adjacent'], 'applyMove(2, 5)：不相邻 → ok:false / not-adjacent');
    const r0 = C.applyMove(s, 0, 1);
    deep([r0.ok, r0.reason], [false, 'same-piece'], 'applyMove(0, 1)：两格同为糖 0 → ok:false / same-piece');
    // 找一个「相邻、糖种不同、但换不出三连」的对
    let a = -1;
    for (let i = 0; i < 64 && a < 0; i++) {
      if (i % 8 < 7 && s.board[i] !== s.board[i + 1] && !C.isLegalSwap(s.board, i, i + 1)) a = i;
    }
    ok(a >= 0, '第 1 关初始盘面存在「相邻、不同糖、换不出三连」的格子对（用于验证换回）');
    const r2 = C.applyMove(s, a, a + 1);
    deep([r2.ok, r2.reason], [false, 'no-match'], 'applyMove(' + a + ', ' + (a + 1) + ')：相邻但换不出三连 → ok:false / no-match');
    deep([s.score, s.movesLeft, s.movesUsed, s.status, s.chainMax, s.lastGain], [0, 20, 0, 'playing', 0, 0], '三次非法操作后：分数 / 步数 / 状态全部保持初始值');
    deep(s.board, snapBoard, '两次非法操作后：盘面逐格不变（换回）');
    eq(s.rng.state(), snapRng, '两次非法操作后：rng 状态不变');
  }
  // applyMove：合法一步的全量核对（第 1 关初始盘面，走提示步 2↔10）
  {
    const s = C.createLevelState(D.LEVELS, 0);
    const rngBefore = s.rng.state();
    const r = C.applyMove(s, 2, 10);
    eq(r.ok, true, 'applyMove(2, 10)：提示步合法');
    deep([r.a, r.b], [2, 10], 'applyMove 返回值带回本次交换的格子编号');
    eq(r.steps.length, r.chainCount, '返回值 steps 长度 = 连锁段数');
    eq(r.totalGain, r.steps.reduce((acc, st) => acc + st.gain, 0), '本次得分 = 各段得分之和（' + r.steps.map(x => x.gain).join(' + ') + ' = ' + r.totalGain + '）');
    eq(r.clearedTotal, r.steps.reduce((acc, st) => acc + st.clearedCount, 0), '本次清除格数 = 各段清除格数之和（' + r.clearedTotal + '）');
    deep([s.score, s.movesLeft, s.movesUsed, s.lastGain], [r.totalGain, 19, 1, r.totalGain], '落子后：分数 = totalGain、movesLeft 20→19、movesUsed = 1、lastGain 同步');
    eq(s.chainMax, r.chainCount, 'state.chainMax 记录本步的连锁段数（' + r.chainCount + ' 段）');
    eq(r.clearedByType.reduce((x, y) => x + y, 0), r.clearedTotal, 'clearedByType 六项之和 = 本次清除总格数');
    const typeSum = [0, 0, 0, 0, 0, 0];
    r.steps.forEach(st => st.clearedByType.forEach((n, t) => { typeSum[t] += n; }));
    deep(r.clearedByType, typeSum, '返回值 clearedByType = 各段 clearedByType 之和');
    const collectedSum = s.collected.reduce((x, y) => x + y, 0);
    eq(collectedSum, r.clearedTotal, 'state.collected 六项累计之和 = 本次 clearedTotal');
    ok(s.rng.state() !== rngBefore, '落子后 rng 已推进（补位消耗）');
    eq(C.findMatches(s.board).cleared.length, 0, '落子结算后盘面稳定（无现成三连）');
    ok(C.hasLegalMove(s.board), '落子结算后（必要时洗牌）盘面至少还有 1 个合法步');
    deep([s.status, r.status, s.rating], ['playing', 'playing', 0], '还有 19 步 → 状态仍为 playing');
  }
  // applyMove：第 2 关参照棋手（max）第 4 步触发死局洗牌
  {
    const x = D.LEVELS[1].verified.reshuffleExample;
    const s = C.createLevelState(D.LEVELS, 1);
    let last = null;
    for (let k = 1; k <= x.move; k++) {
      const moves = C.findLegalMoves(s.board);
      let pick = moves[0], best = -1;
      for (const mv of moves) {
        const pg = C.previewGain(s.board, s.rng, mv.a, mv.b);
        if (pg.gain > best) { best = pg.gain; pick = mv; }
      }
      last = C.applyMove(s, pick.a, pick.b);
    }
    deep([last.a, last.b], [x.pick.a, x.pick.b], '第 2 关 max 棋手第 4 步选择 ' + JSON.stringify(x.pick));
    deep([last.totalGain, last.chainCount], [x.gain, 2], '第 4 步得分 ' + x.gain + '、连锁 2 段');
    deep(last.reshuffle, { checked: true, shuffled: true, ok: true, attempts: x.attempts, seed: x.seed },
      '第 4 步结算后盘面死局 → 洗牌：种子 ' + x.seed + '（= (1365 + 4 × 7919) mod 2³²）、第 ' + x.attempts + ' 次尝试成功');
    deep([s.reshuffles, s.movesLeft, s.score], [1, 14, 300], '第 4 步后：reshuffles = 1、movesLeft = 14、score = 300');
    eq(hex(C.boardHash(s.board)), x.afterHash, '洗牌后 state.board 校验和 = ' + x.afterHash + '（= 独立调用 reshuffle 的结果）');
    eq(C.findLegalMoves(s.board).length, x.legalAfter, '洗牌后合法步数 = ' + x.legalAfter);
  }
  // 打满一关：min 棋手（最差）在第 1 关失败
  {
    const s = C.createLevelState(D.LEVELS, 0);
    const r = C.autoPlay(s, 'min');
    deep([r.status, r.score, r.rating, r.movesUsed, r.movesLeft], ['lost', 690, 0, 20, 0], '第 1 关 min 棋手：20 步打完 690 分 → lost、0 星');
    deep([C.isWin(s), C.isLose(s)], [false, true], '失败终局：isWin = false、isLose = true');
    const after = C.applyMove(s, 50, 58);
    deep([after.ok, after.reason], [false, 'not-playing'], '对已结束的关卡再落子 → ok:false / not-playing');
    deep([s.score, s.movesLeft, s.movesUsed], [690, 0, 20], 'not-playing 的落子不改变任何计数');
  }
  // 打满一关：max 棋手（参照）第 1 关通关
  {
    const s = C.createLevelState(D.LEVELS, 0);
    const r = C.autoPlay(s, 'max');
    deep([r.status, r.score, r.rating, s.status, s.rating], ['won', 2605, 3, 'won', 3], '第 1 关 max 棋手：2605 分 → won、3 星');
    deep([C.isWin(s), C.isLose(s)], [true, false], '通关终局：isWin = true、isLose = false（即使 movesLeft = 0）');
    const after = C.applyMove(s, 50, 58);
    deep([after.ok, after.reason], [false, 'not-playing'], '通关后对局锁定：再落子返回 not-playing');
  }
  // 第 2 关：只满足分数不满足收集 → lost；只满足收集不满足分数 → lost
  {
    const s = C.createLevelState(D.LEVELS, 1);
    const r = C.autoPlay(s, 'first');
    deep([r.status, r.score, r.rating], ['lost', 675, 0], '第 2 关 first 棋手：675 分、蜜橘糖 6 颗 → 两项都没达标 → lost');
    eq(r.collected[1], 6, '第 2 关 first 棋手：蜜橘糖只清到 6 颗（< 12）');
  }
}

/* ================================================================== */
section('J. 三关参照对局：4 种确定性棋手 × 3 关 = 12 局，与 data.js verified 逐项对账');
{
  const policies = ['max', 'first', 'last', 'min'];
  const policyName = { max: 'max（即时得分最大，参照棋手）', first: 'first（照 hint 走，只会跟提示）', last: 'last（行主序最后一步）', min: 'min（即时得分最小，最差棋手）' };
  D.LEVELS.forEach((lv, ix) => {
    policies.forEach((p) => {
      const v = lv.verified.runs[p];
      const s = C.createLevelState(D.LEVELS, ix);
      const r = C.autoPlay(s, p);
      eq(r.policy, p, '第 ' + lv.id + ' 关 ' + p + '：autoPlay 回显策略名');
      eq(r.movesUsed, lv.moves, '第 ' + lv.id + ' 关 ' + p + '：恰好打满 ' + lv.moves + ' 步');
      eq(r.log.length, lv.moves, '第 ' + lv.id + ' 关 ' + p + '：逐步 log 长度 = ' + lv.moves);
      eq(r.movesLeft, 0, '第 ' + lv.id + ' 关 ' + p + '：结束时剩余步数 = 0');
      eq(r.score, v.score, '第 ' + lv.id + ' 关 ' + p + '：总分 ' + v.score + ' = data.verified');
      eq(r.status, v.status, '第 ' + lv.id + ' 关 ' + p + '：结果 ' + v.status + ' = data.verified');
      eq(r.rating, v.rating, '第 ' + lv.id + ' 关 ' + p + '：星评 ' + v.rating + '★ = data.verified');
      eq(r.chainMax, v.chainMax, '第 ' + lv.id + ' 关 ' + p + '：最高连锁 ' + v.chainMax + ' 段 = data.verified');
      eq(r.reshuffles, v.reshuffles, '第 ' + lv.id + ' 关 ' + p + '：死局洗牌次数 ' + v.reshuffles + ' = data.verified');
      deep(r.collected, v.collected, '第 ' + lv.id + ' 关 ' + p + '：六种糖收集计数 = [' + v.collected.join(',') + '] = data.verified');
      eq(r.log.reduce((acc, x) => acc + x.gain, 0), r.score, '第 ' + lv.id + ' 关 ' + p + '：逐步得分之和 = 总分（' + r.score + '）');
    });
    // 同一策略重跑一次，结果逐项相同（确定性）
    const a = C.autoPlay(C.createLevelState(D.LEVELS, ix), 'max');
    const b = C.autoPlay(C.createLevelState(D.LEVELS, ix), 'max');
    eq(JSON.stringify(a.log), JSON.stringify(b.log), '第 ' + lv.id + ' 关：max 棋手重跑一次，逐步 log 逐项相同');
    // 局面性质
    const v = lv.verified.runs;
    ok(v.max.score > v.first.score && v.first.score > v.min.score, '第 ' + lv.id + ' 关：参照棋手得分 ' + v.max.score + ' > 跟提示棋手 ' + v.first.score + ' > 最差棋手 ' + v.min.score);
    if (ix === 0) ok(v.first.score === lv.target && v.first.rating === 1, '第 1 关：只会照提示走（first）恰好 ' + lv.target + ' 分压线过关 → 1 星（入门关允许跟提示过关）');
    else ok(v.first.score < lv.target, '第 ' + lv.id + ' 关：只会照提示走（first）拿不到目标分 ' + lv.target + '（实际 ' + v.first.score + '）→ 必须自己判断高收益步');
  });
  // 各关的「边界事实」
  {
    const l1 = D.LEVELS[0].verified.runs;
    deep([l1.first.score, l1.first.rating, l1.first.status], [1200, 1, 'won'], '第 1 关 first 棋手恰好 1200 分压线通关：得分 === 目标分 === 1★ 门槛 → 1 星');
    eq(l1.first.score, D.LEVELS[0].target, '第 1 关：first 棋手得分恰好等于目标分（≥ 判定为达标）');
    const l2 = D.LEVELS[1].verified.runs;
    deep([l2.max.score, l2.max.rating], [2670, 2], '第 2 关 max 棋手 2670 分 → 2 星（距 3★ 门槛 2700 差 30 分）');
    eq(l2.max.collected[1], 26, '第 2 关 max 棋手清掉 26 颗蜜橘糖（≥ 12，收集目标达成）');
    deep([l2.max.collected[1] >= D.LEVELS[1].collect.need, l2.first.collected[1] >= D.LEVELS[1].collect.need], [true, false], '第 2 关：max 收够 12 颗（26 颗）；first 只收到 6 颗');
    deep([l2.first.score >= 1800, l2.first.collected[1] >= 12], [false, false], '第 2 关 first 棋手：得分 675 与蜜橘糖 6 颗两项均未达标');
    const l3 = D.LEVELS[2].verified.runs;
    deep([l3.max.score, l3.max.rating], [2500, 2], '第 3 关 max 棋手恰好 2500 分 → 2 星（正好踩在 2★ 门槛上）');
    deep([l3.first.rating, l3.last.rating, l3.min.rating], [0, 0, 0], '第 3 关：first / last / min 三种棋手全部 0 星（目标 2000 分只有参照棋手够得到）');
    eq(D.LEVELS[0].verified.runs.last.chainMax, 7, '第 1 关 last 棋手曾打出 7 段连锁（真实对局里连锁可以很长）');
  }
  // 第 2 关第 4 步死局盘面复核
  {
    const x = D.LEVELS[1].verified.reshuffleExample;
    const s = C.createLevelState(D.LEVELS, 1);
    for (let k = 1; k < x.move; k++) {
      const moves = C.findLegalMoves(s.board);
      let pick = moves[0], best = -1;
      for (const mv of moves) {
        const pg = C.previewGain(s.board, s.rng, mv.a, mv.b);
        if (pg.gain > best) { best = pg.gain; pick = mv; }
      }
      C.applyMove(s, pick.a, pick.b);
    }
    const b4 = s.board.slice(); const r4 = s.rng.clone();
    const sw4 = C.swap(b4, x.pick.a, x.pick.b);
    eq(sw4.ok, true, '第 2 关：max 棋手第 4 步 swap(' + x.pick.a + ', ' + x.pick.b + ') 合法');
    const res4 = C.resolve(b4, r4);
    deep([res4.totalGain, res4.chainCount], [x.gain, 2], '第 4 步 resolve：75 分、连锁 2 段');
    eq(hex(C.boardHash(b4)), x.deadlockHash, '第 4 步 resolve 之后的死局盘面校验和 = ' + x.deadlockHash);
    eq(C.boardHash(b4), 0x68556e31, '死局盘面校验和（十进制）= 1750429233 → 0x68556e31');
    deep(b4, B.DEADLOCK_L2, '第 4 步 resolve 之后的盘面逐格等于手工常量 B.DEADLOCK_L2');
    eq(C.findLegalMoves(b4).length, 0, '第 4 步 resolve 之后：合法步数 = 0（死局）');
    eq(C.findMatches(b4).cleared.length, 0, '死局盘面同时也没有现成三连（稳定但无路可走）');
    const rr = C.reshuffle(b4, x.seed);
    deep([rr.attempts, hex(C.boardHash(rr.board)), C.findLegalMoves(rr.board).length], [x.attempts, x.afterHash, x.legalAfter], '对死局盘面调用 reshuffle(' + x.seed + ')：attempts / 校验和 / 合法步数 与 data.verified 一致');
    eq(x.seed, (D.LEVELS[1].seed + x.move * C.SHUFFLE_STRIDE) >>> 0, '洗牌种子 = (1365 + 4 × 7919) mod 2³² = ' + x.seed);
  }
}

/* ================================================================== */
section('K. 素材不变量（data.js ↔ core.js）与交付文件');
{
  // 糖种
  eq(D.GEMS.length, 6, 'GEMS 共 6 种糖');
  deep(D.GEMS.map(g => g.id), [0, 1, 2, 3, 4, 5], 'GEMS id 依次为 0..5');
  eq(new Set(D.GEMS.map(g => g.key)).size, 6, 'GEMS 的 key 两两不同');
  eq(new Set(D.GEMS.map(g => g.name)).size, 6, 'GEMS 的中文名两两不同');
  eq(new Set(D.GEMS.map(g => g.color)).size, 6, 'GEMS 的主色两两不同（颜色不是唯一区分通道，但也不能撞色）');
  eq(new Set(D.GEMS.map(g => g.shape)).size, 6, 'GEMS 的形状两两不同（形状 + 颜色双通道区分）');
  ok(D.GEMS.every(g => /^#[0-9a-f]{6}$/i.test(g.color) && /^#[0-9a-f]{6}$/i.test(g.light) && /^#[0-9a-f]{6}$/i.test(g.dark)), 'GEMS 的 color / light / dark 都是 6 位十六进制色值');
  ok(D.GEMS.every(g => typeof g.note === 'string' && g.note.length >= 6), 'GEMS 每种糖都有一句说明文案');
  const html = read('index.html');
  ok(D.GEMS.every(g => html.indexOf(g.color) >= 0), 'index.html 的图标雪碧图里出现了 GEMS 全部 6 个主色（图标配色与素材一致）');
  ok(D.GEMS.every(g => html.indexOf('id="gem-' + g.id + '"') >= 0), 'index.html 定义了 6 个 <symbol id="gem-0..5">');
  eq(D.LEVELS[1].collect.type, 1, '第 2 关的收集目标是糖 1（蜜橘糖）');
  eq(D.LEVELS[1].collect.type, D.GEMS[1].id, '第 2 关收集目标的糖种 id 与 GEMS[1] 对应');

  // 规则常量 ↔ 内核常量
  const R = D.RULES;
  deep([R.size, R.types, R.minRun, R.baseScore], [C.SIZE, C.TYPES, C.MIN_RUN, C.BASE_SCORE], 'RULES 的盘面尺寸 / 糖种数 / 最短连段 / 基础分 与 core.js 常量一致（8 / 6 / 3 / 10）');
  eq(R.fourRunExtend, C.FOUR_LEN - C.MIN_RUN, 'RULES.fourRunExtend（四连两端各延展格数）= 1，与 core.js 的 FOUR_LEN − MIN_RUN 一致');
  eq(R.fiveRunSweep, C.FIVE_LEN === 5, 'RULES.fiveRunSweep = true，对应 core.js 的五连横贯（FIVE_LEN = 5）');
  eq(R.shuffleStride, C.SHUFFLE_STRIDE, 'RULES.shuffleStride = core.SHUFFLE_STRIDE（7919）');
  eq(R.maxShuffleAttempts, C.MAX_SHUFFLE_ATTEMPTS, 'RULES.maxShuffleAttempts = core.MAX_SHUFFLE_ATTEMPTS（500）');
  eq(R.roundMode, 'half-up', 'RULES.roundMode 声明为 half-up（四舍五入、.5 向上）');
  deep(R.chainMultipliers.map(m => [m.chain, m.num, m.den]), [[1, 1, 1], [2, 3, 2], [3, 2, 1], [4, 5, 2]], 'RULES.chainMultipliers 四档有理数 = 1/1、3/2、2/1、5/2');
  R.chainMultipliers.forEach(m => deep(C.chainMultiplier(m.chain), { num: m.num, den: m.den }, 'RULES.chainMultipliers 的连锁 ' + m.chain + ' 档与 core.chainMultiplier(' + m.chain + ') 一致'));
  deep([R.clearSizes.three, R.clearSizes.fourMax, R.clearSizes.five], [3, 6, 8], 'RULES.clearSizes：三连 3 格、四连至多 6 格、五连 8 格');

  // 关卡配置
  eq(D.LEVELS.length, 3, 'LEVELS 共 3 关');
  deep(D.LEVELS.map(l => l.id), [1, 2, 3], '关卡 id 依次为 1、2、3');
  deep(D.LEVELS.map(l => l.seed), [1072, 1365, 1046], '三关种子分别为 1072、1365、1046（两两不同）');
  eq(new Set(D.LEVELS.map(l => l.seed)).size, 3, '三关种子互不相同');
  deep(D.LEVELS.map(l => l.moves), [20, 18, 16], '三关步数分别为 20、18、16（逐关收紧）');
  deep(D.LEVELS.map(l => l.target), [1200, 1800, 2000], '三关目标分分别为 1200、1800、2000');
  deep(D.LEVELS.map(l => l.collect), [null, { type: 1, need: 12 }, null], '只有第 2 关带收集目标：蜜橘糖 12 颗');
  D.LEVELS.forEach((lv) => {
    ok(lv.starScores.length === 3 && lv.starScores[0] === lv.target && lv.starScores[0] < lv.starScores[1] && lv.starScores[1] < lv.starScores[2], '第 ' + lv.id + ' 关：starScores 严格递增且 1★ 门槛 === 目标分（' + lv.starScores.join(' / ') + '）');
    ok(typeof lv.name === 'string' && lv.name.length >= 2 && typeof lv.story === 'string' && lv.story.length >= 20 && typeof lv.tip === 'string' && lv.tip.length >= 12, '第 ' + lv.id + ' 关：名称 / 故事 / 提示文案齐全');
    ok(Number.isInteger(lv.moves) && lv.moves > 0 && Number.isInteger(lv.target) && lv.target > 0, '第 ' + lv.id + ' 关：步数与目标分都是正整数');
    ok(lv.collect === null || (Number.isInteger(lv.collect.type) && lv.collect.type >= 0 && lv.collect.type < C.TYPES && Number.isInteger(lv.collect.need) && lv.collect.need > 0), '第 ' + lv.id + ' 关：collect 为 null 或 { type ∈ 0..5, need > 0 }');
    const s = C.createLevelState(D.LEVELS, D.LEVELS.indexOf(lv));
    ok(C.isWin(s) === false && C.isLose(s) === false, '第 ' + lv.id + ' 关：开局既未达标也未判负');
  });
  ok(D.LEVELS[2].target > D.LEVELS[1].target && D.LEVELS[1].target > D.LEVELS[0].target, '目标分逐关递增（1200 < 1800 < 2000）');
  ok(D.LEVELS[2].target / D.LEVELS[2].moves > D.LEVELS[1].target / D.LEVELS[1].moves && D.LEVELS[1].target / D.LEVELS[1].moves > D.LEVELS[0].target / D.LEVELS[0].moves,
    '每步所需平均分逐关递增（60 → 100 → 125 分/步）');
  ok(D.META && D.META.title === '糖霜星盘' && D.META.en === 'Frosting Astrolabe', 'META 标题为「糖霜星盘 / Frosting Astrolabe」');
  ok(D.COPY && typeof D.COPY.winTitle === 'string' && typeof D.COPY.loseTitle === 'string' && D.COPY.next === '下一关' && D.COPY.again === '再来一次', 'COPY 文案含胜 / 负标题与「下一关 / 再来一次」按钮文字');

  // 交付文件
  const files = ['brief.md', 'data.js', 'core.js', 'index.html', 'standalone.html', 'build_standalone.py', 'check.cjs', 'verify.cjs', 'rubric.md', 'README.md', 'evidence/tests.txt', 'evidence/ui-test.txt', 'evidence/ui-test.cjs'];
  files.forEach(f => {
    const p = path.join(__dirname, f);
    ok(fs.existsSync(p) && fs.statSync(p).size > 0, '交付文件存在且非空：' + f);
  });
  ok(html.indexOf('<script src="data.js"></script>') >= 0 && html.indexOf('<script src="core.js"></script>') >= 0, 'index.html 通过相对路径引入 data.js 与 core.js');
  ok(html.indexOf('<script src="data.js"></script>') < html.indexOf('<script src="core.js"></script>'), 'index.html 先引入 data.js 再引入 core.js');
  ok(!/<script src="(https?:)?\/\//.test(html) && !/<link[^>]+href=/.test(html), 'index.html 没有任何外部脚本 / 样式引用');
  const st = read('standalone.html');
  ok(st.indexOf('内联 data.js') >= 0 && st.indexOf('内联 core.js') >= 0, 'standalone.html 标注了两处内联来源');
  ok(st.length > read('core.js').length + read('data.js').length, 'standalone.html 体积大于 core.js + data.js 之和（确实完整内联）');
  ok(read('core.js').indexOf('window.CandyCore') >= 0 || /root\.CandyCore\s*=\s*factory\(\)/.test(read('core.js')), 'core.js 的 UMD 头导出浏览器全局 CandyCore');
  ok(/root\.CANDY_DATA\s*=\s*factory\(\)/.test(read('data.js')), 'data.js 的 UMD 头导出浏览器全局 CANDY_DATA');
  const brief = read('brief.md');
  // brief.md 里以「数字. **加粗**」开头的编号段依次是：业务背景 3 条 → 需求 1–18 → 验收要求 6 条
  const briefNums = (brief.match(/^(\d+)\. \*\*/gm) || []).map(s => parseInt(s, 10));
  ok(briefNums.length === 27 && briefNums.slice(3, 21).join(',') === Array.from({ length: 18 }, (_, i) => i + 1).join(','),
    'brief.md 的 18 条编号需求 1–18 连续齐全（背景 3 条 + 需求 18 条 + 验收 6 条 = ' + briefNums.length + ' 条加粗编号段）');
  ok(/第一轮/.test(brief) && /第二轮/.test(brief) && /第三轮/.test(brief), 'brief.md 按第一轮 / 第二轮 / 第三轮回溯组织');
  ok(/统一口径/.test(brief) && /roundHalfUp|round-half-up|四舍五入/.test(brief), 'brief.md 含统一口径与取整规则');
  const rubric = read('rubric.md');
  ok(/V1/.test(rubric) && /F1/.test(rubric) && /Q1/.test(rubric) && /D1/.test(rubric), 'rubric.md 含 V / F / Q / D 四组条目');
  const readme = read('README.md');
  ok(/四件套|四部分/.test(readme) && /来源与授权/.test(readme) && /已知边界/.test(readme), 'README.md 含四件套映射、来源与授权、已知边界');
}

/* ================================================================== */
section('L. 性能（本机实测，门槛宽松）');
{
  let t0 = Date.now();
  for (let s = 0; s < 1000; s++) C.newBoard(5000 + s);
  let ms = Date.now() - t0;
  ok(ms < 3000, '1000 次 newBoard 实测 ' + ms + ' ms（门槛 < 3000 ms）');

  t0 = Date.now();
  for (let k = 0; k < 200; k++) { const b = B.H4_MERGE.slice(); C.resolve(b, C.createRng(k + 1)); }
  ms = Date.now() - t0;
  ok(ms < 2000, '200 次 H4_MERGE 完整 resolve 实测 ' + ms + ' ms（门槛 < 2000 ms）');

  t0 = Date.now();
  let totalScore = 0;
  for (let ix = 0; ix < 3; ix++) totalScore += C.autoPlay(C.createLevelState(D.LEVELS, ix), 'max').score;
  ms = Date.now() - t0;
  ok(ms < 3000, '三关 max 棋手（含每步全量合法步枚举 + 每步全部合法步预演）整局实测 ' + ms + ' ms（门槛 < 3000 ms），三关合计 ' + totalScore + ' 分');
}

/* ================================================================== */
section('M. 关卡校准复核（种子 1000..1199 × 4 棋手，每关 200 局）');
{
  const pols = ['first', 'max', 'last', 'min'];
  const stats = {};
  [0, 1, 2].forEach((ix) => {
    const lv = D.LEVELS[ix];
    stats[ix] = {};
    pols.forEach((p) => {
      const scores = []; let pass = 0, c1ok = 0, resh = 0; const stars = [0, 0, 0];
      for (let seed = 1000; seed < 1200; seed++) {
        const def = { id: lv.id, name: lv.name, seed: seed, moves: lv.moves, target: lv.target, collect: lv.collect, starScores: lv.starScores };
        const r = C.autoPlay(C.createLevelState([def], 0), p);
        scores.push(r.score);
        if (r.status === 'won') { pass++; stars[r.rating - 1]++; }
        if (r.collected[1] >= 12) c1ok++;
        if (r.reshuffles > 0) resh++;
      }
      scores.sort((x, y) => x - y);
      const mean = scores.reduce((x, y) => x + y, 0) / scores.length;
      stats[ix][p] = { min: scores[0], p10: scores[20], median: scores[100], p90: scores[180], max: scores[199], mean: Math.round(mean * 10) / 10, pass, c1ok, resh, stars };
      console.log('  ·  第 ' + lv.id + ' 关 ' + p.padEnd(5) + ' 得分 min ' + scores[0] + ' / p10 ' + scores[20] + ' / 中位 ' + scores[100] + ' / p90 ' + scores[180] + ' / max ' + scores[199] +
        ' · 均值 ' + (Math.round(mean * 10) / 10) + ' · 通关 ' + pass + '/200（3★' + stars[2] + ' / 2★' + stars[1] + ' / 1★' + stars[0] + '）· 蜜橘糖≥12 ' + c1ok + '/200 · 触发洗牌 ' + resh + ' 局');
    });
  });
  const s1 = stats[0], s2 = stats[1], s3 = stats[2];
  ok(s1.max.pass === 200 && s1.max.min >= 1200, '第 1 关目标 1200：max 棋手 200/200 全部通关，最低一局也有 ' + s1.max.min + ' 分');
  ok(s1.first.pass >= 10 && s1.first.pass <= 60, '第 1 关：first 棋手 200 局中只有 ' + s1.first.pass + ' 局通关（入门关，偶尔照提示走也能过）');
  ok(s1.min.pass === 0, '第 1 关：min 棋手 200/200 全部失败（最差棋手拿不到 1200 分）');
  ok(s1.first.pass < s1.last.pass && s1.last.pass < s1.max.pass, '第 1 关通关局数随棋手变强严格上升：first ' + s1.first.pass + ' < last ' + s1.last.pass + ' < max ' + s1.max.pass);
  ok(s2.first.pass === 0, '第 2 关：first 棋手 200/200 全部失败（得分上限 ' + s2.first.max + ' < 1800）');
  ok(s2.first.c1ok >= 100 && s2.first.pass === 0, '第 2 关：first 棋手有 ' + s2.first.c1ok + '/200 局收够了 12 颗蜜橘糖，却 0 局分数达标 → 两个目标缺一不可');
  ok(s2.max.pass >= 180 && s2.max.c1ok === 200, '第 2 关：max 棋手通关 ' + s2.max.pass + '/200，蜜橘糖 ≥ 12 的局数 ' + s2.max.c1ok + '/200');
  ok(s2.min.pass === 0 && s2.last.pass <= 30, '第 2 关：min 0/200 通关、last 仅 ' + s2.last.pass + '/200 → 必须会挑高收益步');
  ok(s3.first.pass === 0 && s3.first.max < 2000, '第 3 关：first 棋手 200/200 全部失败，最高一局只有 ' + s3.first.max + ' 分（< 2000）');
  ok(s3.max.pass >= 140 && s3.max.pass < 200, '第 3 关：max 棋手通关 ' + s3.max.pass + '/200 → 目标是硬门槛，不是送分');
  ok(s3.max.median >= 2000 && s3.min.pass === 0, '第 3 关：max 棋手中位数 ' + s3.max.median + ' ≥ 2000，min 棋手 0/200 → 参照棋手多数能过、最差棋手一局都过不了');
  ok(s2.max.resh >= 1 && s1.max.resh >= 1, '200 局大规模模拟里确实出现死局洗牌（第 1 关 ' + s1.max.resh + ' 局、第 2 关 ' + s2.max.resh + ' 局由 max 棋手触发）');
}

/* ------------------------------------------------------------------ */
console.log('\n' + passed + ' checks passed');
