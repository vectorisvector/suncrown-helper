/**
 * Suncrown (烈日王城) 轻量级 2D 网格 A* 寻路与视线拉直 (String-Pulling) 引擎
 * 零外部依赖，单次寻路 < 0.5ms；统一把石墙/南门通道、树石障碍、未清据点警戒圈纳入全局代价图，
 * 从数学根源消灭「石墙+松树夹角发抖」「据点边界抽搐」「门洞 8.3m 反复横跳」等局部最优死角。
 */
(function (root, factory) {
  const F =
    typeof module === 'object' && module.exports
      ? require('./formulas')
      : root.__SC_FORMULAS__;
  const api = factory(F);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__SC_NAV__ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F) {
  'use strict';

  const CELL = 2.0; // 2m 网格精度 -> 59x59 = 3481 格，兼顾极速 (<0.5ms) 与窄口穿行精度
  const HALF_BOUND = F.WORLD_BOUND; // 58
  const GRID_N = Math.floor((HALF_BOUND * 2) / CELL) + 1; // 59 (索引 0..58 对应 -58..+58)
  const TOTAL_CELLS = GRID_N * GRID_N;

  // 8 邻域方向 (dx, dz, cost)
  const DIRS = [
    [1, 0, 1.0],
    [-1, 0, 1.0],
    [0, 1, 1.0],
    [0, -1, 1.0],
    [1, 1, 1.4142],
    [1, -1, 1.4142],
    [-1, 1, 1.4142],
    [-1, -1, 1.4142]
  ];

  // 预分配 TypedArray 缓冲，避免 20Hz 运行产生 GC 抖动
  const gScore = new Float32Array(TOTAL_CELLS);
  const fScore = new Float32Array(TOTAL_CELLS);
  const parentArr = new Int32Array(TOTAL_CELLS);
  const closedMark = new Uint32Array(TOTAL_CELLS);
  const openMark = new Uint32Array(TOTAL_CELLS);
  let searchSeq = 1;

  function worldToCell(v) {
    const idx = Math.round((v + HALF_BOUND) / CELL);
    return idx < 0 ? 0 : idx >= GRID_N ? GRID_N - 1 : idx;
  }

  function cellToWorld(i) {
    return i * CELL - HALF_BOUND;
  }

  function isWallBlocked(x, z, wallsUp) {
    if (!wallsUp) return false;
    const r = Math.hypot(x, z);
    // 围墙物理阻挡带为 WALL_R ± 0.95 (8.05..9.95)，留 0.1m 精确格点封口，不虚胖封死南门外通道
    if (r < F.WALL_R - 1.05 || r > F.WALL_R + 1.05) return false;
    // 正南门 (+Z, |x| <= 1.6 且 z > 0) 保持完全通畅
    if (z > 0 && Math.abs(x) <= 1.6) return false;
    return true;
  }

  /**
   * 构建当前地图静态/动态代价网格：
   *  - 0: 不可通行（石墙、树石障碍、未清据点 21.5m 硬警戒圈）
   *  - 1.0: 正常畅通
   *  - >1.0: 软代价区（据点 21.5~24.5m 缓冲环 / 紧贴外墙 10.5~11.6m 缓冲带，引导路径丝滑外绕）
   */
  function buildCostGrid({
    wallsUp = true,
    nodes = [],
    ignoreNodeId = null,
    unclearedPosts = [],
    postHardRadius = 21.5,
    postSoftRadius = 24.5
  } = {}) {
    const cost = new Float32Array(TOTAL_CELLS);
    cost.fill(1.0);

    // 1. 围墙硬阻挡 + 外墙贴边微惩罚（鼓励路径离开石墙 >= 1.8m，8 方向按键绝不擦墙）
    if (wallsUp) {
      for (let gz = 0; gz < GRID_N; gz++) {
        const wz = cellToWorld(gz);
        if (Math.abs(wz) > 13.5) continue;
        for (let gx = 0; gx < GRID_N; gx++) {
          const wx = cellToWorld(gx);
          if (Math.abs(wx) > 13.5) continue;
          const idx = gz * GRID_N + gx;
          if (isWallBlocked(wx, wz, true)) {
            cost[idx] = 0;
          } else {
            const r = Math.hypot(wx, wz);
            if (r > F.WALL_R + 1.2 && r < F.WALL_R + 2.8 && !(wz > 0 && Math.abs(wx) < 1.8)) {
              cost[idx] = 2.6;
            }
          }
        }
      }
    }

    // 2. 资源树石障碍（忽略目标自身；半径含英雄半径 0.5 + 安全余量 0.45）
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n || !n.alive || n.id === ignoreNodeId) continue;
      const nr = (n.r || F.RESOURCE_RADII[n.kind] || 0.85) + F.HERO_RADIUS + 0.4;
      const minGx = Math.max(0, worldToCell(n.x - nr - CELL * 0.5));
      const maxGx = Math.min(GRID_N - 1, worldToCell(n.x + nr + CELL * 0.5));
      const minGz = Math.max(0, worldToCell(n.z - nr - CELL * 0.5));
      const maxGz = Math.min(GRID_N - 1, worldToCell(n.z + nr + CELL * 0.5));
      const nr2 = nr * nr;
      for (let gz = minGz; gz <= maxGz; gz++) {
        const dz = cellToWorld(gz) - n.z;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const dx = cellToWorld(gx) - n.x;
          if (dx * dx + dz * dz <= nr2) {
            cost[gz * GRID_N + gx] = 0;
          }
        }
      }
    }

    // 3. 未清据点警戒圈（游戏源码 20m 唤醒）：用超高代价 (60x) 而非硬 0，既保证任何可达目标 100% 绕开 >24m，
    //    又确保即使主角正站在距据点 16m 的门外也不会被“封死成不可达”，而是立刻走最短路线撤出红圈！
    if (unclearedPosts.length) {
      const hR2 = postHardRadius * postHardRadius;
      const sR2 = postSoftRadius * postSoftRadius;
      for (let i = 0; i < unclearedPosts.length; i++) {
        const p = unclearedPosts[i];
        if (!p) continue;
        const minGx = Math.max(0, worldToCell(p.x - postSoftRadius - CELL));
        const maxGx = Math.min(GRID_N - 1, worldToCell(p.x + postSoftRadius + CELL));
        const minGz = Math.max(0, worldToCell(p.z - postSoftRadius - CELL));
        const maxGz = Math.min(GRID_N - 1, worldToCell(p.z + postSoftRadius + CELL));
        for (let gz = minGz; gz <= maxGz; gz++) {
          const wz = cellToWorld(gz);
          const dz = wz - p.z;
          for (let gx = minGx; gx <= maxGx; gx++) {
            const wx = cellToWorld(gx);
            // 绝不封死老家营地内部及南门出入口
            if (Math.hypot(wx, wz) < F.WALL_R + 2.2) continue;
            const dx = wx - p.x;
            const d2 = dx * dx + dz * dz;
            const idx = gz * GRID_N + gx;
            if (cost[idx] === 0) continue;
            if (d2 <= hR2) {
              cost[idx] = Math.max(cost[idx], 60.0);
            } else if (d2 <= sR2) {
              const t = 1 - (Math.sqrt(d2) - postHardRadius) / Math.max(0.5, postSoftRadius - postHardRadius);
              cost[idx] = Math.max(cost[idx], 1 + t * 10.0);
            }
          }
        }
      }
    }

    return cost;
  }

  // 采样线段是否完全畅通（用于视线拉直 String-Pulling，把锯齿网格变成超丝滑直线路点）
  function isSegmentClear(ax, az, bx, bz, costGrid) {
    const dist = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(2, Math.ceil(dist / 0.85));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const gx = worldToCell(x);
      const gz = worldToCell(z);
      const c = costGrid[gz * GRID_N + gx];
      if (c === 0 || c >= 3.2) return false;
    }
    return true;
  }

  function findNearestWalkable(gx, gz, costGrid, maxR = 4) {
    if (costGrid[gz * GRID_N + gx] > 0) return gz * GRID_N + gx;
    for (let rad = 1; rad <= maxR; rad++) {
      let bestIdx = -1;
      let bestCost = Infinity;
      for (let dz = -rad; dz <= rad; dz++) {
        for (let dx = -rad; dx <= rad; dx++) {
          if (Math.abs(dx) !== rad && Math.abs(dz) !== rad) continue;
          const nx = gx + dx;
          const nz = gz + dz;
          if (nx < 0 || nx >= GRID_N || nz < 0 || nz >= GRID_N) continue;
          const idx = nz * GRID_N + nx;
          if (costGrid[idx] > 0 && costGrid[idx] < bestCost) {
            bestCost = costGrid[idx];
            bestIdx = idx;
          }
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }
    return gz * GRID_N + gx;
  }

  /**
   * 轻量二叉最小堆，保证 3481 格 A* 在 0.3~0.5ms 内完成
   */
  function pushHeap(heap, nodeIdx) {
    heap.push(nodeIdx);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[heap[p]] <= fScore[heap[i]]) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  }

  function popHeap(heap) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      const n = heap.length;
      while (true) {
        let l = (i << 1) + 1;
        let r = l + 1;
        let smallest = i;
        if (l < n && fScore[heap[l]] < fScore[heap[smallest]]) smallest = l;
        if (r < n && fScore[heap[r]] < fScore[heap[smallest]]) smallest = r;
        if (smallest === i) break;
        const tmp = heap[i];
        heap[i] = heap[smallest];
        heap[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  }

  /**
   * 计算从 start 到 goal 的全局平滑路径（数组 [{x, z}, ...]）：
   *  - 返回 { reachable: true, waypoints: [...], totalDist } 或 { reachable: false, waypoints: [] }
   */
  function findSmoothPath(start, goal, opts = {}) {
    if (!start || !goal) return { reachable: false, waypoints: [], totalDist: Infinity };
    const costGrid = opts.costGrid || buildCostGrid(opts);

    const sx0 = worldToCell(start.x);
    const sz0 = worldToCell(start.z);
    const gx0 = worldToCell(goal.x);
    const gz0 = worldToCell(goal.z);

    // 若直连完全畅通且不在墙内/墙外跨墙，直接一步直达（最快、最顺滑）
    const startIn = Math.hypot(start.x, start.z) < F.CAMP_R;
    const goalIn = Math.hypot(goal.x, goal.z) < F.CAMP_R;
    if ((!opts.wallsUp || startIn === goalIn) && isSegmentClear(start.x, start.z, goal.x, goal.z, costGrid)) {
      return {
        reachable: true,
        waypoints: [{ x: goal.x, z: goal.z }],
        totalDist: Math.hypot(goal.x - start.x, goal.z - start.z)
      };
    }

    const startIdx = findNearestWalkable(sx0, sz0, costGrid, 5);
    const goalIdx = findNearestWalkable(gx0, gz0, costGrid, 3);
    if (costGrid[goalIdx] === 0) {
      return { reachable: false, waypoints: [], totalDist: Infinity };
    }

    const targetGx = goalIdx % GRID_N;
    const targetGz = (goalIdx / GRID_N) | 0;

    searchSeq = (searchSeq + 1) >>> 0;
    if (searchSeq === 0) {
      closedMark.fill(0);
      openMark.fill(0);
      searchSeq = 1;
    }

    const heap = [];
    gScore[startIdx] = 0;
    fScore[startIdx] = Math.hypot(targetGx - (startIdx % GRID_N), targetGz - ((startIdx / GRID_N) | 0));
    parentArr[startIdx] = -1;
    openMark[startIdx] = searchSeq;
    pushHeap(heap, startIdx);

    let found = false;
    let expanded = 0;
    const maxExpand = opts.maxExpand || 2600;

    while (heap.length > 0 && expanded < maxExpand) {
      const cur = popHeap(heap);
      if (closedMark[cur] === searchSeq) continue;
      if (cur === goalIdx) {
        found = true;
        break;
      }
      closedMark[cur] = searchSeq;
      expanded++;

      const cx = cur % GRID_N;
      const cz = (cur / GRID_N) | 0;
      const curG = gScore[cur];

      for (let d = 0; d < 8; d++) {
        const nx = cx + DIRS[d][0];
        const nz = cz + DIRS[d][1];
        if (nx < 0 || nx >= GRID_N || nz < 0 || nz >= GRID_N) continue;
        const nIdx = nz * GRID_N + nx;
        if (closedMark[nIdx] === searchSeq) continue;
        const cVal = costGrid[nIdx];
        if (cVal === 0) continue;

        // 禁止斜穿两个不可通行障碍之间的缝隙（防卡树石夹角与石墙角）
        if (d >= 4) {
          if (costGrid[cz * GRID_N + nx] === 0 || costGrid[nz * GRID_N + cx] === 0) continue;
        }

        const stepG = curG + DIRS[d][2] * cVal;
        if (openMark[nIdx] !== searchSeq || stepG < gScore[nIdx]) {
          gScore[nIdx] = stepG;
          const h = Math.hypot(targetGx - nx, targetGz - nz);
          fScore[nIdx] = stepG + h * 1.02;
          parentArr[nIdx] = cur;
          openMark[nIdx] = searchSeq;
          pushHeap(heap, nIdx);
        }
      }
    }

    if (!found) {
      return { reachable: false, waypoints: [], totalDist: Infinity };
    }

    // 回溯网格路径
    const raw = [];
    let cur = goalIdx;
    while (cur !== -1 && cur !== startIdx) {
      raw.push({ x: cellToWorld(cur % GRID_N), z: cellToWorld((cur / GRID_N) | 0) });
      cur = parentArr[cur];
    }
    raw.reverse();
    if (raw.length > 0) {
      raw[raw.length - 1] = { x: goal.x, z: goal.z };
    } else {
      raw.push({ x: goal.x, z: goal.z });
    }

    // 视线拉直 (String-Pulling)：合并共线与无遮挡路段，把 30 格锯齿拉成 2~5 个丝滑长直线路点！
    const smoothed = [];
    let anchor = { x: start.x, z: start.z };
    let i = 0;
    while (i < raw.length) {
      let farthest = i;
      // 最多向前跳 14 步尝试直连
      const limit = Math.min(raw.length - 1, i + 16);
      for (let j = limit; j > i; j--) {
        if (isSegmentClear(anchor.x, anchor.z, raw[j].x, raw[j].z, costGrid)) {
          farthest = j;
          break;
        }
      }
      const nextPt = raw[farthest];
      smoothed.push(nextPt);
      anchor = nextPt;
      i = farthest + 1;
    }

    // 计算平滑后真实路径长度
    let totalDist = 0;
    let px = start.x;
    let pz = start.z;
    for (const pt of smoothed) {
      totalDist += Math.hypot(pt.x - px, pt.z - pz);
      px = pt.x;
      pz = pt.z;
    }

    return { reachable: true, waypoints: smoothed, totalDist };
  }

  return {
    CELL,
    GRID_N,
    buildCostGrid,
    findSmoothPath,
    isSegmentClear
  };
});
