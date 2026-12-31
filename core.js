/* ============================================================================
 * 糖霜星盘 · 规则内核 core.js（UMD：浏览器 window.CandyCore / Node module.exports）
 * ----------------------------------------------------------------------------
 * 纯逻辑、零依赖、零随机源：所有随机数来自 createRng(seed)（mulberry32），
 * 本文件不调用任何内置随机函数、不读系统时钟（不使用 Date / performance 计时）。
 *
 * 规则口径（与 brief.md「统一口径」逐字对应）：
 *   · 盘面 8×8（行 r、列 c 均 0..7，行主序 i = r*8 + c），糖 6 种（0..5），空位记 -1。
 *   · 连段：同行/同列极大同色连续段，长度 ≥ 3。三连清 3 格；四连再向两端各延展 1 格；
 *     五连及以上横贯整行（横向）或整列（纵向）。
 *   · 消除计分：每清 1 格 10 分 × 连锁倍率（1→×1，2→×1.5，3→×2，≥4→×2.5），
 *     roundHalfUp(10·n·num, den) = floor((2·10·n·num + den) / (2·den))。
 *   · 下落补位：逐列（c = 0→7）先压缩非空糖块，再从最低空位向上用同一条 rng 流补新糖。
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CandyCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 0. 常量
   * ------------------------------------------------------------------ */
  const SIZE = 8;                    // 盘面边长
  const CELLS = SIZE * SIZE;         // 64 格
  const TYPES = 6;                   // 6 种糖
  const MIN_RUN = 3;                 // 成段最短长度
  const FOUR_LEN = 4;                // 四连：向两端延展
  const FIVE_LEN = 5;                // 五连及以上：横贯整行/整列
  const BASE_SCORE = 10;             // 每清除 1 格的基础分
  const HOLE = -1;                   // 空位（仅存在于 resolve 的中间态）
  const MAX_CHAIN = 64;              // 连锁段数上限（防死循环的保险丝，正常对局 ≤ 10）
  const MAX_SHUFFLE_ATTEMPTS = 500;  // 死局洗牌的最大尝试次数
  const SHUFFLE_STRIDE = 7919;       // 洗牌种子步进：seed' = seed + movesUsed * 7919
  const ROUND_LIMIT = 0xffffffff;

  // 非法操作的原因码（swap / applyMove 共用）
  const REASON = {
    OUT_OF_RANGE: 'out-of-range',   // 格子编号越界
    NOT_ADJACENT: 'not-adjacent',   // 两格不相邻（含同一格、斜对角）
    SAME_PIECE: 'same-piece',       // 两格是同一种糖，交换没有意义
    NO_MATCH: 'no-match',           // 交换后凑不出包含这两格的三连
    NOT_PLAYING: 'not-playing'      // 关卡已结束（已通关或步数用尽）
  };

  /* ------------------------------------------------------------------ *
   * 1. 确定性随机：mulberry32
   * ------------------------------------------------------------------ */
  function createRng(seed) {
    const rng = {
      _a: (seed >>> 0),
      // 返回 [0, 1) 的浮点数，并把内部状态推进 1 步
      next() {
        rng._a = (rng._a + 0x6d2b79f5) >>> 0;
        let t = rng._a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      // 返回 [0, n) 的整数
      int(n) {
        return Math.floor(rng.next() * n);
      },
      // 当前内部状态（uint32）
      state() {
        return rng._a >>> 0;
      },
      // 复制一份处于同一状态的随机流（互不影响）
      clone() {
        return createRng(rng._a);
      }
    };
    return rng;
  }

  /* ------------------------------------------------------------------ *
   * 2. 盘面小工具
   * ------------------------------------------------------------------ */
  function rowOf(i) { return (i / SIZE) | 0; }
  function colOf(i) { return i % SIZE; }
  function cellOf(r, c) { return r * SIZE + c; }
  function inBoard(i) { return typeof i === 'number' && i >= 0 && i < CELLS && (i | 0) === i; }

  // 上下或左右相邻（曼哈顿距离恰为 1）
  function areAdjacent(a, b) {
    if (!inBoard(a) || !inBoard(b) || a === b) return false;
    return Math.abs(rowOf(a) - rowOf(b)) + Math.abs(colOf(a) - colOf(b)) === 1;
  }

  // 32 位 FNV-1a 风格盘面校验和（每格取 v+1，使 0 也参与混淆）
  function boardHash(board) {
    let h = 0x811c9dc5;
    for (let i = 0; i < CELLS; i++) {
      h = Math.imul(h ^ ((board[i] + 1) & 0xff), 0x01000193);
    }
    return h >>> 0;
  }
  function hex32(n) {
    return '0x' + ('00000000' + (n >>> 0).toString(16)).slice(-8);
  }

  /* ------------------------------------------------------------------ *
   * 3. 连段与消除集合
   * ------------------------------------------------------------------ */

  // 长度 → 档位：'three'（三连）/ 'four'（四连）/ 'five'（五连及以上）
  function runKind(len) {
    if (len >= FIVE_LEN) return 'five';
    if (len === FOUR_LEN) return 'four';
    return 'three';
  }

  // 一段连段的格子与奖励格
  function buildRun(board, dir, row, col, len) {
    const type = board[cellOf(row, col)];
    const cells = [];
    for (let k = 0; k < len; k++) {
      cells.push(dir === 'h' ? cellOf(row, col + k) : cellOf(row + k, col));
    }
    const kind = runKind(len);
    let extra = [];
    if (kind === 'four') {
      // 四连延展：沿连线方向的两端各多清 1 格（越界则不加）
      if (dir === 'h') {
        if (col - 1 >= 0) extra.push(cellOf(row, col - 1));
        if (col + len < SIZE) extra.push(cellOf(row, col + len));
      } else {
        if (row - 1 >= 0) extra.push(cellOf(row - 1, col));
        if (row + len < SIZE) extra.push(cellOf(row + len, col));
      }
    } else if (kind === 'five') {
      // 五连横贯：整行（横向连段）或整列（纵向连段）全部清空，奖励格 = 该线不在连段内的格子
      const inRun = new Set(cells);
      for (let k = 0; k < SIZE; k++) {
        const id = dir === 'h' ? cellOf(row, k) : cellOf(k, col);
        if (!inRun.has(id)) extra.push(id);
      }
    }
    extra.sort((x, y) => x - y);
    return { type, dir, row, col, len, kind, cells, extra };
  }

  /**
   * 找出盘面上所有连段。
   * 扫描顺序固定：先横向（行 0→7，段起列 0→7），再纵向（列 0→7，段起行 0→7）。
   * 返回 { runs, matched, cleared, extras }：
   *   matched = 所有连段自身格子的升序去重列表；
   *   cleared = matched ∪ 所有奖励格（四连两端 / 五连整线）的升序去重列表（即本段要清掉的格子）；
   *   extras  = cleared 中不属于任何连段自身的格子。
   */
  function findMatches(board) {
    const runs = [];
    // 横向
    for (let r = 0; r < SIZE; r++) {
      let c = 0;
      while (c < SIZE) {
        const t = board[cellOf(r, c)];
        let e = c + 1;
        while (e < SIZE && board[cellOf(r, e)] === t) e++;
        if (t !== HOLE && e - c >= MIN_RUN) runs.push(buildRun(board, 'h', r, c, e - c));
        c = e;
      }
    }
    // 纵向
    for (let c = 0; c < SIZE; c++) {
      let r = 0;
      while (r < SIZE) {
        const t = board[cellOf(r, c)];
        let e = r + 1;
        while (e < SIZE && board[cellOf(e, c)] === t) e++;
        if (t !== HOLE && e - r >= MIN_RUN) runs.push(buildRun(board, 'v', r, c, e - r));
        r = e;
      }
    }
    const matchedSet = new Set();
    const clearedSet = new Set();
    for (const run of runs) {
      for (const id of run.cells) { matchedSet.add(id); clearedSet.add(id); }
      for (const id of run.extra) clearedSet.add(id);
    }
    const matched = Array.from(matchedSet).sort((x, y) => x - y);
    const cleared = Array.from(clearedSet).sort((x, y) => x - y);
    const extras = cleared.filter(id => !matchedSet.has(id));
    return { runs, matched, cleared, extras };
  }

  /* ------------------------------------------------------------------ *
   * 4. 计分
   * ------------------------------------------------------------------ */

  // 连锁倍率（有理数，避免浮点）：连锁 1 → 1/1，2 → 3/2，3 → 2/1，≥4 → 5/2
  function chainMultiplier(chain) {
    if (chain <= 1) return { num: 1, den: 1 };
    if (chain === 2) return { num: 3, den: 2 };
    if (chain === 3) return { num: 2, den: 1 };
    return { num: 5, den: 2 };
  }

  // 四舍五入（.5 向上）：p、q 为非负整数且 q > 0
  function roundHalfUp(p, q) {
    return Math.floor((2 * p + q) / (2 * q));
  }

  // 一段消除的得分：10 分/格 × 连锁倍率，整数（.5 向上取整）
  function gainFor(clearedCount, chain) {
    if (clearedCount <= 0) return 0;
    const m = chainMultiplier(chain);
    return roundHalfUp(BASE_SCORE * clearedCount * m.num, m.den);
  }

  /* ------------------------------------------------------------------ *
   * 5. 初始盘面 newBoard(seed)
   * ------------------------------------------------------------------ */
  function fillBoard(board, rng) {
    // 行主序逐格填；若抽到的糖会立刻与左侧两格或上方两格组成三连，则重抽
    for (let i = 0; i < CELLS; i++) {
      const r = rowOf(i), c = colOf(i);
      let v = rng.int(TYPES);
      for (;;) {
        const leftPair = c >= 2 && board[i - 1] === v && board[i - 2] === v;
        const upPair = r >= 2 && board[i - SIZE] === v && board[i - 2 * SIZE] === v;
        if (!leftPair && !upPair) break;
        v = rng.int(TYPES);
      }
      board[i] = v;
    }
  }

  /**
   * 生成种子对应的初始盘面：无现成三连，且至少有一个合法步。
   * 返回 { seed, board, rng, retries, hash }：
   *   rng 已推进到「填盘结束」的位置，后续 resolve 的补位直接沿用它（同一条随机流）。
   *   极端情况下整盘无合法步，则继续用同一条 rng 流重填（retries 计数）。
   */
  function newBoard(seed) {
    const s = seed >>> 0;
    const rng = createRng(s);
    const board = new Array(CELLS).fill(0);
    let retries = 0;
    for (;;) {
      fillBoard(board, rng);
      if (hasLegalMove(board)) break;
      retries++;
    }
    return { seed: s, board, rng, retries, hash: boardHash(board) };
  }

  /* ------------------------------------------------------------------ *
   * 6. 交换
   * ------------------------------------------------------------------ */

  /**
   * 尝试交换 a、b 两格（原地修改 board）。
   * 合法条件：两格相邻、糖种不同、交换后存在至少一个连段包含 a 或 b。
   * 合法 → 棋盘已交换，返回 { ok:true, a, b }；
   * 不合法 → 棋盘保持原样，返回 { ok:false, a, b, reason }。
   */
  function swap(board, a, b) {
    if (!inBoard(a) || !inBoard(b)) return { ok: false, a, b, reason: REASON.OUT_OF_RANGE };
    if (!areAdjacent(a, b)) return { ok: false, a, b, reason: REASON.NOT_ADJACENT };
    if (board[a] === board[b]) return { ok: false, a, b, reason: REASON.SAME_PIECE };
    let t = board[a]; board[a] = board[b]; board[b] = t;
    const m = findMatches(board);
    const hits = m.matched.indexOf(a) >= 0 || m.matched.indexOf(b) >= 0;
    if (!hits) {
      // 换不出三连：换回原位（board 与调用前逐格相同）
      t = board[a]; board[a] = board[b]; board[b] = t;
      return { ok: false, a, b, reason: REASON.NO_MATCH };
    }
    return { ok: true, a, b, board };
  }

  // 只判断、不改变棋盘
  function isLegalSwap(board, a, b) {
    if (!inBoard(a) || !inBoard(b) || !areAdjacent(a, b)) return false;
    if (board[a] === board[b]) return false;
    let t = board[a]; board[a] = board[b]; board[b] = t;
    const m = findMatches(board);
    const ok = m.matched.indexOf(a) >= 0 || m.matched.indexOf(b) >= 0;
    t = board[a]; board[a] = board[b]; board[b] = t;
    return ok;
  }

  /* ------------------------------------------------------------------ *
   * 7. 合法步枚举与提示
   * ------------------------------------------------------------------ */

  /**
   * 按固定顺序枚举全部合法步：a = 0→63；对每个 a 先试右邻 (a, a+1)，再试下邻 (a, a+8)。
   * 顺序即提示顺序：hint(board) 返回其中第一步。
   */
  function findLegalMoves(board) {
    const moves = [];
    for (let a = 0; a < CELLS; a++) {
      const r = rowOf(a), c = colOf(a);
      if (c + 1 < SIZE && isLegalSwap(board, a, a + 1)) moves.push({ a, b: a + 1 });
      if (r + 1 < SIZE && isLegalSwap(board, a, a + SIZE)) moves.push({ a, b: a + SIZE });
    }
    return moves;
  }

  function hasLegalMove(board) {
    for (let a = 0; a < CELLS; a++) {
      const r = rowOf(a), c = colOf(a);
      if (c + 1 < SIZE && isLegalSwap(board, a, a + 1)) return true;
      if (r + 1 < SIZE && isLegalSwap(board, a, a + SIZE)) return true;
    }
    return false;
  }

  // 提示：行主序第一步合法交换；无合法步返回 null
  function hint(board) {
    for (let a = 0; a < CELLS; a++) {
      const r = rowOf(a), c = colOf(a);
      if (c + 1 < SIZE && isLegalSwap(board, a, a + 1)) return { a, b: a + 1 };
      if (r + 1 < SIZE && isLegalSwap(board, a, a + SIZE)) return { a, b: a + SIZE };
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   * 8. 消除 → 下落 → 补位 → 连锁 resolve(board, rng)
   * ------------------------------------------------------------------ */

  /**
   * 反复执行「找连段 → 清除计分 → 下落补位」，直到盘面稳定（无连段）。
   * board 原地变成最终稳定盘面；rng 被推进（补位消耗）。返回：
   * {
   *   steps: [ { chain, runs, matched, cleared, clearedByType, gain, multiplier,
   *              beforeClear, afterClear, afterFall, newPieces } ],
   *   chainCount, totalGain, clearedTotal, clearedByType, board
   * }
   * 若进入时盘面没有连段：steps 为空、rng 不动、棋盘不动。
   */
  function resolve(board, rng) {
    const steps = [];
    let chainCount = 0;
    let totalGain = 0;
    let clearedTotal = 0;
    const clearedByTypeAll = new Array(TYPES).fill(0);

    for (;;) {
      const m = findMatches(board);
      if (m.cleared.length === 0) break;
      chainCount++;
      if (chainCount > MAX_CHAIN) {
        throw new Error('糖霜星盘：连锁超过 ' + MAX_CHAIN + ' 段，请检查盘面数据');
      }

      const beforeClear = board.slice();
      const n = m.cleared.length;
      const gain = gainFor(n, chainCount);
      const stepByType = new Array(TYPES).fill(0);

      // ① 清除：先按每格自身的糖种计数，再置空
      for (const id of m.cleared) {
        const t = board[id];
        stepByType[t]++;
        clearedByTypeAll[t]++;
        board[id] = HOLE;
      }
      const afterClear = board.slice();

      // ② 下落 + 补位：逐列（c = 0→7）处理
      const newPieces = [];
      for (let c = 0; c < SIZE; c++) {
        let write = SIZE - 1;
        for (let r = SIZE - 1; r >= 0; r--) {
          const v = board[cellOf(r, c)];
          if (v !== HOLE) {
            board[cellOf(write, c)] = v;
            write--;
          }
        }
        // 此时 0..write 是空位：从最低的空位（行号 write）向上，逐格从同一条 rng 流取新糖
        for (let r = write; r >= 0; r--) {
          const v = rng.int(TYPES);
          const id = cellOf(r, c);
          board[id] = v;
          newPieces.push({ cell: id, type: v });
        }
      }
      const afterFall = board.slice();

      steps.push({
        chain: chainCount,
        runs: m.runs,
        matched: m.matched,
        cleared: m.cleared.slice(),
        clearedCount: n,
        matchedCount: m.matched.length,
        clearedByType: stepByType,
        gain,
        multiplier: chainMultiplier(chainCount),
        beforeClear,
        afterClear,
        afterFall,
        newPieces
      });
      totalGain += gain;
      clearedTotal += n;
    }

    return {
      steps,
      chainCount,
      totalGain,
      clearedTotal,
      clearedByType: clearedByTypeAll,
      board
    };
  }

  /* ------------------------------------------------------------------ *
   * 9. 死局洗牌 reshuffle(board, seed)
   * ------------------------------------------------------------------ */

  /**
   * 若盘面已有合法步：原样返回副本（shuffled:false, attempts:0）。
   * 若盘面没有合法步：以 seed 为随机源，对「原盘多重集」做 Fisher–Yates 洗牌，
   * 直到得到一个「没有现成三连、且至少有一个合法步」的盘面；最多尝试 MAX_SHUFFLE_ATTEMPTS 次。
   * 不修改传入的 board。返回 { ok, shuffled, attempts, seed, board }。
   */
  function reshuffle(board, seed) {
    const s = seed >>> 0;
    const original = board.slice();
    if (hasLegalMove(original)) {
      return { ok: true, shuffled: false, attempts: 0, seed: s, board: original };
    }
    const rng = createRng(s);
    for (let attempt = 1; attempt <= MAX_SHUFFLE_ATTEMPTS; attempt++) {
      const cand = original.slice();
      for (let i = CELLS - 1; i >= 1; i--) {
        const j = rng.int(i + 1);
        const t = cand[i]; cand[i] = cand[j]; cand[j] = t;
      }
      if (findMatches(cand).cleared.length === 0 && hasLegalMove(cand)) {
        return { ok: true, shuffled: true, attempts: attempt, seed: s, board: cand };
      }
    }
    // 极端退化多重集（例如 64 格全是同一种糖）才会走到这里：无法通过换位得到合法步
    return { ok: false, shuffled: false, attempts: MAX_SHUFFLE_ATTEMPTS, seed: s, board: original };
  }

  /* ------------------------------------------------------------------ *
   * 10. 关卡状态机
   * ------------------------------------------------------------------ */

  function fail(msg) { throw new Error('糖霜星盘：' + msg); }

  /**
   * 依据 data.js 的 LEVELS 创建一关的初始状态（不修改 levels）。
   * state = {
   *   levelIndex, levelId, name, seed, board, rng, initialHash,
   *   score, movesTotal, movesLeft, movesUsed,
   *   target, collect: null | { type, need }, collected: [6],
   *   starScores: [3], status: 'playing' | 'won' | 'lost', rating: 0..3,
   *   chainMax, lastGain, reshuffles
   * }
   */
  function createLevelState(levels, index) {
    if (!Array.isArray(levels) || !levels.length) fail('createLevelState 需要非空的关卡数组');
    if (!(index >= 0 && index < levels.length)) fail('关卡下标越界：' + index);
    const level = levels[index];
    const nb = newBoard(level.seed);
    return {
      levelIndex: index,
      levelId: level.id,
      name: level.name,
      seed: nb.seed,
      board: nb.board,
      rng: nb.rng,
      initialHash: nb.hash,
      score: 0,
      movesTotal: level.moves,
      movesLeft: level.moves,
      movesUsed: 0,
      target: level.target,
      collect: level.collect ? { type: level.collect.type, need: level.collect.need } : null,
      collected: new Array(TYPES).fill(0),
      starScores: level.starScores.slice(),
      status: 'playing',
      rating: 0,
      chainMax: 0,
      lastGain: 0,
      reshuffles: 0
    };
  }

  // 通关条件判定（纯函数）：分数达标，且（若有收集目标）指定糖种已清够。
  // 步数未用尽时目标提前达成也算「已达标」，但关卡仍继续到步数用尽再统一结算星评。
  function isWin(state) {
    if (state.score < state.target) return false;
    if (state.collect && state.collected[state.collect.type] < state.collect.need) return false;
    return true;
  }

  // 失败条件判定（纯函数）：步数已用尽且目标未达成
  function isLose(state) {
    return state.movesLeft <= 0 && !isWin(state);
  }

  // 星评：未通关 0 星；通关后按分数对照 starScores（1★ = 目标分，2★ / 3★ 依次更高）
  function ratingFor(state) {
    if (!isWin(state)) return 0;
    const s = state.starScores;
    if (state.score >= s[2]) return 3;
    if (state.score >= s[1]) return 2;
    return 1;
  }

  // 立即结算某一步的得分（不改动传入的 board / rng）：用于「最佳步 / 最差步」策略
  function previewGain(board, rng, a, b) {
    const cb = board.slice();
    const cr = rng.clone();
    const sw = swap(cb, a, b);
    if (!sw.ok) return { ok: false, gain: 0, chainCount: 0 };
    const res = resolve(cb, cr);
    return { ok: true, gain: res.totalGain, chainCount: res.chainCount };
  }

  /**
   * 执行一步棋：交换 → 结算 → 扣步 → 累计收集 → 死局洗牌 → 判定胜负。
   * 不合法：不改动 state 任何字段，返回 { ok:false, reason }。
   * 合法：返回 { ok:true, a, b, steps, chainCount, totalGain, clearedTotal, clearedByType,
   *              reshuffle, status, rating, score, movesLeft }。
   */
  function applyMove(state, a, b) {
    if (state.status !== 'playing') return { ok: false, a, b, reason: REASON.NOT_PLAYING };
    const sw = swap(state.board, a, b);       // 不合法时 board 已被 swap 复原
    if (!sw.ok) return { ok: false, a, b, reason: sw.reason };

    const res = resolve(state.board, state.rng);
    state.score += res.totalGain;
    state.movesLeft -= 1;
    state.movesUsed += 1;
    for (let t = 0; t < TYPES; t++) state.collected[t] += res.clearedByType[t];
    state.chainMax = Math.max(state.chainMax, res.chainCount);
    state.lastGain = res.totalGain;

    // 稳定后若无可走之步：按确定性种子洗牌（保持多重集，洗后必有合法步）
    let reshuffleInfo = { checked: true, shuffled: false, ok: true, attempts: 0, seed: 0 };
    if (!hasLegalMove(state.board)) {
      const sseed = (state.seed + state.movesUsed * SHUFFLE_STRIDE) >>> 0;
      const rr = reshuffle(state.board, sseed);
      reshuffleInfo = { checked: true, shuffled: !!(rr.ok && rr.shuffled), ok: rr.ok, attempts: rr.attempts, seed: sseed };
      if (rr.ok && rr.shuffled) {
        state.board = rr.board;
        state.reshuffles += 1;
      }
    }

    // 结算：关卡固定打满 movesTotal 步，步数用尽的那一刻统一判定胜负与星评。
    // （目标提前达成时 status 仍为 'playing'，界面提示「目标已达成，继续冲星」。）
    if (state.movesLeft <= 0) {
      if (isWin(state)) {
        state.status = 'won';
        state.rating = ratingFor(state);
      } else {
        state.status = 'lost';
        state.rating = 0;
      }
    } else {
      state.status = 'playing';
      state.rating = 0;
    }

    return {
      ok: true,
      a, b,
      steps: res.steps,
      chainCount: res.chainCount,
      totalGain: res.totalGain,
      clearedTotal: res.clearedTotal,
      clearedByType: res.clearedByType,
      reshuffle: reshuffleInfo,
      status: state.status,
      rating: state.rating,
      score: state.score,
      movesLeft: state.movesLeft
    };
  }

  /**
   * 确定性自动棋手（用于校准关卡与回归测试）：
   *   policy = 'first'（默认，等价于每步照 hint 走）| 'last' | 'min'（即时得分最小）| 'max'（即时得分最大）
   * 同分时取行主序靠前的合法步。返回对局摘要（含逐步 log）。
   */
  function autoPlay(state, policy) {
    const mode = policy || 'first';
    const log = [];
    while (state.status === 'playing') {
      const moves = findLegalMoves(state.board);
      if (!moves.length) break; // 理论上不会发生：applyMove 已在死局时洗牌
      let pick = moves[0];
      if (mode === 'last') {
        pick = moves[moves.length - 1];
      } else if (mode === 'min' || mode === 'max') {
        let bestGain = mode === 'max' ? -1 : Infinity;
        for (const mv of moves) {
          const pg = previewGain(state.board, state.rng, mv.a, mv.b);
          const better = mode === 'max' ? pg.gain > bestGain : pg.gain < bestGain;
          if (better) { bestGain = pg.gain; pick = mv; }
        }
      }
      const r = applyMove(state, pick.a, pick.b);
      if (!r.ok) fail('自动棋手走到非法步：' + JSON.stringify(pick) + ' / ' + r.reason);
      log.push({
        move: state.movesUsed, a: r.a, b: r.b, gain: r.totalGain, chain: r.chainCount,
        score: state.score, reshuffled: !!(r.reshuffle && r.reshuffle.shuffled)
      });
    }
    return {
      policy: mode,
      status: state.status,
      score: state.score,
      movesUsed: state.movesUsed,
      movesLeft: state.movesLeft,
      rating: state.rating,
      chainMax: state.chainMax,
      reshuffles: state.reshuffles,
      collected: state.collected.slice(),
      log
    };
  }

  /* ------------------------------------------------------------------ *
   * 11. 导出
   * ------------------------------------------------------------------ */
  return {
    // 常量
    SIZE, CELLS, TYPES, MIN_RUN, FOUR_LEN, FIVE_LEN, BASE_SCORE, HOLE,
    MAX_CHAIN, MAX_SHUFFLE_ATTEMPTS, SHUFFLE_STRIDE, ROUND_LIMIT, REASON,
    // 随机与工具
    createRng, rowOf, colOf, cellOf, inBoard, areAdjacent, boardHash, hex32,
    // 规则
    runKind, findMatches, chainMultiplier, roundHalfUp, gainFor,
    newBoard, swap, isLegalSwap, findLegalMoves, hasLegalMove, hint,
    resolve, reshuffle,
    // 关卡
    createLevelState, isWin, isLose, ratingFor, previewGain, applyMove, autoPlay
  };
});
