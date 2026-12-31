'use strict';
/* ============================================================================
 * 糖霜星盘 · 页面交互自检（jsdom，仅开发/验收用，不随作品运行时依赖）
 * 运行：node evidence/ui-test.cjs
 * 依赖：项目外 tools/node_modules/jsdom（../../../tools/node_modules/jsdom）
 *
 * 说明：
 *   · jsdom 没有 matchMedia，这里在 beforeParse 里注入桩函数：
 *       - 实例 A（默认）返回 matches:false → 走「动画路径」（每段连锁 300ms）；
 *       - 实例 B 返回 matches:true  → 走「减少动态效果」同步路径（结算立即落盘）；
 *       - 实例 C 加载单文件版 standalone.html（同样 matches:true），确认内联脚本可用。
 *   · 所有点击都是真实的 DOM click 事件（cell.click()），读到的数字全部来自页面 DOM 与
 *     页面自己的 window.__lab 只读接口；期望值由页面里同一份 core.js 独立预演得到。
 *   · 页面代码没有任何「测试专用分支」。
 * ========================================================================== */
const path = require('path');
const { JSDOM, VirtualConsole } = require(path.join(__dirname, '..', '..', '..', 'tools', 'node_modules', 'jsdom'));

const INDEX = path.join(__dirname, '..', 'index.html');
const STANDALONE = path.join(__dirname, '..', 'standalone.html');
let okCount = 0, failCount = 0;

