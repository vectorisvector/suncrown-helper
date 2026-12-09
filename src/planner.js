/**
 * Suncrown (烈日王城) 纯函数决策与寻路引擎
 * 零 DOM / 浏览器 API 依赖，供运行期 Autopilot 与 Node.js 单元测试共用。
 */
(function (root, factory) {
  const formulas =
    typeof module === 'object' && module.exports
      ? require('./formulas')
      : root.__SC_FORMULAS__;
  const api = factory(formulas);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__SC_PLANNER__ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F) {
  'use strict';

  const TIER_PRIORITY = {
    chest: 103,
    gem: 102,
    crate: 54, // 饱食充裕时不再长途绕路追木箱，让路给升级急需的木/石/金（路过仍由 driveBy 一刀顺收）
    tree: 50,
    rock: 50,
    gold: 50,
    palm: 10
  };

  function getResourceTier(kind) {
    if (kind === 'chest' || kind === 'gem') return 1;
    if (kind === 'tree' || kind === 'rock' || kind === 'gold' || kind === 'crate') return 2;
    if (kind === 'palm') return 3;
    return 0;
  }

  function getResourcePriority(kind, food = 100, hungerThreshold = 12) {
    if (food <= hungerThreshold) {
      if (kind === 'palm') return 210;
      if (kind === 'crate') return 205;
    }
    if (food <= hungerThreshold + 16) {
      if (kind === 'palm') return 115; // 饱食接近饥饿线前顺手先吃椰枣，永不掉入 <30 停回血区
      if (kind === 'crate') return 108; // 偏饿时木箱(+18饱食)也提至高优
    }
    return TIER_PRIORITY[kind] || 0;
  }

  function dist2D(ax, az, bx, bz) {
    return Math.hypot((bx || 0) - (ax || 0), (bz || 0) - (az || 0));
  }

  function normalizeAngle(rad) {
    let a = rad % (Math.PI * 2);
    if (a > Math.PI) a -= Math.PI * 2;
    if (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function isInsideCamp(x, z, campR = F.CAMP_R) {
    return Math.hypot(x, z) < campR;
  }

  function isInGate(x, z, halfAngle = F.GATE_HALF_ANGLE) {
    // 游戏源码：Math.abs(Math.atan2(x, z)) < 0.2，+Z 方向为正南门
    return Math.abs(Math.atan2(x, z)) < halfAngle;
  }

  function isInGatePillarZone(x, z) {
    const r = Math.hypot(x, z);
    const a = Math.abs(Math.atan2(x, z));
    return r >= F.WALL_R - 1.5 && r <= F.WALL_R + 1.6 && a < 0.45;
  }

  /**
   * 精确复刻游戏 Game.moveHero 的单步物理移动与南门围墙碰撞，供物理仿真测试使用
   */
  function simulateGameMoveStep(pos, mx, mz, dt, { wallsUp = true, speed = F.HERO_BASE_SPEED } = {}) {
    const len = Math.hypot(mx, mz);
    if (len <= 0.05) return { x: pos.x, z: pos.z, collided: false };
    const rx = mx / len;
    const rz = mz / len;
    const prevR = Math.hypot(pos.x, pos.z);
    let nx = pos.x + rx * speed * dt;
    let nz = pos.z + rz * speed * dt;
    let collided = false;

    if (wallsUp && !isInGate(nx, nz)) {
      const wallR = F.WALL_R;
      const thick = F.WALL_COLLISION_THICKNESS; // 0.95
      const curR = Math.hypot(nx, nz) || 1;
      if (Math.abs(curR - wallR) < thick) {
        const clampedR = prevR < wallR ? wallR - thick : wallR + thick;
        nx *= clampedR / curR;
        nz *= clampedR / curR;
        collided = true;
      }
    }

    const b = F.WORLD_BOUND;
    nx = Math.max(-b, Math.min(b, nx));
    nz = Math.max(-b, Math.min(b, nz));
    return { x: nx, z: nz, collided };
  }

  function segmentMinDistToOrigin(ax, az, bx, bz) {
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-8) return Math.hypot(ax, az);
    const t = Math.max(0, Math.min(1, -(ax * dx + az * dz) / len2));
    const px = ax + t * dx;
    const pz = az + t * dz;
    return Math.hypot(px, pz);
  }

  /**
   * 进出营地与跨营地绕墙导航（严格适配南门通道与墙外环绕）
   */
  function planGateWaypoint(hero, target, wallsUp = true) {
    if (!wallsUp) {
      return { x: target.x, z: target.z, viaGate: false, inGateCorridor: false };
    }

    const hr = Math.hypot(hero.x, hero.z);
    const tr = Math.hypot(target.x, target.z);
    const heroIn = hr < F.CAMP_R;
    const targetIn = tr < F.CAMP_R;

    const gateIn = { x: 0, z: 6.2 };
    const gateOut = { x: 0, z: 11.2 };
    const outerRingR = 11.4;

    // 0. 门洞核心走廊保护：若英雄当前处于南门外壳半径带 [CAMP_R, WALL_R+1.4] 且在门洞内，必须先沿中轴线直出/直入
    if (!targetIn && hr >= F.CAMP_R && hr < F.WALL_R + 1.4 && isInGate(hero.x, hero.z, 0.32)) {
      return { x: gateOut.x, z: gateOut.z, viaGate: true, inGateCorridor: true };
    }

    // 1. 营地内 -> 营地外：先对齐南门内侧通道，再直线穿出南门
    if (heroIn && !targetIn) {
      if (Math.abs(hero.x) > 0.75 || hero.z < 4.5) {
        return { x: gateIn.x, z: gateIn.z, viaGate: true, inGateCorridor: false };
      }
      return { x: gateOut.x, z: gateOut.z, viaGate: true, inGateCorridor: true };
    }

    // 2. 营地外 -> 营地内：沿围墙外环绕行到正南门外侧，再直线北上进门
    if (!heroIn && targetIn) {
      const heroAngle = Math.atan2(hero.x, hero.z);
      if (Math.abs(heroAngle) < 0.2 && hero.z > 6.2) {
        // 已在南门正前方，先收拢横向偏移再穿过城门
        if (hr >= F.WALL_R - 0.3 && Math.abs(hero.x) > 0.72) {
          return { x: 0, z: Math.max(F.WALL_R + 1.5, hero.z), viaGate: true, inGateCorridor: true };
        }
        if (hr > F.WALL_R - 1.1) {
          return { x: gateIn.x, z: gateIn.z, viaGate: true, inGateCorridor: true };
        }
        return { x: target.x, z: target.z, viaGate: false, inGateCorridor: false };
      }
      // 尚未对准南门，沿 outerRingR 绕最短圆弧向 angle=0（南门外侧）靠近（仅在 < 10.2m 时轻微外推，避免环线边界震荡）
      if (hr < 10.2) {
        const pushAngle = heroAngle;
        return {
          x: Math.sin(pushAngle) * outerRingR,
          z: Math.cos(pushAngle) * outerRingR,
          viaGate: true,
          inGateCorridor: false
        };
      }
      const step = 0.55;
      let nextAngle = 0;
      if (Math.abs(heroAngle) > step) {
        nextAngle = heroAngle - Math.sign(heroAngle) * step;
      }
      return {
        x: Math.sin(nextAngle) * outerRingR,
        z: Math.cos(nextAngle) * outerRingR,
        viaGate: true,
        inGateCorridor: Math.abs(heroAngle) < 0.28
      };
    }

    // 3. 营地外 -> 营地外：若直连线段会撞到围墙，则沿墙外环绕最短圆弧（小步长+外推，确保 8 方向 WASD 绝不朝墙内扎入）
    if (!heroIn && !targetIn) {
      const minD = segmentMinDistToOrigin(hero.x, hero.z, target.x, target.z);
      if (minD < F.WALL_R + 1.55) {
        const heroAngle = Math.atan2(hero.x, hero.z);
        const targetAngle = Math.atan2(target.x, target.z);
        const diff = normalizeAngle(targetAngle - heroAngle);
        const sign = Math.sign(diff || 1);
        // 紧贴外墙 (hr < 11.8) 时用小角度步长 0.22 rad + 外扩目标半径 12.6m，保证量化成 8 向按键仍严格向外切线滑行
        const step = Math.min(Math.abs(diff), hr < 11.8 ? 0.22 : 0.38) * sign;
        const nextAngle = heroAngle + step;
        const ringR = Math.max(12.6, Math.min(13.6, hr + 1.2));
        return {
          x: Math.sin(nextAngle) * ringR,
          z: Math.cos(nextAngle) * ringR,
          viaGate: false,
          inGateCorridor: false
        };
      }
    }

    return { x: target.x, z: target.z, viaGate: false, inGateCorridor: false };
  }

  function computeReturnEtaSeconds(hero, wallsUp = true, speed = F.HERO_BASE_SPEED) {
    const spd = Math.max(1.5, Number(speed) || F.HERO_BASE_SPEED);
    const hr = Math.hypot(hero.x, hero.z);
    if (hr < F.CAMP_R) return 0;
    if (!wallsUp) {
      return Math.max(0, (hr - F.CAMP_R + 1.5) / spd);
    }
    const heroAngle = Math.abs(Math.atan2(hero.x, hero.z));
    const arcLen = heroAngle * (F.WALL_R + 2.4);
    const radialOut = Math.max(0, hr - (F.WALL_R + 2.4));
    const gateEntry = 4.2;
    return (radialOut + arcLen + gateEntry) / spd;
  }

  /**
   * 避开未攻打据点（安全半径 >= 28m）
   */
  function getUnclearedPosts(posts = [], clearedCount = 0) {
    if (!Array.isArray(posts)) return [];
    const c = Math.max(0, Math.floor(+clearedCount || 0));
    return posts.filter((p, idx) => (p.k != null ? p.k >= c : idx >= c));
  }

  function isNearUnclearedPost(x, z, unclearedPosts, safeRadius = 22.5) {
    for (const p of unclearedPosts) {
      if (Math.hypot(x - p.x, z - p.z) < safeRadius) return true;
    }
    return false;
  }

  function applyPostAvoidance(hero, moveDir, unclearedPosts, safeRadius = 22.5, avoidState = null) {
    // 营地及南门通道近区仅做轻微切向避让，绝不向营地墙内反推
    const heroCampR = Math.hypot(hero.x, hero.z);
    if (heroCampR < 11.8) {
      return moveDir;
    }
    const enterR = Math.min(24.0, Math.max(21.2, Number(safeRadius) || 22.5));
    const blendOuterR = enterR + 1.0; // [enterR-1.4, blendOuterR] 连续平滑插值，彻底消除 24m 边界开关高频抖动
    const releaseR = blendOuterR + 0.6;
    let mx = moveDir.x;
    let mz = moveDir.z;
    for (const p of unclearedPosts) {
      const dx = hero.x - p.x;
      const dz = hero.z - p.z;
      const d = Math.hypot(dx, dz);
      const postKey = p.k != null ? p.k : `${Math.round(p.x)}_${Math.round(p.z)}`;
      const wasActive = Boolean(avoidState && avoidState[postKey] != null);
      const activeLimit = wasActive ? releaseR : enterR;

      if (d < activeLimit && d > 1e-4) {
        const nx = dx / d;
        const nz = dz / d;
        const into = mx * nx + mz * nz;
        if (into < 0.12) {
          const t1x = -nz, t1z = nx;
          const t2x = nz, t2z = -nx;
          let chosenSign = avoidState && avoidState[postKey];
          if (chosenSign == null) {
            const d1 = t1x * mx + t1z * mz;
            const d2 = t2x * mx + t2z * mz;
            chosenSign = d1 >= d2 - 0.05 ? 1 : -1;
            if (avoidState) avoidState[postKey] = chosenSign;
          }
          const tx = chosenSign > 0 ? t1x : t2x;
          const tz = chosenSign > 0 ? t1z : t2z;
          // 仅在深入 < 21.2m 时柔和外推；在 22.8~24.8m 区间纯切线平滑滑绕（绝不向外顶一脚触发 24m 来回反弹）
          const outBias = d < 21.2 ? Math.min(0.45, (21.2 - d) * 0.22 + 0.08) : 0;
          const steerLen = Math.hypot(tx + nx * outBias, tz + nz * outBias) || 1;
          const sx = (tx + nx * outBias) / steerLen;
          const sz = (tz + nz * outBias) / steerLen;
          const w = d <= enterR - 1.2 ? 1 : Math.max(0.15, Math.min(1, (blendOuterR - d) / Math.max(0.5, blendOuterR - (enterR - 1.2))));
          mx = mx * (1 - w) + sx * w;
          mz = mz * (1 - w) + sz * w;
        }
      } else if (avoidState && d >= releaseR) {
        delete avoidState[postKey];
      }
    }
    const len = Math.hypot(mx, mz);
    if (len < 1e-4) return moveDir;
    return { x: mx / len, z: mz / len };
  }

  /**
   * 柔和绕树石滑绕：锁定同一目标的绕行方向（多障碍物相邻时也绝不左右翻转原地发抖），门柱区禁止横向绕障
   * 同时返回 blockingNode 以便在无法快速绕开时直接顺手敲碎挡路树石
   */
  function steerAroundObstacles(hero, desiredAngle, nodes, targetNodeId, nowMs, slideState, wallsUp = true) {
    if (wallsUp && isInGatePillarZone(hero.x, hero.z)) {
      return { angle: desiredAngle, slideState, blockingNode: null };
    }

    const dirX = Math.sin(desiredAngle);
    const dirZ = Math.cos(desiredAngle);
    let blockedBy = null;
    let minAhead = Infinity;
    let blockedSafeR = 1.5;

    for (const n of nodes || []) {
      if (!n.alive || n.id === targetNodeId) continue;
      const vx = n.x - hero.x;
      const vz = n.z - hero.z;
      const proj = vx * dirX + vz * dirZ;
      if (proj <= -0.15 || proj > 2.4) continue;
      const perp = Math.abs(vx * dirZ - vz * dirX);
      const safeR = (n.r || F.RESOURCE_RADII[n.kind] || 0.85) + F.HERO_RADIUS + 0.26;
      if (perp < safeR && proj < minAhead) {
        minAhead = proj;
        blockedBy = n;
        blockedSafeR = safeR;
      }
    }

    if (!blockedBy) {
      if (slideState && slideState.targetId === targetNodeId) {
        // 短窗滑过当前障碍侧翼 (260ms)，并保留 dirLockUntil 防止刚回正就撞回原角度左右甩头
        if (nowMs < slideState.until) {
          return {
            angle: normalizeAngle(desiredAngle + slideState.sign * (slideState.rad || (50 * Math.PI) / 180)),
            slideState,
            blockingNode: null
          };
        }
        if (nowMs < (slideState.dirLockUntil || 0)) {
          return { angle: desiredAngle, slideState, blockingNode: null };
        }
      }
      return { angle: desiredAngle, slideState: null, blockingNode: null };
    }

    const distToBlocker = Math.max(0.2, Math.hypot(blockedBy.x - hero.x, blockedBy.z - hero.z));
    const tangentNeeded = Math.asin(Math.min(0.95, blockedSafeR / Math.max(blockedSafeR + 0.05, distToBlocker))) + 0.18;
    const minRad = (48 * Math.PI) / 180;
    const maxRad = (82 * Math.PI) / 180;
    const steerRad = Math.max(minRad, Math.min(maxRad, tangentNeeded));

    const sameTargetLocked =
      slideState &&
      slideState.targetId === targetNodeId &&
      (slideState.blockerId === blockedBy.id || nowMs < (slideState.dirLockUntil || 0));

    let sign;
    const hrNow = Math.hypot(hero.x, hero.z);
    if (wallsUp && hrNow >= F.CAMP_R && hrNow < F.WALL_R + 3.6) {
      // 紧贴营地外墙带遇树石挡路：强制选择更背离营地圆心（向外侧）的绕行侧，绝不把主角挤回石墙死角！
      const angPos = normalizeAngle(desiredAngle + steerRad);
      const angNeg = normalizeAngle(desiredAngle - steerRad);
      const outX = hero.x / (hrNow || 1);
      const outZ = hero.z / (hrNow || 1);
      const dotPos = Math.sin(angPos) * outX + Math.cos(angPos) * outZ;
      const dotNeg = Math.sin(angNeg) * outX + Math.cos(angNeg) * outZ;
      sign = dotPos >= dotNeg ? 1 : -1;
    } else if (sameTargetLocked) {
      sign = slideState.sign;
    } else {
      const vx = blockedBy.x - hero.x;
      const vz = blockedBy.z - hero.z;
      const cross = dirX * vz - dirZ * vx;
      sign = cross >= 0 ? -1 : 1;
    }

    const nextState = {
      sign,
      blockerId: blockedBy.id,
      targetId: targetNodeId,
      rad: steerRad,
      until: nowMs + 260,
      dirLockUntil: nowMs + 1100
    };

    return {
      angle: normalizeAngle(desiredAngle + sign * steerRad),
      slideState: nextState,
      blockingNode: blockedBy
    };
  }

  /**
   * 按距目标净距离推进判定防卡死（战斗/躲避时间不计入卡死，仅连续 6.5 秒零净推进才拉黑）
   */
  function updateGatherStall(stallState, hero, target, dtMs, isCombatOrDodge = false) {
    if (!target) {
      return { stalled: false, state: { targetId: null, bestDist: Infinity, zeroProgressMs: 0 } };
    }
    const dist = dist2D(hero.x, hero.z, target.x, target.z);
    if (!stallState || stallState.targetId !== target.id) {
      return { stalled: false, state: { targetId: target.id, bestDist: dist, zeroProgressMs: 0 } };
    }
    if (isCombatOrDodge) {
      return { stalled: false, state: { ...stallState } };
    }
    if (dist <= stallState.bestDist - 0.35) {
      return { stalled: false, state: { targetId: target.id, bestDist: dist, zeroProgressMs: 0 } };
    }
    const nextMs = (stallState.zeroProgressMs || 0) + Math.max(0, dtMs);
    if (nextMs >= 6500) {
      return { stalled: true, state: { targetId: null, bestDist: Infinity, zeroProgressMs: 0 } };
    }
    return { stalled: false, state: { targetId: target.id, bestDist: stallState.bestDist, zeroProgressMs: nextMs } };
  }

  /**
   * 精确 7 钻 TSP 最短环路 + 边际收益剪枝（Held-Karp Bitmask DP，N<=10 耗时 <0.15ms）：
   *  - 彻底替代贪心最近点导致的跨图折返（跑图距离平均缩短 35%~45%）；
   *  - 自动扣除正被矿工围挖的钻矿，避免主角和矿工撞车抢同一颗钻；
   *  - 边际收益剪枝：若当前剩余 <=2 颗孤钻都在极远角落、绕去再回营的单位时间产出明显低于直接回营切图重刷 7 颗新钻，果断返回 shouldAbortToCycle=true！
   */
  function planOptimalGemTour({
    hero = { x: 0, z: 2 },
    gemNodes = [],
    workerNodes = null,
    heroSpeed = F.HERO_BASE_SPEED,
    mineSecPerGem = 1.6,
    canCycleNow = false,
    cycleOverheadSec = 4.0,
    campGate = { x: 0, z: 8.0 }
  } = {}) {
    const aliveGems = (gemNodes || []).filter((n) => n && n.alive && n.kind === 'gem');
    if (!aliveGems.length) {
      return { nextGem: null, shouldAbortToCycle: false, tourCount: 0, tourDist: 0, estGemsPerMin: 0 };
    }

    const busySet = workerNodes instanceof Set ? workerNodes : new Set();
    let pool = aliveGems.filter((n) => !busySet.has(n.id));
    if (!pool.length) pool = aliveGems;
    if (pool.length > 10) {
      pool = pool
        .slice()
        .sort((a, b) => dist2D(hero.x, hero.z, a.x, a.z) - dist2D(hero.x, hero.z, b.x, b.z))
        .slice(0, 10);
    }

    const n = pool.length;
    const speed = Math.max(4, Number(heroSpeed) || F.HERO_BASE_SPEED);
    const mineT = Math.max(0.4, Number(mineSecPerGem) || 1.6);
    const startDist = new Float64Array(n);
    const endDist = new Float64Array(n);
    const pairDist = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      startDist[i] = dist2D(hero.x, hero.z, pool[i].x, pool[i].z);
      endDist[i] = dist2D(pool[i].x, pool[i].z, campGate.x, campGate.z);
      for (let j = 0; j < n; j++) {
        pairDist[i][j] = i === j ? 0 : dist2D(pool[i].x, pool[i].z, pool[j].x, pool[j].z);
      }
    }

    const totalMasks = 1 << n;
    const dp = new Float64Array(totalMasks * n);
    const firstIdx = new Int8Array(totalMasks * n);
    dp.fill(Infinity);
    firstIdx.fill(-1);

    for (let i = 0; i < n; i++) {
      const m = 1 << i;
      dp[m * n + i] = startDist[i];
      firstIdx[m * n + i] = i;
    }

    for (let mask = 1; mask < totalMasks; mask++) {
      for (let last = 0; last < n; last++) {
        if (!(mask & (1 << last))) continue;
        const curCost = dp[mask * n + last];
        if (!Number.isFinite(curCost)) continue;
        const curFirst = firstIdx[mask * n + last];
        for (let nxt = 0; nxt < n; nxt++) {
          if (mask & (1 << nxt)) continue;
          const nMask = mask | (1 << nxt);
          const nCost = curCost + pairDist[last][nxt];
          const off = nMask * n + nxt;
          if (nCost < dp[off]) {
            dp[off] = nCost;
            firstIdx[off] = curFirst;
          }
        }
      }
    }

    let bestRate = -1;
    let bestCount = 0;
    let bestFirst = 0;
    let bestTourDist = Infinity;

    for (let mask = 1; mask < totalMasks; mask++) {
      let cnt = 0;
      let tmp = mask;
      while (tmp) {
        tmp &= tmp - 1;
        cnt++;
      }
      if (!canCycleNow && cnt < n) continue;

      for (let last = 0; last < n; last++) {
        if (!(mask & (1 << last))) continue;
        const pathD = dp[mask * n + last];
        if (!Number.isFinite(pathD)) continue;
        const fullDist = pathD + endDist[last];
        const totalSec = fullDist / speed + cnt * mineT + cycleOverheadSec;
        const rate = cnt / Math.max(1, totalSec);
        if (rate > bestRate * 1.005 || (Math.abs(rate - bestRate) <= bestRate * 0.005 && cnt > bestCount)) {
          bestRate = rate;
          bestCount = cnt;
          bestFirst = firstIdx[mask * n + last];
          bestTourDist = fullDist;
        }
      }
    }

    let shouldAbortToCycle = false;
    if (canCycleNow && n <= 2) {
      const returnNowSec = dist2D(hero.x, hero.z, campGate.x, campGate.z) / speed + cycleOverheadSec;
      const marginalExtraSec = Math.max(1, bestTourDist / speed + bestCount * mineT + cycleOverheadSec - returnNowSec);
      const marginalRate = bestCount / marginalExtraSec;
      const freshMapRate = 7 / (270 / speed + 7 * mineT + cycleOverheadSec);
      if (marginalRate < freshMapRate * 0.68 && startDist[bestFirst] >= 26) {
        shouldAbortToCycle = true;
      }
    }

    return {
      nextGem: pool[bestFirst] || pool[0],
      shouldAbortToCycle,
      tourCount: bestCount,
      tourDist: Math.round(bestTourDist),
      estGemsPerMin: Number((bestRate * 60).toFixed(1))
    };
  }

  /**
   * 强目标锁定三梯队采集选点（防左右脑互搏半路掉头 + 按缺口加权 + 黑夜先钻箱后近圈 + 打金精确 TSP 环路）
   */
  function selectGatherTarget({
    hero,
    nodes = [],
    lockedNodeId = null,
    enabledKinds = {},
    food = 100,
    hungerThreshold = 12,
    unclearedPosts = [],
    safePostRadius = 28,
    blacklist = {},
    nowMs = 0,
    phase = 'day',
    nightCollectRadius = null,
    nightSweepHighValue = false,
    nightSafeForSweep = true,
    needWeights = null,
    preferUpgradeMats = false,
    preferTradableGems = false,
    workerNodes = null,
    heroSpeed = F.HERO_BASE_SPEED,
    mineSecPerGem = 1.6,
    canCycleNow = false,
    needCoreRelics = false,
    weaponGather = 1,
    weaponCd = 0.45
  }) {
    const emergencyFood = food <= hungerThreshold;
    const isFoodNode = (n) => n && (n.kind === 'palm' || n.kind === 'crate');
    const isEnabled = (kind) => {
      if (emergencyFood && (kind === 'palm' || kind === 'crate')) return true;
      return enabledKinds[kind] !== false;
    };

    const isBaseEligible = (n) => {
      if (!n || !n.alive) return false;
      if (!isEnabled(n.kind)) return false;
      if (blacklist[n.id] && blacklist[n.id] > nowMs) return false;
      if (unclearedPosts.length && isNearUnclearedPost(n.x, n.z, unclearedPosts, safePostRadius)) return false;
      return true;
    };

    const baseCandidates = nodes.filter(isBaseEligible);
    if (!baseCandidates.length) return null;

    // 冲级模式下，当升级急缺木/石/金且当前不缺钻时：钻矿不再压过缺口木/石/金，避免满图跑 50m 敲 20HP 钻矿拖慢冲级！
    const hasUpgradeMatDeficit = Boolean(
      preferUpgradeMats &&
        needWeights &&
        !(Number(needWeights.gem) > 0) &&
        ((Number(needWeights.wood) || 0) > 0 || (Number(needWeights.stone) || 0) > 0 || (Number(needWeights.gold) || 0) > 0)
    );

    const hasHighValueMapNodes =
      phase === 'night' &&
      nightSweepHighValue &&
      nightSafeForSweep &&
      baseCandidates.some((n) =>
        hasUpgradeMatDeficit
          ? n.kind === 'chest' && dist2D(hero.x, hero.z, n.x, n.z) <= 24
          : n.kind === 'chest' || n.kind === 'gem'
      );

    const enforceNightRadius =
      phase === 'night' &&
      !hasHighValueMapNodes &&
      nightCollectRadius != null &&
      Number.isFinite(Number(nightCollectRadius)) &&
      Number(nightCollectRadius) > 0;
    const maxNightR = enforceNightRadius ? Number(nightCollectRadius) : Infinity;

    let candidates;
    if (hasHighValueMapNodes) {
      // 无视黑夜阶段 A：冲级缺木石时仅全图扫金宝箱；打金/缺钻时全图扫金宝箱 + 钻矿
      candidates = baseCandidates.filter(
        (n) =>
          n.kind === 'chest' ||
          (!hasUpgradeMatDeficit && n.kind === 'gem') ||
          (emergencyFood && n.kind === 'palm') ||
          (n.kind === 'crate' && dist2D(hero.x, hero.z, n.x, n.z) <= 6.5)
      );
      if (!candidates.length) candidates = baseCandidates;
    } else {
      candidates = enforceNightRadius
        ? baseCandidates.filter((n) => Math.hypot(n.x, n.z) <= maxNightR)
        : baseCandidates;
    }
    if (!candidates.length) return null;

    const getNeedBonus = (kind) => {
      if (!needWeights) return 0;
      if (kind === 'tree') return Number(needWeights.wood) || 0;
      if (kind === 'rock') return Number(needWeights.stone) || 0;
      if (kind === 'gold') return Number(needWeights.gold) || 0;
      if (kind === 'gem') return Number(needWeights.gem) || 0;
      return 0;
    };

    const getEffectiveTier = (kind) => {
      if (hasUpgradeMatDeficit) {
        if (kind === 'chest') return 1;
        if (kind === 'gem') return 2;
        if ((kind === 'tree' || kind === 'rock' || kind === 'gold') && getNeedBonus(kind) > 0) return 1;
      }
      return getResourceTier(kind);
    };

    const safeSpeed = Math.max(4, Number(heroSpeed) || F.HERO_BASE_SPEED);
    const safeGather = Math.max(1, Number(weaponGather) || 1);
    const safeCd = Math.max(0.2, Number(weaponCd) || 0.45);
    const nodeChopSec = (kind) => {
      const hp = F.NODE_SPAWN_CFG?.[kind]?.hp || 3;
      return Math.max(0.25, Math.ceil(hp / safeGather) * safeCd);
    };
    const computeDeficitNodeValue = (kind, d) => {
      const needB = getNeedBonus(kind);
      if (kind === 'gem') return d <= 18 ? 92 : 8;
      if (kind === 'chest') return d <= 22 ? 98 : 10;
      if (kind === 'tree' || kind === 'rock' || kind === 'gold') {
        if (needB <= 0) return 1.6;
        // 金矿全图仅 14 个且单矿血厚(6HP)，在需要金币时按稀缺度与单位产出给予 1.65x 价值系数
        const kindMul = kind === 'gold' ? 1.65 : kind === 'rock' ? 1.12 : 1.0;
        return (12 + needB * 0.65) * kindMul;
      }
      if (kind === 'crate') return d <= 6 ? 7 : 2.2;
      if (kind === 'palm') return food <= hungerThreshold + 12 ? 9 : 1.2;
      return 1;
    };

    const computeNodeScore = (c, d) => {
      const needB = getNeedBonus(c.kind);
      let basePrio = getResourcePriority(c.kind, food, hungerThreshold);
      let fineBonus = 0;
      if (preferTradableGems && !emergencyFood) {
        // 赚钱打金模式：可交易钻 (gem) 绝对第一梯队，绝不为了 45m 远只掉绑定钻的金宝箱横穿全图！
        // 仅当金宝箱就在顺路 16m 内时顺手摸圣物，否则优先一气呵成清光全图 7 颗可交易钻秒切图重刷！
        if (c.kind === 'gem') {
          basePrio = 108;
        } else if (c.kind === 'chest') {
          basePrio = d <= 16 ? 105 : 92;
        } else if (c.kind === 'crate') {
          basePrio = 52;
        }
      } else if (hasUpgradeMatDeficit && !emergencyFood) {
        // v7.0.0 物理 Value/(跑路时间+砍伐时间) + 2步集群前瞻评分模型：
        // 用真实武器 gather 伤害与移速算每秒瓶颈价值，天然在「脚边1刀秒砍急缺石/木/金」与「顺路18m钻/22m宝箱」间取最优，绝不跨图空跑！
        const directSec = d / safeSpeed + nodeChopSec(c.kind);
        const directVps = computeDeficitNodeValue(c.kind, d) / Math.max(0.35, directSec);
        let bestNextVps = 0;
        for (const other of candidates) {
          if (other.id === c.id) continue;
          const od = dist2D(c.x, c.z, other.x, other.z);
          if (od > 15.0) continue;
          const ov = computeDeficitNodeValue(other.kind, od);
          if (ov <= 2.5) continue;
          const nVps = ov / Math.max(0.35, od / safeSpeed + nodeChopSec(other.kind));
          if (nVps > bestNextVps) bestNextVps = nVps;
        }
        return (directVps + bestNextVps * 0.36) * 1000;
      } else {
        basePrio += needB;
      }
      const cTier = getEffectiveTier(c.kind);
      let clusterBonus = 0;
      for (const other of candidates) {
        if (other.id === c.id) continue;
        const od = dist2D(c.x, c.z, other.x, other.z);
        if (od <= 9.5) {
          const oTier = getEffectiveTier(other.kind);
          if (oTier === 1) clusterBonus += 16;
          else if (oTier === cTier) clusterBonus += 7;
          if (clusterBonus >= 48) {
            clusterBonus = 48;
            break;
          }
        }
      }
      return basePrio * 1000 + fineBonus + clusterBonus - d * 16;
    };

    // 打金刷钻模式专属：当图上还有可交易钻且不处于饿急状态时，启用精确 7 钻 TSP 最短环路 + 顺路 4.2m 秒破木箱(白嫖 haste 1.4x 加速)！
    if (preferTradableGems && !emergencyFood) {
      const gemCands = candidates.filter((c) => c.kind === 'gem');
      if (gemCands.length > 0) {
        let nearCrate = null;
        let nearCrateD = 4.21;
        for (const c of candidates) {
          if (c.kind !== 'crate') continue;
          const d = dist2D(hero.x, hero.z, c.x, c.z);
          if (d < nearCrateD) {
            nearCrateD = d;
            nearCrate = c;
          }
        }
        if (nearCrate) return nearCrate;

        const curLock = lockedNodeId != null ? candidates.find((n) => n.id === lockedNodeId) : null;
        if (curLock && (curLock.kind === 'gem' || curLock.kind === 'chest') && dist2D(hero.x, hero.z, curLock.x, curLock.z) <= 11.0) {
          return curLock;
        }

        // 3) 顺路金宝箱抓取：沙行靴(+40%移速)/磁石(1击秒钻)/风之羽(+50%攻速)未满 5 层前，22m 内顺手必开；满层后 11m 顺手摸溢出圣物卖钱
        const chestGrabR = needCoreRelics ? 22.01 : 11.01;
        let nearChest = null;
        let nearChestD = chestGrabR;
        for (const c of candidates) {
          if (c.kind !== 'chest') continue;
          const d = dist2D(hero.x, hero.z, c.x, c.z);
          if (d < nearChestD) {
            nearChestD = d;
            nearChest = c;
          }
        }
        if (nearChest) return nearChest;

        const tour = planOptimalGemTour({
          hero,
          gemNodes: gemCands,
          workerNodes,
          heroSpeed,
          mineSecPerGem,
          canCycleNow
        });
        if (tour.nextGem) return tour.nextGem;
      }
    }

    const locked = lockedNodeId != null ? candidates.find((n) => n.id === lockedNodeId) : null;
    if (locked) {
      const lockedDist = dist2D(hero.x, hero.z, locked.x, locked.z);
      // 防饿死紧急覆盖：食物 <= 阈值且当前锁定的不是回饱节点 (palm/crate) 时，优先切去最近的可食节点
      if (emergencyFood && !isFoodNode(locked)) {
        const foodNodes = candidates
          .filter(isFoodNode)
          .sort((a, b) => dist2D(hero.x, hero.z, a.x, a.z) - dist2D(hero.x, hero.z, b.x, b.z));
        if (foodNodes.length > 0) return foodNodes[0];
      }

      // 已贴脸 (<= 4.0m) 正在挥刀采收时无条件采完，绝不半途打断
      if (lockedDist <= 4.0) {
        return locked;
      }

      // 几何无折返顺路规则（v7.0.1）：
      // 只要还没贴脸开敲当前锁定目标 (lockedDist > 4m)，沿途遇到严格更近的木箱/金宝箱/钻矿/走廊急缺矿一律先顺手敲掉再往前走，彻底杜绝“路过不打、打完远处再跑回来打”！
      const lockedIsHighVal = locked.kind === 'gem' || locked.kind === 'chest';
      const lockedTier = getEffectiveTier(locked.kind);
      const segDx = locked.x - hero.x;
      const segDz = locked.z - hero.z;
      const segLenSq = segDx * segDx + segDz * segDz || 1;
      let bestSwitch = null;
      let bestSwitchScore = -Infinity;

      for (const c of candidates) {
        if (c.id === locked.id) continue;
        const cDist = dist2D(hero.x, hero.z, c.x, c.z);
        const cTier = getEffectiveTier(c.kind);
        const cIsBoxOrGem = c.kind === 'chest' || c.kind === 'gem' || c.kind === 'crate';

        // 1) 脚边/顺路箱子与钻矿：只要比当前目标严格更近，且就在脚边 (<=4.8m) 或行进走廊正前方 (横向偏离 <=3.5m, 距离 <=11m)，无论当前锁定什么目标一律先敲掉！
        let passingBoxOrGem = false;
        if (!emergencyFood && cIsBoxOrGem && cDist <= lockedDist - 1.5) {
          if (cDist <= 4.8) {
            passingBoxOrGem = true;
          } else if (cDist <= 11.0 && lockedDist > 6.0) {
            const proj = ((c.x - hero.x) * segDx + (c.z - hero.z) * segDz) / segLenSq;
            if (proj > 0.05 && proj < 0.88) {
              const px = hero.x + segDx * proj;
              const pz = hero.z + segDz * proj;
              if (dist2D(c.x, c.z, px, pz) <= 3.5) passingBoxOrGem = true;
            }
          }
          // 若当前锁定的是普通木/石/金，路过 <=10.5m 的钻矿或金宝箱也主动顺手摸掉
          if (!passingBoxOrGem && !lockedIsHighVal && (c.kind === 'gem' || c.kind === 'chest') && cDist <= (lockedDist <= 10.0 ? 6.5 : 10.5)) {
            passingBoxOrGem = true;
          }
        }

        // 2) 行进走廊零绕路顺手摸急缺瓶颈矿：前往 >6m 目标途中，行进线段横向偏离 <=2.8m 且距离 <=8.5m 恰好有急缺木/石/金，顺手秒敲
        let corridorDriveBy = false;
        if (hasUpgradeMatDeficit && !emergencyFood && lockedDist > 6.0 && cDist <= 8.5 && cDist <= lockedDist - 2.0) {
          const isBottleneckMat = (c.kind === 'tree' || c.kind === 'rock' || c.kind === 'gold') && getNeedBonus(c.kind) > 0;
          if (isBottleneckMat) {
            const proj = ((c.x - hero.x) * segDx + (c.z - hero.z) * segDz) / segLenSq;
            if (proj > 0.05 && proj < 0.86) {
              const px = hero.x + segDx * proj;
              const pz = hero.z + segDz * proj;
              if (dist2D(c.x, c.z, px, pz) <= 2.8) corridorDriveBy = true;
            }
          }
        }

        const higherTierUpgrade = lockedDist > 10.0 && cTier < lockedTier && cDist <= 12.0 && cDist <= lockedDist - 3.0;
        const underfootSameTier = lockedDist > 14.0 && cTier === lockedTier && cDist <= 3.8;

        if (passingBoxOrGem || corridorDriveBy || higherTierUpgrade || underfootSameTier) {
          // 多个沿途目标同时满足时，按距离优先（先敲最近的再往前推进），彻底消除折返
          const score = (c.kind === 'chest' || c.kind === 'gem' ? 10000 : c.kind === 'crate' ? 8000 : 5000) - cDist * 100 + computeNodeScore(c, cDist) * 0.001;
          if (score > bestSwitchScore) {
            bestSwitchScore = score;
            bestSwitch = c;
          }
        }
      }
      if (bestSwitch) return bestSwitch;
      return locked;
    }

    // 无锁定时：按梯队优先级、当前升级材料缺口权重、局部集群密度与距离评分选最佳目标（告别折返长跑）
    let best = null;
    let bestScore = -Infinity;
    for (const c of candidates) {
      const d = dist2D(hero.x, hero.z, c.x, c.z);
      const score = computeNodeScore(c, d);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  /**
   * 赶路顺手秒采：移动前往远处目标时，若脚边挥砍圈内刚好有脆皮木箱(crate)或急需椰枣(palm)，顺手一刀零绕路收走
   */
  function findDriveByNode({ hero, nodes = [], targetNodeId = null, reach = 2.1, food = 100, blacklist = {}, nowMs = 0 } = {}) {
    if (!hero || !Array.isArray(nodes) || !nodes.length) return null;
    const hitR = Math.max(1.2, (Number(reach) || 2.1) * 0.9);
    let best = null;
    let bestDist = Infinity;
    for (const n of nodes) {
      if (!n || !n.alive || n.id === targetNodeId) continue;
      if (blacklist[n.id] && blacklist[n.id] > nowMs) continue;
      const isFragileBonus = n.kind === 'crate' || (n.kind === 'palm' && food < 78);
      if (!isFragileBonus) continue;
      const d = dist2D(hero.x, hero.z, n.x, n.z) - (n.r || F.RESOURCE_RADII[n.kind] || 0.75);
      if (d < hitR && d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  }

  function isBossEnemy(e) {
    return Boolean(e && (e.bossOf != null || e.arenaBoss || ['giant', 'pharaoh', 'titan', 'colossus', 'sphinx', 'behemoth', 'overlord'].includes(e.kind)));
  }

  function isRangedThreat(e) {
    return Boolean(e && ['spitter', 'sorcerer', 'titan', 'behemoth'].includes(e.kind));
  }

  /**
   * 野外战斗筛选（不抢士兵活，不把主角 180° 拉回去打追尾小怪；黑夜优先协助清理砸墙怪）
   */
  function selectFieldEnemy({ hero, enemies = [], squad = [], lockedEnemyId = null, moveDir = null, phase = 'day' }) {
    const alive = enemies.filter((e) => e && (e.hp == null || e.hp > 0));
    if (!alive.length) return null;

    if (lockedEnemyId != null) {
      const cur = alive.find((e) => e.id === lockedEnemyId);
      if (cur) {
        const d = dist2D(hero.x, hero.z, cur.x, cur.z);
        const maxLeash = cur.elite || cur.giant || isBossEnemy(cur) ? 16.0 : 12.0;
        if (d <= maxLeash) return cur;
      }
    }

    const flameMages = squad.filter((u) => u && (u.t === 'e_flamesage' || u.t === 'mage') && (u.hp == null || u.hp > 0));

    let best = null;
    let bestScore = -Infinity;
    for (const e of alive) {
      const dHero = dist2D(hero.x, hero.z, e.x, e.z);
      const rOrigin = Math.hypot(e.x, e.z);
      const highTier = Boolean(e.elite || e.giant || isBossEnemy(e));
      const rangedThreat = isRangedThreat(e);
      const hittingWall = phase === 'night' && rOrigin <= F.WALL_R + 2.4 && dHero < 14.0;

      let threatensMage = false;
      for (const fm of flameMages) {
        if (dist2D(fm.x, fm.z, e.x, e.z) < 4.5) {
          threatensMage = true;
          break;
        }
      }

      let eligible = false;
      let score = -dHero;

      if (hittingWall) {
        eligible = true;
        score = (rOrigin < F.CAMP_R ? 420 : 340) - dHero;
      } else if (highTier && dHero < 11.5) {
        eligible = true;
        score = 300 - dHero;
      } else if (threatensMage) {
        eligible = true;
        score = 260 - dHero;
      } else if (rangedThreat && dHero < 4.5) {
        eligible = true;
        score = 240 - dHero;
      } else if (dHero < 6.5) {
        // 若主角正在往采集目标赶路且普通小怪位于后方尾随（> 2.2m），交给随行士兵清理
        if (moveDir && dHero > 2.2) {
          const vx = (e.x - hero.x) / (dHero || 1);
          const vz = (e.z - hero.z) / (dHero || 1);
          const dot = vx * moveDir.x + vz * moveDir.z;
          if (dot < -0.35) {
            continue;
          }
        }
        eligible = true;
        score = 100 - dHero;
      }

      if (eligible && score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  /**
   * 守夜单目标锁定（破墙入营 > 残血可收割 > 远程威胁 > 首领 > 巨型精英 > 精英 > 围攻最近怪）直至击杀
   */
  function selectNightTarget(hero, enemies = [], lockedEnemyId = null, campR = F.CAMP_R, heroDmg = 10) {
    const alive = enemies.filter((e) => e && (e.hp == null || e.hp > 0));
    if (!alive.length) return null;

    if (lockedEnemyId != null) {
      const locked = alive.find((e) => e.id === lockedEnemyId);
      const anyBreached = alive.some((e) => Math.hypot(e.x, e.z) < campR);
      const lockedBreached = locked && Math.hypot(locked.x, locked.z) < campR;
      // 若有怪刚破墙入营，允许立刻切火清理入营怪
      if (locked && (!anyBreached || lockedBreached)) return locked;
    }

    const dmg = Math.max(1, Number(heroDmg) || 10);
    let best = null;
    let bestScore = -Infinity;
    for (const e of alive) {
      const d = dist2D(hero.x, hero.z, e.x, e.z);
      const breached = Math.hypot(e.x, e.z) < campR ? 1 : 0;
      const boss = isBossEnemy(e) ? 1 : 0;
      const giant = e.giant ? 1 : 0;
      const elite = e.elite ? 1 : 0;
      const ranged = isRangedThreat(e) ? 1 : 0;
      const finishable = e.hp != null && e.hp <= dmg * 2.1 && d < 6 ? 1 : 0;

      const tierScore =
        breached * 10000 +
        finishable * 1600 +
        ranged * 900 +
        boss * 4000 +
        giant * 2000 +
        elite * 1000;
      const score = tierScore - d * 8;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  /**
   * 实时预判敌方直线弹幕（酸液 / 诅咒 / 箭矢）侧移躲避
   */
  function computeProjectileDodge(hero, shots = [], horizonSec = 1.6, dangerRadius = 1.45) {
    let worstThreat = null;
    let worstTime = Infinity;

    for (const s of shots) {
      if (!s || s.from !== 'enemy') continue;
      const vx = Number(s.vx) || 0;
      const vz = Number(s.vz) || 0;
      const v2 = vx * vx + vz * vz;
      if (v2 < 1e-4) continue;

      const rx = hero.x - s.x;
      const rz = hero.z - s.z;
      const maxT = Math.min(horizonSec, Number.isFinite(s.life) ? Math.max(0.1, s.life) : horizonSec);
      const tCpa = Math.max(0, Math.min(maxT, (rx * vx + rz * vz) / v2));

      const cx = s.x + vx * tCpa;
      const cz = s.z + vz * tCpa;
      const cpaDist = dist2D(hero.x, hero.z, cx, cz);

      if (cpaDist <= dangerRadius && tCpa < worstTime) {
        worstTime = tCpa;
        worstThreat = { shot: s, vx, vz, cx, cz, cpaDist, tCpa };
      }
    }

    if (!worstThreat) return null;

    const spd = Math.hypot(worstThreat.vx, worstThreat.vz) || 1;
    // 两个垂直于弹道的候选侧移向量
    const p1 = { x: -worstThreat.vz / spd, z: worstThreat.vx / spd };
    const p2 = { x: worstThreat.vz / spd, z: -worstThreat.vx / spd };

    const awayX = hero.x - worstThreat.cx;
    const awayZ = hero.z - worstThreat.cz;
    const scoreSide = (p) => {
      // 1) 顺着远离弹道中心的一侧；2) 轻微偏向回营原点方向避免撞出边界
      const awayDot = p.x * awayX + p.z * awayZ;
      const toCenter = (p.x * -hero.x + p.z * -hero.z) / (Math.hypot(hero.x, hero.z) || 1);
      return awayDot * 2 + toCenter * 0.35;
    };

    return scoreSide(p1) >= scoreSide(p2) ? p1 : p2;
  }

  /**
   * 守夜/野外/竞技场智能走A与拉扯决策：
   *  - 墙完好且敌在墙外：安全隔墙贴边全速输出；
   *  - 墙破 / 野外被多怪或Boss近身贴脸：在攻击冷却期内切向绕圈拉扯（orbit-kite），绝不站桩被群殴倒下！
   */
  function decideCombatAction({
    hero,
    target,
    enemies = [],
    shots = [],
    atkCdLeft = 0,
    weapon = {},
    campStay = false,
    wallsUp = true,
    inCamp = false,
    prevMode = null
  }) {
    const dodge = computeProjectileDodge(hero, shots);
    if (dodge) {
      return { mode: 'dodge', move: dodge, attack: false };
    }
    if (!target) {
      return { mode: 'idle', move: null, attack: false };
    }

    const d = dist2D(hero.x, hero.z, target.x, target.z);
    const enemyR = Number(target.radius) || 0.5;
    const netDist = Math.max(0, d - enemyR);
    const reach = Number(weapon.reach) || 2.1;
    const range = Number(weapon.range) || 0;
    const engageDist = Math.max(reach, range);
    const hpPct = (hero.hp ?? 100) / Math.max(1, hero.maxHp || 100);
    const isRangedWeapon = range > 0;

    // 统计近身 < 2.6m 的危险敌人重心，防止站桩被多只怪合围
    let nearCount = 0;
    let cx = 0;
    let cz = 0;
    for (const e of enemies || []) {
      if (!e || (e.hp != null && e.hp <= 0)) continue;
      if (dist2D(hero.x, hero.z, e.x, e.z) <= 2.65) {
        nearCount++;
        cx += e.x;
        cz += e.z;
      }
    }

    const tgtOriginR = Math.hypot(target.x || 0, target.z || 0);
    const safelyBehindWall = campStay && wallsUp && inCamp && tgtOriginR >= F.CAMP_R - 0.3 && nearCount === 0;

    // 1) 远程武器拉扯：滞回边界防边界抖动，保持安全射程并走A
    const kiteEnter = Math.min(3.5, range * 0.45);
    const kiteExit = Math.min(4.6, range * 0.56);
    if (isRangedWeapon && !safelyBehindWall && netDist < (prevMode === 'kite' ? kiteExit : kiteEnter)) {
      const ax = (hero.x - target.x) / (d || 1);
      const az = (hero.z - target.z) / (d || 1);
      return { mode: 'kite', move: { x: ax, z: az }, attack: netDist < engageDist };
    }

    // 2) 近战武器在无墙保护时：门洞走廊禁止原地向北回弹拉扯，高攻速武器 (atkCdLeft < 0.36) 直接站桩连砍，仅在缓慢冷却期或危险被围时切向绕圈
    const inGateCorridor = wallsUp && isInGatePillarZone(hero.x, hero.z);
    if (!isRangedWeapon && !safelyBehindWall && !inGateCorridor && (atkCdLeft >= 0.36 || (hpPct < 0.48 && atkCdLeft > 0.2))) {
      const needOrbitKite =
        (nearCount >= 2 && netDist < 2.0) ||
        (hpPct < 0.55 && netDist < 1.85) ||
        (hpPct < 0.42 && netDist < engageDist);
      if (needOrbitKite) {
        const refX = nearCount > 0 ? cx / nearCount : target.x;
        const refZ = nearCount > 0 ? cz / nearCount : target.z;
        const awayAng = Math.atan2(hero.x - refX, hero.z - refZ);
        // 在营地中心外侧时向中心偏转绕圈，防止一脚踩出南门或撞死角
        const strafeSign = hero.x * hero.z >= 0 ? 1 : -1;
        let kiteAng = awayAng + strafeSign * 0.58;
        if (campStay && Math.hypot(hero.x, hero.z) > F.CAMP_R - 1.6) {
          const toOrigin = Math.atan2(-hero.x, -hero.z);
          kiteAng = normalizeAngle(awayAng * 0.55 + toOrigin * 0.45 + strafeSign * 0.45);
        }
        return {
          mode: 'kite',
          move: { x: Math.sin(kiteAng), z: Math.cos(kiteAng) },
          attack: false
        };
      }
    }

    // 3) 隔墙或安全攻击距离内 -> 滞回站桩输出（进入 0.85x，退出 0.98x），消除边缘走停高频发抖
    const standRatio = prevMode === 'stand_attack' ? 0.98 : safelyBehindWall ? 0.85 : 0.88;
    if (netDist <= Math.max(1.2, engageDist * standRatio)) {
      return { mode: 'stand_attack', move: null, attack: true };
    }

    if (campStay && tgtOriginR > F.CAMP_R + 2.5 && isRangedWeapon && netDist <= engageDist) {
      return { mode: 'stand_attack', move: null, attack: true };
    }

    const dx = (target.x - hero.x) / (d || 1);
    const dz = (target.z - hero.z) / (d || 1);
    return { mode: 'approach', move: { x: dx, z: dz }, attack: netDist <= engageDist };
  }

  /**
   * 评估夜晚守城站位：近战主角（或携带近战军团）血量/墙血健康时主动出南门率队迎击，绝不躲在墙后干等；
   * 仅当残血 (<48%)、缺粮、墙危 (<42%)、敌已破墙入营或高压 Boss 且无近战优势时才回墙内/隔墙精准输出
   */
  function evaluateNightCombatStance({
    hero = { x: 0, z: 2, hp: 100, food: 100 },
    weapon = {},
    shelter = { hp: 100, max: 100 },
    enemies = [],
    squad = [],
    maxHp = 100,
    wallsUp = true,
    prevHoldWall = false
  } = {}) {
    const alive = (enemies || []).filter((e) => e && (e.hp == null || e.hp > 0));
    if (!alive.length) {
      return { stance: 'idle', sallyOut: false, holdWall: true };
    }

    const hpPct = (hero.hp ?? 100) / Math.max(1, maxHp || 100);
    const food = hero.food ?? 100;
    const wallPct = shelter && shelter.max > 0 ? (shelter.hp ?? 0) / shelter.max : 1;
    const isRanged = (Number(weapon?.range) || 0) > 0;
    const hasMeleeAllies = (squad || []).some(
      (u) => u && (u.hp == null || u.hp > 0) && ['melee', 'tank', 'cleave', 'fast'].includes(F.UNITS[u.t]?.role)
    );
    const breached = alive.some((e) => Math.hypot(e.x, e.z) < F.CAMP_R);
    const wallAttackers = alive.filter((e) => Math.hypot(e.x, e.z) <= F.WALL_R + 2.8);
    const bossActive = alive.some((e) => isBossEnemy(e) || e.giant);

    if (!wallsUp) {
      return { stance: 'open_field', sallyOut: true, holdWall: false };
    }
    if (breached) {
      return { stance: 'defend_breach', sallyOut: false, holdWall: true };
    }
    // 血量/墙血迟滞：跌破 46%/42% 退回营地回复，恢复至 >= 68%/55% 才重新出击，杜绝门洞反复横跳
    const needRecover = prevHoldWall
      ? hpPct < 0.68 || food < 38 || wallPct < 0.55
      : hpPct < 0.46 || food < 30 || wallPct < 0.42;
    if (needRecover) {
      return { stance: 'recover_camp', sallyOut: false, holdWall: true };
    }
    if (bossActive && hpPct < 0.72) {
      return { stance: 'boss_wall_hold', sallyOut: false, holdWall: true };
    }
    if (wallAttackers.length >= 6 && hpPct < 0.68) {
      return { stance: 'heavy_siege_hold', sallyOut: false, holdWall: true };
    }

    // 近战主角：若当前敌人纯贴墙且我方无近战小弟也没远程吐酸怪，可就近隔墙无伤劈砍；否则一律出南门率队主动清场！
    if (!isRanged) {
      const pureCloseWallFodder =
        !hasMeleeAllies &&
        wallAttackers.length === alive.length &&
        wallAttackers.length > 0 &&
        wallAttackers.every((e) => Math.hypot(e.x, e.z) <= F.WALL_R + 1.6 && !isRangedThreat(e));
      if (pureCloseWallFodder) {
        return { stance: 'wall_cleave', sallyOut: false, holdWall: true };
      }
      return { stance: 'melee_intercept', sallyOut: true, holdWall: false };
    }

    // 远程主角：若有近战小弟需要出营解锁交战，或尚未有怪贴墙且非高压，出南门主动截杀；否则在墙内隔墙射杀
    if (hasMeleeAllies && (wallAttackers.length === 0 || (wallAttackers.length >= 2 && hpPct >= 0.68))) {
      return { stance: 'squad_intercept', sallyOut: true, holdWall: false };
    }
    if (wallAttackers.length === 0 && alive.some((e) => Math.hypot(e.x, e.z) > F.WALL_R + (Number(weapon?.range) || 12))) {
      return { stance: 'ranged_intercept', sallyOut: true, holdWall: false };
    }
    return { stance: 'ranged_wall_snipe', sallyOut: false, holdWall: true };
  }

  /**
   * 墙内守城精准站位：计算能否隔墙命中目标，可命中则返回对应墙内侧点，打不到则返回营内待命点 (0, 5.2)，绝不面壁顶墙干等
   */
  function planWallInterceptPoint(target, weapon = {}) {
    if (!target) return { reachable: false, point: { x: 0, z: 5.2 } };
    const r = Math.hypot(target.x || 0, target.z || 0);
    if (r < F.CAMP_R) {
      return { reachable: true, point: { x: target.x, z: target.z } };
    }
    const rimR = 7.75;
    const wRange = Number(weapon?.range) || 0;
    const engage = Math.max(Number(weapon?.reach) || 2.1, wRange);
    const enemyR = Number(target.radius) || 0.5;
    const netFromRim = Math.max(0, r - rimR - enemyR);
    if (netFromRim <= engage * 0.94) {
      const ang = Math.atan2(target.x || 0, target.z || 0);
      // 远程武器主角（射程 >= 11m）无需贴死 7.75m 墙根挨远程怪吐口水，站营地内侧安全圈即可 360° 隔墙全覆盖狙击！
      const standR = wRange >= 11 ? Math.max(3.6, Math.min(7.4, r - enemyR - wRange * 0.72)) : rimR;
      return {
        reachable: true,
        point: { x: Math.sin(ang) * standR, z: Math.cos(ang) * standR }
      };
    }
    return { reachable: false, point: { x: 0, z: 5.2 } };
  }

  /**
   * 无缝切图与传统守夜双模式状态转移（严格支持 allowNightGather 控制：Lv.0-10 无箭塔前黑夜必回营守城）
   */
  function planChapterAndNightTransition({
    seamlessMode = true,
    allowNightGather = true,
    phase = 'day',
    left = 90,
    ch = 0,
    inCamp = true,
    wallsUp = true,
    hero = { x: 0, z: 2 },
    speed = F.HERO_BASE_SPEED,
    dayCh = 0,
    nightCh = 0,
    duskSwitched = false,
    returnHomeBeforeSec = 3,
    seamlessBufferSec = 2.5,
    canTravelFn = () => false
  }) {
    if (!seamlessMode) {
      const shouldReturn = phase === 'night' || (phase === 'day' && left <= Math.max(0, Number(returnHomeBeforeSec) || 0));
      return {
        clearDuskLock: phase === 'night',
        setDuskLock: false,
        needReturnCamp: shouldReturn && !inCamp,
        travelTo: null,
        nightGatherAllowed: false
      };
    }

    // 无箭塔阶段（Lv.0-10）：白天可切去高产白天图发育，但黑夜禁止外出扫荡（关闭无视黑夜），天黑前回营守城！
    if (!allowNightGather) {
      if (phase === 'night') {
        return {
          clearDuskLock: true,
          setDuskLock: false,
          needReturnCamp: !inCamp,
          travelTo: null,
          nightGatherAllowed: false
        };
      }
      if (ch !== dayCh && canTravelFn(dayCh) && !duskSwitched && left > 10) {
        return {
          clearDuskLock: false,
          setDuskLock: false,
          needReturnCamp: !inCamp,
          travelTo: inCamp ? dayCh : null,
          nightGatherAllowed: false
        };
      }
      const eta = computeReturnEtaSeconds(hero, wallsUp, speed);
      const safeMargin = Math.max(Number(returnHomeBeforeSec) || 3, eta + Number(seamlessBufferSec || 2.5));
      if (left <= safeMargin) {
        if (!duskSwitched && ch !== nightCh && canTravelFn(nightCh)) {
          return {
            clearDuskLock: false,
            setDuskLock: inCamp,
            needReturnCamp: !inCamp,
            travelTo: inCamp ? nightCh : null,
            nightGatherAllowed: false
          };
        }
        return {
          clearDuskLock: false,
          setDuskLock: false,
          needReturnCamp: !inCamp,
          travelTo: null,
          nightGatherAllowed: false
        };
      }
      return {
        clearDuskLock: false,
        setDuskLock: false,
        needReturnCamp: false,
        travelTo: null,
        nightGatherAllowed: false
      };
    }

    // 入夜瞬间必须立即清除黄昏切图锁（防止服务器重载导致 day 未递增而永久锁死）
    if (phase === 'night') {
      return {
        clearDuskLock: true,
        setDuskLock: false,
        needReturnCamp: false,
        travelTo: null,
        nightGatherAllowed: true
      };
    }

    // 白天阶段 1：当前不在白天目标图，且距离天黑仍有足够时间 (>10s) -> 立即回营切回白天图刷新资源
    // （临近黄昏 <=10s 且人已在黑夜图时绝不切去白天图再 1 秒后折返，避免连发两次 pinSave 触发服务端 409/onFix 回滚钻数！）
    const minDayRemainForReturn = Math.max(10, Number(seamlessBufferSec || 2.5) + 4);
    if (ch !== dayCh && canTravelFn(dayCh) && !duskSwitched && left > minDayRemainForReturn) {
      return {
        clearDuskLock: false,
        setDuskLock: false,
        needReturnCamp: !inCamp,
        travelTo: inCamp ? dayCh : null,
        nightGatherAllowed: false
      };
    }

    // 白天阶段 2：临近入夜，按回营 ETA + 缓冲提前回营，在仍是白天时切往黑夜图
    if (!duskSwitched && ch !== nightCh && canTravelFn(nightCh)) {
      const eta = computeReturnEtaSeconds(hero, wallsUp, speed);
      if (left <= eta + seamlessBufferSec) {
        return {
          clearDuskLock: false,
          setDuskLock: inCamp,
          needReturnCamp: !inCamp,
          travelTo: inCamp ? nightCh : null,
          nightGatherAllowed: false
        };
      }
    }

    return {
      clearDuskLock: false,
      setDuskLock: false,
      needReturnCamp: false,
      travelTo: null,
      nightGatherAllowed: false
    };
  }

  /**
   * 围墙自动修复、破墙 +10% 自适应升阈值与守夜切大地图避险
   * 支持按百分比（如 65%）或固定绝对耐久阈值，避免低级老家卡在固定 1000 耐久上
   */
  function evaluateWallState({
    shelterLv = 0,
    shelterHp = 0,
    shelterMax = 0,
    prevWallHp = null,
    repairThreshold = 1000,
    repairThresholdPct = null,
    inv = {}
  }) {
    const baseThreshold =
      repairThresholdPct != null && Number.isFinite(Number(repairThresholdPct)) && shelterMax > 0
        ? Math.round(shelterMax * Math.max(0.05, Math.min(0.95, Number(repairThresholdPct))))
        : Math.max(0, Math.round(Number(repairThreshold) || 0));

    let nextThreshold = baseThreshold;
    let nextPct = repairThresholdPct != null ? Number(repairThresholdPct) : null;
    let thresholdBumped = false;

    if (prevWallHp != null && prevWallHp > 0 && shelterHp <= 0 && shelterMax > 0) {
      const maxCap = Math.round(shelterMax * 0.95);
      const bumped = Math.max(80, Math.round(baseThreshold * 1.1));
      const clamped = Math.min(maxCap, bumped);
      if (clamped > baseThreshold) {
        nextThreshold = clamped;
        if (nextPct != null) {
          nextPct = Math.min(0.95, Number((nextPct * 1.1).toFixed(3)));
        }
        thresholdBumped = true;
      }
    }

    const hasRepairMats = (Number(inv.wood) || 0) > 0 || (Number(inv.stone) || 0) > 0;
    const effectiveCap = shelterMax > 0 ? Math.min(shelterMax, nextThreshold) : nextThreshold;
    const needsRepair =
      shelterLv > 0 &&
      shelterMax > 0 &&
      shelterHp < shelterMax &&
      shelterHp <= effectiveCap &&
      hasRepairMats;

    const emergencyRepair =
      shelterLv > 0 &&
      shelterMax > 0 &&
      shelterHp < shelterMax &&
      (shelterHp <= 0 || shelterHp <= Math.min(effectiveCap, shelterMax * 0.35)) &&
      hasRepairMats;

    return {
      needsRepair,
      emergencyRepair,
      hasRepairMats,
      thresholdBumped,
      nextThreshold,
      nextPct,
      effectiveThreshold: effectiveCap
    };
  }

  /**
   * 守夜切大地图避险：严格仅限 2 种触发条件（主角死亡 1 次 或 单夜连续修墙达到上限）
   * 严禁低血或刚破墙时误切大地图，破墙时应立即回营防守并抢修围墙
   */
  function shouldEmergencyWorldEscape({
    phase = 'day',
    day = 1,
    repairsThisNight = 0,
    maxRepairsPerNight = 3,
    down = false,
    manualWorldClosedNight = null
  }) {
    if (phase !== 'night') return { escape: false, reason: null };
    if (manualWorldClosedNight === day) return { escape: false, reason: null };

    if (down) {
      return { escape: true, reason: 'hero_down' };
    }
    if (repairsThisNight >= maxRepairsPerNight) {
      return { escape: true, reason: 'max_repairs_reached' };
    }
    return { escape: false, reason: null };
  }

  /**
   * 营地建筑智能级联材料预留：
   *  - 默认顺序：#1 老家 > #2 兵营 > #3 武器 > #4 仓库 > #5 金矿场
   *  - 若传入 activeQuestGoal 且正好要求升级某栋解锁建筑（如 barracks1/mine1/store1/forge1），
   *    自动将该任务建筑提权至首位，快速吃到任务材料/金币回扣滚雪球！
   */
  function buildUpgradeCandidates(state, enableMap = {}, opts = {}) {
    const shelterLv = Math.floor(Number(state.shelterLv) || 0);
    const barracksLv = Math.floor(Number(state.barracksLv) || 0);
    const weaponIdx = Math.floor(Number(state.weaponIdx) || 0);
    const storeLv = Math.floor(Number(state.storeLv) || 0);
    const mineLv = Math.floor(Number(state.mineLv) || 0);

    const candidates = [
      {
        key: 'shelter',
        enabled: enableMap.shelter !== false,
        maxed: shelterLv >= F.MAX_SHELTER_LV,
        blocked: false,
        cost: shelterLv < F.MAX_SHELTER_LV ? F.shelterUpgradeCost(shelterLv + 1) : null
      },
      {
        key: 'barracks',
        enabled: enableMap.barracks !== false,
        maxed: barracksLv >= F.MAX_BUILDING_LV,
        blocked: shelterLv < F.barracksHomeReq(barracksLv + 1),
        cost: barracksLv < F.MAX_BUILDING_LV ? F.barracksCost(barracksLv + 1) : null
      },
      {
        key: 'weapon',
        enabled: enableMap.weapon !== false,
        maxed: weaponIdx >= F.MAX_WEAPON_IDX,
        blocked: shelterLv < F.weaponHomeReq(weaponIdx + 1),
        cost: weaponIdx < F.MAX_WEAPON_IDX ? F.weaponCost(weaponIdx + 1) : null
      },
      {
        key: 'store',
        enabled: enableMap.store !== false,
        maxed: storeLv >= F.MAX_BUILDING_LV,
        blocked: shelterLv < F.storeHomeReq(storeLv + 1),
        cost: storeLv < F.MAX_BUILDING_LV ? F.storeCost(storeLv + 1) : null
      },
      {
        key: 'mine',
        enabled: enableMap.mine !== false,
        maxed: mineLv >= F.MAX_BUILDING_LV,
        blocked: shelterLv < F.mineHomeReq(mineLv + 1),
        cost: mineLv < F.MAX_BUILDING_LV ? F.mineCost(mineLv + 1) : null
      }
    ];

    const goal = opts?.activeQuestGoal;
    if (goal && shelterLv >= 1) {
      let questKey = null;
      if (goal.k === 'barracks' && barracksLv < goal.n) questKey = 'barracks';
      else if (goal.k === 'mine' && mineLv < goal.n) questKey = 'mine';
      else if (goal.k === 'store' && storeLv < goal.n) questKey = 'store';
      else if (goal.k === 'weapon' && weaponIdx < goal.n) questKey = 'weapon';
      else if (goal.k === 'unit' && goal.t === 'worker' && barracksLv < 1) questKey = 'barracks';
      else if (goal.k === 'unit' && goal.t === 'archer' && barracksLv < 2) questKey = 'barracks';
      else if (goal.k === 'posts' && barracksLv < 1) questKey = 'barracks';

      if (questKey) {
        const idx = candidates.findIndex((c) => c.key === questKey);
        if (idx > 0 && candidates[idx].enabled && !candidates[idx].maxed && !candidates[idx].blocked) {
          const [picked] = candidates.splice(idx, 1);
          candidates.unshift(picked);
        }
      }
    }

    // 若金矿场在中后期 (Lv.15+) 落后老家等级 (>=2 级) 且木/石成本极低 (<=18%)，放行先升金矿场滚被动金币雪球
    const shelterItem = candidates.find((c) => c.key === 'shelter');
    const mineIdx = candidates.findIndex((c) => c.key === 'mine');
    if (
      shelterLv >= 15 &&
      mineIdx > 0 &&
      shelterItem?.cost?.wood > 0 &&
      candidates[mineIdx].enabled &&
      !candidates[mineIdx].maxed &&
      !candidates[mineIdx].blocked &&
      shelterLv >= F.mineHomeReq(mineLv + 1) + 2 &&
      (candidates[mineIdx].cost?.wood || 0) <= shelterItem.cost.wood * 0.18 &&
      (candidates[mineIdx].cost?.stone || 0) <= Math.max(100, (shelterItem.cost?.stone || 0) * 0.18) &&
      (candidates[mineIdx].cost?.gold || 0) <= Math.max(80, (shelterItem.cost?.gold || 0) * 0.25)
    ) {
      const [picked] = candidates.splice(mineIdx, 1);
      candidates.unshift(picked);
    }

    // 若兵营明显落后老家等级 (>=3 级) 且升级木头成本远低于下一级老家 (<=35%)，优先花小钱升兵营拉人口与士兵等级，避免战力停滞
    const barracksIdx = candidates.findIndex((c) => c.key === 'barracks');
    if (
      barracksIdx > 0 &&
      shelterItem?.cost?.wood > 0 &&
      candidates[barracksIdx].enabled &&
      !candidates[barracksIdx].maxed &&
      !candidates[barracksIdx].blocked &&
      shelterLv >= F.barracksHomeReq(barracksLv + 1) + 3 &&
      (candidates[barracksIdx].cost?.wood || 0) <= shelterItem.cost.wood * 0.35
    ) {
      const [picked] = candidates.splice(barracksIdx, 1);
      candidates.unshift(picked);
    }

    // v7.0.0 武器 ROI 提权（插在主城 shelter 之前，不压过主线指定建筑与严重滞后的低价兵营/金矿，同时彻底解决 #20+ 武器因消耗 60~307 颗石头被主城 10,000+ 石头预留永久饿死的根因！）：
    const wepIdx = candidates.findIndex((c) => c.key === 'weapon');
    const shIdxNow = candidates.findIndex((c) => c.key === 'shelter');
    if (wepIdx > shIdxNow && shIdxNow >= 0 && candidates[wepIdx].enabled && !candidates[wepIdx].maxed && !candidates[wepIdx].blocked && candidates[wepIdx].cost) {
      const wc = candidates[wepIdx].cost;
      const shW = Number(shelterItem?.cost?.wood) || 0;
      const shS = Number(shelterItem?.cost?.stone) || 0;
      const escapingMelee = weaponIdx >= 10 && !F.isRangedWeaponIdx(weaponIdx);
      const lowMatFootprint =
        (Number(wc.wood) || 0) <= shW * 0.18 &&
        (Number(wc.stone) || 0) <= Math.max(40, shS * 0.18);
      if ((escapingMelee || lowMatFootprint) && F.canAfford(state.inv || {}, wc)) {
        const [picked] = candidates.splice(wepIdx, 1);
        candidates.splice(shIdxNow, 0, picked);
      }
    }

    return candidates;
  }

  function planCampUpgrades(state, enableMap = {}, opts = {}) {
    const inv = {
      wood: Math.floor(Number(state.inv?.wood) || 0),
      stone: Math.floor(Number(state.inv?.stone) || 0),
      gold: Math.floor(Number(state.inv?.gold) || 0),
      gem: Math.floor(Number(state.inv?.gem) || 0)
    };

    const candidates = buildUpgradeCandidates(state, enableMap, opts);
    const available = { ...inv };
    const reserved = [];

    for (const item of candidates) {
      if (!item.enabled || item.maxed || item.blocked || !item.cost) continue;

      if (F.canAfford(available, item.cost)) {
        return { action: item.key, cost: item.cost, reservedFor: reserved };
      }

      // 高优先级未能满足，严格预留它所需的每种材料
      reserved.push(item.key);
      for (const [res, amt] of Object.entries(item.cost)) {
        available[res] = Math.max(0, (available[res] || 0) - amt);
      }
    }

    return { action: null, cost: null, reservedFor: reserved };
  }

  /**
   * 按下一级关键升级的真实材料缺口比例生成 Tier-2 采集加权（哪缺打哪）
   */
  function computeUpgradeNeedWeights(state, enableMap = {}, opts = {}) {
    const inv = state.inv || {};
    const candidates = buildUpgradeCandidates(state, enableMap, opts);
    const weights = { wood: 0, stone: 0, gold: 0, gem: 0 };
    for (const item of candidates) {
      if (!item.enabled || item.maxed || item.blocked || !item.cost) continue;
      if (F.canAfford(inv, item.cost)) continue;
      const woodMet = (Number(inv.wood) || 0) >= (Number(item.cost.wood) || 0);
      const stoneMet = (Number(inv.stone) || 0) >= (Number(item.cost.stone) || 0);
      for (const res of ['wood', 'stone', 'gold', 'gem']) {
        const need = Number(item.cost[res]) || 0;
        const have = Math.max(0, Number(inv[res]) || 0);
        if (need > have) {
          const ratio = (need - have) / Math.max(1, need);
          // 野外金矿全图仅 14 个且分布较远(18m)：普通缺金 +5 补偿；若木石均已攒满只差金币，大幅加权 +32 迫使主角直奔金矿，杜绝坐拥上万木头继续砍树！
          const scarcityBoost = res === 'gold' ? (woodMet && stoneMet ? 32 : 5) : 0;
          weights[res] = Math.max(weights[res], Math.round(ratio * 26) + scarcityBoost);
        }
      }
      break;
    }
    return weights;
  }

  /**
   * 智能分阶段自动招兵配比（任务定向 > 2矿工翻倍采 > 弩手清据点/守墙/商队 > 前排盾卫混编）
   */
  function planSmartHiring({
    barracksLv = 0,
    shelterLv = 0,
    squad = [],
    squadCap = 0,
    inv = {},
    recruitLv = 1,
    activeQuestGoal = null,
    defaultUnit = 'archer',
    allowGemHire = false,
    needCaravanFodder = false,
    presetMode = 'smart',
    bossHuntMode = false
  } = {}) {
    const curSquad = Array.isArray(squad) ? squad : [];
    if (barracksLv <= 0 || curSquad.length >= squadCap) return null;

    const countOf = (t) => curSquad.filter((u) => u && u.t === t).length;
    const workers = countOf('worker');
    const archers = countOf('archer');
    const shields = countOf('shield');
    const axes = countOf('axe');
    const mages = countOf('mage');

    const canHire = (uKey) => {
      const def = F.UNITS[uKey];
      if (!def || barracksLv < def.unlock) return false;
      const cost = F.unitHireCost(uKey, recruitLv);
      if (!cost) return false;
      // 游戏源码：兵营 Lv.4+ (recruitLv >= 11) 后所有基础兵种均固定附带 Math.floor(lv/5) 钻（如 2~3 钻）；
      // 仅对基础自带钻耗的昂贵兵种(mage/axe)在钻石偏低时节制，绝不因为 allowGemHire 误锁普通弩手/盾卫/矿工！
      const isBaseGemUnit = (def.cost?.gem || 0) > 0;
      if (cost.gem && !allowGemHire) {
        if (isBaseGemUnit) return false;
        return false;
      }
      if (isBaseGemUnit && (Number(inv.gem) || 0) < Math.max(30, (cost.gem || 0) * 4)) {
        return false;
      }
      return F.canAfford(inv, cost);
    };

    // 1. 优先满足当前主线点名兵种（miner2 / archer3）
    if (activeQuestGoal?.k === 'unit' && activeQuestGoal.t && countOf(activeQuestGoal.t) < activeQuestGoal.n) {
      if (canHire(activeQuestGoal.t)) return { unitKey: activeQuestGoal.t, reason: 'quest' };
    }

    // 2. 矿工配比（与营地精简逻辑共用 computeTargetWorkerCount，确保招兵与精简基准完全一致）：
    const isGoldFarm = presetMode === 'goldfarm' && shelterLv >= 12;
    const targetWorkers = computeTargetWorkerCount(shelterLv, squadCap, presetMode, bossHuntMode);
    if (workers < targetWorkers && canHire('worker')) {
      return { unitKey: 'worker', reason: 'miners_boost' };
    }

    // 3. 商队炮灰预留或前期隔墙火力：高阶大怪流 (bossHuntMode && barracksLv>=7) 仅留 2 只弩手做商队炮灰，把全部人口留给 2.4x 秒伤的斧王+火法师！
    const useBossBurstSquad = Boolean(bossHuntMode && !isGoldFarm && barracksLv >= 7);
    const targetArchers = useBossBurstSquad ? 2 : needCaravanFodder ? Math.max(2, archers + 1) : barracksLv >= 2 ? 3 : 0;
    if (archers < targetArchers && canHire('archer')) {
      return { unitKey: 'archer', reason: 'archer_core' };
    }

    // 4. 源码实测最优配比：
    //    - 高阶大怪刷钻流 (v7.3.0, barracksLv >= 7)：2 盾卫嘲讽扛伤 + 60% 斧王 (20 DPS / 240 HP，弩手 2.87x 输出) + 40% 火法师 (10 DPS AOE)，压极限击杀时间抢首杀独吞钻石！
    //    - 普通发育/守城模式：2 盾卫 + 其余填满高性价比 11m 射程弩手。
    const combatSlots = Math.max(1, squadCap - Math.max(workers, targetWorkers));
    const maxShields = isGoldFarm ? 0 : combatSlots >= 12 ? 2 : combatSlots >= 6 ? 1 : 0;
    if (barracksLv >= 4 && shields < maxShields && (useBossBurstSquad || archers >= 4) && canHire('shield')) {
      return { unitKey: 'shield', reason: 'frontline_tank' };
    }
    if (useBossBurstSquad) {
      if (barracksLv >= 9) {
        const wantAxe = axes <= Math.ceil((axes + mages) * 0.6);
        if (wantAxe && canHire('axe')) return { unitKey: 'axe', reason: 'boss_burst_axe' };
        if (canHire('mage')) return { unitKey: 'mage', reason: 'boss_burst_mage' };
        if (canHire('axe')) return { unitKey: 'axe', reason: 'boss_burst_axe' };
      } else {
        if (canHire('mage')) return { unitKey: 'mage', reason: 'boss_burst_mage' };
      }
      const curCombat = curSquad.filter((u) => u && u.t !== 'worker').length;
      if (curCombat >= 10) return null;
    }
    if (canHire('archer')) {
      return { unitKey: 'archer', reason: 'archer_wall_core' };
    }
    if (canHire(defaultUnit)) {
      return { unitKey: defaultUnit, reason: 'fill_core' };
    }
    // 兵营 Lv.2+ 已解锁远程弩手，绝不降级用 20 金买近战弯刀兵炮灰（否则在缺金币时反复花光最后 20 金导致永远攒不够升老家金币！）
    if (barracksLv < 2 && canHire('sword')) return { unitKey: 'sword', reason: 'fill_sword' };
    return null;
  }

  function canForgeWeaponSafely({ weaponIdx = 0, shelterLv = 0, inv = {}, presetMode = 'smart' } = {}) {
    const w = Math.max(0, Math.floor(Number(weaponIdx) || 0));
    if (w >= F.MAX_WEAPON_IDX) return false;
    // 打金阶段达 Lv.18+ 且已握高端远程神兵：永久锁死，不花钻锻造
    if (presetMode === 'goldfarm' && shelterLv >= F.MARKET_CFG.MIN_SELL_HOME_LV && F.GOLDFARM_RANGED_LOCK_INDICES?.has?.(w)) {
      return false;
    }
    // 当前手握近战武器：放行锻造，尽快脱身近战升到下一把远程
    if (!F.isRangedWeaponIdx(w)) return true;
    // 当前已手握远程：若下一把仍是远程（如 #17 反曲弓 -> #18 雷霆法杖），直接放行
    if (F.isRangedWeaponIdx(w + 1)) return true;
    // 下一把是近战：必须老家等级已解锁下一把远程且背包资源够「一口气连锻直达下一把远程」，绝不半途卡在近战！
    let nextRanged = -1;
    for (let i = w + 1; i <= F.MAX_WEAPON_IDX; i++) {
      if (F.isRangedWeaponIdx(i)) {
        nextRanged = i;
        break;
      }
    }
    if (nextRanged < 0) return false;
    if (shelterLv < F.weaponHomeReq(nextRanged)) return false;
    const totalCost = { wood: 0, stone: 0, gold: 0, gem: 0 };
    for (let i = w + 1; i <= nextRanged; i++) {
      const c = F.weaponCost(i);
      for (const k of Object.keys(c)) {
        totalCost[k] = (totalCost[k] || 0) + (Number(c[k]) || 0);
      }
    }
    return F.canAfford(inv, totalCost);
  }

  function computeTargetWorkerCount(shelterLv = 0, squadCap = 0, presetMode = 'smart', bossHuntMode = false) {
    const cap = Math.max(0, Math.floor(Number(squadCap) || 0));
    if (presetMode === 'goldfarm' && shelterLv >= 12) {
      return Math.max(6, cap - 4);
    }
    if (bossHuntMode && shelterLv >= 18) {
      // 大怪刷钻流：10 名矿工稳产木石金 + 剩余全部人口给斧王/火法师拉满秒杀 DPS！
      return Math.max(6, Math.min(10, Math.round(cap * 0.32)));
    }
    if (shelterLv >= 18) {
      // Lv.18+ 全力升级（3~4 箭塔已稳，高阶升级极吃木石金钻）：40% 矿工 / 60% 战斗兵（上限 12，例如 27 人口配 11 矿 + 16 兵）
      return Math.max(6, Math.min(12, Math.round(cap * 0.4)));
    }
    if (shelterLv >= 12) {
      // Lv.12~17 升级期（冲 Lv.18 攒金阶段）：32% 矿工（4~6 名，不与升 Lv.18 抢金币）
      return Math.max(4, Math.min(6, Math.round(cap * 0.32)));
    }
    if (shelterLv >= 6) {
      // Lv.6~11 升级期（刚解锁全图矿工、无箭塔守夜）：30% 矿工（3~5 名），留足 70% 战斗兵
      return Math.max(3, Math.min(5, Math.round(cap * 0.3)));
    }
    return 2;
  }

  /**
   * 营地待办事务评估器：
   * 解决 Lv.11+ 双图通宵模式切图后 0.1s 立刻冲出营地，导致矿工待派、兵召不满、建筑不升、战力永远卡死的根因！
   * 返回：
   *  - hasAny: 是否存在应在营地内办完再出门的事务（派矿工 / 上精英 / 升建筑锻造 / 招兵 / 收矿机）
   *  - shouldReturnFromField: 当主角在野外时，这些待办是否值得立刻回营一趟一站式办完
   *  - reasons: 可读待办清单（供面板实时展示）
   */
  function evaluateCampErrands({
    shelterLv = 0,
    barracksLv = 0,
    weaponIdx = 0,
    storeLv = 0,
    mineLv = 0,
    inv = {},
    squad = [],
    squadCap = 0,
    awayTroops = 0,
    hirePaused = false,
    recruitLv = 1,
    workers = 0,
    minersOut = false,
    cards = [],
    vipLv = 0,
    eliteAway = [],
    nftReady = false,
    activeQuestGoal = null,
    campCfg = {},
    caravanEnabled = false,
    presetMode = 'smart',
    rawPresetMode = presetMode,
    hiredThisNight = 0,
    phase = 'day',
    gemBound = 0,
    protectTradableGems = false,
    allowDismissExcessWorkers = false,
    bossMode = 'quest'
  } = {}) {
    const reasons = [];
    let urgentReturn = false;
    // 赚钱保护模式：
    //  - Lv.<18 保护可交易钻：建筑升级/招兵仅允许使用「绑定钻」，严禁动用可卖钱的「可交易钻石」；
    //  - Lv.>=18 且处于赚钱打金 (goldfarm) 模式：连绑定钻也省下来攒满 850 颗 20 连抽洗成可卖极品卡！
    //    （特例：若老家已 Lv.20+ 且当前误拿近战 #19 巨斧 / #20 毒刃，特批先用绑定钻升到全游最强打金远程 #21 连弩，拿到后永久锁定！）
    const needEscapeMeleeToRepeater = Boolean(
      presetMode === 'goldfarm' &&
      shelterLv >= 20 &&
      weaponIdx >= 19 &&
      weaponIdx < 21 &&
      !F.isRangedWeaponIdx(weaponIdx)
    );
    const saveAllGemsForProfit = Boolean(
      protectTradableGems && presetMode === 'goldfarm' && shelterLv >= F.MARKET_CFG.MIN_SELL_HOME_LV && !needEscapeMeleeToRepeater
    );
    const spendInv = saveAllGemsForProfit
      ? { ...inv, gem: 0 }
      : protectTradableGems
      ? { ...inv, gem: computeTradableGems(inv.gem, gemBound).bound }
      : inv;

    const needMiners = Boolean(campCfg.autoSendMiners !== false && !minersOut && workers > 0 && shelterLv >= 6);
    if (needMiners) {
      reasons.push(`派${workers}矿工`);
      urgentReturn = true;
    }

    const elitePlan =
      campCfg.autoDeployElites !== false && Array.isArray(cards) && cards.length && barracksLv >= 1
        ? planEliteDeploy({ cards, squad, squadCap, barracksLv, vipLv, eliteAway })
        : null;
    if (elitePlan) {
      reasons.push('上阵精英');
      urgentReturn = true;
    }

    // 全模式远程武器防卡近战保护：
    //  - 打金阶段 Lv.18+ 硬锁老家与远程神兵，仓库/金矿满 Lv.5 停升；
    //  - 所有模式（含 🚀 升级与 💰 打金起号）手握远程武器时，若下一把是近战，仅在等级达标且资源够一口气连锻直达下一把远程时才放行，绝不退化卡死在近战！
    const lockShelterForGoldFarm = Boolean(presetMode === 'goldfarm' && shelterLv >= F.MARKET_CFG.MIN_SELL_HOME_LV);
    const allowWeaponForge =
      campCfg.upgradeWeapon !== false &&
      canForgeWeaponSafely({ weaponIdx, shelterLv, inv: spendInv, presetMode });
    let upg = planCampUpgrades(
      { inv: spendInv, shelterLv, barracksLv, weaponIdx, storeLv, mineLv },
      {
        shelter: !lockShelterForGoldFarm && campCfg.upgradeShelter !== false,
        barracks: !needEscapeMeleeToRepeater && campCfg.upgradeBarracks !== false,
        weapon: allowWeaponForge,
        store: !(lockShelterForGoldFarm && storeLv >= 5) && campCfg.upgradeStore !== false,
        mine: !(lockShelterForGoldFarm && mineLv >= 5) && campCfg.upgradeMine !== false
      },
      { activeQuestGoal }
    );
    // 打金起号期 (goldfarm_prep, Lv.<18)：注意起号期 effectiveMode='smart' 而 rawPresetMode='goldfarm' 且 protectTradableGems=true；
    // 若木石金充足但绑定钻不足导致老家升级卡死（或被 mine/store 抢跑消耗木石金），特批用少量可交易钻直冲 Lv.18 启市变现（Lv.14→18 共仅 ~60 钻，15 分钟回本）
    const isGoldfarmPrep = Boolean(
      (presetMode === 'goldfarm' || rawPresetMode === 'goldfarm' || protectTradableGems) &&
      shelterLv < F.MARKET_CFG.MIN_SELL_HOME_LV
    );
    if (
      isGoldfarmPrep &&
      !lockShelterForGoldFarm &&
      campCfg.upgradeShelter !== false &&
      shelterLv < F.MAX_SHELTER_LV &&
      (!upg.action || upg.action === 'mine' || upg.action === 'store')
    ) {
      const shCost = F.shelterUpgradeCost(shelterLv + 1);
      if (shCost && F.canAfford(inv, shCost)) {
        upg = { action: 'shelter', cost: shCost, reservedFor: [] };
      }
    }
    if (upg.action) {
      const nameMap = { shelter: '升老家', barracks: '升兵营', weapon: '锻造武器', store: '升仓库', mine: '升金矿' };
      reasons.push(nameMap[upg.action] || upg.action);
      if (['shelter', 'barracks', 'weapon'].includes(upg.action)) {
        urgentReturn = true;
      }
    }

    const curLen = (Array.isArray(squad) ? squad.length : 0) + Math.max(0, Math.floor(Number(awayTroops) || 0));
    const missingSlots = Math.max(0, squadCap - curLen);
    const combatCount = (squad || []).filter((u) => u && u.t !== 'worker').length;
    const archerCount = (squad || []).filter((u) => u && u.t === 'archer').length;
    const wantCaravanArcher = shelterLv >= 10 && barracksLv >= 2 && archerCount < 2 && missingSlots > 0 && (caravanEnabled || presetMode === 'goldfarm');
    // 冲级防抢金币：按「战斗人口槽 (总上限-矿工)」计算战斗兵健康度 (>=65% 且 >=6 人)；健康时招兵仅可使用「高优升级预留后的剩余金币」，防止高价招兵把升老家/武器的金币吃光！
    const workerCountNow = (squad || []).filter((u) => u && u.t === 'worker').length;
    const isGoldFarmMiners = presetMode === 'goldfarm' && shelterLv >= 12;
    const isBossHuntMode = Boolean(bossMode === 'hunt' && presetMode === 'smart');
    const targetWorkersNow = computeTargetWorkerCount(shelterLv, squadCap, presetMode, isBossHuntMode);
    const needEssentialWorkers = workerCountNow < targetWorkersNow;
    const excessWorkers =
      allowDismissExcessWorkers && presetMode === 'smart' && workerCountNow > targetWorkersNow
        ? workerCountNow - targetWorkersNow
        : 0;
    const dismissExcessWorker = excessWorkers > 0;
    if (dismissExcessWorker) {
      reasons.push(`精简矿工(${workerCountNow}→${targetWorkersNow})`);
      if (excessWorkers >= 3) urgentReturn = true;
    }
    // 大怪刷钻流 (v7.3.0)：兵营 Lv.7+ 且满编时，逐步将多余白板弩手 (保留 2 只商队炮灰) 无损换装成 2.4x 秒伤的斧王/火法师！
    const ordinaryArchers = (squad || []).filter((u) => u && u.t === 'archer' && !u.c).length;
    const nextBurstUnit = barracksLv >= 9 ? 'axe' : 'mage';
    const burstCost = F.unitHireCost(nextBurstUnit, recruitLv);
    const effectivelyFull = missingSlots === 0 || (hirePaused && (squad?.length || 0) >= Math.max(10, squadCap - 4));
    const canSwapArcherToBurst = Boolean(
      isBossHuntMode &&
      barracksLv >= 7 &&
      phase === 'day' &&
      !dismissExcessWorker &&
      effectivelyFull &&
      ordinaryArchers > 2 &&
      burstCost &&
      F.canAfford(spendInv, burstCost) &&
      (Number(spendInv.gem) || 0) >= 80 &&
      (Number(spendInv.gold) || 0) >= Math.max(1500, (Number(burstCost.gold) || 0) * 3)
    );
    const upgradeTroopDismiss = canSwapArcherToBurst ? 'archer' : null;
    if (upgradeTroopDismiss) {
      reasons.push(`换装${barracksLv >= 9 ? '斧王/法师' : '火法师'}(余${ordinaryArchers}弩)`);
    }
    const combatCap = Math.max(1, squadCap - Math.max(workers, workerCountNow));
    const healthySquad = combatCount >= Math.max(6, Math.floor(combatCap * 0.65));
    // 打金模式下扩编永不死亡的无敌矿工（一次性 2~3 钻/名，8 分钟回本）：特批可使用真实 inv.gem 招满印钞矿工，且仅允许用于招募 worker！
    const allowWorkerGemOverride = Boolean(isGoldFarmMiners && needEssentialWorkers);
    let hireInv = allowWorkerGemOverride ? inv : spendInv;
    if (!wantCaravanArcher && !needEssentialWorkers) {
      const candsForReserve = buildUpgradeCandidates(
        { inv: spendInv, shelterLv, barracksLv, weaponIdx, storeLv, mineLv },
        {
          shelter: !lockShelterForGoldFarm && campCfg.upgradeShelter !== false,
          barracks: campCfg.upgradeBarracks !== false,
          weapon: campCfg.upgradeWeapon !== false,
          store: campCfg.upgradeStore !== false,
          mine: campCfg.upgradeMine !== false
        },
        { activeQuestGoal }
      );
      const topReserveKey = upg.reservedFor?.[0] || (upg.action ? 'shelter' : null);
      const topTarget = topReserveKey ? candsForReserve.find((x) => x.key === topReserveKey) : null;
      const reserveGold = (Number(upg.cost?.gold) || 0) + (topTarget && topTarget.key !== upg.action ? Number(topTarget.cost?.gold) || 0 : 0);
      // 若老家升级木石钻已齐、唯独差金币，普通模式有 >=4 战斗兵即可保金冲老家；
      // 大怪刷钻流 (bossMode='hunt') 至少保留 >=12 战斗兵先凑齐斧王/法师战力（打几只大怪爆的金币远超纯挖矿），避免像 #7 卡在 4 战斗兵无法打大怪！
      const minCombatForShelterSave = isBossHuntMode ? Math.min(12, combatCap) : Math.min(4, combatCap);
      const onlyShortGoldForShelter = Boolean(
        !upg.action &&
        topTarget?.key === 'shelter' &&
        topTarget.cost?.gold > (Number(spendInv.gold) || 0) &&
        (Number(spendInv.wood) || 0) >= (Number(topTarget.cost.wood) || 0) &&
        (Number(spendInv.stone) || 0) >= (Number(topTarget.cost.stone) || 0) &&
        (Number(spendInv.gem) || 0) >= (Number(topTarget.cost.gem) || 0) &&
        combatCount >= minCombatForShelterSave
      );
      if (reserveGold > 0 && (healthySquad || onlyShortGoldForShelter)) {
        hireInv = { ...spendInv, gold: Math.max(0, (Number(spendInv.gold) || 0) - reserveGold) };
      }
    }
    let hirePlan =
      !hirePaused && (campCfg.autoHire !== false || wantCaravanArcher) && missingSlots > 0 && (phase !== 'night' || hiredThisNight < 8)
        ? planSmartHiring({
            barracksLv,
            shelterLv,
            squad,
            squadCap: Math.max(0, squadCap - Math.max(0, Math.floor(Number(awayTroops) || 0))),
            inv: hireInv,
            recruitLv,
            activeQuestGoal,
            defaultUnit: campCfg.hireUnit || 'archer',
            allowGemHire: campCfg.allowGemHire !== false,
            needCaravanFodder: wantCaravanArcher,
            presetMode,
            bossHuntMode: isBossHuntMode
          })
        : null;
    if (allowWorkerGemOverride && hirePlan && hirePlan.unitKey !== 'worker' && !F.canAfford(spendInv, F.unitHireCost(hirePlan.unitKey, recruitLv) || {})) {
      hirePlan = null;
    }
    if (hirePlan) {
      reasons.push(`招${F.UNITS[hirePlan.unitKey]?.zh || hirePlan.unitKey}(${curLen}/${squadCap})`);
      // 战斗兵不足 4 人，或空缺 >= 2 个位置且买得起招兵，立刻值得回营招满提战！
      if (combatCount < 4 || missingSlots >= 2 || hirePlan.reason === 'quest') {
        urgentReturn = true;
      }
    }

    if (campCfg.autoNftCollect !== false && nftReady) {
      reasons.push('收矿机');
    }

    return {
      hasAny: reasons.length > 0,
      shouldReturnFromField: urgentReturn,
      needMiners,
      elitePlan,
      upgradePlan: upg,
      hirePlan,
      dismissExcessWorker,
      upgradeTroopDismiss,
      excessWorkers,
      targetWorkers: targetWorkersNow,
      workerCount: workerCountNow,
      reasons
    };
  }

  /**
   * 免费精英卡自动上阵规划：
   *  - 扫描背包未上阵、未挂售、未外派的精英卡，按星级/稀有度从高到低选最强一张；
   *  - 若精英上限与人口均有空位 -> 直接免费上阵 (`deploy`)；
   *  - 若精英上限未满但普通人口已满 -> 仅替换冗余普通兵（优先 sword，其次超出 2 只商队炮灰的 archer，绝不辞退矿工或已有精英）
   */
  function planEliteDeploy({
    cards = [],
    squad = [],
    squadCap = 0,
    barracksLv = 0,
    vipLv = 0,
    eliteAway = []
  } = {}) {
    if (!Array.isArray(cards) || !cards.length || barracksLv <= 0 || squadCap <= 0) return null;
    const curSquad = Array.isArray(squad) ? squad : [];
    const maxElites = F.eliteCap(barracksLv, vipLv);
    const deployedEliteCount = curSquad.filter((u) => u && F.UNITS[u.t]?.elite).length;
    if (deployedEliteCount >= maxElites) return null;

    const deployedCardIds = new Set(curSquad.map((u) => u?.c).filter(Boolean));
    const awaySet = new Set(Array.isArray(eliteAway) ? eliteAway : []);

    const idleCards = cards
      .filter((c) => c && c.i && !c.sell && !deployedCardIds.has(c.i) && !awaySet.has(c.i) && F.UNITS[c.t]?.elite)
      .sort((a, b) => (b.s || 1) - (a.s || 1) || (F.UNITS[b.t]?.elite || 0) - (F.UNITS[a.t]?.elite || 0));

    if (!idleCards.length) return null;
    const bestCard = idleCards[0];

    if (curSquad.length < squadCap) {
      return { action: 'deploy', card: bestCard };
    }

    // 队伍已满：腾出低阶普通兵空位给强力免费精英（保留所有矿工与至少 2 只商队弓箭手）
    const swordCount = curSquad.filter((u) => u && u.t === 'sword').length;
    if (swordCount > 0) {
      return { action: 'make_room', dismissUnit: 'sword', card: bestCard };
    }
    const archerCount = curSquad.filter((u) => u && u.t === 'archer').length;
    if (archerCount > 2) {
      return { action: 'make_room', dismissUnit: 'archer', card: bestCard };
    }
    const shieldCount = curSquad.filter((u) => u && u.t === 'shield').length;
    if (shieldCount > 2) {
      return { action: 'make_room', dismissUnit: 'shield', card: bestCard };
    }
    return null;
  }

  /**
   * 双图高频刷钻/刷金宝箱重置循环：
   *  - 游戏 travel(ch) 会立刻调用 makeNodes() 全图重生 2金宝箱 + 7钻石矿 + 12木箱；
   *  - 当已解锁 >= 2 张图、白天剩余 >= 20s、且本图安全可达的金宝箱与钻石矿全部采光时，回营切去次高图继续扫钻箱，再切回最高图，产出效率飙升！
   */
  function planHarvestResetCycle({
    enabled = true,
    unlockedCount = 1,
    phase = 'day',
    left = 90,
    ch = 0,
    dayCh = 0,
    nightCh = 0,
    inCamp = false,
    nodes = [],
    unclearedPosts = [],
    safePostRadius = 22.5,
    blacklist = {},
    nowMs = 0,
    lastCycleAtMs = 0,
    cooldownMs = 26000,
    gemsOnly = false,
    minLeftSec = 20,
    canTravelFn = () => false
  } = {}) {
    if (!enabled || unlockedCount < 2 || phase !== 'day' || left < minLeftSec) {
      return { shouldCycle: false, needReturnCamp: false, travelTo: null, remainingHighValue: -1 };
    }
    const altCh = ch === dayCh ? nightCh : dayCh;
    if (altCh === ch || !canTravelFn(altCh)) {
      return { shouldCycle: false, needReturnCamp: false, travelTo: null, remainingHighValue: -1 };
    }

    let remainingHighValue = 0;
    for (const n of nodes || []) {
      if (!n || !n.alive) continue;
      if (gemsOnly ? n.kind !== 'gem' : n.kind !== 'chest' && n.kind !== 'gem') continue;
      if (blacklist[n.id] && blacklist[n.id] > nowMs) continue;
      if (unclearedPosts.length && isNearUnclearedPost(n.x, n.z, unclearedPosts, safePostRadius)) continue;
      remainingHighValue++;
    }

    if (remainingHighValue > 0) {
      return { shouldCycle: false, needReturnCamp: false, travelTo: null, remainingHighValue };
    }

    const cdLeftMs = cooldownMs - (nowMs - lastCycleAtMs);
    if (cdLeftMs > 0) {
      // 7 颗可交易钻已清光且距切图冷却只剩 <= 6s 时：提前回营待命（绝不再跑 32m 去敲木箱浪费时间！）
      if (gemsOnly && !inCamp && cdLeftMs <= 6500) {
        return {
          shouldCycle: true,
          needReturnCamp: true,
          travelTo: null,
          targetCh: altCh,
          remainingHighValue: 0,
          preReturning: true
        };
      }
      return { shouldCycle: false, needReturnCamp: false, travelTo: null, remainingHighValue: 0 };
    }

    return {
      shouldCycle: true,
      needReturnCamp: !inCamp,
      travelTo: inCamp ? altCh : null,
      targetCh: altCh,
      remainingHighValue: 0
    };
  }

  /**
   * 评估据点真实清场耗时 (TTK) 与可挑战性 —— 彻底替代失真的面板战力对比：
   *  - 游戏源码中据点推荐战力按 `enemy_dps * 12` 虚高计算（玩家战力仅按 `dps * 3`），且完全无视武器 AOE/击退/多发/远程风筝；
   *  - 结合武器特效 (`boom`/`chain`/`spin`/`pierce`/`knock`/`slow`/宽扇面/远程)、实打实战斗小弟 DPS 与据点真实总血量计算 `estTtkSec`；
   *  - 搭配运行期「血线 <32% / 伤亡过高即拉脱 >42m」的零死亡试探机制，失败后记录当时武器/兵营/战力，升级后自动再试！
   */
  function estimateOutpostCombat({
    ch = 0,
    clearedCount = 0,
    myPower = 0,
    heroDmg = 0,
    heroAtkCd = 0.85,
    heroMaxHp = 100,
    weapon = {},
    squad = [],
    barracksLv = 0
  } = {}) {
    const info = F.outpostInfo(ch, clearedCount);
    const hasRangedFoes = ch >= 1 && info.t >= 4;
    // 沙漠(ch=0) 纯近战平均基准血量 ~45；草地及以后含远程/高血怪按章节略升
    const avgEnemyBaseHp = ch === 0 ? 45 : ch === 1 ? 48 : 58;
    const leaderExtra = info.leader ? avgEnemyBaseHp * 0.6 : 0;
    const estTotalHp = Math.round((info.n * avgEnemyBaseHp + leaderExtra) * info.hpMul);

    const fx = Array.isArray(weapon?.fx) ? weapon.fx : [];
    const isRangedHero = (Number(weapon?.range) || 0) > 0;
    const hasAoe = fx.some((f) => ['boom', 'chain', 'spin', 'pierce', 'cone'].includes(f));
    const hasControl = fx.some((f) => ['knock', 'slow', 'freeze'].includes(f));
    const wideArc = (Number(weapon?.arc) || 0) >= 100;
    const multi = Math.max(1, Number(weapon?.multi) || 1);

    // 有效清群乘区（对 5~28 只据点守军，AOE / 顺劈 / 多重箭真实清场效率远高于单目标面板 DPS）
    let aoeMul = 1.0;
    if (hasAoe) aoeMul *= 1.85;
    if (wideArc) aoeMul *= 1.3;
    if (multi > 1) aoeMul *= Math.min(2.2, 1 + (multi - 1) * 0.45);
    aoeMul = Math.min(3.2, aoeMul);

    const combatAllies = (squad || []).filter((u) => u && (u.hp == null || u.hp > 0) && u.t !== 'worker');
    const rangedAllies = combatAllies.filter((u) => ['ranged', 'mage'].includes(F.UNITS[u.t]?.role)).length;
    const tankAllies = combatAllies.filter((u) => ['tank', 'cleave'].includes(F.UNITS[u.t]?.role)).length;

    // 估算我方真实综合有效 DPS：优先用真实 heroDmg/atkCd + 小弟，缺省时从 myPower 反推保底
    const baseHeroDps =
      heroDmg > 0 && heroAtkCd > 0
        ? heroDmg / Math.max(0.15, heroAtkCd)
        : Math.max(8, (myPower - Math.max(100, heroMaxHp)) * 0.14);
    const recruitLv = Math.max(1, F.recruitLevel(Math.max(1, barracksLv || 1)));
    const lvMul = F.unitPowerFactor(recruitLv);
    let allyDps = 0;
    for (const u of combatAllies) {
      const role = F.UNITS[u.t]?.role;
      const isElite = Boolean(F.UNITS[u.t]?.elite);
      const baseDps = role === 'mage' ? 24 : role === 'cleave' ? 22 : role === 'ranged' ? 14 : role === 'fast' ? 18 : 11;
      const uMul = u.lv ? F.unitPowerFactor(u.lv) : lvMul;
      allyDps += baseDps * uMul * (isElite ? 1.7 : 1) * (role === 'mage' || role === 'cleave' ? 1.5 : 1);
    }

    // 与面板战力取合理下界融合，避免字段缺失时严重低估或高估
    const powerImpliedDps = Math.max(10, (Math.max(0, myPower - heroMaxHp) / 3) * (hasAoe || wideArc ? 1.45 : 1.05));
    const effDps = Math.max(powerImpliedDps, baseHeroDps * aoeMul + allyDps);

    // 生存与风筝系数（纯近战据点 + 远程/击退/前排极其容易低损打掉）
    let kiteFactor = 1.0;
    if (isRangedHero) kiteFactor *= hasRangedFoes ? 1.25 : 1.55;
    if (hasControl) kiteFactor *= 1.3;
    if (rangedAllies >= 3) kiteFactor *= 1.2;
    if (tankAllies >= 2) kiteFactor *= 1.15;

    const estTtkSec = estTotalHp / Math.max(1, effDps);
    // 综合单轮试探/速推容忍阈值：有效耗时越短 + 控场风筝越强越稳
    const effectiveTtk = estTtkSec / Math.min(1.85, kiteFactor);

    return {
      info,
      estTotalHp,
      effDps: Math.round(effDps),
      estTtkSec: Math.round(estTtkSec * 10) / 10,
      effectiveTtk: Math.round(effectiveTtk * 10) / 10,
      hasRangedFoes,
      hasAoe,
      hasControl,
      combatAllies: combatAllies.length
    };
  }

  /**
   * 检查某个据点是否处于“试探撤退后的冷却观察期”：
   * 一旦武器升级、兵营升级、战力提升 >= 18% 或满 5 分钟，立即解除封锁重新挑战！
   */
  function isOutpostOnFailCooldown(failRecord, { myPower = 0, weaponIdx = 0, barracksLv = 0, nowMs = 0 } = {}) {
    if (!failRecord) return false;
    if (weaponIdx > (failRecord.weaponIdx ?? -1)) return false;
    if (barracksLv > (failRecord.barracksLv ?? -1)) return false;
    if (myPower >= (failRecord.power || 0) * 1.18) return false;
    if (nowMs > 0 && failRecord.at > 0 && nowMs - failRecord.at >= 5 * 60 * 1000) return false;
    return true;
  }

  /**
   * 据点实时止损拉脱判定（利用源码 >40m 自动脱战重置机制，实现零死亡试探）：
   * 血量跌破 32%、或我方战斗兵伤亡 >= 45% (且至少阵亡 2 人) 且敌人剩余 > 50% 时立刻拉脱！
   */
  function shouldDisengageOutpost({
    heroHpPct = 1,
    startCombatAllies = 0,
    currentCombatAllies = 0,
    remainingEnemies = 0,
    initialEnemies = 0,
    phase = 'day',
    left = 60,
    allowNightGather = false
  } = {}) {
    if (heroHpPct <= 0.32) return { disengage: true, reason: 'low_hp' };
    const lost = Math.max(0, startCombatAllies - currentCombatAllies);
    const enemyRatio = initialEnemies > 0 ? remainingEnemies / initialEnemies : 1;
    if (startCombatAllies >= 4 && lost >= Math.max(2, Math.ceil(startCombatAllies * 0.45)) && enemyRatio > 0.5) {
      return { disengage: true, reason: 'heavy_casualties' };
    }
    if (phase === 'day' && !allowNightGather && left < 12 && remainingEnemies > 2) {
      return { disengage: true, reason: 'dusk_approaching' };
    }
    return { disengage: false, reason: null };
  }

  function evaluateOutpostClear({
    autoClearPosts = false,
    postsOpen = false,
    nextPost = null,
    ch = 0,
    clearedCount = 0,
    myPower = 0,
    heroDmg = 0,
    heroAtkCd = 0.85,
    heroMaxHp = 100,
    heroHpPct = 1,
    phase = 'day',
    left = 90,
    arena = null,
    down = false,
    activeQuestGoal = null,
    weapon = {},
    squad = [],
    barracksLv = 0,
    weaponIdx = 0,
    failRecord = null,
    nowMs = 0
  } = {}) {
    if (!autoClearPosts || !postsOpen || !nextPost || arena || down) return { engage: false, readyReason: 'blocked' };
    const metrics = estimateOutpostCombat({
      ch,
      clearedCount,
      myPower,
      heroDmg,
      heroAtkCd,
      heroMaxHp,
      weapon,
      squad,
      barracksLv
    });
    const info = metrics.info;

    if (isOutpostOnFailCooldown(failRecord, { myPower, weaponIdx, barracksLv, nowMs })) {
      return {
        engage: false,
        info,
        metrics,
        retryPower: Math.round((failRecord.power || myPower) * 1.18),
        readyReason: 'fail_cooldown'
      };
    }

    if (phase !== 'day' || left < 24 || heroHpPct < 0.72) {
      return { engage: false, info, metrics, readyReason: 'wait_time_or_hp' };
    }

    const questWantsPost = activeQuestGoal?.k === 'posts' && (activeQuestGoal.ch == null || activeQuestGoal.ch === ch);
    // 用真实有效清场耗时 + 最低战力防白给底线（0.30x 推荐战力防 100 战力去碰 2600 怪，而 1033 战力完全可通过 TTK 评估直推！）
    const maxEffectiveTtk = questWantsPost ? 28 : 22;
    const hardFloorPower = info.power * (metrics.hasRangedFoes ? 0.36 : 0.28);

    if (myPower < hardFloorPower || metrics.effectiveTtk > maxEffectiveTtk) {
      return {
        engage: false,
        info,
        metrics,
        requiredPower: Math.round(Math.max(hardFloorPower, info.power * 0.42)),
        readyReason: 'need_more_power'
      };
    }
    return {
      engage: true,
      post: nextPost,
      info,
      metrics,
      readyReason: 'ready'
    };
  }

  /**
   * 全游戏主线 & 日常任务智能时序与优先级决策器：
   * 根据当前任务目标、战力、老家等级、昼夜时机，决定「现在立刻去做」「先凑材料/升战力再做」或「等天亮/boss夜再做」
   */
  function resolveQuestDirective({
    activeMainQuest = null,
    shelterLv = 0,
    ch = 0,
    phase = 'day',
    left = 90,
    power = 0,
    heroDmg = 0,
    heroAtkCd = 0.85,
    heroMaxHp = 100,
    heroHpPct = 1,
    weapon = {},
    weaponIdx = 0,
    barracksLv = 0,
    squad = [],
    cleared = [],
    leftVillage = false,
    canTravelFn = () => false,
    nextPost = null,
    outpostFailLog = null,
    nowMs = 0
  } = {}) {
    const q = activeMainQuest;
    if (!q || !q.goal) {
      return {
        questId: null,
        priority: 'farm',
        when: 'now',
        overrideDayCh: null,
        preferKills: false,
        focusRelicSources: false,
        wantWorldOpen: false,
        wantBoss: false,
        wantAttack: false,
        wantAlly: false,
        wantKing: false,
        bossNightPrep: false,
        reason: '日常无缝发育'
      };
    }

    const g = q.goal;
    let priority = 'farm';
    let when = 'now';
    let overrideDayCh = null;
    let preferKills = false;
    let focusRelicSources = false;
    let wantWorldOpen = false;
    let wantBoss = false;
    let wantAttack = false;
    let wantAlly = false;
    let wantKing = false;
    let bossNightPrep = false;
    let reason = `推进主线 (${q.id})`;

    switch (g.k) {
      case 'map': {
        const targetCh = g.n;
        const chDef = F.CHAPTERS[targetCh];
        if (chDef && shelterLv >= chDef.unlock && canTravelFn(targetCh) && ch !== targetCh) {
          priority = 'travel_now';
          when = phase === 'day' ? 'now' : 'at_dawn';
          overrideDayCh = targetCh;
          reason = `已达 Lv.${chDef.unlock}，优先切图前往【${chDef.zh}】完成主线`;
        } else {
          priority = 'upgrade_shelter';
          when = 'need_shelter_lv';
          reason = `先冲老家 Lv.${chDef?.unlock || targetCh} 再切往【${chDef?.zh || targetCh}】`;
        }
        break;
      }
      case 'posts': {
        const targetCh = g.ch != null ? g.ch : ch;
        const clearedInTarget = Number(cleared?.[targetCh]) || 0;
        const failKey = `${targetCh}:${clearedInTarget}`;
        const failRec = outpostFailLog ? outpostFailLog[failKey] : null;
        const onFailCd = isOutpostOnFailCooldown(failRec, { myPower: power, weaponIdx, barracksLv, nowMs });
        const metrics = estimateOutpostCombat({
          ch: targetCh,
          clearedCount: clearedInTarget,
          myPower: power,
          heroDmg,
          heroAtkCd,
          heroMaxHp,
          weapon,
          squad,
          barracksLv
        });
        const hardFloorPower = metrics.info.power * (metrics.hasRangedFoes ? 0.36 : 0.28);
        const readyPower = !onFailCd && power >= hardFloorPower && metrics.effectiveTtk <= 28;

        if (ch !== targetCh && canTravelFn(targetCh) && readyPower && phase === 'day' && left >= 32) {
          overrideDayCh = targetCh;
        }
        if (onFailCd) {
          priority = 'power_up';
          when = 'after_upgrade_retry';
          const retryPwr = Math.round((failRec.power || power) * 1.18);
          reason = `据点 #${clearedInTarget + 1} 曾止损撤退：升武器/兵营或战力≥${retryPwr}再战`;
        } else if (!readyPower) {
          priority = 'power_up';
          when = 'need_weapon_or_troops';
          reason = `据点 #${clearedInTarget + 1} 预估清场 ${Math.round(metrics.estTtkSec)}s 偏高：先打铁/招兵`;
        } else if (phase !== 'day' || left < 24 || heroHpPct < 0.72) {
          priority = 'wait_safe_day';
          when = 'at_dawn_full_hp';
          reason = `预估清场 ~${Math.round(metrics.estTtkSec)}s 可推：天亮满血直推据点 #${clearedInTarget + 1}`;
        } else if (nextPost || overrideDayCh != null) {
          priority = 'clear_outpost_now';
          when = 'now';
          reason = `预估清场 ~${Math.round(metrics.estTtkSec)}s（AOE/拉扯可打）：优先推据点 #${clearedInTarget + 1}`;
        }
        break;
      }
      case 'city': {
        wantWorldOpen = Boolean(leftVillage && phase === 'day' && left > 15);
        priority = wantWorldOpen ? 'world_open_now' : 'wait_village_exit';
        when = wantWorldOpen ? 'now' : 'after_leave';
        reason = '打开大地图完成主线领奖';
        break;
      }
      case 'boss':
      case 'rally': {
        wantBoss = Boolean(leftVillage && phase === 'day' && power >= 220);
        priority = wantBoss ? 'world_boss_now' : 'power_up';
        when = wantBoss ? 'now' : 'day_when_ready';
        reason = wantBoss ? '白天挑战大地图大怪完成主线' : '先提战/出村后再打大地图大怪';
        break;
      }
      case 'ally': {
        wantAlly = Boolean(leftVillage);
        priority = wantAlly ? 'join_or_create_ally' : 'wait_village_exit';
        when = wantAlly ? 'now' : 'after_leave';
        reason = wantAlly ? '自动加入开放联盟或创建新联盟完成主线' : '出村后自动加入或创建联盟';
        break;
      }
      case 'king': {
        const combatAllies = (squad || []).filter((u) => u && u.t !== 'worker').length;
        wantAlly = Boolean(leftVillage);
        wantKing = Boolean(leftVillage && combatAllies >= 10 && phase === 'day' && left > 20);
        priority = wantKing ? 'king_battle_now' : 'power_up';
        when = wantKing ? 'now' : combatAllies < 10 ? 'need_10_troops' : 'wait_day';
        reason = wantKing
          ? '派 ≥10 战斗兵参加王城争夺完成主线'
          : combatAllies < 10
          ? `补齐 ≥10 战斗兵 (${combatAllies}/10) 后自动参加王城争夺`
          : '等待白天充裕时段派兵参加王城争夺';
        break;
      }
      case 'attack': {
        // 严格等 Lv.12+（新手保护已自然到期或允许跨城）且有可派作战兵力再打沙匪/弱城，绝不白白早破盾
        const combatAllies = (squad || []).filter((u) => u && u.t !== 'worker').length;
        wantAttack = Boolean(leftVillage && shelterLv >= 12 && combatAllies >= 3 && phase === 'day' && left > 24);
        priority = wantAttack ? 'raid_weak_now' : 'upgrade_shelter';
        when = wantAttack ? 'now' : 'after_home12';
        reason = wantAttack
          ? '攻打低战沙匪/无盾弱城完成主线'
          : shelterLv < 12
          ? '先升至 Lv.12+ 攒兵后再攻城'
          : combatAllies < 3
          ? '等待部队回营/补齐 3+ 战斗兵后攻城'
          : '等待白天充裕时段派兵攻打沙匪营地';
        break;
      }
      case 'bossKills': {
        bossNightPrep = true;
        priority = 'hold_boss_night';
        when = 'every_5th_night';
        reason = '保持满血与高墙迎战每 5 夜首领';
        break;
      }
      case 'relics': {
        focusRelicSources = true;
        priority = 'relic_sources';
        when = 'now';
        reason = '优先扫金宝箱与推第3/6据点拿永久圣物';
        break;
      }
      case 'unit': {
        const curUnits = (squad || []).filter((u) => u && u.t === g.t).length;
        priority = curUnits < g.n ? 'hire_unit_first' : 'done';
        reason = `优先升级兵营并招募 ${g.t} (${curUnits}/${g.n})`;
        break;
      }
      case 'weapon':
      case 'barracks':
      case 'mine':
      case 'store':
      case 'home': {
        priority = `upgrade_${g.k}`;
        reason = `围绕主线【${q.id}】定向缺口采集与升级`;
        break;
      }
      case 'survived': {
        priority = 'survive_night_safely';
        reason = '稳守围墙安全渡过黑夜';
        break;
      }
      case 'kills': {
        preferKills = true;
        priority = 'hunt_kills';
        reason = '顺路清剿野外怪物完成击杀数';
        break;
      }
      default:
        break;
    }

    return {
      questId: q.id,
      priority,
      when,
      overrideDayCh,
      preferKills,
      focusRelicSources,
      wantWorldOpen,
      wantBoss,
      wantAttack,
      wantAlly,
      wantKing,
      bossNightPrep,
      reason
    };
  }

  /**
   * 竞技场防撞墙绕圈风筝向量：
   *  - 绝不直线背离 Boss 一头顶死在 ±58 世界边界角落；
   *  - 靠近世界边界 (|x| 或 |z| > bound - 9) 或偏离竞技场中心 > 18m 时，强制选择朝向竞技场中心一侧的切线并叠加向心分量平滑绕圈！
   */
  function computeArenaKiteVector(hero, target, arenaCenter = { x: 0, z: 0 }, bound = F.WORLD_BOUND) {
    if (!hero) return { x: 0, z: 0 };
    const cx = Number(arenaCenter?.x) || 0;
    const cz = Number(arenaCenter?.z) || 0;
    const toCenterX = cx - hero.x;
    const toCenterZ = cz - hero.z;
    const distCenter = Math.hypot(toCenterX, toCenterZ);
    const nearEdge = Math.abs(hero.x) > bound - 9 || Math.abs(hero.z) > bound - 9;

    if (!target) {
      if (distCenter > 1) return { x: toCenterX / distCenter, z: toCenterZ / distCenter };
      return { x: 0, z: 0 };
    }

    const ax = hero.x - target.x;
    const az = hero.z - target.z;
    const d = Math.hypot(ax, az) || 1;
    const ux = ax / d;
    const uz = az / d;
    // 两个垂直切线方向
    const t1 = { x: -uz, z: ux };
    const t2 = { x: uz, z: -ux };
    const cux = distCenter > 1e-4 ? toCenterX / distCenter : 0;
    const cuz = distCenter > 1e-4 ? toCenterZ / distCenter : 0;

    // 选择更偏向竞技场中心的一侧切线绕圈
    const dot1 = t1.x * cux + t1.z * cuz;
    const dot2 = t2.x * cux + t2.z * cuz;
    const tang = dot1 >= dot2 ? t1 : t2;

    let mx;
    let mz;
    if (nearEdge || distCenter > 18) {
      // 贴近边界或拉太远：强力拉回中心 + 切线，彻底杜绝顶墙卡角 (-58, 58)
      mx = tang.x * 0.55 + cux * 0.85;
      mz = tang.z * 0.55 + cuz * 0.85;
    } else {
      // 场地内部：顺切线为主 + 轻微外拉 + 轻微向心
      mx = tang.x * 0.72 + ux * 0.45 + cux * 0.22;
      mz = tang.z * 0.72 + uz * 0.45 + cuz * 0.22;
    }
    const len = Math.hypot(mx, mz) || 1;
    return { x: mx / len, z: mz / len };
  }

  /**
   * 全图抢大怪刷钻流目标选择器 (v7.3.0)：
   *  - 结合本号真实战力估算安全可击杀血线 (estKillableHp = max(25000, power * 3.2))，绝不拿 16W 战力硬刚满血 158W Lv.10 浪费 30s 与战损；
   *  - 严格剔除已被我方其他账号独占锁定的大怪 (claimedIds)，彻底消除集群内部撞车自残！
   *  - 一旦高阶 Lv.9/10 被别人打成残血且 hp <= estKillableHp，最高优先级秒抢收割 18~20 可交易钻！
   *  - 高 EV 智能配额节拍：每小时前 20 分钟死守 Lv.7+；20~39 分在无空闲 Lv.7+ 时自动捡漏空闲 Lv.6 (+12钻/2秒)；40~59 分允许捡漏 Lv.5 (+10钻/1秒)，绝不空耗 40次/h 配额。
   */
  function selectWorldBossHuntTarget({
    bosses = [],
    shelterLv = 1,
    power = 0,
    minLv = null,
    minuteOfHour = 0,
    failedIds = null,
    claimedIds = null,
    nowMs = Date.now()
  } = {}) {
    const lv = Math.max(1, Math.floor(Number(shelterLv) || 1));
    const pwr = Math.max(0, Number(power) || 0);
    // 实测校准 (v7.3.2)：414K~492K 斧王+法师爆发队 12~13s 单杀 Lv.9 (756K HP)，power * 3.8 解锁 420K+ 满血单刷 Lv.10 (+20钻)！
    const estKillableHp = Math.max(25000, pwr * 3.8);
    const baseMinLv =
      minLv != null && Number.isFinite(Number(minLv))
        ? Math.max(1, Math.min(10, Math.floor(Number(minLv))))
        : lv >= 32
        ? 6
        : lv >= 24
        ? 5
        : lv >= 18
        ? 4
        : 1;
    const min = Math.max(0, Math.min(59, Math.floor(Number(minuteOfHour) || 0)));
    // 高吞吐配额节奏：始终优先 Lv.10→9→8→7，无高阶空闲时 0~14 分补 Lv.6(+12钻/2s)、15~44 分补 Lv.5(+10钻/1s)、45~59 分补 Lv.4(+8钻/1s) 吃满 40次/h！
    const effectiveMinLv = min >= 45 ? Math.max(1, baseMinLv - 2) : min >= 15 ? Math.max(1, baseMinLv - 1) : baseMinLv;
    const claimedSet = claimedIds ? new Set(Array.from(claimedIds, (x) => String(x))) : null;

    const alive = (bosses || []).filter((b) => {
      if (!b || b.id == null) return false;
      const hp = Number(b.hp);
      if (!Number.isFinite(hp) || hp <= 0) return false;
      if (failedIds && failedIds[b.id] > nowMs) return false;
      if (claimedSet && claimedSet.has(String(b.id))) return false;
      const bLv = Math.max(1, Number(b.lv) || 1);
      if (bLv < effectiveMinLv) return false;
      if (hp > estKillableHp) return false;
      return true;
    });
    if (!alive.length) return null;

    alive.sort((a, b) => {
      const lvDiff = (Number(b.lv) || 1) - (Number(a.lv) || 1);
      if (lvDiff !== 0) return lvDiff;
      return (Number(a.hp) || 0) - (Number(b.hp) || 0);
    });
    return {
      boss: alive[0],
      effectiveMinLv,
      estKillableHp
    };
  }

  /**
   * 选取最匹配「老家推荐等级 + 偏移量」的大地图大怪（quest 模式下绝不越级硬刚超出推荐 +1 级的高血 Boss）
   */
  function selectWorldBoss(bosses = [], shelterLv = 1, offset = 0, { maxOverRecommended = null } = {}) {
    const targetLv = F.getBossRecommendedLv(shelterLv, offset);
    let alive = (bosses || []).filter((b) => b && (b.hp == null || b.hp > 0));
    if (maxOverRecommended != null && Number.isFinite(Number(maxOverRecommended))) {
      const capLv = Math.max(1, targetLv + Number(maxOverRecommended));
      alive = alive.filter((b) => (b.lv || 1) <= capLv);
    }
    if (!alive.length) return null;

    return alive
      .slice()
      .sort((a, b) => {
        const da = Math.abs((a.lv || 1) - targetLv);
        const db = Math.abs((b.lv || 1) - targetLv);
        if (da !== db) return da - db;
        return (a.lv || 1) - (b.lv || 1);
      })[0];
  }

  /**
   * 筛选低战力无盾可攻打城池（排除自己/盟友/护盾/新手保护）
   */
  function selectLowPowerCity(cities = [], { myId, myAllianceId, myPower = 0, maxRatio = 0.65, allowNpc = true, excludeIds = [] } = {}) {
    if (!myPower || myPower <= 0) return null;
    const excluded = new Set(excludeIds || []);
    const candidates = (cities || []).filter((c) => {
      if (!c || c.id === myId || excluded.has(c.id)) return false;
      if (myAllianceId && c.allianceId === myAllianceId) return false;
      if (c.shield || c.newbie) return false;
      if (!allowNpc && c.npc) return false;
      const p = Number(c.defPower ?? c.power ?? Infinity);
      return Number.isFinite(p) && p <= myPower * maxRatio;
    });
    if (!candidates.length) return null;
    return candidates.sort((a, b) => (a.defPower ?? a.power ?? 0) - (b.defPower ?? b.power ?? 0))[0];
  }

  /**
   * 商队筛选：选最远商站，且严格仅派 1 只指定非主力炮灰兵（默认 archer 弓箭手/弩手）
   */
  const ALLOWED_CARAVAN_FODDER = new Set(['archer', 'sword', 'shield']);

  function selectFarthestCaravanPost(posts = [], myCity = null, homeLv = 1) {
    if (!myCity || !Array.isArray(posts) || !posts.length) return null;
    let best = null;
    let bestDist = -1;
    for (const p of posts) {
      if (!p || p.id == null) continue;
      const d = Math.hypot((p.x || 0) - (myCity.x || 0), (p.y || 0) - (myCity.y || 0));
      if (d > bestDist) {
        bestDist = d;
        best = p;
      }
    }
    if (!best) return null;
    return {
      post: best,
      dist: bestDist,
      reward: F.caravanReward(homeLv, bestDist),
      travelMs: F.caravanTravelMs(bestDist)
    };
  }

  function evaluateCaravanDispatch({
    enabled = false,
    caravanUnit = 'archer',
    shelterLv = 0,
    phase = 'day',
    left = 90,
    arena = null,
    down = false,
    incomingCount = 0,
    squad = [],
    worldData = null,
    myId = null
  }) {
    if (!enabled) return { ok: false, reason: 'disabled' };
    if (shelterLv < F.CARAVAN_MIN_HOME_LV) return { ok: false, reason: 'home_too_low' };
    if (phase !== 'day' || left <= 18) return { ok: false, reason: 'unsafe_time' };
    if (arena || down) return { ok: false, reason: 'busy_or_down' };
    if (incomingCount > 0) return { ok: false, reason: 'incoming_attack' };

    const unitKey = ALLOWED_CARAVAN_FODDER.has(caravanUnit) ? caravanUnit : 'archer';
    const unitCount = (squad || []).filter((u) => u && u.t === unitKey).length;
    if (unitCount < 1) return { ok: false, reason: 'no_fodder_unit', unitKey };

    if (!worldData || !worldData.me?.city) return { ok: false, reason: 'no_world_data' };
    const dayStats = worldData.day || {};
    const sentToday = Number(dayStats.caravan) || 0;
    const maxToday = Number(dayStats.caravanMax) || F.CARAVAN_DAILY_MAX;
    if (sentToday >= maxToday) return { ok: false, reason: 'daily_limit' };

    const uid = myId || worldData.me.city.id;
    const activeCaravan = (worldData.marches || []).find(
      (m) => m && m.kind === 'caravan' && (m.userId === uid || m.userId === worldData.me.userId) && m.state !== 'done'
    );
    if (activeCaravan) {
      return { ok: false, reason: 'caravan_on_road', arriveAt: activeCaravan.arriveAt || null };
    }

    const picked = selectFarthestCaravanPost(worldData.posts || [], worldData.me.city, shelterLv);
    if (!picked) return { ok: false, reason: 'no_post' };

    return {
      ok: true,
      unitKey,
      army: [{ t: unitKey, n: 1 }],
      ...picked
    };
  }

  /**
   * 自动挑选默认白天图（最高已解锁）和黑夜图（低一档图，若仅解锁1张则返回沙漠）
   * 若处于赚钱最优双图打金模式 (profitOptimal=true)，优先锁最低矿血双图（沙漠 ch=0 ⇄ 草地 ch=1），
   * 因为游戏源码中钻石矿每节点固定掉 1 颗可交易钻、不吃地图倍率，但高阶图矿血每章 +50%！
   */
  function resolveDefaultDayNightChapters(ctx) {
    const unlocked = F.getUnlockedChapters(ctx);
    if (!unlocked.length) return { dayCh: 0, nightCh: 0, unlockedCount: 1 };
    if (ctx && ctx.profitOptimal && unlocked.length >= 2) {
      return { dayCh: unlocked[1].idx, nightCh: unlocked[0].idx, unlockedCount: unlocked.length };
    }
    const dayCh = unlocked[unlocked.length - 1].idx;
    const nightCh = unlocked.length >= 2 ? unlocked[unlocked.length - 2].idx : dayCh;
    return { dayCh, nightCh, unlockedCount: unlocked.length };
  }

  // ---------------- 交易市场精确计价与多品类自动挂单决策 ----------------

  function computeMarketFee(rawPrice, token = 'BEM') {
    const M = F.MARKET_CFG;
    const raw = Math.max(0, Math.floor(Number(rawPrice) || 0));
    if (token === 'BEM') {
      return Math.ceil(((raw * M.FEE_BPS) / 10000) / M.BEM_STEP) * M.BEM_STEP;
    }
    return Math.round((raw * M.FEE_BPS) / 10000);
  }

  function computeMarketNet(rawPrice, token = 'BEM') {
    const raw = Math.max(0, Math.floor(Number(rawPrice) || 0));
    return raw - computeMarketFee(raw, token);
  }

  function rawToDecimalPrice(token, rawPrice) {
    const M = F.MARKET_CFG;
    const raw = Number(rawPrice) || 0;
    return token === 'USDT' ? raw / M.USDT_UNIT : raw / M.BEM_UNIT;
  }

  function formatMarketPrice(token, rawPrice) {
    const dec = rawToDecimalPrice(token, rawPrice);
    if (!Number.isFinite(dec)) return '0';
    if (token === 'USDT') return dec.toFixed(2);
    return dec.toFixed(2).replace(/\.?0+$/, '') || '0';
  }

  function formatUnitPrice(dec) {
    const v = Number(dec) || 0;
    if (v <= 0) return '0';
    const digits = v >= 1 ? 3 : v >= 0.01 ? 4 : 6;
    return v.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '') || '0';
  }

  /**
   * 与游戏源码 gc/pc 100% 一致的市场价格编码器（2位小数量化 + 边界 + 扣12%后实得 > 0）
   */
  function encodeMarketPrice(token, decimalAmount) {
    const M = F.MARKET_CFG;
    const bounds = M.BOUNDS[token];
    if (!bounds) return null;
    const num = Number(decimalAmount);
    if (!Number.isFinite(num) || num <= 0) return null;
    // 向上或四舍五入至分（0.01），确保绝不因舍入跌破保底价
    const cents = Math.round(num * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) return null;
    const raw = token === 'USDT' ? cents : cents * M.BEM_STEP;
    if (!Number.isSafeInteger(raw) || raw < bounds.min || raw > bounds.max) return null;
    if (token === 'BEM' && raw % M.BEM_STEP !== 0) return null;
    if (computeMarketNet(raw, token) <= 0) return null;
    return raw;
  }

  function computeTradableGems(invGem, gemBound) {
    const total = Math.max(0, Math.floor(Number(invGem) || 0));
    const bound = Math.min(total, Math.max(0, Math.floor(Number(gemBound) || 0)));
    return {
      total,
      bound,
      tradable: total - bound
    };
  }

  /**
   * 解析全服市场订单簿（严格剔除自己的挂单 item.mine，并用累计深度 >= 150 钻过滤 30/60 钻零头单与钓鱼低价单）
   */
  function analyzeMarketOrderBook({ gemList = [], relicList = [], cardList = [], token = 'BEM', bemUsd = 0, minDepthGems = 150 } = {}) {
    const gemEntries = [];
    let gemLowestOrder = null;
    for (const item of gemList || []) {
      if (!item || item.mine || item.kind !== 'gem' || item.token !== token) continue;
      const qty = Number(item.qty) || 0;
      const raw = Number(item.price) || 0;
      if (qty <= 0 || raw <= 0) continue;
      const unit = rawToDecimalPrice(token, raw) / qty;
      if (unit > 0) {
        const entry = { unit, qty, rawPrice: raw, decPrice: rawToDecimalPrice(token, raw), seller: item.seller || '' };
        gemEntries.push(entry);
        if (!gemLowestOrder || unit < gemLowestOrder.unit) {
          gemLowestOrder = entry;
        }
      }
    }
    gemEntries.sort((a, b) => a.unit - b.unit);
    const gemUnits = gemEntries.map((e) => e.unit);
    const gemLowestUnit = gemUnits.length ? gemUnits[0] : null;
    // 累计深度参考价：跳过前面累计不足 minDepthGems (默认 150 钻) 的散户零头单/钓鱼单，避免多号被 60 钻零头单带崩卖价！
    let gemDepthRefUnit = gemLowestUnit;
    if (gemEntries.length > 0) {
      let accQty = 0;
      const depthTarget = Math.max(1, Number(minDepthGems) || 150);
      gemDepthRefUnit = gemEntries[gemEntries.length - 1].unit;
      for (const e of gemEntries) {
        accQty += e.qty;
        if (accQty >= depthTarget) {
          gemDepthRefUnit = e.unit;
          break;
        }
      }
    }
    // 用前 3 低价中的第 2 低或中位数做防钓鱼参考（避免单个 1 钻恶意超低单把跟价拉崩）
    const gemTop3MedianUnit =
      gemUnits.length >= 3
        ? gemUnits[1]
        : gemUnits.length === 2
        ? (gemUnits[0] + gemUnits[1]) / 2
        : gemLowestUnit;

    const relicLowestByKey = {};
    for (const item of relicList || []) {
      if (!item || item.mine || item.kind !== 'relic' || item.token !== token || !item.item) continue;
      const raw = Number(item.price) || 0;
      if (raw <= 0) continue;
      const dec = rawToDecimalPrice(token, raw);
      const prev = relicLowestByKey[item.item];
      if (!prev || raw < prev.rawPrice) {
        relicLowestByKey[item.item] = { rawPrice: raw, decPrice: dec, token, seller: item.seller || '' };
      }
    }

    const cardLowestByKey = {};
    for (const item of cardList || []) {
      if (!item || item.mine || item.kind !== 'card' || item.token !== token || !item.item) continue;
      const raw = Number(item.price) || 0;
      if (raw <= 0) continue;
      const star = Math.max(1, Number(item.star) || 1);
      const key = `${item.item}:${star}`;
      const dec = rawToDecimalPrice(token, raw);
      const prev = cardLowestByKey[key];
      if (!prev || raw < prev.rawPrice) {
        cardLowestByKey[key] = { rawPrice: raw, decPrice: dec, token, star, item: item.item, seller: item.seller || '' };
      }
    }

    return {
      token,
      bemUsd: Number(bemUsd) > 0 ? Number(bemUsd) : 0,
      gemLowestUnit,
      gemDepthRefUnit,
      gemTop3MedianUnit,
      gemLowestOrder,
      gemCompetitorCount: gemUnits.length,
      relicLowestByKey,
      cardLowestByKey
    };
  }

  /**
   * 自动挂单卖可交易钻石规划器（铁律：绝不动绑定钻、绝不低于保底单价、绝不超 30 单、避开小额 BEM 手续费向上取整坑）
   */
  function planAutoGemListing({
    enabled = false,
    manual = false,
    shelterLv = 18,
    invGem = 0,
    gemBound = 0,
    marketCfg = {},
    myListingsCount = 0,
    marketRef = null,
    nowMs = Date.now(),
    lastListAtMs = 0
  } = {}) {
    const M = F.MARKET_CFG;
    if (!manual && !enabled) return { shouldList: false, reason: 'disabled' };
    if ((Number(shelterLv) || 0) < M.MIN_SELL_HOME_LV) {
      return { shouldList: false, reason: 'sell_lv', shelterLv: Number(shelterLv) || 0, minLv: M.MIN_SELL_HOME_LV };
    }

    const token = marketCfg.token === 'USDT' ? 'USDT' : 'BEM';
    const maxListings = Math.max(1, Math.min(M.MAX_ACTIVE_LISTINGS, Math.floor(Number(marketCfg.maxListings) || 10)));
    if (myListingsCount >= maxListings) {
      return { shouldList: false, reason: 'max_listings', myListingsCount, maxListings };
    }

    const cooldownMs = Math.max(30000, Number(marketCfg.cooldownMs) || 180000);
    if (!manual && lastListAtMs > 0 && nowMs - lastListAtMs < cooldownMs) {
      return { shouldList: false, reason: 'cooldown', waitSec: Math.ceil((cooldownMs - (nowMs - lastListAtMs)) / 1000) };
    }

    const gems = computeTradableGems(invGem, gemBound);
    const reserveGems = Math.max(0, Math.floor(Number(marketCfg.reserveGems) || 0));
    const batchQty = Math.max(1, Math.min(M.MAX_GEM_PER_LISTING, Math.floor(Number(marketCfg.batchQty) || 100)));
    const availableForSale = Math.max(0, gems.tradable - reserveGems);
    if (availableForSale < batchQty) {
      return {
        shouldList: false,
        reason: 'insufficient_tradable_gems',
        tradable: gems.tradable,
        bound: gems.bound,
        reserveGems,
        batchQty,
        shortfall: batchQty - availableForSale
      };
    }

    const priceMode = marketCfg.priceMode === 'fixed' ? 'fixed' : 'follow_market';
    const floorUnitPrice = Math.max(0.00001, Number(marketCfg.floorUnitPrice) || (token === 'USDT' ? 0.0004 : 0.00006));
    const fixedUnitPrice = Math.max(0, Number(marketCfg.fixedUnitPrice) || 0);
    const undercutPct = Math.max(0, Math.min(20, Number(marketCfg.undercutPct) || 0));

    let chosenUnit = 0;
    let pricingSource = 'fixed';
    if (priceMode === 'follow_market') {
      const refUnit = marketRef?.gemDepthRefUnit || marketRef?.gemLowestUnit;
      if (refUnit && refUnit > 0) {
        const rawFollow = refUnit * (1 - undercutPct / 100);
        if (rawFollow < floorUnitPrice) {
          chosenUnit = floorUnitPrice;
          pricingSource = 'floor_clamped';
        } else {
          chosenUnit = rawFollow;
          pricingSource = 'follow_market';
        }
      } else if (manual && fixedUnitPrice > 0) {
        chosenUnit = Math.max(floorUnitPrice, fixedUnitPrice);
        pricingSource = 'fallback_fixed';
      } else {
        return { shouldList: false, reason: 'no_market_ref' };
      }
    } else {
      if (fixedUnitPrice <= 0) return { shouldList: false, reason: 'invalid_fixed_price' };
      chosenUnit = Math.max(floorUnitPrice, fixedUnitPrice);
      pricingSource = fixedUnitPrice < floorUnitPrice ? 'floor_clamped' : 'fixed';
    }

    // 向上取整到分，绝不因四舍五入低于保底单价
    const minTotalByFloor = Math.ceil(floorUnitPrice * batchQty * 100) / 100;
    const rawTotalDec = Math.max(minTotalByFloor, Math.round(chosenUnit * batchQty * 100) / 100);
    const rawPrice = encodeMarketPrice(token, rawTotalDec);
    if (!rawPrice) {
      return { shouldList: false, reason: 'below_min_order_value', rawTotalDec, token };
    }

    const feeRaw = computeMarketFee(rawPrice, token);
    const netRaw = computeMarketNet(rawPrice, token);
    const effectiveFeeRatio = rawPrice > 0 ? feeRaw / rawPrice : 1;
    // BEM 手续费向上取整至 0.01 BEM；若单笔太小导致实际税率 > 20%，拦截提醒调大每单数量
    if (effectiveFeeRatio > 0.20) {
      return {
        shouldList: false,
        reason: 'high_fee_rounding_loss',
        effectiveFeePct: Math.round(effectiveFeeRatio * 100),
        decPrice: rawToDecimalPrice(token, rawPrice),
        token
      };
    }

    const decPrice = rawToDecimalPrice(token, rawPrice);
    return {
      shouldList: true,
      kind: 'gem',
      token,
      qty: batchQty,
      rawPrice,
      decPrice,
      displayPrice: formatMarketPrice(token, rawPrice),
      feeDec: rawToDecimalPrice(token, feeRaw),
      netDec: rawToDecimalPrice(token, netRaw),
      unitPrice: decPrice / batchQty,
      pricingSource,
      reason: 'ready'
    };
  }

  /**
   * 圣物防溢出自动变现规划器：
   * - overflow5（默认最稳）：仅当某圣物达到 5/5 满层时卖 1 层（降至 4/5），防止后续 Boss/宝箱/据点掉落被系统白白吞掉！
   * - non_core：核心圣物满 5 卖 1，非核心圣物 >= 2 层即卖
   * - all_spare：所有圣物留 1 层自用，多余全卖
   * 严格要求全服有同款市场参考价且不低于保底总价，绝不瞎定价贱卖！
   */
  function planAutoRelicListing({
    enabled = false,
    manual = false,
    shelterLv = 18,
    relics = {},
    marketCfg = {},
    myListingsCount = 0,
    marketRef = null,
    nowMs = Date.now(),
    lastListAtMs = 0
  } = {}) {
    const M = F.MARKET_CFG;
    if (!manual && !enabled) return { shouldList: false, reason: 'disabled' };
    if ((Number(shelterLv) || 0) < M.MIN_SELL_HOME_LV) {
      return { shouldList: false, reason: 'sell_lv', shelterLv: Number(shelterLv) || 0, minLv: M.MIN_SELL_HOME_LV };
    }

    const token = marketCfg.token === 'USDT' ? 'USDT' : 'BEM';
    const maxListings = Math.max(1, Math.min(M.MAX_ACTIVE_LISTINGS, Math.floor(Number(marketCfg.maxListings) || 10)));
    if (myListingsCount >= maxListings) {
      return { shouldList: false, reason: 'max_listings', myListingsCount, maxListings };
    }

    const cooldownMs = Math.max(30000, Number(marketCfg.cooldownMs) || 180000);
    if (!manual && lastListAtMs > 0 && nowMs - lastListAtMs < cooldownMs) {
      return { shouldList: false, reason: 'cooldown' };
    }

    const policy = marketCfg.relicPolicy || 'overflow5';
    const floorRelicPrice = Math.max(0.05, Number(marketCfg.floorRelicPrice) || (token === 'USDT' ? 0.15 : 1));
    const rawRelicUndercut = marketCfg.undercutPct;
    const undercutPct = Math.max(0, Math.min(20, rawRelicUndercut != null && Number.isFinite(Number(rawRelicUndercut)) ? Number(rawRelicUndercut) : 0));
    const refMap = marketRef?.relicLowestByKey || {};

    const candidates = [];
    for (const def of F.RELICS) {
      const cnt = Math.floor(Number(relics?.[def.key]) || 0);
      if (cnt <= 0) continue;
      let eligible = false;
      if (policy === 'overflow5') eligible = cnt >= 5;
      else if (policy === 'non_core') eligible = def.coreFarm ? cnt >= 5 : cnt >= 2;
      else if (policy === 'all_spare') eligible = cnt >= 2;
      if (!eligible) continue;

      const ref = refMap[def.key];
      if (!ref || !(ref.decPrice > 0)) continue;

      const targetDec = Math.max(floorRelicPrice, Math.round(ref.decPrice * (1 - undercutPct / 100) * 100) / 100);
      const rawPrice = encodeMarketPrice(token, targetDec);
      if (!rawPrice) continue;
      const feeRaw = computeMarketFee(rawPrice, token);
      if (feeRaw / rawPrice > 0.2) continue;

      candidates.push({
        kind: 'relic',
        item: def.key,
        zh: def.zh,
        rar: def.rar,
        count: cnt,
        token,
        rawPrice,
        decPrice: rawToDecimalPrice(token, rawPrice),
        displayPrice: formatMarketPrice(token, rawPrice),
        netDec: rawToDecimalPrice(token, computeMarketNet(rawPrice, token)),
        marketRefDec: ref.decPrice
      });
    }

    if (!candidates.length) {
      return { shouldList: false, reason: 'no_eligible_relic' };
    }
    // 优先卖单价最高的溢出圣物
    candidates.sort((a, b) => b.decPrice - a.decPrice || b.rar - a.rar);
    return { shouldList: true, ...candidates[0], reason: 'ready' };
  }

  /**
   * 统计背包里所有可挂市场出售的非 VIP 闲置极品卡，并匹配全服同款同星最低市价
   */
  function evaluateSellableCards({ cards = [], squad = [], awayCardIds = [], marketRef = null, token = 'BEM' } = {}) {
    const inSquad = new Set((squad || []).map((u) => u && u.c).filter(Boolean));
    const away = new Set(Array.isArray(awayCardIds) ? awayCardIds : Array.from(awayCardIds || []));
    const refMap = marketRef?.cardLowestByKey || {};
    const out = [];
    for (const c of cards || []) {
      if (!c || !c.i || !c.t) continue;
      if (inSquad.has(c.i) || c.sell || c.v || away.has(c.i)) continue;
      const star = Math.max(1, Number(c.s) || 1);
      const uDef = F.UNITS[c.t];
      const ref = refMap[`${c.t}:${star}`] || null;
      out.push({
        id: c.i,
        type: c.t,
        zh: uDef?.zh || c.t,
        elite: uDef?.elite || 0,
        star,
        token,
        marketRefDec: ref ? ref.decPrice : null,
        marketRefRaw: ref ? ref.rawPrice : null
      });
    }
    out.sort((a, b) => (b.marketRefDec || 0) - (a.marketRefDec || 0) || b.elite - a.elite || b.star - a.star);
    return out;
  }

  /**
   * 根据实时全服行情自动计算最优挂单参数（防保底价高于市价卖不出 + 防小单 BEM 向上取整吃 20%+ 税率）
   */
  function computeSmartMarketDefaults(orderBook, token = 'BEM') {
    const tok = token === 'USDT' ? 'USDT' : 'BEM';
    const refUnit = orderBook?.gemDepthRefUnit || orderBook?.gemLowestUnit || (tok === 'USDT' ? 0.0022 : 0.00035);
    const bemUsd = Number(orderBook?.bemUsd) > 0 ? Number(orderBook.bemUsd) : 7;

    const roundUnit = (v) => Number(Math.max(0.00005, v).toFixed(v >= 0.01 ? 4 : 5));
    const floorUnitPrice = roundUnit(refUnit * 0.8);
    const fixedUnitPrice = roundUnit(refUnit);

    // 目标每单总价 >= 0.30 BEM (税率 <= 13.5%) 或 USDT 200~300 钻高频甜点（$0.003 时 250 钻=$0.75，行情回落至 $0.0008 时封顶 300 钻=$0.24、税率 12.5%，不撑爆到 1000 钻卡住周转）
    const minOrderValue = tok === 'USDT' ? 0.75 : 0.3;
    const rawQty = Math.ceil(minOrderValue / Math.max(0.00005, refUnit) / 50) * 50;
    const maxBatch = tok === 'USDT' ? 300 : 2000;
    const batchQty = Math.max(100, Math.min(maxBatch, rawQty));

    // 圣物保底总价按约 $1.00 USDT 等值换算
    const floorRelicPrice = tok === 'USDT' ? 0.8 : Math.max(0.1, Number((1.0 / bemUsd).toFixed(2)));

    return {
      token: tok,
      priceMode: 'follow_market',
      undercutPct: 0, // 默认 0% 平价排队，彻底杜绝多号/朋友间互相砸盘卷地板！
      floorUnitPrice,
      fixedUnitPrice,
      reserveGems: 80,
      batchQty,
      maxListings: 10,
      relicPolicy: 'overflow5',
      floorRelicPrice
    };
  }

  /**
   * 市场防压价自动撤单重挂规划器：
   *  - 仅检查未锁单 (status !== 'held') 且挂出时长 >= repriceMinAgeMs (默认 15 分钟) 的我方挂单；
   *  - 若对手最低价明显低于我方单价 (>0.5%) 且重挂价依然 >= 保底价，返回 { shouldReprice: true, cancelId, ... }；
   *  - 严格限频 (默认每次撤单重挂间隔 >= 10 分钟)，杜绝频繁撤单触发服务端限流。
   */
  function planMarketReprice({
    enabled = false,
    myListings = [],
    marketRef = null,
    marketCfg = {},
    nowMs = Date.now(),
    lastRepriceAtMs = 0
  } = {}) {
    if (!enabled || !Array.isArray(myListings) || !myListings.length || !marketRef) {
      return { shouldReprice: false, reason: 'disabled_or_empty' };
    }
    const cooldownMs = Math.max(120000, Number(marketCfg.repriceCooldownMs) || 600000);
    if (lastRepriceAtMs > 0 && nowMs - lastRepriceAtMs < cooldownMs) {
      return { shouldReprice: false, reason: 'cooldown' };
    }
    const minAgeMs = Math.max(60000, Number(marketCfg.repriceMinAgeMs) || 900000); // 默认 15 分钟
    const token = marketCfg.token === 'USDT' ? 'USDT' : 'BEM';
    const rawUndercut = marketCfg.undercutPct;
    const undercutPct = Math.max(0, Math.min(20, rawUndercut != null && Number.isFinite(Number(rawUndercut)) ? Number(rawUndercut) : 0));
    const floorUnitPrice = Math.max(0.00001, Number(marketCfg.floorUnitPrice) || (token === 'USDT' ? 0.0004 : 0.00006));
    const floorRelicPrice = Math.max(0.05, Number(marketCfg.floorRelicPrice) || (token === 'USDT' ? 0.8 : 0.14));

    const gemCompRef = marketRef.gemDepthRefUnit || marketRef.gemLowestUnit || 0;
    for (const li of myListings) {
      if (!li || !li.id || li.status === 'held' || li.token !== token) continue;
      const createdAt = Number(li.at || li.createdAt || 0);
      if (createdAt > 0 && nowMs - createdAt < minAgeMs) continue;

      if (li.kind === 'gem' && li.qty > 0 && gemCompRef > 0) {
        const myUnit = rawToDecimalPrice(token, li.price) / li.qty;
        const compUnit = gemCompRef;
        // 防踩踏阈值：只有真实有深度 (>=150钻) 的市场价低于我方 >1.5% 才触发重挂，且按 undercutPct=0% 平价跟齐不杀价！
        if (myUnit > compUnit * 1.015) {
          const targetUnit = Math.max(floorUnitPrice, compUnit * (1 - undercutPct / 100));
          // 只有重挂后的目标单价确实低于我方现价 >= 1% 才值得撤单重挂（若我方已贴死保底价或平价则不白折腾）
          if (targetUnit < myUnit * 0.99) {
            const newRaw = encodeMarketPrice(token, Math.max(floorUnitPrice * li.qty, targetUnit * li.qty));
            if (newRaw && newRaw < li.price && computeMarketFee(newRaw, token) / newRaw <= 0.2) {
              return {
                shouldReprice: true,
                cancelId: li.id,
                kind: 'gem',
                qty: li.qty,
                token,
                oldUnit: myUnit,
                compUnit,
                newUnit: rawToDecimalPrice(token, newRaw) / li.qty,
                newRawPrice: newRaw
              };
            }
          }
        }
      } else if (li.kind === 'relic' && li.item) {
        const comp = marketRef.relicLowestByKey?.[li.item];
        if (comp && comp.decPrice > 0) {
          const myDec = rawToDecimalPrice(token, li.price);
          if (myDec > comp.decPrice * 1.005) {
            const targetDec = Math.max(floorRelicPrice, Math.round(comp.decPrice * (1 - undercutPct / 100) * 100) / 100);
            const newRaw = encodeMarketPrice(token, targetDec);
            if (newRaw && newRaw < li.price && computeMarketFee(newRaw, token) / newRaw <= 0.2) {
              return {
                shouldReprice: true,
                cancelId: li.id,
                kind: 'relic',
                item: li.item,
                zh: F.RELIC_MAP?.[li.item]?.zh || li.item,
                token,
                oldDec: myDec,
                compDec: comp.decPrice,
                newDec: rawToDecimalPrice(token, newRaw),
                newRawPrice: newRaw
              };
            }
          }
        }
      }
    }
    return { shouldReprice: false, reason: 'already_competitive' };
  }

  /**
   * 挑选大地图空闲「极品矿绿洲」(oa_gem)：
   *  - 源码规则：每人同时只能占 1 处极品矿绿洲；工人(worker)采集效率是普通兵 3 倍！
   *  - 仅在未占领任何极品矿绿洲、且无在途采集行军时派兵占领（优先高等级，其次离城最近）。
   */
  function selectBestGemOasis({ oases = [], marches = [], myCity = null, myId = null, squad = [] } = {}) {
    if (!myCity || !Array.isArray(oases) || !oases.length) return { ok: false, reason: 'no_data' };
    const holdingGem = oases.some((o) => o && o.kind === 'gem' && o.holder && o.holder.id === myId);
    if (holdingGem) return { ok: false, reason: 'already_holding_gem_oasis' };
    const gathering = (marches || []).some((m) => m && m.userId === myId && m.kind === 'gather' && m.state !== 'done');
    if (gathering) return { ok: false, reason: 'gather_march_active' };

    const freeGemOases = oases
      .filter((o) => o && o.kind === 'gem' && !o.holder)
      .map((o) => ({
        ...o,
        dist: Math.hypot((o.x || 0) - (myCity.x || 0), (o.y || 0) - (myCity.y || 0))
      }))
      .sort((a, b) => (b.lv || 1) - (a.lv || 1) || a.dist - b.dist);

    if (!freeGemOases.length) return { ok: false, reason: 'no_free_gem_oasis' };

    // 优先派 1~4 只闲置矿工(3倍采集速度！保留至少 4 名矿工在家挖本地钻矿)；若矿工不足则派 1 只低阶弓箭手/弯刀兵
    const workers = (squad || []).filter((u) => u && u.t === 'worker').length;
    let army = null;
    if (workers >= 5) {
      const sendW = workers >= 12 ? Math.min(4, workers - 10) : Math.min(2, workers - 4);
      army = [{ t: 'worker', n: Math.max(1, sendW) }];
    } else {
      for (const fallback of ['archer', 'sword', 'shield']) {
        const cnt = (squad || []).filter((u) => u && u.t === fallback && !u.c).length;
        if (cnt >= 1) {
          army = [{ t: fallback, n: 1 }];
          break;
        }
      }
    }
    if (!army) return { ok: false, reason: 'no_idle_unit' };

    return { ok: true, oasis: freeGemOases[0], army };
  }

  /**
   * 挑选大地图可截击的敌方商队（每日免费 3 次，稳抢 40% 金币 + 可交易极品矿）：
   *  - 仅选非自己、非盟友、未被截过 (!robbed)、无人锁定 (!locked)、且赶得到目的地前拦截的商队；
   *  - 优先选携带可交易钻最多且距离最近的商队。
   */
  function selectRobbableCaravan({
    marches = [],
    myCity = null,
    myId = null,
    myAllianceId = null,
    dayStats = {},
    shelterLv = 0,
    nowMs = Date.now()
  } = {}) {
    if (shelterLv < F.CARAVAN_MIN_HOME_LV) return { ok: false, reason: 'home_lv_below_12' };
    if (!myCity) return { ok: false, reason: 'no_city' };
    const robbed = Number(dayStats?.rob) || 0;
    const robMax = Number(dayStats?.robMax) || 3;
    if (robbed >= robMax) return { ok: false, reason: 'daily_rob_limit' };

    const myAttacking = (marches || []).some((m) => m && m.userId === myId && m.kind === 'attack' && m.state !== 'done');
    if (myAttacking) return { ok: false, reason: 'attack_march_busy' };

    const candidates = [];
    for (const m of marches || []) {
      if (!m || m.kind !== 'caravan' || m.state !== 'move') continue;
      if (m.robbed || m.locked) continue;
      if (m.userId === myId) continue;
      if (myAllianceId && m.allianceId && m.allianceId === myAllianceId) continue;
      const gemLoot = Number(m.goods?.gem) || 0;
      if (gemLoot < 2) continue;

      const dist = Math.hypot((m.toX || 0) - (myCity.x || 0), (m.toY || 0) - (myCity.y || 0));
      const travelMs = Math.max(5, Math.min(150, dist * 0.5)) * 1000;
      const arriveAt = Number(m.arriveAt) || 0;
      // 必须比商队到站至少早 10 秒赶到（避开 caravan_far 报错）
      if (arriveAt - nowMs <= travelMs + 10000) continue;

      candidates.push({
        march: m,
        gemLoot,
        goldLoot: Number(m.goods?.gold) || 0,
        estGemSteal: Math.max(1, Math.floor(gemLoot * F.CARAVAN_ROB_STEAL_RATIO)),
        dist
      });
    }
    if (!candidates.length) return { ok: false, reason: 'no_catchable_caravan' };
    candidates.sort((a, b) => b.gemLoot - a.gemLoot || a.dist - b.dist);
    return { ok: true, ...candidates[0] };
  }

  /**
   * 评估大地图世界首领 (wboss) 是否可立即参战白嫖极品矿 + 圣物排名奖励
   */
  function evaluateWorldBossParticipation({
    wbossData = null,
    phase = 'day',
    down = false,
    arena = null,
    heroHpPct = 1,
    combatAllies = 0
  } = {}) {
    if (!wbossData || !wbossData.wboss) return { shouldFight: false, reason: 'no_data' };
    const wb = wbossData.wboss;
    if (wb.state !== 'live' || (Number(wb.hp) || 0) <= 0) return { shouldFight: false, reason: 'not_live' };
    const leftFights = Number(wbossData.left) || 0;
    if (leftFights <= 0) return { shouldFight: false, reason: 'no_daily_left' };
    if (phase !== 'day' || down || arena) return { shouldFight: false, reason: 'busy_or_night' };
    if (heroHpPct < 0.72 || combatAllies < 2) return { shouldFight: false, reason: 'low_readiness' };
    return {
      shouldFight: true,
      leftFights,
      hp: wb.hp,
      max: wb.max,
      arg: { id: 'world', lv: 0, hp: wb.hp, max: wb.max }
    };
  }

  /**
   * 实时智能推荐引擎：结合当前老家等级、箭塔数、矿工数、双图解锁、可交易/绑定钻、圣物满层与闲置极品卡，
   * 给出「此刻最优模式（🚀 智能冲级 vs 💰 赚钱打金）」与「最紧迫的变现行动提醒」。
   */
  function recommendModeAndActions({
    shelterLv = 0,
    barracksLv = 0,
    workers = 0,
    unlockedCount = 1,
    invGem = 0,
    gemBound = 0,
    relics = {},
    cards = [],
    squad = [],
    awayCardIds = [],
    currentPresetMode = 'smart',
    marketCfg = {}
  } = {}) {
    const info = F.shelterInfo(shelterLv);
    const towers = info.towers || 0;
    const gems = computeTradableGems(invGem, gemBound);
    const overflowRelics = F.RELICS.filter((r) => Math.floor(Number(relics?.[r.key]) || 0) >= 5).length;
    const sellableCards = evaluateSellableCards({ cards, squad, awayCardIds }).length;

    let recommendedPreset = 'smart';
    let modeLabel = '🚀 智能冲级';
    let reason = '';

    if (unlockedCount < 2) {
      recommendedPreset = 'smart';
      modeLabel = '🚀 智能冲级';
      reason = '先升至 Lv.6 并出村解锁【草地】，开放双图刷钻与全天候矿工';
    } else if (towers < 1) {
      recommendedPreset = 'smart';
      modeLabel = '🚀 智能冲级';
      reason = '先冲至 Lv.11 解锁箭塔通宵采集，挂机效率直接翻倍';
    } else if (shelterLv < F.CARAVAN_MIN_HOME_LV) {
      recommendedPreset = 'smart';
      modeLabel = '🚀 智能冲级';
      reason = '仅差 1 级（Lv.12）解锁每日 2 趟最远商队稳赚可交易钻，先冲完';
    } else if (workers < 4 || barracksLv < 3) {
      recommendedPreset = 'smart';
      modeLabel = '🚀 智能冲级';
      reason = `先补齐至少 4 名无敌矿工（当前 ${workers}）与基础兵营，再转打金收益最高`;
    } else if (shelterLv < F.MARKET_CFG.MIN_SELL_HOME_LV) {
      recommendedPreset = 'smart';
      modeLabel = '🚀 智能冲级';
      reason = `交易市场需老家 Lv.${F.MARKET_CFG.MIN_SELL_HOME_LV} 才能挂卖单（还差 ${F.MARKET_CFG.MIN_SELL_HOME_LV - shelterLv} 级），先在高倍率图全力冲 18 级！`;
    } else {
      recommendedPreset = 'goldfarm';
      modeLabel = '💰 赚钱打金';
      reason =
        towers >= 2
          ? `Lv.${shelterLv} 市场已开+${towers}塔+双商队成型！锁沙漠⇄草地秒刷可交易钻并防乱花`
          : `Lv.${shelterLv} 市场已开！可切赚钱打金高速刷可交易钻变现`;
    }

    const reserveGems = Math.max(0, Math.floor(Number(marketCfg.reserveGems ?? 80)));
    const batchQty = Math.max(10, Math.floor(Number(marketCfg.batchQty ?? 300)));
    const canSellMarket = shelterLv >= F.MARKET_CFG.MIN_SELL_HOME_LV;
    let actionTip = null;
    if (!canSellMarket && (marketCfg.autoSellGem || marketCfg.autoSellRelic)) {
      actionTip = {
        text: `🔒 距解锁市场挂卖还差 ${F.MARKET_CFG.MIN_SELL_HOME_LV - shelterLv} 级，达 Lv.${F.MARKET_CFG.MIN_SELL_HOME_LV} 后自动开卖`,
        target: 'market'
      };
    } else if (canSellMarket && overflowRelics > 0 && !marketCfg.autoSellRelic) {
      actionTip = {
        text: `🏺 有 ${overflowRelics} 种圣物满 5/5 层，去市场卖 1 层防掉落溢出`,
        target: 'market'
      };
    } else if (gems.bound >= F.GACHA_PACKS[20]) {
      actionTip = {
        text: `🎲 绑定钻已有 ${gems.bound} 颗（≥850），可去军营 20 连抽洗成可卖卡`,
        target: 'gacha'
      };
    } else if (canSellMarket && gems.tradable >= reserveGems + batchQty && !marketCfg.autoSellGem) {
      actionTip = {
        text: `💎 可交易钻已有 ${gems.tradable} 颗，去市场挂单即可变现`,
        target: 'market'
      };
    } else if (canSellMarket && sellableCards > 0) {
      actionTip = {
        text: `🃏 有 ${sellableCards} 张闲置极品卡可在市场一键市价挂单`,
        target: 'market'
      };
    } else if (canSellMarket && currentPresetMode === 'goldfarm' && !marketCfg.protectTradableGems) {
      actionTip = {
        text: '🛡 建议勾选「保护可交易钻」，避免升级/招兵烧掉可卖钻',
        target: 'market'
      };
    }

    return {
      recommendedPreset,
      modeLabel,
      reason:
        currentPresetMode === 'auto'
          ? recommendedPreset === 'goldfarm'
            ? `🤖 一条龙自动托管 · 已自动转入打金刷钻 + 全动态市场变现（${reason}）`
            : `🤖 一条龙自动托管 · 当前自动冲级中，达标后无缝转打金与市场变现（${reason}）`
          : reason,
      alreadyOptimal: currentPresetMode === 'auto' || currentPresetMode === recommendedPreset,
      actionTip: currentPresetMode === 'auto' ? null : actionTip,
      metrics: {
        towers,
        tradableGems: gems.tradable,
        boundGems: gems.bound,
        overflowRelics,
        sellableCards
      }
    };
  }

  /**
   * 双模式阶段判定（v6.0.0 精简架构：仅保留「升级 smart」与「打金 goldfarm」）：
   *  - 'smart' (升级)：始终全力冲级，绝不锁 Lv.18、绝不自动切打金；
   *  - 'goldfarm' (打金，兼容旧版 'auto')：Lv.0-17 自动在保护可交易钻前提下速冲发育 (goldfarm_prep)，
   *    达到 Lv.18 + 双图 + 4 矿工后自动进入锁级刷钻 + 全动态 USDT 市场变现 (goldfarm_live)。
   */
  function resolveEffectivePreset({
    presetMode = 'goldfarm',
    shelterLv = 0,
    barracksLv = 0,
    workers = 0,
    unlockedCount = 1
  } = {}) {
    const normalized = presetMode === 'auto' ? 'goldfarm' : presetMode === 'assist' ? 'smart' : presetMode;
    if (normalized !== 'goldfarm') {
      return {
        effectiveMode: 'smart',
        isAutoManaged: false,
        stageTag: 'smart',
        reason: '全力冲级模式：持续升级老家/兵营/武器并推进主线与高阶新图'
      };
    }
    const rec = recommendModeAndActions({
      shelterLv,
      barracksLv,
      workers,
      unlockedCount,
      currentPresetMode: 'goldfarm'
    });
    const isLiveGoldfarm = rec.recommendedPreset === 'goldfarm';
    return {
      effectiveMode: isLiveGoldfarm ? 'goldfarm' : 'smart',
      isAutoManaged: true,
      stageTag: isLiveGoldfarm ? 'goldfarm_live' : 'goldfarm_prep',
      reason: rec.reason
    };
  }

  /**
   * 冲级模式动态安全留底计算器：
   *  - 实时按当前老家/武器/兵营等级估算「未来 2 级老家 + 2 级武器 + 1 级兵营 + 招兵应急」所需钻石，并加 8% 安全余量、向上取整到 50 钻（最低 400 钻）；
   *  - 确保冲级号在自动卖掉溢余可交易钻的同时，绝不耽误 1 秒升级或锻造！
   */
  function computeSmartGemReserve({ shelterLv = 0, weaponIdx = 0, barracksLv = 0 } = {}) {
    const lv = Math.max(0, Math.floor(Number(shelterLv) || 0));
    const wIdx = Math.max(0, Math.floor(Number(weaponIdx) || 0));
    const bLv = Math.max(0, Math.floor(Number(barracksLv) || 0));
    const sh1 = lv < F.MAX_SHELTER_LV ? Number(F.shelterUpgradeCost(lv + 1)?.gem) || 0 : 0;
    const sh2 = lv + 1 < F.MAX_SHELTER_LV ? Number(F.shelterUpgradeCost(lv + 2)?.gem) || 0 : 0;
    const w1 = wIdx < F.MAX_WEAPON_IDX ? Number(F.weaponCost(wIdx)?.gem) || 0 : 0;
    const w2 = wIdx + 1 < F.MAX_WEAPON_IDX ? Number(F.weaponCost(wIdx + 1)?.gem) || 0 : 0;
    const b1 = Number(F.barracksCost(bLv + 1)?.gem) || 0;
    const hireBuf = 50;
    const raw = (sh1 + sh2 + w1 + w2 + b1 + hireBuf) * 1.08;
    return Math.max(400, Math.ceil(raw / 50) * 50);
  }

  /**
   * 全动态市场参数校准引擎（支持打金 goldfarm 与冲级 smart 溢余变现双模式）：
   *  - 严格尊重当前结算币种（默认锁定流动性最高的 USDT），绝不擅自跨币种切换导致有价无市或余额分散凑不够提现门槛；
   *  - 内置极端反钓鱼硬底线（USDT >= 0.0004/钻，BEM >= 0.00006/钻），既防恶意超低价钓鱼拉穿底线，又允许紧跟真实深度的全服行情成交不积压死单；
   *  - 打金模式 (goldfarm)：护钻锁级、0 留底、最多 10 单、全开卖钻/卖圣物/卖卡/20连抽；
   *  - 冲级模式 (smart)：不护钻不锁级、按当前等级动态留底 (computeSmartGemReserve)、单号最多同时挂 1 单平滑出货不砸盘，仅自动卖溢余钻与防压价重挂。
   */
  function computeDynamicMarketConfig({
    orderBook = null,
    orderBookUsdt = null,
    orderBookBem = null,
    bemUsd = 7,
    currentCfg = {},
    presetMode = 'goldfarm',
    shelterLv = 0,
    weaponIdx = 0,
    barracksLv = 0
  } = {}) {
    const chosenToken = currentCfg?.token === 'BEM' ? 'BEM' : 'USDT';
    const chosenBook = orderBook || (chosenToken === 'BEM' ? orderBookBem : orderBookUsdt);
    const rate = Number(bemUsd) > 0 ? Number(bemUsd) : Number(chosenBook?.bemUsd) || 7;

    const base = computeSmartMarketDefaults(chosenBook || { bemUsd: rate }, chosenToken);
    const hardFloor = chosenToken === 'USDT' ? 0.0004 : 0.00006;
    const roundUnit = (v) => Number(Math.max(0.00005, v).toFixed(v >= 0.01 ? 4 : 5));
    const floorUnitPrice = roundUnit(Math.max(hardFloor, base.floorUnitPrice));
    const fixedUnitPrice = roundUnit(Math.max(floorUnitPrice * 1.15, base.fixedUnitPrice));
    const isSmart = presetMode === 'smart';
    const keepBool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);

    return {
      ...currentCfg,
      dynamicAuto: keepBool(currentCfg?.dynamicAuto, true),
      autoSellGem: keepBool(currentCfg?.autoSellGem, true),
      autoSellRelic: keepBool(currentCfg?.autoSellRelic, !isSmart),
      autoSellCard: keepBool(currentCfg?.autoSellCard, !isSmart),
      autoGacha20: keepBool(currentCfg?.autoGacha20, !isSmart),
      autoReprice: keepBool(currentCfg?.autoReprice, true),
      protectTradableGems: keepBool(currentCfg?.protectTradableGems, !isSmart),
      token: chosenToken,
      priceMode: 'follow_market',
      undercutPct: 0, // 全员 0% 平价排队防互卷砸盘
      repriceMinAgeMin: 15,
      floorUnitPrice,
      fixedUnitPrice,
      reserveGems: isSmart ? computeSmartGemReserve({ shelterLv, weaponIdx, barracksLv }) : 0,
      batchQty: base.batchQty,
      maxListings: isSmart ? 1 : 10,
      relicPolicy: 'overflow5',
      floorRelicPrice: base.floorRelicPrice
    };
  }

  /**
   * 按老家等级、箭塔解锁状态与主线进度生成当前阶段最优策略（供智能阶段模式 & 面板引导展示）
   */
  function resolveStageStrategy({
    shelterLv = 0,
    questMain = 0,
    currentCh = 0,
    barracksLv = 0,
    squad = [],
    squadCap = 0
  } = {}) {
    const stage = F.getGrowthStage(shelterLv);
    const maps = resolveDefaultDayNightChapters({ shelterLv, questMain, currentCh });
    const archerCount = (squad || []).filter((u) => u && u.t === 'archer').length;
    const workerCount = (squad || []).filter((u) => u && u.t === 'worker').length;
    const hasOpenSlot = (squad || []).length < squadCap;
    const towerInfo = F.shelterInfo(shelterLv);
    const hasArrowTowers = (towerInfo.towers || 0) > 0; // 老家 Lv.11 才解锁第一座箭塔

    const shouldSeamlessSwitch = maps.unlockedCount >= 2;
    const shouldNightGather = maps.unlockedCount >= 2 && hasArrowTowers;
    const shouldSendMiners = shelterLv >= 6;
    const shouldRunCaravan = shelterLv >= F.CARAVAN_MIN_HOME_LV;
    // 在 Lv.12+ 商队开放或兵营 >= 2 级准备过渡时，若弓箭手不足 2 只且有空位，优先补够 2 只商队炮灰弓箭手
    const needCaravanFodder = shelterLv >= 10 && barracksLv >= 2 && archerCount < 2 && hasOpenSlot;

    return {
      stage,
      ...maps,
      towers: towerInfo.towers || 0,
      hasArrowTowers,
      archerCount,
      workerCount,
      shouldSeamlessSwitch,
      shouldNightGather,
      shouldSendMiners,
      shouldRunCaravan,
      needCaravanFodder
    };
  }

  return {
    TIER_PRIORITY,
    ALLOWED_CARAVAN_FODDER,
    getResourceTier,
    getResourcePriority,
    dist2D,
    normalizeAngle,
    isInsideCamp,
    isInGate,
    isInGatePillarZone,
    simulateGameMoveStep,
    planGateWaypoint,
    computeReturnEtaSeconds,
    getUnclearedPosts,
    isNearUnclearedPost,
    applyPostAvoidance,
    steerAroundObstacles,
    updateGatherStall,
    planOptimalGemTour,
    selectGatherTarget,
    findDriveByNode,
    isBossEnemy,
    isRangedThreat,
    selectFieldEnemy,
    selectNightTarget,
    computeProjectileDodge,
    decideCombatAction,
    evaluateNightCombatStance,
    planWallInterceptPoint,
    planChapterAndNightTransition,
    evaluateWallState,
    shouldEmergencyWorldEscape,
    planCampUpgrades,
    computeUpgradeNeedWeights,
    planSmartHiring,
    canForgeWeaponSafely,
    computeTargetWorkerCount,
    evaluateCampErrands,
    planEliteDeploy,
    planHarvestResetCycle,
    estimateOutpostCombat,
    isOutpostOnFailCooldown,
    shouldDisengageOutpost,
    evaluateOutpostClear,
    resolveQuestDirective,
    computeArenaKiteVector,
    selectWorldBoss,
    selectWorldBossHuntTarget,
    selectLowPowerCity,
    selectFarthestCaravanPost,
    evaluateCaravanDispatch,
    resolveDefaultDayNightChapters,
    resolveStageStrategy,
    computeMarketFee,
    computeMarketNet,
    rawToDecimalPrice,
    formatMarketPrice,
    formatUnitPrice,
    encodeMarketPrice,
    computeTradableGems,
    analyzeMarketOrderBook,
    planAutoGemListing,
    planAutoRelicListing,
    evaluateSellableCards,
    computeSmartMarketDefaults,
    planMarketReprice,
    selectBestGemOasis,
    selectRobbableCaravan,
    evaluateWorldBossParticipation,
    recommendModeAndActions,
    resolveEffectivePreset,
    computeSmartGemReserve,
    computeDynamicMarketConfig
  };
});