function check(cond, msg) {
  if (cond) { okCount++; console.log('ok ' + okCount + ' - ' + msg); }
  else { failCount++; console.log('FAIL - ' + msg); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function load(file, opts) {
  const o = opts || {};
  const jsdomErrors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => jsdomErrors.push(String((e && e.message) || e)));
  const dom = await JSDOM.fromFile(file, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(win) {
      win.__errors = [];
      win.addEventListener('error', ev => win.__errors.push(String((ev.error && ev.error.stack) || ev.message)));
      win.matchMedia = function () {
        return { matches: !!o.reduced, media: '(prefers-reduced-motion: reduce)', onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
      };
    }
  });
  await new Promise(res => {
    if (dom.window.document.readyState === 'complete') res();
    else dom.window.addEventListener('load', res);
  });
  await sleep(140);
  return { dom, win: dom.window, doc: dom.window.document, jsdomErrors };
}

const hashOf = (C, board) => C.hex32(C.boardHash(board));
const sortedNum = arr => arr.map(Number).sort((x, y) => x - y);

function key(win, doc, k, target) {
  (target || doc).dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

/* 在盘面上找一对「相邻、糖种不同、但换不出三连」的格子（用于验证换回） */
function findBadPair(C, board) {
  for (let i = 0; i < 64; i++) {
    const r = Math.floor(i / 8), c = i % 8;
    const cands = [];
    if (c < 7) cands.push([i, i + 1]);
    if (r < 7) cands.push([i, i + 8]);
    for (const p of cands) {
      if (board[p[0]] !== board[p[1]] && !C.isLegalSwap(board, p[0], p[1])) return p;
    }
  }
  return null;
}

(async () => {

  /* ======================================================================
   * 实例 A：默认（matchMedia.matches = false → 动画路径）
   * ==================================================================== */
  console.log('\n[A] 默认实例：加载、选中、换回、动画交换、提示、重开、键盘、切关');
  const A = await load(INDEX, { reduced: false });
  {
    const win = A.win, doc = A.doc, C = win.CandyCore, D = win.CANDY_DATA, lab = win.__lab;
    const $ = s => doc.querySelector(s);
    const $$ = s => Array.from(doc.querySelectorAll(s));
    const cells = $$('#board .cell');
    const initialHash = '0x198e8d5b';
    const rngInit = C.createLevelState(D.LEVELS, 0).rng.state();   // 全新开局（填盘结束）时的 rng 状态

    /* ---------- A1. 加载与初始渲染 ---------- */
    check(!!C && !!D && !!lab, 'A1 index.html 通过相对路径加载 data.js / core.js，window.__lab 只读接口就绪');
    check(cells.length === 64 && $$('#board [role="gridcell"]').length === 64, 'A2 棋盘渲染 64 个格子（role=gridcell）');
    check($$('#levelTabs .level-tab').length === 3, 'A3 关卡页签渲染 3 个按钮');
    const st0 = lab.state();
    check(hashOf(C, st0.board) === initialHash && cells.map(e => Number(e.dataset.type)).join('') === st0.board.join(''), 'A4 初始盘面校验和 0x198e8d5b，64 个格子的 data-type 与内核 state.board 逐格一致');
    check(cells.every((e, i) => { const u = e.querySelector('svg.gem use'); return u && u.getAttribute('href') === '#gem-' + st0.board[i]; }), 'A5 每个格子里都是对应糖种的 <use href="#gem-N"> 矢量图标');
    check($('#score').textContent === '0' && $('#target').textContent === '1200' && $('#movesLeft').textContent === '20' && $('#movesTotal').textContent === '20', 'A6 初始读数：得分 0 / 目标 1200 / 剩余步数 20 / 总步数 20');
    check($('#levelName').textContent === '霜降初试' && /第 1 关/.test($('#levelEyebrow').textContent) && /种子 1072/.test($('#levelEyebrow').textContent), 'A7 关卡标题「霜降初试」，眉题标注第 1 关与种子 1072');
    check($$('#starRating .star.on').length === 0 && $('#starRating').getAttribute('aria-label') === '星评 0 / 3', 'A8 初始星评 0 / 3（三颗星都未点亮）');
    check(/分数达到\s*1200/.test($('#goalList').textContent) && /0 \/ 1200/.test($('#goalList').textContent) && /1★ 1200 · 2★ 1500 · 3★ 1800/.test($('#goalList').textContent), 'A9 目标清单：分数达到 1200（0 / 1200）、星评门槛 1200 / 1500 / 1800');
    check(doc.documentElement.getAttribute('data-motion') === 'full' && lab.reduced() === false, 'A10 matchMedia 为 false → data-motion="full"，走动画路径');
    check(cells[0].getAttribute('aria-label') === '第 1 行第 1 列，草莓糖' && cells[0].tabIndex === 0 && cells[1].tabIndex === -1, 'A11 格子有可读的 aria-label，漫游 tabindex：首格 0、其余 -1');
    check($('#overlay').hidden === true && /点选一块糖/.test($('#status').textContent), 'A12 结算弹层初始隐藏，状态条显示操作说明');

    /* ---------- A2. 选中 / 取消 / 改选 / Esc ---------- */
    cells[5].click();
    check(sortedNum($$('#board .cell.selected').map(e => e.dataset.i)).join(',') === '5' && cells[5].getAttribute('aria-selected') === 'true' && /已选中/.test($('#status').textContent),
      'A13 点击格 5 → 该格进入选中态（.selected、aria-selected=true），状态条提示再点相邻糖');
    cells[5].click();
    check($$('#board .cell.selected').length === 0 && /点选一块糖/.test($('#status').textContent), 'A14 再点同一格 → 取消选中，状态条回到默认说明');
    cells[4].click(); cells[40].click();
    check(sortedNum($$('#board .cell.selected').map(e => e.dataset.i)).join(',') === '40', 'A15 已选中格 4 时点击不相邻的格 40 → 改选格 40（不发起交换）');
    key(win, doc, 'Escape');
    check($$('#board .cell.selected').length === 0 && lab.state().movesUsed === 0, 'A16 按 Esc → 取消选中，且没有消耗步数');

    /* ---------- A3. 非法交换：换回 ---------- */
    const rngBefore = lab.state().rng.state();
    const bad = findBadPair(C, lab.state().board);
    cells[bad[0]].click(); cells[bad[1]].click();
    check(lab.state().movesUsed === 0 && lab.state().score === 0 && $('#movesLeft').textContent === '20', 'A17 非法交换（' + bad.join('↔') + '，换不出三连）：步数与分数都不变');
    check(sortedNum($$('#board .cell.invalid').map(e => e.dataset.i)).join(',') === sortedNum(bad).join(','), 'A18 非法交换的两格加上 .invalid 抖动标记');
    check(/换不出三连，已换回原位/.test($('#status').textContent) && $('#status').classList.contains('alert'), 'A19 状态条给出「换不出三连，已换回原位」的提示（alert 样式）');
    check(hashOf(C, lab.state().board) === initialHash && hashOf(C, lab.board()) === initialHash && lab.state().rng.state() === rngBefore, 'A20 盘面逐格复原（校验和仍为 0x198e8d5b），rng 状态未推进');
    await sleep(520);
    check($$('#board .cell.invalid').length === 0 && $$('#board .cell.selected').length === 0, 'A21 约 0.43 秒后抖动标记自动清除，棋盘无残留选中');

    /* ---------- A4. 合法交换（动画路径） ---------- */
    const fresh = C.createLevelState(D.LEVELS, 0);
    const mv1 = C.hint(fresh.board);
    const exp1 = C.applyMove(fresh, mv1.a, mv1.b);
    const expSteps = exp1.steps.length;
    cells[mv1.a].click();
    check(sortedNum($$('#board .cell.selected').map(e => e.dataset.i)).join(',') === String(mv1.a) && /已选中/.test($('#status').textContent), 'A22 点击提示步起点格 ' + mv1.a + ' → 选中；随后点相邻格 ' + mv1.b + ' 触发交换');
    cells[mv1.b].click();
    check(lab.busy() === true && sortedNum($$('#board .cell.clearing').map(e => e.dataset.i)).join(',') === exp1.steps[0].cleared.join(','), 'A23 交换后立即进入动画段 1：正在碎裂的格子 = 内核 steps[0].cleared（' + exp1.steps[0].cleared.join(',') + '）');
    check($('#score').textContent === String(exp1.totalGain) && $('#movesLeft').textContent === '19' && lab.state().score === exp1.totalGain, 'A24 读数立刻更新：得分 ' + exp1.totalGain + '、剩余步数 19（与内核预演结果一致）');
    check($$('#board .cell.selected').length === 0 && $$('#board .cell.hint').length === 0, 'A25 落子后选中态与提示高亮立即清除');
    cells[60].click();
    check($$('#board .cell.selected').length === 0, 'A26 动画播放期间点击其他格子被忽略（不产生新的选中）');
    await sleep(expSteps * 300 + 600);
    check(lab.busy() === false && $$('#board .cell.clearing').length === 0, 'A27 ' + (expSteps * 300 + 600) + ' ms 后动画结束（共 ' + expSteps + ' 段连锁）：busy 解除、无 .clearing 残留');
    check(hashOf(C, lab.board()) === hashOf(C, lab.state().board) && hashOf(C, lab.state().board) === hashOf(C, fresh.board), 'A28 动画结束后的页面盘面 = state.board = 内核预演终盘（校验和 ' + hashOf(C, fresh.board) + '）');
    check(cells.map(e => Number(e.dataset.type)).join('') === lab.state().board.join(''), 'A29 64 个格子的 data-type 与结算后的 state.board 逐格一致');
    check(/消除 \d+ 格，\+/.test($('#status').textContent) || /连锁 ×\d+！/.test($('#status').textContent), 'A30 状态条播报本次消除结果：「' + $('#status').textContent + '」');
    check($('#movesLeft').textContent === '19' && $('#score').textContent === String(exp1.totalGain) && /^\d+ 段$/.test($('#chainMax').textContent), 'A31 侧栏读数：剩余步数 19、得分 ' + exp1.totalGain + '、最高连锁 ' + $('#chainMax').textContent);

    /* ---------- A5. 提示按钮 ---------- */
    const stA = lab.state();
    const hA = C.hint(stA.board);
    $('#btnHint').click();
    check(sortedNum($$('#board .cell.hint').map(e => e.dataset.i)).join(',') === sortedNum([hA.a, hA.b]).join(','), 'A32 点击「提示」→ 高亮 core.hint 给出的那一对格子（' + hA.a + ' ↔ ' + hA.b + '）');
    check($('#status').textContent.indexOf('提示：交换第 ' + (Math.floor(hA.a / 8) + 1) + ' 行第 ' + (hA.a % 8 + 1) + ' 列') === 0 && /均从 1 数起/.test($('#status').textContent),
      'A33 提示文案用 1 基行列播报：「' + $('#status').textContent + '」');
    check(JSON.stringify(lab.hintMove()) === JSON.stringify(hA) && C.isLegalSwap(stA.board, hA.a, hA.b), 'A34 提示给出的确实是一步合法交换');
    cells[(hA.a + 5) % 64].click();
    check($$('#board .cell.hint').length === 0 && $$('#board .cell.selected').length === 1, 'A35 提示高亮后点击别的格子 → 提示清除，改为选中该格');
    key(win, doc, 'Escape');

    /* ---------- A6. 重新开始 ---------- */
    $('#btnRestart').click();
    const stR = lab.state();
    check($('#score').textContent === '0' && $('#movesLeft').textContent === '20' && $('#chainMax').textContent === '—' && stR.movesUsed === 0 && stR.score === 0, 'A36 点击「重新开始」→ 得分归零、剩余步数回到 20、最高连锁回到「—」');
    check(hashOf(C, stR.board) === initialHash && hashOf(C, lab.board()) === initialHash && stR.rng.state() === rngInit, 'A37 重开后盘面（0x198e8d5b）与 rng 状态（' + rngInit + '）都与全新开局一致');
    check($$('#board .cell.selected, #board .cell.hint, #board .cell.clearing, #board .cell.invalid').length === 0 && /点选一块糖/.test($('#status').textContent), 'A38 重开后棋盘无任何高亮残留，状态条回到默认说明');

    /* ---------- A7. 键盘：H / R / 1 2 3 / 方向键 ---------- */
    key(win, doc, 'h');
    check($$('#board .cell.hint').length === 2 && JSON.stringify(lab.hintMove()) === JSON.stringify(C.hint(lab.state().board)), 'A39 按 H → 等同于点击「提示」，高亮 2 格');
    cells[10].click();
    check($$('#board .cell.selected').length === 1, 'A40 点击格 10 进入选中态');
    key(win, doc, 'r');
    check(lab.state().movesUsed === 0 && $$('#board .cell.selected').length === 0 && $$('#board .cell.hint').length === 0 && hashOf(C, lab.state().board) === initialHash, 'A41 按 R → 重开本关（选中 / 提示清除，盘面回到 0x198e8d5b）');
    key(win, doc, '2');
    check(lab.state().levelIndex === 1 && $('#levelName').textContent === '蜜橘星约' && $('#movesTotal').textContent === '18' && $('#target').textContent === '1800', 'A42 按 2 → 切到第 2 关「蜜橘星约」：18 步、目标 1800');
    check(hashOf(C, lab.state().board) === '0x33aa2cb8' && $$('#board .cell.hint').length === 0 && !$('#level-tab-1').hidden && $('#level-tab-1').classList.contains('active'), 'A43 第 2 关初始盘面 0x33aa2cb8，页签 2 高亮为当前关');
    key(win, doc, '3');
    check(lab.state().levelIndex === 2 && $('#levelName').textContent === '星盘终章' && $('#movesTotal').textContent === '16' && $('#target').textContent === '2000' && hashOf(C, lab.state().board) === '0x1e8d9972', 'A44 按 3 → 切到第 3 关「星盘终章」：16 步、目标 2000、盘面 0x1e8d9972');
    key(win, doc, '1');
    check(lab.state().levelIndex === 0 && $('#levelName').textContent === '霜降初试', 'A45 按 1 → 回到第 1 关');
    cells[0].focus();
    key(win, doc, 'ArrowRight', cells[0]);
    check(doc.activeElement === cells[1] && cells[1].tabIndex === 0 && cells[0].tabIndex === -1, 'A46 方向键 →：焦点从格 0 移到格 1，漫游 tabindex 随之更新');
    key(win, doc, 'ArrowDown', cells[1]);
    check(doc.activeElement === cells[9], 'A47 方向键 ↓：焦点从格 1 移到格 9（下一行同列）');
    key(win, doc, 'ArrowLeft', cells[9]);
    check(doc.activeElement === cells[8], 'A48 方向键 ←：焦点从格 9 移到格 8');
    key(win, doc, 'ArrowUp', cells[8]);
    check(doc.activeElement === cells[0], 'A49 方向键 ↑：焦点从格 8 回到格 0');
    key(win, doc, 'ArrowUp', cells[0]);
    check(doc.activeElement === cells[0], 'A50 已到顶行再按 ↑：焦点停在格 0（不越界）');

    /* ---------- A8. 页签切关与第 2 关目标清单 ---------- */
    $('#level-tab-1').click();
    const st2 = lab.state();
    check(st2.levelIndex === 1 && $('#levelName').textContent === '蜜橘星约' && $('#score').textContent === '0' && $('#movesLeft').textContent === '18' && $('#target').textContent === '1800', 'A51 点击第 2 关页签 → 载入「蜜橘星约」：0 分、18 步、目标 1800');
    check(/清掉\s*12\s*颗蜜橘糖/.test($('#goalList').textContent) && $('#collectCount') && $('#collectCount').textContent === '0 / 12', 'A52 第 2 关目标清单含「清掉 12 颗蜜橘糖」，进度 0 / 12');
    check($('#goalList .mini-gem use') && $('#goalList .mini-gem use').getAttribute('href') === '#gem-1', 'A53 收集目标前的小图标是蜜橘糖（#gem-1）');
    check(cells.map(e => Number(e.dataset.type)).join('') === st2.board.join('') && $('#starRating').querySelectorAll('.star.on').length === 0, 'A54 第 2 关初始盘面与 state.board 逐格一致，星评归零');
    $('#level-tab-2').click();
    check(lab.state().levelIndex === 2 && $('#levelName').textContent === '星盘终章' && $('#collectCount') === null && /分数达到\s*2000/.test($('#goalList').textContent), 'A55 点击第 3 关页签 → 「星盘终章」：无收集目标，仅「分数达到 2000」');
    $('#level-tab-0').click();
    check(lab.state().levelIndex === 0 && hashOf(C, lab.state().board) === initialHash && $('#levelName').textContent === '霜降初试' && $('#movesLeft').textContent === '20', 'A56 点回第 1 关页签 → 盘面回到 0x198e8d5b、读数归零（切关即重置）');
    check(win.__errors.length === 0 && A.jsdomErrors.length === 0, 'A57 实例 A：全程没有任何未捕获错误 / jsdomError');
  }
  A.dom.window.close();

  /* ======================================================================
   * 实例 B：减少动态效果（matchMedia.matches = true → 同步结算）
   * ==================================================================== */
  console.log('\n[B] 减少动态效果实例：同步落子、通关弹层、下一关 / 再来一次、死局洗牌、失败结算');
  const B = await load(INDEX, { reduced: true });
  {
    const win = B.win, doc = B.doc, C = win.CandyCore, D = win.CANDY_DATA, lab = win.__lab;
    const $ = s => doc.querySelector(s);
    const $$ = s => Array.from(doc.querySelectorAll(s));
    const cells = $$('#board .cell');

    function playLevel(policy, maxMoves) {
      const limit = maxMoves || 40;
      let guard = 0;
      while (lab.state().status === 'playing' && guard < limit) {
        guard++;
        const st = lab.state();
        const before = st.movesUsed;
        const moves = C.findLegalMoves(st.board);
        let pick = moves[0];
        if (policy === 'max' || policy === 'min') {
          let best = policy === 'max' ? -1 : Infinity;
          for (const mv of moves) {
            const g = C.previewGain(st.board, st.rng, mv.a, mv.b).gain;
            if (policy === 'max' ? g > best : g < best) { best = g; pick = mv; }
          }
        } else if (policy === 'last') {
          pick = moves[moves.length - 1];
        }
        cells[pick.a].click();
        cells[pick.b].click();
        if (lab.state().movesUsed !== before + 1) throw new Error('点击 (' + pick.a + ',' + pick.b + ') 后步数没有 +1，策略 ' + policy);
      }
      return guard;
    }

    check(doc.documentElement.getAttribute('data-motion') === 'reduce' && lab.reduced() === true, 'B1 matchMedia 为 true → data-motion="reduce"，走同步路径');
    check(cells.length === 64 && hashOf(C, lab.state().board) === '0x198e8d5b' && $('#levelName').textContent === '霜降初试', 'B2 第 1 关初始渲染正常（盘面 0x198e8d5b）');

    /* ---------- B1 同步落子 ---------- */
    const freshB = C.createLevelState(D.LEVELS, 0);
    const mvB = C.hint(freshB.board);
    const expB = C.applyMove(freshB, mvB.a, mvB.b);
    cells[mvB.a].click(); cells[mvB.b].click();
    check(lab.busy() === false && $$('#board .cell.clearing').length === 0 && lab.state().score === expB.totalGain && lab.state().movesLeft === 19, 'B3 减少动效下：点击提示步后立即结算（不进入 busy / 无 .clearing），得分 ' + expB.totalGain + '、剩余 19 步');
    check(hashOf(C, lab.board()) === hashOf(C, freshB.board) && $('#score').textContent === String(expB.totalGain) && $('#movesLeft').textContent === '19', 'B4 页面盘面与读数一步到位（' + hashOf(C, freshB.board) + ' / ' + expB.totalGain + ' 分 / 19 步）');
    $('#btnRestart').click();
    check(lab.state().movesUsed === 0 && hashOf(C, lab.state().board) === '0x198e8d5b' && $('#score').textContent === '0', 'B5 「重新开始」→ 回到 0 分 / 0x198e8d5b');

    /* ---------- B2 用「照提示走」打满第 1 关 ---------- */
    const used1 = playLevel('first');
    const s1 = lab.state();
    check(used1 === 20 && s1.movesUsed === 20 && s1.status === 'won' && s1.score === 1200 && s1.rating === 1, 'B6 照提示走打满 20 步：恰好 1200 分压线通关，1 星（与 data.verified 一致）');
    check($('#overlay').hidden === false && $('#overlay').getAttribute('data-result') === 'won', 'B7 结算弹层弹出，data-result="won"');
    check($('#ovTitle').textContent === '星盘点亮！' && $$('#ovStars .ov-star.on').length === 1 && $$('#ovStars .ov-star').length === 3, 'B8 弹层标题「星盘点亮！」，3 颗星里点亮 1 颗');
    check($('#ovScore').textContent === '1200' && $('#ovTarget').textContent === '1200' && $('#ovRating').textContent === '★☆☆', 'B9 弹层数据：本关得分 1200、目标分数 1200、星评 ★☆☆');
    check($('#ovDesc').textContent === '第 1 关「霜降初试」达标：1200 分 / 目标 1200 分。距离二星还差 300 分。', 'B10 弹层说明：「' + $('#ovDesc').textContent + '」');
    check($('#btnNext').hidden === false && $('#btnNext').textContent === '下一关 →' && $('#btnAgain').textContent === '再来一次', 'B11 弹层按钮：主按钮「下一关 →」可见，「再来一次」常驻');
    check($('#score').textContent === '1200' && $('#movesLeft').textContent === '0' && $$('#starRating .star.on').length === 1, 'B12 结算时侧栏读数同步：1200 分、0 步、星评 1 颗点亮');
    check($('#level-tab-0').classList.contains('cleared') && $('#level-tab-0 .tab-meta').textContent === '已通关 ★☆☆ 1200 分', 'B13 第 1 关页签标记「已通关 ★☆☆ 1200 分」');
    check(doc.activeElement === $('#btnNext'), 'B14 弹层打开后焦点落在主按钮「下一关 →」');

    /* 弹层打开时棋盘与全局快捷键都被锁住 */
    cells[0].click(); cells[1].click();
    key(win, doc, '2'); key(win, doc, 'h'); key(win, doc, 'r');
    check(lab.state().movesUsed === 20 && lab.state().levelIndex === 0 && $$('#board .cell.selected').length === 0 && $$('#board .cell.hint').length === 0 && $('#overlay').hidden === false,
      'B15 弹层打开时：点击棋盘、按 2 / H / R 均不生效（对局已锁定）');

    /* ---------- B3 下一关 → 第 2 关 ---------- */
    $('#btnNext').click();
    const s2 = lab.state();
    check(s2.levelIndex === 1 && $('#overlay').hidden === true && $('#levelName').textContent === '蜜橘星约' && $('#score').textContent === '0' && $('#movesLeft').textContent === '18' && $('#target').textContent === '1800', 'B16 点击「下一关 →」→ 载入第 2 关：弹层关闭、0 分、18 步、目标 1800');
    check($$('.level-tab').length === 3 && $('#level-tab-1').classList.contains('active') && !$('#level-tab-0').classList.contains('active') && $('#level-tab-0').classList.contains('cleared'), 'B17 第 2 关页签高亮；第 1 关页签保留「已通关」标记');
    check($('#score').textContent === '0' && /分数达到\s*1800/.test($('#goalList').textContent) && $('#collectCount').textContent === '0 / 12' && hashOf(C, s2.board) === '0x33aa2cb8', 'B18 第 2 关初始：0 分、0x33aa2cb8、目标 1800 与蜜橘糖 0 / 12');

    /* ---------- B4 第 2 关用「即时得分最大」打到第 4 步：触发死局洗牌 ---------- */
    playLevel('max', 4);
    const s2b = lab.state();
    check(s2b.movesUsed === 4 && s2b.score === 300 && s2b.movesLeft === 14 && s2b.reshuffles === 1, 'B19 第 2 关按 max 策略走 4 步：300 分、剩 14 步、洗牌 1 次');
    check(hashOf(C, s2b.board) === '0xe52efdf9' && hashOf(C, lab.board()) === '0xe52efdf9', 'B20 第 4 步结算后盘面死局 → 界面上的盘面已是洗牌结果 0xe52efdf9');
    check(/星盘走入死局，已按确定性规则重新洗牌/.test($('#status').textContent) && /连锁 ×2（×1\.5）！本次消除 6 格，\+75 分/.test($('#status').textContent), 'B21 状态条播报洗牌与本步战果：「' + $('#status').textContent + '」');
    check($('#score').textContent === '300' && $('#movesLeft').textContent === '14' && cells.map(e => Number(e.dataset.type)).join('') === s2b.board.join(''), 'B22 洗牌后的 64 个格子立即重绘，与 state.board 逐格一致；读数 300 分 / 14 步');
    check($('#collectCount').textContent === '3 / 12' && $$('#board .cell.selected, #board .cell.clearing, #board .cell.hint').length === 0, 'B23 收集进度 3 / 12（前三步各清掉 1 颗蜜橘糖），界面无残留高亮');

    /* ---------- B5 继续打满第 2 关 → 通关（2 星） ---------- */
    const rest2 = playLevel('max');
    const s2c = lab.state();
    check(s2c.movesUsed === 18 && rest2 === 14 && s2c.status === 'won' && s2c.score === 2670 && s2c.rating === 2, 'B24 第 2 关继续照 max 打完（后 14 步）：18 步 2670 分通关、2 星');
    check(s2c.collected[1] === 26 && $('#collectCount').textContent === '26 / 12', 'B25 蜜橘糖收集 26 / 12（目标达成）');
    check($('#overlay').hidden === false && $('#overlay').getAttribute('data-result') === 'won' && $$('#ovStars .ov-star.on').length === 2, 'B26 第 2 关结算弹层：won，点亮 2 颗星');
    check($('#ovDesc').textContent === '第 2 关「蜜橘星约」达标：2670 分 / 目标 1800 分，清掉蜜橘糖 26 / 12 颗。再高 30 分就是三星。', 'B27 弹层说明（含收集目标与「差 30 分到三星」）：「' + $('#ovDesc').textContent + '」');
    check($('#ovRating').textContent === '★★☆' && $('#btnNext').textContent === '下一关 →' && $('#btnNext').hidden === false, 'B28 弹层星评 ★★☆，主按钮仍是「下一关 →」');
    check($('#level-tab-1 .tab-meta').textContent === '已通关 ★★☆ 2670 分' && $('#level-tab-0 .tab-meta').textContent === '已通关 ★☆☆ 1200 分', 'B29 页签成绩：第 1 关 ★☆☆ 1200 分、第 2 关 ★★☆ 2670 分');

    /* ---------- B6 下一关 → 第 3 关，用最差棋手打满 → 失败 ---------- */
    $('#btnNext').click();
    check(lab.state().levelIndex === 2 && $('#levelName').textContent === '星盘终章' && $('#movesLeft').textContent === '16' && $('#target').textContent === '2000' && hashOf(C, lab.state().board) === '0x1e8d9972' && $('#overlay').hidden === true, 'B30 点击「下一关 →」→ 第 3 关「星盘终章」：0 分、16 步、目标 2000、盘面 0x1e8d9972');
    const used3 = playLevel('min');
    const s3 = lab.state();
    check(used3 === 16 && s3.status === 'lost' && s3.score === 555 && s3.rating === 0, 'B31 第 3 关用「即时得分最小」棋手打满 16 步：555 分未达标 → lost、0 星');
    check($('#overlay').hidden === false && $('#overlay').getAttribute('data-result') === 'lost' && $('#ovTitle').textContent === '星糖用尽', 'B32 失败弹层：data-result="lost"，标题「星糖用尽」');
    check($$('#ovStars .ov-star.on').length === 0 && $('#ovRating').textContent === '未得星', 'B33 失败弹层：0 颗星点亮，星评显示「未得星」');
    check($('#btnNext').hidden === true && $('#btnAgain').hidden === false && doc.activeElement === $('#btnAgain'), 'B34 失败时隐藏「下一关」，焦点落在「再来一次」');
    check($('#ovDesc').textContent === '第 3 关「星盘终章」未达标：555 分 / 目标 2000 分。还差 1445 分，换个走法再试一次。', 'B35 失败说明：「' + $('#ovDesc').textContent + '」');
    check($('#level-tab-2').classList.contains('cleared') === false && $('#level-tab-2 .tab-meta').textContent === '16 步 · 2000 分', 'B36 失败不记入页签成绩（第 3 关页签仍是「16 步 · 2000 分」）');

    /* ---------- B7 再来一次 ---------- */
    $('#btnAgain').click();
    check(lab.state().levelIndex === 2 && $('#overlay').hidden === true && $('#score').textContent === '0' && $('#movesLeft').textContent === '16' && hashOf(C, lab.state().board) === '0x1e8d9972' && lab.state().status === 'playing', 'B37 点击「再来一次」→ 第 3 关重置：弹层关闭、0 分、16 步、盘面 0x1e8d9972');
    check($$('#board .cell.selected, #board .cell.hint, #board .cell.clearing, #board .cell.invalid').length === 0 && /点选一块糖/.test($('#status').textContent), 'B38 重置后无高亮残留，状态条回到默认说明');

    /* ---------- B8 第 3 关用 max 棋手打满 → 通关 2 星，主按钮变「回到第 1 关」 ---------- */
    playLevel('max');
    const s3w = lab.state();
    check(s3w.status === 'won' && s3w.score === 2500 && s3w.rating === 2 && s3w.movesUsed === 16, 'B39 第 3 关用 max 棋手打满：恰好 2500 分通关，2 星（正好踩在 2★ 门槛上）');
    check($('#overlay').hidden === false && $('#btnNext').hidden === false && $('#btnNext').textContent === '回到第 1 关' && $('#ovRating').textContent === '★★☆', 'B40 最后一关通关：主按钮变为「回到第 1 关」，星评 ★★☆');
    check($('#ovDesc').textContent === '第 3 关「星盘终章」达标：2500 分 / 目标 2000 分。再高 500 分就是三星。', 'B41 第 3 关通关说明：「' + $('#ovDesc').textContent + '」');
    check($('#level-tab-2 .tab-meta').textContent === '已通关 ★★☆ 2500 分', 'B42 第 3 关页签标记「已通关 ★★☆ 2500 分」');
    $('#btnNext').click();
    check(lab.state().levelIndex === 0 && $('#overlay').hidden === true && $('#levelName').textContent === '霜降初试' && $('#score').textContent === '0' && $('#movesLeft').textContent === '20' && hashOf(C, lab.state().board) === '0x198e8d5b', 'B43 点击「回到第 1 关」→ 第 1 关全新开局（0 分、20 步、0x198e8d5b）');
    check($('#level-tab-0').classList.contains('cleared') && $('#level-tab-0 .tab-meta').textContent === '已通关 ★☆☆ 1200 分' && $('#level-tab-1 .tab-meta').textContent === '已通关 ★★☆ 2670 分' && $('#level-tab-2 .tab-meta').textContent === '已通关 ★★☆ 2500 分', 'B44 回到第 1 关后，页签里本次会话的三关成绩仍然保留（1200 / 2670 / 2500）');
    check(win.__errors.length === 0 && B.jsdomErrors.length === 0, 'B45 实例 B：全程没有任何未捕获错误 / jsdomError');
  }
  B.dom.window.close();

  /* ======================================================================
   * 实例 C：单文件版 standalone.html
   * ==================================================================== */
  console.log('\n[C] 单文件版 standalone.html');
  const Cs = await load(STANDALONE, { reduced: true });
  {
    const win = Cs.win, doc = Cs.doc, C = win.CandyCore, D = win.CANDY_DATA, lab = win.__lab;
    const $ = s => doc.querySelector(s);
    const $$ = s => Array.from(doc.querySelectorAll(s));
    const cells = $$('#board .cell');
    check(doc.querySelectorAll('script[src]').length === 0 && !!C && !!D && !!lab, 'C1 standalone.html 不含任何外部 script 标签，window.CandyCore / CANDY_DATA / __lab 均由内联脚本提供');
    check(cells.length === 64 && hashOf(C, lab.state().board) === '0x198e8d5b' && $('#score').textContent === '0' && $('#movesLeft').textContent === '20', 'C2 单文件版初始盘面 0x198e8d5b、64 格渲染齐全、读数 0 分 / 20 步');
    const mv = C.hint(lab.state().board);
    cells[mv.a].click(); cells[mv.b].click();
    check(lab.state().movesUsed === 1 && lab.state().score === 30 && $('#score').textContent === '30' && $('#movesLeft').textContent === '19', 'C3 单文件版点击提示步 → 得分 30、剩余 19 步');
    $('#btnHint').click();
    check($$('#board .cell.hint').length === 2 && JSON.stringify(lab.hintMove()) === JSON.stringify(C.hint(lab.state().board)), 'C4 单文件版「提示」按钮可用，高亮 2 格');
    check(win.__errors.length === 0 && Cs.jsdomErrors.length === 0, 'C5 实例 C：单文件版没有任何未捕获错误 / jsdomError（无外部资源请求）');
  }
  Cs.dom.window.close();

  /* ---------- 收尾 ---------- */
  console.log('\n总计：' + okCount + ' 项通过，' + failCount + ' 项失败');
  if (failCount === 0) console.log('UI TEST PASSED');
  else console.log('UI TEST FAILED');
  process.exit(failCount === 0 ? 0 : 1);
})().catch(err => {
  console.error('UI 测试运行异常：', err && err.stack ? err.stack : err);
  process.exit(1);
});
