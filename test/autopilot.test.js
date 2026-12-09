const test = require('node:test');
const assert = require('node:assert/strict');

const F = require('../src/formulas');
const N = require('../src/nav');
const P = require('../src/planner');
const A = require('../src/autopilot');

test('formulas match live bundle constants and building/caravan math', () => {
  assert.equal(F.CAMP_R, 8.3);
  assert.equal(F.WALL_R, 9.0);
  assert.equal(F.GATE_HALF_ANGLE, 0.2);
  assert.equal(F.CHAPTERS.length, 16);
  assert.equal(F.MAX_SHELTER_LV, 150);
  assert.equal(F.MAX_BUILDING_LV, 50);
  assert.equal(F.MAX_WEAPON_IDX, 73);

  // 老家升级费用与血量
  const lv1 = F.shelterInfo(1);
  assert.equal(lv1.hp, 160);
  assert.deepEqual(lv1.cost, { wood: 12 });

  const lv14 = F.shelterInfo(14);
  assert.equal(lv14.cost.wood, 1120);
  assert.equal(lv14.cost.stone, Math.round(1120 * 0.85));
  assert.equal(lv14.cost.gold, Math.round(1120 * 0.45));
  assert.equal(lv14.cost.gem, 12);

  // 商队收益与派兵数量无关，仅随老家等级和距离增长
  const rNear = F.caravanReward(15, 20);
  const rFar = F.caravanReward(15, 80);
  assert.ok(rFar.gem > rNear.gem);
  assert.equal(rFar.gem, 8);
});

test('8-direction south gate physics simulation exits and enters camp without getting stuck', () => {
  const dirs = [
    { x: 0, z: -26 }, // N
    { x: 20, z: -20 }, // NE
    { x: 26, z: 0 }, // E
    { x: 20, z: 20 }, // SE
    { x: 0, z: 26 }, // S
    { x: -20, z: 20 }, // SW
    { x: -26, z: 0 }, // W
    { x: -20, z: -20 } // NW
  ];

  // 出营测试：从营地内 (0, 1) 出发前往 8 个方位外部目标
  for (const target of dirs) {
    let pos = { x: 0, z: 1 };
    let reached = false;
    for (let step = 0; step < 300; step++) {
      const wp = P.planGateWaypoint(pos, target, true);
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (P.dist2D(pos.x, pos.z, target.x, target.z) < 1.0) {
        reached = true;
        break;
      }
      pos = P.simulateGameMoveStep(pos, dx / (d || 1), dz / (d || 1), 0.1, { wallsUp: true });
    }
    assert.equal(reached, true, `Should exit south gate smoothly to (${target.x}, ${target.z})`);
  }

  // 验证刚好跨过 CAMP_R=8.3 的南门走廊 (0, 8.35) 不会在门柱区提前向东北斜拐撞墙
  const corridorWp = P.planGateWaypoint({ x: 0, z: 8.35 }, { x: 15, z: -15 }, true);
  assert.equal(corridorWp.inGateCorridor, true);
  assert.ok(corridorWp.z >= 10.5 && Math.abs(corridorWp.x) < 0.1);

  // 进营测试：从 8 个方位外部坐标回到营地内 (0, 2)
  const homeTarget = { x: 0, z: 2 };
  for (const start of dirs) {
    let pos = { x: start.x, z: start.z };
    let entered = false;
    for (let step = 0; step < 320; step++) {
      const wp = P.planGateWaypoint(pos, homeTarget, true);
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (P.dist2D(pos.x, pos.z, homeTarget.x, homeTarget.z) < 1.0 && P.isInsideCamp(pos.x, pos.z)) {
        entered = true;
        break;
      }
      pos = P.simulateGameMoveStep(pos, dx / (d || 1), dz / (d || 1), 0.1, { wallsUp: true });
    }
    assert.equal(entered, true, `Should enter camp via south gate from (${start.x}, ${start.z})`);
  }

  // 门柱区禁止横向绕障
  const pillarHero = { x: 0.4, z: 9.0 };
  const steered = P.steerAroundObstacles(
    pillarHero,
    0,
    [{ id: 99, kind: 'tree', x: 0.4, z: 10.1, alive: true, r: 0.85 }],
    -1,
    1000,
    null,
    true
  );
  assert.equal(steered.angle, 0);
});

test('three-tier gather priority, anti-U-turn target lock, and stall excluding combat', () => {
  const hero = { x: 0, z: 12 };
  const nodes = [
    { id: 1, kind: 'tree', x: 0, z: 20, alive: true }, // dist 8m
    { id: 2, kind: 'chest', x: 0, z: 45, alive: true }, // dist 33m (Tier 1 far away)
    { id: 3, kind: 'gem', x: 0, z: 18, alive: true }, // dist 6m (Tier 1 near)
    { id: 4, kind: 'palm', x: 2, z: 14, alive: true } // dist ~2.8m (Tier 3)
  ];

  // 无锁定时：严格按第 1 梯队 chest > gem > crate 优先级选取
  const firstPick = P.selectGatherTarget({ hero, nodes, food: 80 });
  assert.equal(firstPick.kind, 'chest');

  // 无金宝箱时，钻石矿 > 宝箱 > 第二梯队
  const secondPick = P.selectGatherTarget({
    hero,
    nodes: [
      { id: 1, kind: 'tree', x: 0, z: 13, alive: true }, // 1m
      { id: 3, kind: 'crate', x: 0, z: 14, alive: true }, // 2m
      { id: 5, kind: 'gem', x: 0, z: 22, alive: true } // 10m
    ],
    food: 80
  });
  assert.equal(secondPick.kind, 'gem');

  // 已锁定 tree 且距离 <= 10m (8m)：绝不因为远处新刷的 chest 掉头
  const lockedWithin10 = P.selectGatherTarget({
    hero,
    nodes: [
      { id: 1, kind: 'tree', x: 0, z: 20, alive: true }, // 8m
      { id: 2, kind: 'chest', x: 0, z: 22, alive: true } // 10m
    ],
    lockedNodeId: 1,
    food: 80
  });
  assert.equal(lockedWithin10.id, 1);

  // 已锁定 tree 且距离 > 10m (16m)，出现高梯队 gem <= 12m 且近 >= 3m -> 允许切换
  const switchHigherNear = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'tree', x: 0, z: 28, alive: true }, // 16m
      { id: 3, kind: 'gem', x: 0, z: 23, alive: true } // 11m (<=12m 且近 5m >= 3m)
    ],
    lockedNodeId: 1,
    food: 80
  });
  assert.equal(switchHigherNear.id, 3);

  // 饥饿值 <= 阈值 (12)：椰枣紧急覆盖
  const emergencyPalm = P.selectGatherTarget({
    hero,
    nodes,
    lockedNodeId: 1,
    food: 10,
    hungerThreshold: 12
  });
  assert.equal(emergencyPalm.kind, 'palm');

  // 战斗/躲避时间不计入 6.5s 卡死；连续 6.5s 零净推进才拉黑
  let stall = null;
  stall = P.updateGatherStall(stall, { x: 0, z: 12 }, nodes[0], 0, false).state;
  stall = P.updateGatherStall(stall, { x: 0, z: 12 }, nodes[0], 5000, true).state; // 战斗中不计时
  assert.equal(stall.zeroProgressMs, 0);

  let res = P.updateGatherStall(stall, { x: 0, z: 12 }, nodes[0], 6600, false);
  assert.equal(res.stalled, true);
});

test('night collection radius strictly restricts night gathering to camp perimeter (<= 24m)', () => {
  const hero = { x: 0, z: 12 };
  const nodes = [
    { id: 10, kind: 'chest', x: 0, z: 42, alive: true }, // 距营地 42m > 24m
    { id: 11, kind: 'gem', x: 0, z: 34, alive: true }, // 距营地 34m > 24m
    { id: 12, kind: 'tree', x: 14, z: 14, alive: true } // 距营地 19.8m <= 24m
  ];

  // 黑夜模式：只选 <= 24m 内的节点
  const nightPick = P.selectGatherTarget({
    hero,
    nodes,
    phase: 'night',
    nightCollectRadius: 24
  });
  assert.equal(nightPick.id, 12);

  // 黑夜半径内全采空：返回 null（回营等刷新，不去捡 42m 宝箱）
  const nightEmpty = P.selectGatherTarget({
    hero,
    nodes: nodes.slice(0, 2),
    phase: 'night',
    nightCollectRadius: 24
  });
  assert.equal(nightEmpty, null);

  // 白天模式：全图扫荡金宝箱
  const dayPick = P.selectGatherTarget({
    hero,
    nodes,
    phase: 'day',
    nightCollectRadius: 24
  });
  assert.equal(dayPick.id, 10);
});

test('seamless chapter switch dusk/dawn transitions, lock clearing, and traditional exact timing', () => {
  const canTravel = (idx) => idx <= 3;

  // 黄昏前：回营后仍在白天即切往黑夜图 (gobi=2)
  const duskReturn = P.planChapterAndNightTransition({
    seamlessMode: true,
    phase: 'day',
    left: 4.5,
    ch: 3,
    inCamp: false,
    wallsUp: true,
    hero: { x: 0, z: 25 },
    speed: 8.64,
    dayCh: 3,
    nightCh: 2,
    duskSwitched: false,
    seamlessBufferSec: 2.5,
    canTravelFn: canTravel
  });
  assert.equal(duskReturn.needReturnCamp, true);
  assert.equal(duskReturn.travelTo, null);

  const duskTravel = P.planChapterAndNightTransition({
    seamlessMode: true,
    phase: 'day',
    left: 2.0,
    ch: 3,
    inCamp: true,
    wallsUp: true,
    hero: { x: 0, z: 2 },
    speed: 8.64,
    dayCh: 3,
    nightCh: 2,
    duskSwitched: false,
    seamlessBufferSec: 2.5,
    canTravelFn: canTravel
  });
  assert.equal(duskTravel.travelTo, 2);
  assert.equal(duskTravel.setDuskLock, true);

  // 入夜瞬间：立即清除黄昏切图锁，允许通宵采集
  const nightClear = P.planChapterAndNightTransition({
    seamlessMode: true,
    phase: 'night',
    left: 60,
    ch: 2,
    inCamp: true,
    dayCh: 3,
    nightCh: 2,
    duskSwitched: true,
    canTravelFn: canTravel
  });
  assert.equal(nightClear.clearDuskLock, true);
  assert.equal(nightClear.nightGatherAllowed, true);

  // 天亮后：若在黑夜图，立刻切回白天高产图 (city=3)
  const dawnTravel = P.planChapterAndNightTransition({
    seamlessMode: true,
    phase: 'day',
    left: 88,
    ch: 2,
    inCamp: true,
    dayCh: 3,
    nightCh: 2,
    duskSwitched: false,
    canTravelFn: canTravel
  });
  assert.equal(dawnTravel.travelTo, 3);

  // 传统守夜模式：严格按用户设定的 X 秒 (3s) 回营，绝不叠加隐藏提前量
  const tradBefore = P.planChapterAndNightTransition({
    seamlessMode: false,
    phase: 'day',
    left: 3.1,
    inCamp: false,
    returnHomeBeforeSec: 3
  });
  assert.equal(tradBefore.needReturnCamp, false);

  const tradAt3 = P.planChapterAndNightTransition({
    seamlessMode: false,
    phase: 'day',
    left: 3.0,
    inCamp: false,
    returnHomeBeforeSec: 3
  });
  assert.equal(tradAt3.needReturnCamp, true);
});

test('strict cascading building reservation protects higher priority materials', () => {
  // 老家 5 -> 6 需 wood: 55, stone: 47 (55*0.85=46.75->47)
  // 当前有 wood: 60, stone: 30, gold: 100
  // 老家还缺 17 个石头，因此木头和已有石头必须预留给老家，不得让低优先级金矿场/仓库花掉木头！
  const planBlockedByShelter = P.planCampUpgrades(
    {
      inv: { wood: 60, stone: 30, gold: 100, gem: 0 },
      shelterLv: 5,
      barracksLv: 1,
      weaponIdx: 1,
      storeLv: 1,
      mineLv: 1
    },
    { shelter: true, barracks: false, weapon: false, store: true, mine: true }
  );
  assert.equal(planBlockedByShelter.action, null);
  assert.ok(planBlockedByShelter.reservedFor.includes('shelter'));

  // 武器锻造 1 -> 2 仅需金币 (10 gold)，不与老家木/石冲突，可正常升级
  const planWeaponFreeGold = P.planCampUpgrades(
    {
      inv: { wood: 60, stone: 30, gold: 100, gem: 0 },
      shelterLv: 5,
      barracksLv: 1,
      weaponIdx: 1,
      storeLv: 1,
      mineLv: 1
    },
    { shelter: true, barracks: false, weapon: true, store: true, mine: true }
  );
  assert.equal(planWeaponFreeGold.action, 'weapon');
});

test('wall breach +10% adaptive threshold and strict 2-condition night world escape', () => {
  // 围墙从 > 0 被打破到 <= 0：阈值永久上调 +10%（上限 95% max）
  const wallRes = P.evaluateWallState({
    shelterLv: 10,
    shelterHp: 0,
    shelterMax: 4000,
    prevWallHp: 200,
    repairThreshold: 1000,
    inv: { wood: 100, stone: 100 }
  });
  assert.equal(wallRes.thresholdBumped, true);
  assert.equal(wallRes.nextThreshold, 1100);

  // 上限 95% 检查
  const capRes = P.evaluateWallState({
    shelterLv: 10,
    shelterHp: 0,
    shelterMax: 4000,
    prevWallHp: 50,
    repairThreshold: 3700,
    inv: { wood: 100, stone: 100 }
  });
  assert.equal(capRes.nextThreshold, 3800); // 4000 * 0.95

  // 严格仅限 2 种切大地图条件：低血、破墙无料均不切大地图
  const notEscaping = P.shouldEmergencyWorldEscape({
    phase: 'night',
    day: 5,
    repairsThisNight: 2,
    maxRepairsPerNight: 3,
    down: false,
    manualWorldClosedNight: null
  });
  assert.equal(notEscaping.escape, false);

  // 条件 1：单夜连修达到 3 次
  const escRepairs = P.shouldEmergencyWorldEscape({
    phase: 'night',
    day: 5,
    repairsThisNight: 3,
    maxRepairsPerNight: 3,
    down: false,
    manualWorldClosedNight: null
  });
  assert.equal(escRepairs.escape, true);
  assert.equal(escRepairs.reason, 'max_repairs_reached');

  // 条件 2：主角死亡
  const escDown = P.shouldEmergencyWorldEscape({
    phase: 'night',
    day: 5,
    repairsThisNight: 0,
    maxRepairsPerNight: 3,
    down: true,
    manualWorldClosedNight: null
  });
  assert.equal(escDown.escape, true);
  assert.equal(escDown.reason, 'hero_down');

  // 本夜用户手动关闭大地图后，不再弹开
  const respectManual = P.shouldEmergencyWorldEscape({
    phase: 'night',
    day: 5,
    repairsThisNight: 3,
    maxRepairsPerNight: 3,
    down: true,
    manualWorldClosedNight: 5
  });
  assert.equal(respectManual.escape, false);
});

test('projectile CPA dodge and field combat enemy selection', () => {
  const hero = { x: 0, z: 0 };
  // 敌方直线弹幕正朝主角飞来
  const dodge = P.computeProjectileDodge(hero, [
    { id: 1, from: 'enemy', x: 0, z: 8, vx: 0, vz: -10, life: 1.2 }
  ]);
  assert.ok(dodge);
  assert.ok(Math.abs(dodge.x) > 0.9); // 侧移 X 方向躲避

  // 野外战斗：尾随普通怪不把主角 180° 拉回去打断采集
  const enemy = P.selectFieldEnemy({
    hero: { x: 0, z: 12 },
    enemies: [
      { id: 1, kind: 'walker', x: 0, z: 8, hp: 20 } // 在后方 4m 尾随
    ],
    moveDir: { x: 0, z: 1 } // 主角正往 +Z 采集
  });
  assert.equal(enemy, null);

  // 威胁烈焰法师 < 4.5m 时立刻出手保护
  const protectMage = P.selectFieldEnemy({
    hero: { x: 0, z: 12 },
    squad: [{ t: 'e_flamesage', x: -3, z: 10, hp: 100 }],
    enemies: [{ id: 2, kind: 'runner', x: -5, z: 10, hp: 20 }],
    moveDir: { x: 0, z: 1 }
  });
  assert.equal(protectMage.id, 2);
});

test('caravan selects farthest post with strictly 1 fodder archer and ignores elite/mage', () => {
  const worldData = {
    me: { city: { id: 'c1', x: 50, y: 50, homeLv: 15 } },
    day: { caravan: 0, caravanMax: 2 },
    marches: [],
    posts: [
      { id: 1, x: 55, y: 55 },
      { id: 2, x: 110, y: 110 }, // 最远商站
      { id: 3, x: 20, y: 40 }
    ]
  };

  // 没有弓箭手时（即便有一堆极品兵/火法师），严格等待绝不挪用主力
  const noArcher = P.evaluateCaravanDispatch({
    enabled: true,
    caravanUnit: 'archer',
    shelterLv: 15,
    phase: 'day',
    left: 60,
    squad: [{ t: 'e_flamesage' }, { t: 'axe' }],
    worldData,
    myId: 'c1'
  });
  assert.equal(noArcher.ok, false);
  assert.equal(noArcher.reason, 'no_fodder_unit');

  // 有 2 只弓箭手时，只派 1 只 archer 去最远商站 #2
  const okCaravan = P.evaluateCaravanDispatch({
    enabled: true,
    caravanUnit: 'archer',
    shelterLv: 15,
    phase: 'day',
    left: 60,
    squad: [{ t: 'e_flamesage' }, { t: 'archer' }, { t: 'archer' }],
    worldData,
    myId: 'c1'
  });
  assert.equal(okCaravan.ok, true);
  assert.equal(okCaravan.post.id, 2);
  assert.deepEqual(okCaravan.army, [{ t: 'archer', n: 1 }]);
});

test('world boss selection, low-power city filtering, and config migration preserve user params', () => {
  // 老家 16 级 -> 基准 5 级，偏移 -2 -> 目标 3 级大怪
  const boss = P.selectWorldBoss(
    [
      { id: 'b1', lv: 8, hp: 5000 },
      { id: 'b2', lv: 3, hp: 800 },
      { id: 'b3', lv: 5, hp: 1800 }
    ],
    16,
    -2
  );
  assert.equal(boss.id, 'b2');

  // 低战力无盾城池筛选：排除自己、盟友、护盾、新手保护
  const raidTarget = P.selectLowPowerCity(
    [
      { id: 'me', power: 1000 },
      { id: 'ally1', allianceId: 'A1', power: 200 },
      { id: 'shielded', power: 100, shield: true },
      { id: 'newbie', power: 100, newbie: true },
      { id: 'foe1', power: 600, defPower: 600 },
      { id: 'foe2', power: 1500, defPower: 1500 }
    ],
    { myId: 'me', myAllianceId: 'A1', myPower: 1000, maxRatio: 0.65 }
  );
  assert.equal(raidTarget.id, 'foe1');

  // 版本配置增量合并绝不覆盖用户已保存的自定义数值
  const userSaved = {
    version: 20,
    wall: { repairThreshold: 4200 },
    chapterSwitch: { nightCollectRadius: 30, seamlessMode: false }
  };
  const migrated = A.mergeConfigPreserveUser(A.DEFAULT_CONFIG, userSaved);
  assert.equal(migrated.wall.repairThreshold, 4200);
  assert.equal(migrated.chapterSwitch.nightCollectRadius, 30);
  assert.equal(migrated.chapterSwitch.seamlessMode, false);
  assert.equal(migrated.caravan.unit, 'archer'); // 新增字段自动补齐
});

test('stage strategy by shelter level and percentage wall repair scaling', () => {
  // 阶段一：新手村 Lv.4
  const s1 = P.resolveStageStrategy({ shelterLv: 4, questMain: 10, currentCh: 0, barracksLv: 1, squad: [], squadCap: 6 });
  assert.equal(s1.stage.id, 'village');
  assert.equal(s1.shouldSeamlessSwitch, false);
  assert.equal(s1.shouldSendMiners, false);
  assert.equal(s1.shouldRunCaravan, false);

  // 阶段二：Lv.8 无箭塔过渡期（已过新手村主线：白天可切草地，但未到 Lv.11 箭塔绝不开通宵无视黑夜）
  const s2 = P.resolveStageStrategy({ shelterLv: 8, questMain: 30, currentCh: 1, barracksLv: 3, squad: [], squadCap: 12 });
  assert.equal(s2.stage.id, 'transition');
  assert.equal(s2.shouldSeamlessSwitch, true);
  assert.equal(s2.hasArrowTowers, false);
  assert.equal(s2.shouldNightGather, false);
  assert.equal(s2.dayCh, 1);
  assert.equal(s2.nightCh, 0);
  assert.equal(s2.shouldSendMiners, true);
  assert.equal(s2.shouldRunCaravan, false);

  // 阶段三：Lv.14 箭塔已解锁 + 商队打金期（弓箭手不足 2 只提示补兵，且开启通宵无视黑夜）
  const s3 = P.resolveStageStrategy({ shelterLv: 14, questMain: 45, currentCh: 2, barracksLv: 4, squad: [{ t: 'archer' }], squadCap: 15 });
  assert.equal(s3.stage.id, 'merchant');
  assert.equal(s3.hasArrowTowers, true);
  assert.equal(s3.shouldNightGather, true);
  assert.equal(s3.shouldRunCaravan, true);
  assert.equal(s3.needCaravanFodder, true);
  assert.equal(s3.dayCh, 2);
  assert.equal(s3.nightCh, 1);

  // 按百分比修墙（Lv.1 满血 160，65% = 104，不再卡在固定 1000 上）
  const pctWall = P.evaluateWallState({
    shelterLv: 1,
    shelterHp: 150,
    shelterMax: 160,
    prevWallHp: 160,
    repairThresholdPct: 0.65,
    inv: { wood: 10 }
  });
  assert.equal(pctWall.effectiveThreshold, 104);
  assert.equal(pctWall.needsRepair, false);

  // 破墙后百分比同步 +10%
  const pctBreach = P.evaluateWallState({
    shelterLv: 1,
    shelterHp: 0,
    shelterMax: 160,
    prevWallHp: 50,
    repairThresholdPct: 0.65,
    inv: { wood: 10 }
  });
  assert.equal(pctBreach.thresholdBumped, true);
  assert.equal(pctBreach.nextPct, 0.715);

  // 一键预设切换测试
  const gf = A.applyPresetToConfig(A.mergeConfigPreserveUser(A.DEFAULT_CONFIG, null), 'goldfarm');
  assert.equal(gf.claims.autoQuest, true);
  assert.equal(gf.world.bossMode, 'off');
  assert.equal(gf.caravan.enabled, true);
});

test('obstacle bypass locks tangent side without flipping or spinning around rock', () => {
  const hero = { x: 0, z: 2 };
  const nodes = [
    { id: 1, kind: 'tree', x: 0, z: 16, r: 1.0, alive: true, hp: 3 },
    { id: 2, kind: 'rock', x: 0, z: 20, r: 1.2, alive: true, hp: 4 },
    { id: 3, kind: 'chest', x: 0, z: 24, r: 0.8, alive: true, hp: 8 }
  ];

  let lockedId = null;
  let slideState = null;
  let harvested = 0;
  let keys = new Set();

  for (let ms = 0; ms < 25000; ms += 25) {
    // 物理步
    let mx = 0, mz = 0;
    if (keys.has('w')) mz -= 1;
    if (keys.has('s')) mz += 1;
    if (keys.has('a')) mx -= 1;
    if (keys.has('d')) mx += 1;
    const len = Math.hypot(mx, mz);
    if (len > 0.05) {
      const prevR = Math.hypot(hero.x, hero.z);
      hero.x += (mx / len) * F.HERO_BASE_SPEED * 0.025;
      hero.z += (mz / len) * F.HERO_BASE_SPEED * 0.025;
      for (const n of nodes) {
        if (!n.alive) continue;
        const dx = hero.x - n.x, dz = hero.z - n.z;
        const d = Math.hypot(dx, dz), minD = n.r + F.HERO_RADIUS;
        if (d < minD && d > 1e-4) {
          hero.x = n.x + (dx / d) * minD;
          hero.z = n.z + (dz / d) * minD;
        }
      }
      if (!P.isInGate(hero.x, hero.z)) {
        const r = Math.hypot(hero.x, hero.z) || 1;
        if (Math.abs(r - F.WALL_R) < F.WALL_COLLISION_THICKNESS) {
          const clamped = prevR < F.WALL_R ? F.WALL_R - F.WALL_COLLISION_THICKNESS : F.WALL_R + F.WALL_COLLISION_THICKNESS;
          hero.x *= clamped / r;
          hero.z *= clamped / r;
        }
      }
    }

    if (keys.has(' ') && ms % 350 === 0) {
      for (const n of nodes) {
        if (!n.alive) continue;
        if (P.dist2D(hero.x, hero.z, n.x, n.z) - n.r < 2.1) {
          n.hp -= 1;
          if (n.hp <= 0) { n.alive = false; harvested++; }
          break;
        }
      }
    }

    if (ms % 50 === 0) {
      const tgt = P.selectGatherTarget({ hero, nodes, lockedNodeId: lockedId, nowMs: ms });
      lockedId = tgt ? tgt.id : null;
      if (!tgt) break;
      const dNode = P.dist2D(hero.x, hero.z, tgt.x, tgt.z) - tgt.r;
      if (dNode <= Math.max(1.15, 2.1 * 0.85)) {
        keys = new Set([' ']);
      } else {
        const wp = P.planGateWaypoint(hero, tgt, true);
        let ang = Math.atan2(wp.x - hero.x, wp.z - hero.z);
        if (!wp.inGateCorridor) {
          const s = P.steerAroundObstacles(hero, ang, nodes, lockedId, ms, slideState, true);
          ang = s.angle;
          slideState = s.slideState;
        }
        const ax = Math.sin(ang), az = Math.cos(ang);
        const th = wp.inGateCorridor ? 0.16 : 0.28;
        const nextK = new Set();
        if (ax < -th) nextK.add('a'); else if (ax > th) nextK.add('d');
        if (az < -th) nextK.add('w'); else if (az > th) nextK.add('s');
        keys = nextK;
      }
    }
  }

  assert.equal(harvested, 3, 'Hero must smoothly bypass rock/tree obstacles and harvest all 3 nodes without spinning');
});

test('main & daily quests exact evaluator, tower-gated night sweep, and smart combat/upgrade/hiring', () => {
  // 1. 主线 wall1 (盖木栅栏 1/1) 与日常任务精准识别可领
  const claimWall1 = F.getClaimableMainQuest({
    shelter: { lv: 1 },
    quest: { main: 1 } // index 1 === wall1
  });
  assert.equal(claimWall1?.id, 'wall1');

  const claimMiner2 = F.getClaimableMainQuest({
    squad: [{ t: 'worker' }, { t: 'worker' }],
    quest: { main: 6 } // index 6 === miner2
  });
  assert.equal(claimMiner2?.id, 'miner2');

  const today = new Date().toISOString().slice(0, 10);
  const dailies = F.getClaimableDailyQuests(
    {
      survived: 4,
      vg: 45,
      vk: 100,
      quest: {
        daily: {
          date: today,
          base: { survived: 3, gathered: 10, kills: 30, boss: 0 },
          done: ['d_night']
        }
      }
    },
    { boss: 1 },
    true,
    today
  );
  assert.deepEqual(
    dailies.map((d) => d.id),
    ['d_gather', 'd_kill', 'd_boss']
  );

  // 2. 无箭塔时 (allowNightGather=false) 黑夜强制回营守城；解锁 Lv.11 箭塔后黑夜先清全图钻矿+金宝箱再回 <=24m 近圈
  const lowLvNight = P.planChapterAndNightTransition({
    seamlessMode: true,
    allowNightGather: false,
    phase: 'night',
    left: 50,
    ch: 1,
    inCamp: false,
    dayCh: 1,
    nightCh: 0
  });
  assert.equal(lowLvNight.nightGatherAllowed, false);
  assert.equal(lowLvNight.needReturnCamp, true);

  const sweepNodes = [
    { id: 1, kind: 'tree', x: 10, z: 12, alive: true }, // 15.6m <= 24m
    { id: 2, kind: 'gem', x: 0, z: 38, alive: true }, // 38m > 24m
    { id: 3, kind: 'chest', x: 0, z: 45, alive: true } // 45m > 24m
  ];
  const sweepFirst = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: sweepNodes,
    phase: 'night',
    nightCollectRadius: 24,
    nightSweepHighValue: true,
    nightSafeForSweep: true
  });
  assert.equal(sweepFirst?.id, 3, 'Should sweep chest/gem across map first when nightSweepHighValue + wall safe');

  const afterGemChest = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [sweepNodes[0], { id: 4, kind: 'rock', x: 0, z: 32, alive: true }],
    phase: 'night',
    nightCollectRadius: 24,
    nightSweepHighValue: true,
    nightSafeForSweep: true
  });
  assert.equal(afterGemChest?.id, 1, 'After chest & gem cleared, restrict to nightCollectRadius <= 24m');

  // 3. 智能近战走A与隔墙安全站桩区别
  const behindWall = P.decideCombatAction({
    hero: { x: 0, z: 7.5, hp: 90, maxHp: 100 },
    target: { x: 0, z: 9.4, hp: 50, radius: 0.45 },
    enemies: [{ id: 1, x: 0, z: 9.4, hp: 50 }],
    atkCdLeft: 0.4,
    weapon: { reach: 2.1, range: 0 },
    campStay: true,
    wallsUp: true,
    inCamp: true
  });
  assert.equal(behindWall.mode, 'stand_attack');

  const swarmedOpen = P.decideCombatAction({
    hero: { x: 0, z: 15, hp: 60, maxHp: 100 },
    target: { x: 0, z: 16.2, hp: 50, radius: 0.45 },
    enemies: [
      { id: 1, x: 0, z: 16.2, hp: 50 },
      { id: 2, x: 1.0, z: 15.0, hp: 50 }
    ],
    atkCdLeft: 0.45,
    weapon: { reach: 2.1, range: 0 },
    campStay: false,
    wallsUp: false,
    inCamp: false
  });
  assert.equal(swarmedOpen.mode, 'kite');

  // 4. 任务感知建房 & 智能招兵 & smart 预设自动迁移
  const questUpg = P.planCampUpgrades(
    { inv: { wood: 50, stone: 50, gold: 50 }, shelterLv: 2, barracksLv: 0, weaponIdx: 1, storeLv: 0, mineLv: 0 },
    {},
    { activeQuestGoal: { k: 'barracks', n: 1 } }
  );
  assert.equal(questUpg.action, 'barracks');

  const hireWorker = P.planSmartHiring({
    barracksLv: 1,
    shelterLv: 2,
    squad: [],
    squadCap: 6,
    inv: { gold: 40 },
    recruitLv: 1,
    activeQuestGoal: { k: 'unit', t: 'worker', n: 2 }
  });
  assert.equal(hireWorker?.unitKey, 'worker');

  const oldSmart = A.migrateSavedConfig(A.DEFAULT_CONFIG, {
    version: 24,
    presetMode: 'smart',
    claims: { autoQuest: false }
  });
  assert.equal(oldSmart.claims.autoQuest, true);
  assert.equal(oldSmart.claims.autoSign, true);
  assert.equal(oldSmart.camp.autoHire, true);

  const oldCustom = A.migrateSavedConfig(A.DEFAULT_CONFIG, {
    version: 24,
    presetMode: 'custom',
    claims: { autoQuest: false }
  });
  assert.equal(oldCustom.claims.autoQuest, false);

  // 5. 相邻双障碍物滑绕不左右翻转（零发抖）+ crate 饥饿救命 + 战斗边界滞回
  let slide = null;
  const signs = [];
  const twinRocks = [
    { id: 101, kind: 'rock', x: -0.6, z: 16.0, r: 1.15, alive: true },
    { id: 102, kind: 'rock', x: 0.7, z: 16.4, r: 1.15, alive: true }
  ];
  for (let i = 0; i < 6; i++) {
    const heroX = i % 2 === 0 ? -0.05 : 0.12;
    const s = P.steerAroundObstacles({ x: heroX, z: 14.2 }, 0, twinRocks, 999, 1000 + i * 50, slide, true);
    slide = s.slideState;
    if (slide) signs.push(slide.sign);
  }
  assert.ok(signs.length >= 2);
  assert.ok(signs.every((s) => s === signs[0]), 'Twin-rock steering must lock turn direction without 20Hz flipping');

  const noPalmCrateFood = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'gold', x: 0, z: 14, alive: true },
      { id: 2, kind: 'crate', x: 6, z: 18, alive: true }
    ],
    food: 15,
    hungerThreshold: 38
  });
  assert.equal(noPalmCrateFood?.kind, 'crate', 'When palms unavailable & hungry, prioritize crate for +18 food');

  const stayStanding = P.decideCombatAction({
    hero: { x: 0, z: 10, hp: 90, maxHp: 100 },
    target: { x: 0, z: 12.5, hp: 40, radius: 0.5 }, // netDist = 2.0 <= 2.1 * 0.98 (2.058)
    atkCdLeft: 0.3,
    weapon: { reach: 2.1, range: 0 },
    prevMode: 'stand_attack'
  });
  assert.equal(stayStanding.mode, 'stand_attack');

  // 6. 近战主角守夜主动出南门迎敌（不再躲墙后面等人过来），残血或破墙才回防；全任务智能时机决策
  const meleeSally = P.evaluateNightCombatStance({
    hero: { x: 0, z: 2, hp: 100, food: 80 },
    weapon: { reach: 2.4, range: 0 },
    shelter: { hp: 500, max: 500 },
    enemies: [{ id: 1, x: 0, z: 18, hp: 40 }],
    squad: [{ t: 'sword', hp: 70 }],
    maxHp: 100,
    wallsUp: true
  });
  assert.equal(meleeSally.sallyOut, true);
  assert.equal(meleeSally.stance, 'melee_intercept');

  const lowHpHold = P.evaluateNightCombatStance({
    hero: { x: 0, z: 2, hp: 40, food: 80 },
    weapon: { reach: 2.4, range: 0 },
    shelter: { hp: 500, max: 500 },
    enemies: [{ id: 1, x: 0, z: 18, hp: 40 }],
    maxHp: 100,
    wallsUp: true
  });
  assert.equal(lowHpHold.holdWall, true);
  assert.equal(P.planWallInterceptPoint({ x: 0, z: 18 }, { reach: 2.4, range: 0 }).reachable, false);

  // 沙漠据点 #1（推荐战力 702）持长弓+4弩手时，514 战力即可稳赢直推；战力不足时暂缓不送死
  const readyOutpost = P.evaluateOutpostClear({
    autoClearPosts: true,
    postsOpen: true,
    nextPost: { k: 0, x: -20, z: 10 },
    ch: 0,
    clearedCount: 0,
    myPower: 514,
    heroHpPct: 1,
    phase: 'day',
    left: 62,
    activeQuestGoal: { k: 'posts', n: 1 },
    weapon: { reach: 2.2, range: 15 },
    squad: [{ t: 'archer' }, { t: 'archer' }, { t: 'archer' }, { t: 'archer' }]
  });
  assert.equal(readyOutpost.engage, true);

  const weakWaitOutpost = P.resolveQuestDirective({
    activeMainQuest: { id: 'gpost1', goal: { k: 'posts', ch: 1, n: 1 } },
    shelterLv: 7,
    ch: 1,
    phase: 'day',
    left: 60,
    power: 400,
    heroHpPct: 1,
    cleared: [6, 0]
  });
  assert.equal(weakWaitOutpost.priority, 'power_up');

  const leaveDir = P.resolveQuestDirective({
    activeMainQuest: { id: 'leave', goal: { k: 'map', n: 1 } },
    shelterLv: 8,
    ch: 0,
    phase: 'day',
    left: 60,
    canTravelFn: (idx) => idx <= 1
  });
  assert.equal(leaveDir.priority, 'travel_now');
  assert.equal(leaveDir.overrideDayCh, 1);

  const attackEarly = P.resolveQuestDirective({
    activeMainQuest: { id: 'attack1', goal: { k: 'attack', n: 1 } },
    shelterLv: 11,
    leftVillage: true,
    phase: 'day',
    left: 60,
    squad: [{ t: 'archer' }, { t: 'archer' }, { t: 'archer' }]
  });
  assert.equal(attackEarly.wantAttack, false);

  // 7. 复现红框 (0.4, 8.3) 南门 + 双弯刀 (atkCdLeft=0.25) 场景：跨过 CAMP_R=8.3 时绝不按 [W] 回扯发抖
  const twinAtkInGate = P.decideCombatAction({
    hero: { x: 0.4, z: 8.3, hp: 172, maxHp: 172 },
    target: { x: 0.4, z: 10.0, hp: 60, radius: 0.45 },
    enemies: [
      { id: 1, kind: 'walker', x: 0.4, z: 10.0, hp: 60 },
      { id: 2, kind: 'walker', x: -0.3, z: 10.1, hp: 60 }
    ],
    atkCdLeft: 0.24,
    weapon: { reach: 2.5, range: 0 },
    campStay: false,
    wallsUp: true,
    inCamp: false
  });
  assert.notEqual(twinAtkInGate.mode, 'kite', 'Fast weapon (atkCdLeft < 0.36) in gate corridor must NEVER reverse-kite');

  const transNight = P.planChapterAndNightTransition({
    seamlessMode: false,
    phase: 'night',
    left: 46,
    inCamp: false
  });
  assert.equal(transNight.nightGatherAllowed, false);

  // 8. 复现据点 24m 边界连续滑绕：零震荡、不进 20m 警戒圈、平滑到达据点另一侧远端宝箱
  let hPos = { x: 2.0, z: -16.0 };
  const post4 = [{ k: 3, x: -12.0, z: -32.0 }]; // 初始距据点 21.26m (> 20m 安全圈)
  const targetCrate = { x: -28.0, z: -56.0 }; // 距据点 28.8m (> 28m 允许采集), 直线穿过据点圆心
  const avoidState = {};
  let minPostDist = Infinity;
  let reachedCrate = false;
  let sharpFlips = 0;
  let prevDir = null;

  for (let step = 0; step < 220; step++) {
    const dx = targetCrate.x - hPos.x;
    const dz = targetCrate.z - hPos.z;
    const distT = Math.hypot(dx, dz);
    if (distT < 1.2) {
      reachedCrate = true;
      break;
    }
    const steeredDir = P.applyPostAvoidance(hPos, { x: dx / distT, z: dz / distT }, post4, 24, avoidState);
    if (prevDir) {
      const dot = prevDir.x * steeredDir.x + prevDir.z * steeredDir.z;
      if (dot < 0.2) sharpFlips++;
    }
    prevDir = steeredDir;
    hPos = P.simulateGameMoveStep(hPos, steeredDir.x, steeredDir.z, 0.05, { wallsUp: true });
    minPostDist = Math.min(minPostDist, Math.hypot(hPos.x - post4[0].x, hPos.z - post4[0].z));
  }
  assert.equal(reachedCrate, true, 'Hero must smoothly glide past 24m post perimeter to reach far crate');
  assert.ok(minPostDist >= 20.0, `Hero must stay safely outside 20m post aggro (${minPostDist.toFixed(2)}m)`);
  assert.equal(sharpFlips, 0, 'Smooth C1 post avoidance must produce zero sharp direction flips');
});

test('v3.0.0 efficiency suite: chapter unlock info, free elite deploy, harvest-reset cycle, drive-by, and night HP hysteresis', () => {
  // 1. 老家 Lv.10 卡在主线 #20（沙漠据点 4/6）时，精确提示主线/据点卡点，绝不再误报“Lv.6解锁草地”
  const unlockInfo = F.getNextChapterUnlockInfo({
    shelterLv: 10,
    questMain: 19,
    currentCh: 0,
    cleared: [4]
  });
  assert.equal(unlockInfo?.chapter.key, 'grass');
  assert.equal(unlockInfo?.needLv, 0);
  assert.equal(unlockInfo?.needQuest, 22);
  assert.ok(unlockInfo.summary.includes('主线 #23') && unlockInfo.summary.includes('据点 4/6'));
  assert.ok(!unlockInfo.summary.includes('Lv.6'));

  // 2. 免费精英卡自动上阵（优先高星，满编时腾出普通兵位但不辞退矿工或最后2只商队弩手）
  assert.equal(F.eliteCap(10, 0), 4);
  const deployFree = P.planEliteDeploy({
    cards: [
      { i: 'c1', t: 'e_general', s: 2 },
      { i: 'c2', t: 'e_sun', s: 4 }
    ],
    squad: [{ t: 'worker' }, { t: 'archer' }],
    squadCap: 12,
    barracksLv: 3,
    vipLv: 0
  });
  assert.equal(deployFree?.action, 'deploy');
  assert.equal(deployFree?.card.i, 'c2');

  const makeRoom = P.planEliteDeploy({
    cards: [{ i: 'c3', t: 'e_titan', s: 3 }],
    squad: [{ t: 'worker' }, { t: 'worker' }, { t: 'archer' }, { t: 'archer' }, { t: 'sword' }],
    squadCap: 5,
    barracksLv: 3,
    vipLv: 0
  });
  assert.equal(makeRoom?.action, 'make_room');
  assert.equal(makeRoom?.dismissUnit, 'sword');

  // 3. 双图高频刷钻/刷金宝箱重置循环
  const stillHasGem = P.planHarvestResetCycle({
    enabled: true,
    unlockedCount: 2,
    phase: 'day',
    left: 55,
    ch: 1,
    dayCh: 1,
    nightCh: 0,
    inCamp: true,
    nodes: [{ id: 1, kind: 'gem', x: 15, z: 15, alive: true }],
    nowMs: 50000,
    lastCycleAtMs: 0,
    canTravelFn: () => true
  });
  assert.equal(stillHasGem.shouldCycle, false);

  const clearedCycle = P.planHarvestResetCycle({
    enabled: true,
    unlockedCount: 2,
    phase: 'day',
    left: 55,
    ch: 1,
    dayCh: 1,
    nightCh: 0,
    inCamp: true,
    nodes: [{ id: 1, kind: 'tree', x: 15, z: 15, alive: true }],
    nowMs: 50000,
    lastCycleAtMs: 0,
    canTravelFn: () => true
  });
  assert.equal(clearedCycle.shouldCycle, true);
  assert.equal(clearedCycle.travelTo, 0);

  // 4. 赶路顺手秒收脚边木箱 + Lv.6+ 全图矿工扩编至 25%
  const driveBy = P.findDriveByNode({
    hero: { x: 0, z: 10 },
    nodes: [
      { id: 1, kind: 'crate', x: 0, z: 12.1, r: 0.75, alive: true }, // net dist 1.35 < 2.2 * 0.9
      { id: 2, kind: 'gem', x: 0, z: 40, r: 1.0, alive: true }
    ],
    targetNodeId: 2,
    reach: 2.2,
    food: 85
  });
  assert.equal(driveBy?.id, 1);

  const hireExtraWorker = P.planSmartHiring({
    barracksLv: 3,
    shelterLv: 10,
    squad: [{ t: 'worker' }, { t: 'worker' }, { t: 'archer' }, { t: 'archer' }, { t: 'archer' }],
    squadCap: 12,
    inv: { gold: 200 },
    recruitLv: 6
  });
  assert.equal(hireExtraWorker?.unitKey, 'worker');

  // 5. 守夜血量迟滞：处于墙内恢复状态且血量 55% (< 68%) 时不急着冲出南门反复横跳
  const holdRecover = P.evaluateNightCombatStance({
    hero: { x: 0, z: 2, hp: 99, food: 90 },
    weapon: { reach: 2.4, range: 0 },
    shelter: { hp: 2500, max: 3000 },
    enemies: [{ id: 1, x: 0, z: 15, hp: 50 }],
    maxHp: 180,
    wallsUp: true,
    prevHoldWall: true
  });
  assert.equal(holdRecover.holdWall, true);
  assert.equal(holdRecover.stance, 'recover_camp');
});

test('v3.1.0 outpost TTK estimation, adaptive probe stop-loss disengage, and upgrade-triggered retry', () => {
  // 1. 复现用户真实截图场景：老家 Lv.12 + 战锤(knock+boom) + 6弩手 + 6矿工，面板战力 1,033 vs 沙漠据点 6/6 (推荐战力 2,657)
  // 旧逻辑要求 2,870 战力永久卡死；新 TTK 模型识别出纯近战+AOE击退顺劈仅需 ~12-16s，直接放行开推！
  const desertPost6 = P.evaluateOutpostClear({
    autoClearPosts: true,
    postsOpen: true,
    nextPost: { k: 5, x: -15, z: -28 },
    ch: 0,
    clearedCount: 5,
    myPower: 1033,
    heroDmg: 42,
    heroAtkCd: 0.9,
    heroMaxHp: 196,
    heroHpPct: 0.96,
    phase: 'day',
    left: 60,
    activeQuestGoal: { k: 'posts', n: 6 },
    weapon: { key: 'hammer', reach: 2.5, range: 0, arc: 120, fx: ['knock', 'boom'] },
    weaponIdx: 11,
    barracksLv: 3,
    squad: [
      { t: 'worker' }, { t: 'worker' }, { t: 'worker' }, { t: 'worker' }, { t: 'worker' }, { t: 'worker' },
      { t: 'archer', lv: 7 }, { t: 'archer', lv: 7 }, { t: 'archer', lv: 7 },
      { t: 'archer', lv: 7 }, { t: 'archer', lv: 7 }, { t: 'archer', lv: 7 }
    ]
  });
  assert.equal(desertPost6.engage, true, 'Lv.12 War Hammer + 6 archers (1033 power) should clear Desert Post #6');
  assert.ok(desertPost6.metrics.estTtkSec < 25);

  // 2. 若战力确实严重不足（例如 250 战力裸打草地据点 #6 推荐 12,000+）绝不白给
  const impossiblePost = P.evaluateOutpostClear({
    autoClearPosts: true,
    postsOpen: true,
    nextPost: { k: 5, x: 30, z: 30 },
    ch: 1,
    clearedCount: 5,
    myPower: 350,
    heroDmg: 18,
    heroAtkCd: 0.8,
    heroMaxHp: 140,
    heroHpPct: 1,
    phase: 'day',
    left: 60,
    weapon: { reach: 2.1, range: 0, fx: [] },
    squad: [{ t: 'archer', lv: 2 }]
  });
  assert.equal(impossiblePost.engage, false);

  // 3. 实时止损拉脱：血跌破 32% 或阵亡过半且敌剩余 > 50% 立即拉脱 >42m 零死亡重置
  assert.equal(P.shouldDisengageOutpost({ heroHpPct: 0.30, startCombatAllies: 6, currentCombatAllies: 6, remainingEnemies: 5, initialEnemies: 10 }).disengage, true);
  assert.equal(P.shouldDisengageOutpost({ heroHpPct: 0.80, startCombatAllies: 6, currentCombatAllies: 3, remainingEnemies: 7, initialEnemies: 10 }).disengage, true);
  assert.equal(P.shouldDisengageOutpost({ heroHpPct: 0.70, startCombatAllies: 6, currentCombatAllies: 5, remainingEnemies: 3, initialEnemies: 10 }).disengage, false);

  // 4. 失败冷却记忆：刚撤退后短时间内不反复送死，一旦锻造新武器/升兵营/提战 +18% 立刻解封再战
  const failRec = { power: 1033, weaponIdx: 11, barracksLv: 3, at: 100000 };
  assert.equal(P.isOutpostOnFailCooldown(failRec, { myPower: 1050, weaponIdx: 11, barracksLv: 3, nowMs: 120000 }), true);
  assert.equal(P.isOutpostOnFailCooldown(failRec, { myPower: 1050, weaponIdx: 12, barracksLv: 3, nowMs: 120000 }), false);
  assert.equal(P.isOutpostOnFailCooldown(failRec, { myPower: 1050, weaponIdx: 11, barracksLv: 4, nowMs: 120000 }), false);
  assert.equal(P.isOutpostOnFailCooldown(failRec, { myPower: 1250, weaponIdx: 11, barracksLv: 3, nowMs: 120000 }), false);
});

test('v3.1.1 arena corner-escape kite vector and boss level cap prevent (-58, 58) wall pin', () => {
  // 复现截图 (-58.0, 58.0) 左下角顶墙卡死：无论 Boss 在哪，贴边风筝向量必须把主角拉回场地内部 (+X, -Z)
  const cornerHero = { x: -58.0, z: 58.0 };
  const boss = { x: -45.0, z: 45.0 };
  const arenaCenter = { x: -18.0, z: 18.0 };
  const vec = P.computeArenaKiteVector(cornerHero, boss, arenaCenter, F.WORLD_BOUND);
  assert.ok(vec.x > 0.2, `At x=-58 corner, kite must steer inward (+X), got x=${vec.x}`);
  assert.ok(vec.z < -0.2, `At z=+58 corner, kite must steer inward (-Z), got z=${vec.z}`);

  // 模拟 40 步走位确认不会再次卡在 ±58 墙角
  let pos = { ...cornerHero };
  for (let i = 0; i < 40; i++) {
    const v = P.computeArenaKiteVector(pos, boss, arenaCenter, F.WORLD_BOUND);
    pos = P.simulateGameMoveStep(pos, v.x, v.z, 0.1, { wallsUp: false });
  }
  assert.ok(Math.abs(pos.x) < 52 && Math.abs(pos.z) < 52, `Hero must escape world corner, ended at (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)})`);

  // quest 模式下 Lv.13 (推荐 4 级) 不越级去撞 6 级 81k 血大怪
  const capped = P.selectWorldBoss(
    [
      { id: 'b6', lv: 6, hp: 81682 },
      { id: 'b7', lv: 7, hp: 150000 }
    ],
    13,
    0,
    { maxOverRecommended: 1 }
  );
  assert.equal(capped, null);
});

test('v3.2.0 camp errands auto-return and lagging barracks priority fix Lv.13 idle-miners / 6-of-12 troop starvation', () => {
  // 复现用户截图真实状态：老家 Lv.13、兵营 Lv.3、925木 658石 1341金 127钻、6矿工待派、6/12 缺 6 个战斗兵
  const errands = P.evaluateCampErrands({
    shelterLv: 13,
    barracksLv: 3,
    weaponIdx: 14,
    storeLv: 1,
    mineLv: 1,
    inv: { wood: 925, stone: 658, gold: 1341, gem: 127 },
    squad: [
      { t: 'worker' }, { t: 'worker' }, { t: 'worker' },
      { t: 'worker' }, { t: 'worker' }, { t: 'worker' }
    ],
    squadCap: 12,
    recruitLv: 7,
    workers: 6,
    minersOut: false,
    campCfg: A.DEFAULT_CONFIG.camp,
    caravanEnabled: true
  });

  assert.equal(errands.hasAny, true);
  assert.equal(errands.shouldReturnFromField, true, 'Must proactively return to camp to dispatch idle miners, upgrade lagging barracks, and fill missing troops');
  assert.equal(errands.needMiners, true);
  assert.equal(errands.upgradePlan.action, 'barracks', 'Lagging cheap Lv.4 barracks (123 wood vs 1120 shelter) should upgrade ahead of shelter Lv.14');
  assert.equal(errands.hirePlan?.unitKey, 'archer');

  // 全部办完（矿工已出勤 + 满编 + 材料不够升级）时，不应打断野外采集
  const allDone = P.evaluateCampErrands({
    shelterLv: 13,
    barracksLv: 4,
    weaponIdx: 14,
    storeLv: 3,
    mineLv: 3,
    inv: { wood: 100, stone: 100, gold: 50, gem: 0 },
    squad: new Array(15).fill({ t: 'archer' }),
    squadCap: 15,
    recruitLv: 11,
    workers: 4,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(allDone.hasAny, false);
  assert.equal(allDone.shouldReturnFromField, false);
});

test('v3.2.1 outer-wall + east pine-tree corner (2.6, 10.2) bypasses cleanly with 8-way WASD without shaking', () => {
  // 精确复现用户截图：(2.6, 10.2) 紧贴东南外墙 + 东侧 4 棵松树，目标东北方向 gem (32, -26)
  let pos = { x: 2.6, z: 10.2 };
  const target = { x: 32, z: -26 };
  const eastTrees = [
    { id: 1, kind: 'tree', x: 7.2, z: 8.4, r: 0.85, alive: true },
    { id: 2, kind: 'tree', x: 9.2, z: 6.4, r: 0.85, alive: true },
    { id: 3, kind: 'tree', x: 10.5, z: 4.5, r: 0.85, alive: true },
    { id: 4, kind: 'tree', x: 11.2, z: 2.2, r: 0.85, alive: true }
  ];
  let slideState = null;
  let reached = false;
  let wallHits = 0;

  for (let ms = 0; ms < 16000; ms += 50) {
    if (P.dist2D(pos.x, pos.z, target.x, target.z) < 2.0) {
      reached = true;
      break;
    }
    const wp = P.planGateWaypoint(pos, target, true);
    let ang = Math.atan2(wp.x - pos.x, wp.z - pos.z);
    const steered = P.steerAroundObstacles(pos, ang, eastTrees, -1, ms, slideState, true);
    ang = steered.angle;
    slideState = steered.slideState;

    // 量化为真实 8 方向 WASD 按键
    const ax = Math.sin(ang);
    const az = Math.cos(ang);
    const mx = ax < -0.25 ? -1 : ax > 0.25 ? 1 : 0;
    const mz = az < -0.25 ? -1 : az > 0.25 ? 1 : 0;
    const step = P.simulateGameMoveStep(pos, mx, mz, 0.05, { wallsUp: true });
    if (step.collided) wallHits++;
    pos = { x: step.x, z: step.z };
    // 复刻游戏 pushOut 树石碰撞
    for (const n of eastTrees) {
      const dx = pos.x - n.x, dz = pos.z - n.z;
      const d = Math.hypot(dx, dz), minD = n.r + F.HERO_RADIUS;
      if (d < minD && d > 1e-4) {
        pos.x = n.x + (dx / d) * minD;
        pos.z = n.z + (dz / d) * minD;
      }
    }
  }

  assert.equal(reached, true, `Hero at (2.6, 10.2) must smoothly navigate around wall & east trees to NE gem, ended at (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)})`);
  assert.ok(wallHits <= 2, `Should not repeatedly slam into outer stone wall (hits=${wallHits})`);
});

test('v4.0.0 global A* + string-pulling 60s full 8-way WASD physics tour: zero jitter, zero wall/forest/outpost deadlocks', () => {
  // 极端复杂压力地图：石墙(南门) + 东侧贴墙松树林 + 南侧16m据点警戒圈 + 多方位目标宝箱/钻矿 + 被围死不可达节点
  const nodes = [
    // 东侧贴墙密林（复现用户截图）
    { id: 1, kind: 'tree', x: 7.2, z: 8.4, r: 0.85, alive: true },
    { id: 2, kind: 'tree', x: 9.2, z: 6.4, r: 0.85, alive: true },
    { id: 3, kind: 'tree', x: 10.5, z: 4.5, r: 0.85, alive: true },
    { id: 4, kind: 'tree', x: 11.2, z: 2.2, r: 0.85, alive: true },
    { id: 5, kind: 'rock', x: -8.0, z: 9.5, r: 1.15, alive: true },
    { id: 6, kind: 'rock', x: -11.5, z: 6.0, r: 1.15, alive: true },
    // 4 个分布在不同象限的目标高价值矿点
    { id: 101, kind: 'gem', x: 32, z: -26, r: 1.0, alive: true },
    { id: 102, kind: 'chest', x: -34, z: -28, r: 0.8, alive: true },
    { id: 103, kind: 'gem', x: -30, z: 32, r: 1.0, alive: true },
    { id: 104, kind: 'chest', x: 36, z: 28, r: 0.8, alive: true }
  ];
  const unclearedPosts = [{ k: 0, x: 10, z: 30 }]; // 距南门约 22m 的未清据点

  const t0 = performance.now();
  const res1 = N.findSmoothPath({ x: 2.6, z: 10.2 }, { x: 32, z: -26 }, {
    wallsUp: true,
    nodes,
    ignoreNodeId: 101,
    unclearedPosts
  });
  const elapsedMs = performance.now() - t0;
  assert.equal(res1.reachable, true);
  assert.ok(res1.waypoints.length >= 1 && res1.waypoints.length <= 8, `String-pulling should yield crisp waypoints, got ${res1.waypoints.length}`);
  assert.ok(elapsedMs < 25, `A* must run fast, took ${elapsedMs.toFixed(2)}ms`);

  // 全流程 8 方向量化 WASD 物理巡游：营内(0,2) -> 4个高价值矿点 -> 回营(0,4.5)
  const tour = [
    { x: 32, z: -26, id: 101 },
    { x: -34, z: -28, id: 102 },
    { x: -30, z: 32, id: 103 },
    { x: 36, z: 28, id: 104 },
    { x: 0, z: 4.5, id: null }
  ];

  let pos = { x: 0, z: 2 };
  let sharpReversals = 0;
  let totalSteps = 0;
  let prevMove = null;
  let completedStops = 0;

  for (const stop of tour) {
    const plan = N.findSmoothPath(pos, stop, {
      wallsUp: true,
      nodes,
      ignoreNodeId: stop.id,
      unclearedPosts
    });
    assert.equal(plan.reachable, true, `Tour stop (${stop.x}, ${stop.z}) must be reachable`);
    let wpIdx = 0;
    let reached = false;
    let heldKeys = new Set();

    for (let step = 0; step < 360; step++) {
      totalSteps++;
      if (P.dist2D(pos.x, pos.z, stop.x, stop.z) < 2.2) {
        reached = true;
        break;
      }
      while (wpIdx < plan.waypoints.length - 1 && P.dist2D(pos.x, pos.z, plan.waypoints[wpIdx].x, plan.waypoints[wpIdx].z) < 1.65) {
        wpIdx++;
      }
      const wp = plan.waypoints[wpIdx];
      const dx = wp.x - pos.x;
      const dz = wp.z - pos.z;
      const d = Math.hypot(dx, dz) || 1;
      const ax = dx / d;
      const az = dz / d;
      const hr = Math.hypot(pos.x, pos.z);
      const strict = hr >= F.WALL_R - 1.6 && hr <= F.WALL_R + 1.8 && pos.z > 0 && Math.abs(pos.x) < 2.1;
      const onTh = strict ? 0.18 : 0.36;
      const offTh = strict ? 0.08 : 0.14;

      const nextKeys = new Set();
      if (ax < -(heldKeys.has('a') ? offTh : onTh)) nextKeys.add('a');
      else if (ax > (heldKeys.has('d') ? offTh : onTh)) nextKeys.add('d');
      if (az < -(heldKeys.has('w') ? offTh : onTh)) nextKeys.add('w');
      else if (az > (heldKeys.has('s') ? offTh : onTh)) nextKeys.add('s');
      heldKeys = nextKeys;

      let mx = 0, mz = 0;
      if (heldKeys.has('a')) mx -= 1;
      if (heldKeys.has('d')) mx += 1;
      if (heldKeys.has('w')) mz -= 1;
      if (heldKeys.has('s')) mz += 1;
      const mLen = Math.hypot(mx, mz) || 1;
      const curMove = { x: mx / mLen, z: mz / mLen };
      if (prevMove && (prevMove.x * curMove.x + prevMove.z * curMove.z) < -0.5) {
        sharpReversals++;
      }
      prevMove = curMove;

      const moved = P.simulateGameMoveStep(pos, mx, mz, 0.08, { wallsUp: true });
      pos = { x: moved.x, z: moved.z };
      for (const n of nodes) {
        if (!n.alive || n.id === stop.id) continue;
        const ndx = pos.x - n.x, ndz = pos.z - n.z;
        const nd = Math.hypot(ndx, ndz), minD = n.r + F.HERO_RADIUS;
        if (nd < minD && nd > 1e-4) {
          pos.x = n.x + (ndx / nd) * minD;
          pos.z = n.z + (ndz / nd) * minD;
        }
      }
    }
    assert.equal(reached, true, `Must smoothly reach stop (${stop.x}, ${stop.z}), ended at (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)})`);
    completedStops++;
    if (stop.id != null) {
      const obj = nodes.find((n) => n.id === stop.id);
      if (obj) obj.alive = false;
    }
  }

  assert.equal(completedStops, tour.length);
  assert.ok(P.isInsideCamp(pos.x, pos.z), 'Tour must end cleanly inside camp');
  const jitterRate = sharpReversals / Math.max(1, totalSteps);
  assert.ok(jitterRate < 0.02, `8-way WASD tour jitter rate must be < 2%, got ${(jitterRate * 100).toFixed(2)}% (${sharpReversals}/${totalSteps})`);
});

test('v4.0.2 Lv.4+ barracks (recruitLv>=11) hires troops with small gem cost & smart preset disables rapid map bounce', () => {
  // 复现用户 Lv.13 + 兵营 Lv.4 (recruitLv=11，每只兵固定附带 2 钻) + 6/15 只有 6 个矿工
  assert.equal(A.DEFAULT_CONFIG.camp.allowGemHire, true);
  assert.equal(A.DEFAULT_CONFIG.chapterSwitch.harvestCycle, false);

  const errandsLv4 = P.evaluateCampErrands({
    shelterLv: 13,
    barracksLv: 4,
    weaponIdx: 14,
    storeLv: 1,
    mineLv: 1,
    inv: { wood: 1281, stone: 983, gold: 1571, gem: 156 },
    squad: new Array(6).fill({ t: 'worker' }),
    squadCap: 15,
    recruitLv: 11,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(errandsLv4.hasAny, true);
  assert.ok(errandsLv4.hirePlan, 'Must hire Lv.11 combat troops (shield/archer) when barracks>=4 and user has 156 gems');
  assert.ok(['archer', 'shield'].includes(errandsLv4.hirePlan.unitKey));

  // 老 smart 预设自动迁移：关闭高频空切，开启高阶兵营耗钻招兵
  const migrated = A.migrateSavedConfig(A.DEFAULT_CONFIG, {
    version: 28,
    presetMode: 'smart',
    chapterSwitch: { harvestCycle: true },
    camp: { allowGemHire: false }
  });
  assert.equal(migrated.chapterSwitch.harvestCycle, false);
  assert.equal(migrated.camp.allowGemHire, true);

  // v4.1.1: 14 营内 + 1 外派商队 = 15/15 满员时，绝不继续招兵死卡营地
  const fullWithAway = P.evaluateCampErrands({
    shelterLv: 14,
    barracksLv: 4,
    weaponIdx: 15,
    storeLv: 1,
    mineLv: 1,
    inv: { wood: 100, stone: 100, gold: 700, gem: 160 },
    squad: new Array(14).fill({ t: 'archer' }),
    squadCap: 15,
    awayTroops: 1,
    recruitLv: 11,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(fullWithAway.hirePlan, null);
  assert.equal(fullWithAway.hasAny, false);
});

test('v4.3.0 market pricing parity, floor protection, relic overflow & profit-optimal farming', () => {
  // 1. 市场编码与 12% 手续费严格对齐游戏源码 (sc=1200, cc=1e6)
  assert.equal(P.encodeMarketPrice('USDT', 0.09), null, 'USDT min is 0.10');
  assert.equal(P.encodeMarketPrice('USDT', 1.25), 125);
  assert.equal(P.computeMarketFee(125, 'USDT'), 15);
  assert.equal(P.computeMarketNet(125, 'USDT'), 110);

  assert.equal(P.encodeMarketPrice('BEM', 0.01), null, '0.01 BEM has 0.01 ceil fee -> net 0 must be rejected');
  assert.equal(P.encodeMarketPrice('BEM', 2.5), 250000000);
  assert.equal(P.computeMarketFee(250000000, 'BEM'), 30000000); // 0.30 BEM
  assert.equal(P.computeMarketNet(250000000, 'BEM'), 220000000); // 2.20 BEM

  // 2. 自动卖钻默认关闭，且严格扣除绑定钻 + 留底 + 防钓鱼低价保底
  assert.equal(A.DEFAULT_CONFIG.market.autoSellGem, false);
  assert.equal(A.DEFAULT_CONFIG.market.autoSellRelic, false);

  const gems = P.computeTradableGems(364, 98);
  assert.equal(gems.tradable, 266);
  assert.equal(gems.bound, 98);

  const ob = P.analyzeMarketOrderBook({
    token: 'BEM',
    bemUsd: 0.05,
    gemList: [
      { kind: 'gem', token: 'BEM', qty: 100, price: 100000000, mine: true }, // 忽略自己的单
      { kind: 'gem', token: 'BEM', qty: 200, price: 60000000, mine: false }, // 砸盘大单 0.003 BEM/钻 (200钻 >= 150 深度，测试保底托底)
      { kind: 'gem', token: 'BEM', qty: 100, price: 300000000, mine: false } // 正常价 0.03 BEM/钻
    ],
    relicList: [
      { kind: 'relic', token: 'BEM', item: 'fang', price: 1500000000, mine: false } // 15 BEM
    ],
    cardList: [
      { kind: 'card', token: 'BEM', item: 'e_frost', star: 2, price: 4000000000, mine: false } // 40 BEM
    ]
  });
  assert.equal(ob.gemLowestUnit, 0.003);

  // 钓鱼单 0.003 BEM/钻时，必须被 floorUnitPrice=0.02 死死托底，绝不贱卖！
  const clampedGem = P.planAutoGemListing({
    enabled: true,
    invGem: 364,
    gemBound: 98,
    marketCfg: {
      token: 'BEM',
      priceMode: 'follow_market',
      undercutPct: 1,
      floorUnitPrice: 0.02,
      fixedUnitPrice: 0.03,
      reserveGems: 80,
      batchQty: 100,
      maxListings: 10
    },
    myListingsCount: 0,
    marketRef: ob,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(clampedGem.shouldList, true);
  assert.equal(clampedGem.pricingSource, 'floor_clamped');
  assert.equal(clampedGem.rawPrice, 200000000); // 2.00 BEM (>= 100 * 0.02)
  assert.equal(clampedGem.qty, 100);

  // 小单税率陷阱拦截：0.02 BEM 实际税率 50% 必须被拦截
  const taxTrap = P.planAutoGemListing({
    enabled: true,
    invGem: 300,
    gemBound: 0,
    marketCfg: {
      token: 'BEM',
      priceMode: 'fixed',
      floorUnitPrice: 0.001,
      fixedUnitPrice: 0.002,
      reserveGems: 0,
      batchQty: 10, // 0.02 BEM -> fee 0.01 BEM (50%)
      maxListings: 10
    },
    myListingsCount: 0,
    marketRef: ob,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(taxTrap.shouldList, false);
  assert.equal(taxTrap.reason, 'high_fee_rounding_loss');

  // 3. 圣物满 5 层防溢出变现：只卖满 5 层的且有全服参考价的圣物
  const relicPlan = P.planAutoRelicListing({
    enabled: true,
    relics: { fang: 5, crit: 4, lantern: 5 }, // lantern 无参考单不瞎卖；crit 未满 5 不卖；fang 5/5 有 15 BEM 参考单 -> 挂 14.85 BEM
    marketCfg: { token: 'BEM', relicPolicy: 'overflow5', undercutPct: 1, floorRelicPrice: 1, maxListings: 10 },
    myListingsCount: 0,
    marketRef: ob,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(relicPlan.shouldList, true);
  assert.equal(relicPlan.item, 'fang');
  assert.equal(relicPlan.displayPrice, '14.85');

  // 4. 极品卡筛选：排除上阵、已挂单、VIP卡、外派中
  const sellCards = P.evaluateSellableCards({
    cards: [
      { i: 'c1', t: 'e_frost', s: 2 },
      { i: 'c2', t: 'e_frost', s: 2, v: 1 }, // VIP 不可卖
      { i: 'c3', t: 'e_lion', s: 1, sell: 1 }, // 已挂单
      { i: 'c4', t: 'e_storm', s: 3 } // 上阵中
    ],
    squad: [{ t: 'e_storm', c: 'c4' }],
    awayCardIds: [],
    marketRef: ob,
    token: 'BEM'
  });
  assert.equal(sellCards.length, 1);
  assert.equal(sellCards[0].id, 'c1');
  assert.equal(sellCards[0].marketRefDec, 40);

  // 5. 赚钱最优双图选图：即使已解锁戈壁(ch=2)和城池(ch=3)，profitOptimal 仍锁最低矿血双图(沙漠 0 ⇄ 草地 1)
  const profitMaps = P.resolveDefaultDayNightChapters({ shelterLv: 22, questMain: 60, currentCh: 3, profitOptimal: true });
  assert.equal(profitMaps.dayCh, 1);
  assert.equal(profitMaps.nightCh, 0);

  // 6. 可交易钻保护：开启 protectTradableGems 后，仅 0 绑定钻 + 266 可交易钻时，耗钻招兵/升级被安全拦截，不烧可交易钻！
  const protectOff = P.evaluateCampErrands({
    shelterLv: 14,
    barracksLv: 4,
    weaponIdx: 14,
    storeLv: 2,
    mineLv: 2,
    inv: { wood: 100, stone: 100, gold: 800, gem: 266 },
    gemBound: 0,
    protectTradableGems: true,
    squad: new Array(6).fill({ t: 'worker' }),
    squadCap: 15,
    recruitLv: 11,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(protectOff.hirePlan, null, 'Must not burn tradable gems on Lv.11 gem-cost troop hire when protectTradableGems is true');

  const withBound = P.evaluateCampErrands({
    shelterLv: 14,
    barracksLv: 4,
    weaponIdx: 14,
    storeLv: 2,
    mineLv: 2,
    inv: { wood: 100, stone: 100, gold: 800, gem: 266 },
    gemBound: 20,
    protectTradableGems: true,
    squad: new Array(6).fill({ t: 'worker' }),
    squadCap: 15,
    recruitLv: 11,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.ok(withBound.hirePlan, 'Should still spend bound gems (20 >= 2) to hire troops when protectTradableGems is true');
});

test('v4.3.1 real-time mode advisor & live market smart auto-calibration (1 BEM=$7, 0.0009 BEM/gem)', () => {
  // 1. 低等级无塔 -> 推荐智能冲级
  const earlyRec = P.recommendModeAndActions({
    shelterLv: 9,
    barracksLv: 3,
    workers: 6,
    unlockedCount: 2,
    invGem: 80,
    gemBound: 40,
    currentPresetMode: 'smart'
  });
  assert.equal(earlyRec.recommendedPreset, 'smart');
  assert.equal(earlyRec.alreadyOptimal, true);

  // 2. Lv.17 距市场 Lv.18 挂卖门槛还差 1 级 -> 推荐先「智能冲级」；达到 Lv.18 后 -> 推荐「赚钱打金」+ 变现提醒
  const lv17Rec = P.recommendModeAndActions({
    shelterLv: 17,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 3,
    invGem: 376,
    gemBound: 78,
    relics: { fang: 5 },
    currentPresetMode: 'goldfarm',
    marketCfg: { autoSellGem: true, autoSellRelic: false, protectTradableGems: true, reserveGems: 80, batchQty: 300 }
  });
  assert.equal(lv17Rec.recommendedPreset, 'smart');
  assert.equal(lv17Rec.alreadyOptimal, false);

  const lv18Rec = P.recommendModeAndActions({
    shelterLv: 18,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 3,
    invGem: 376,
    gemBound: 78,
    relics: { fang: 5 },
    currentPresetMode: 'smart',
    marketCfg: { autoSellGem: false, autoSellRelic: false, reserveGems: 80, batchQty: 300 }
  });
  assert.equal(lv18Rec.recommendedPreset, 'goldfarm');
  assert.equal(lv18Rec.alreadyOptimal, false);
  assert.ok(lv18Rec.actionTip && lv18Rec.actionTip.target === 'market');

  // 2b. 老家 < Lv.18 时直接拦截挂单返回 sell_lv（绝不每 2 秒向服务端报错刷屏）
  const blockedSellLv = P.planAutoGemListing({
    enabled: true,
    shelterLv: 17,
    invGem: 376,
    gemBound: 78,
    marketCfg: { token: 'BEM', floorUnitPrice: 0.0007, fixedUnitPrice: 0.0009, reserveGems: 0, batchQty: 300, maxListings: 10 },
    myListingsCount: 0,
    marketRef: { gemLowestUnit: 0.0009 }
  });
  assert.equal(blockedSellLv.shouldList, false);
  assert.equal(blockedSellLv.reason, 'sell_lv');

  // 2c. 饱食充裕(90)且急缺木头升老家时，优先采木头而非跑 40m 追食物木箱 crate
  const needWeights = P.computeUpgradeNeedWeights(
    { inv: { wood: 400, stone: 150, gold: 2000, gem: 300 }, shelterLv: 17, barracksLv: 5, weaponIdx: 16, storeLv: 4, mineLv: 3 },
    { shelter: true }
  );
  const pickDeficit = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'crate', x: 0, z: 22, alive: true }, // 10m
      { id: 2, kind: 'rock', x: 0, z: 25, alive: true } // 13m, 急缺石头
    ],
    food: 90,
    hungerThreshold: 38,
    needWeights
  });
  assert.equal(pickDeficit?.kind, 'rock', 'When well-fed & short on stone for Lv.18, prioritize needed rock over food crate');

  // 2d. 旧版卡死在 95% 的修墙线迁移自动回落至 60%
  const decayedCfg = A.migrateSavedConfig(A.DEFAULT_CONFIG, {
    version: 32,
    presetMode: 'smart',
    wall: { repairThresholdPct: 0.95 }
  });
  assert.equal(decayedCfg.wall.repairThresholdPct, 0.6);

  // 2e. v4.3.3: 冲级模式(preferUpgradeMats=true)不缺钻却缺木/石时，绝不丢下脚边木石去满图追 50m 外的钻矿；打金模式(false)照常追钻
  const smartPickMat = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'gem', x: 42, z: 42, alive: true }, // 51m 远钻矿
      { id: 2, kind: 'tree', x: 3, z: 16, alive: true }, // 5m 急缺木头
      { id: 3, kind: 'rock', x: 8, z: 20, alive: true } // 11m 急缺石头
    ],
    food: 90,
    hungerThreshold: 38,
    needWeights,
    preferUpgradeMats: true
  });
  assert.ok(['tree', 'rock'].includes(smartPickMat?.kind), 'Smart mode must prioritize needed wood/stone over distant gem when gems are abundant');

  const goldfarmPickGem = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'gem', x: 42, z: 42, alive: true },
      { id: 2, kind: 'tree', x: 3, z: 16, alive: true }
    ],
    food: 90,
    hungerThreshold: 38,
    needWeights,
    preferUpgradeMats: false
  });
  assert.equal(goldfarmPickGem?.kind, 'gem', 'Goldfarm mode still prioritizes gem nodes across the map');

  // 冲级模式下如果升级本身真缺钻 (needWeights.gem > 0)，钻矿依然高优
  const needGemWeights = { wood: 10, stone: 10, gold: 0, gem: 15 };
  const smartNeedGem = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'gem', x: 30, z: 30, alive: true },
      { id: 2, kind: 'tree', x: 3, z: 16, alive: true }
    ],
    food: 90,
    hungerThreshold: 38,
    needWeights: needGemWeights,
    preferUpgradeMats: true
  });
  assert.equal(smartNeedGem?.kind, 'gem', 'Smart mode still prioritizes gem when gems are actually needed for upgrade');

  // 3. 按真实市价 (1 BEM=$7, 0.0009 BEM/钻) 一键校准参数：保底 ~0.00072, 每单 350 钻 (0.315 BEM, 税率 <= 16%)
  const cal = P.computeSmartMarketDefaults({ gemLowestUnit: 0.0009, bemUsd: 7 }, 'BEM');
  assert.equal(cal.floorUnitPrice, 0.00072);
  assert.equal(cal.fixedUnitPrice, 0.0009);
  assert.equal(cal.batchQty, 350);
  assert.equal(cal.floorRelicPrice, 0.14);

  // 验证按校准参数挂单 100% 通过 12% 手续费防损耗校验
  const plan = P.planAutoGemListing({
    enabled: true,
    invGem: 500,
    gemBound: 50,
    marketCfg: cal,
    myListingsCount: 0,
    marketRef: { gemLowestUnit: 0.0009 },
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(plan.shouldList, true);
  assert.equal(plan.qty, 350);
  assert.equal(plan.displayPrice, '0.32'); // 0% 平价排队防互卷: 350 * 0.0009 = 0.315 -> 0.32 BEM
});

test('v4.4.0 gold-drain fixes (mine fast-track & hire gold reserve) + reprice + oasis + caravan rob + world boss', () => {
  // 1. 严重落后的低价金矿场 (Lv.3 -> Lv.4, 仅需 112 木 23 金) 不再被 Lv.18 老家 (2340 木 1053 金) 永久饿死！
  const mineFast = P.planCampUpgrades(
    { inv: { wood: 473, stone: 152, gold: 800, gem: 300 }, shelterLv: 17, barracksLv: 5, weaponIdx: 16, storeLv: 4, mineLv: 3 },
    { shelter: true, barracks: true, weapon: true, store: true, mine: true }
  );
  assert.equal(mineFast.action, 'mine', 'Severely lagging cheap gold mine must fast-track ahead of expensive Lv.18 shelter');

  // 2. 兵力已健康 (>=65% 且 >=6 战斗兵) 且矿工已满额(6名)且老家正在攒 1053 金币时，招兵不再抢走升级金币！
  const squadHealthy = [
    ...new Array(6).fill({ t: 'worker' }),
    ...new Array(6).fill({ t: 'shield' }),
    ...new Array(4).fill({ t: 'archer' })
  ]; // 16/21 (10 combat >= 65% of 15)
  const reserveGoldErrands = P.evaluateCampErrands({
    shelterLv: 17,
    barracksLv: 5,
    weaponIdx: 16,
    storeLv: 4,
    mineLv: 5, // 金矿不落后
    inv: { wood: 400, stone: 400, gold: 850, gem: 300 }, // 850 金币 < 1053 (老家升 Lv.18 缺金币)
    squad: squadHealthy,
    squadCap: 21,
    recruitLv: 14,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(reserveGoldErrands.hirePlan, null, 'Must reserve upgrade gold instead of burning 150-200g per luxury troop when squad is healthy');

  // 2b. v4.4.1: Lv.18 且在营 4 名矿工（另 2 名可能派去极品矿绿洲）时：一方面自动补矿工到 6 名，另一方面推荐条不再误判为缺矿工而是直接推荐「💰 赚钱打金」
  const lv18FourMiners = P.recommendModeAndActions({
    shelterLv: 18,
    barracksLv: 5,
    workers: 4,
    unlockedCount: 3,
    invGem: 350,
    gemBound: 50,
    currentPresetMode: 'smart'
  });
  assert.equal(lv18FourMiners.recommendedPreset, 'goldfarm');

  const hire5thWorker = P.planSmartHiring({
    barracksLv: 5,
    shelterLv: 18,
    squad: [...new Array(4).fill({ t: 'worker' }), ...new Array(11).fill({ t: 'shield' })],
    squadCap: 21,
    inv: { gold: 300, gem: 50 },
    recruitLv: 14,
    allowGemHire: true
  });
  assert.equal(hire5thWorker?.unitKey, 'worker', 'Lv.18 with squadCap=21 must auto-hire 5th & 6th worker');

  // 3. 防压价自动撤单重挂：超时 >= 15 分钟且被对手压价 -> 触发撤单重挂；低于保底价则死守不撤
  const now = 2_000_000;
  const repriceYes = P.planMarketReprice({
    enabled: true,
    myListings: [{ id: 'l1', kind: 'gem', token: 'BEM', qty: 350, price: 35000000, status: 'open', at: now - 20 * 60000 }], // 0.35 BEM (0.001/钻)
    marketRef: { gemLowestUnit: 0.0009 }, // 对手压到 0.0009/钻
    marketCfg: { token: 'BEM', floorUnitPrice: 0.00072, undercutPct: 1, repriceMinAgeMs: 15 * 60000 },
    nowMs: now,
    lastRepriceAtMs: 0
  });
  assert.equal(repriceYes.shouldReprice, true);
  assert.equal(repriceYes.cancelId, 'l1');

  const repriceFloorGuard = P.planMarketReprice({
    enabled: true,
    myListings: [{ id: 'l2', kind: 'gem', token: 'BEM', qty: 350, price: 26000000, status: 'open', at: now - 20 * 60000 }], // ~0.000743/钻
    marketRef: { gemLowestUnit: 0.0004 }, // 恶意砸盘
    marketCfg: { token: 'BEM', floorUnitPrice: 0.00074, undercutPct: 1, repriceMinAgeMs: 15 * 60000 },
    nowMs: now,
    lastRepriceAtMs: 0
  });
  assert.equal(repriceFloorGuard.shouldReprice, false, 'Must never cancel & relist below floor price');

  // 4. 空闲极品矿绿洲自动占领（优先高等级 + 派闲置矿工吃 3 倍速，同时留 >=4 名矿工在家）
  const oa = P.selectBestGemOasis({
    oases: [
      { id: 1, kind: 'gold', lv: 3, x: 10, y: 10, holder: null },
      { id: 2, kind: 'gem', lv: 1, x: 12, y: 12, holder: null },
      { id: 3, kind: 'gem', lv: 3, x: 25, y: 25, holder: null }
    ],
    marches: [],
    myCity: { x: 10, y: 10 },
    myId: 'me',
    squad: [...new Array(6).fill({ t: 'worker' }), { t: 'archer' }]
  });
  assert.equal(oa.ok, true);
  assert.equal(oa.oasis.id, 3);
  assert.equal(oa.army[0].t, 'worker');
  assert.equal(oa.army[0].n, 2);

  // 5. 每日 3 次截商队：挑赶得上且携带钻最多的敌方商队，绝不截盟友或赶不上的
  const rob = P.selectRobbableCaravan({
    marches: [
      { id: 'c_ally', kind: 'caravan', state: 'move', userId: 'u1', allianceId: 'a1', toX: 12, toY: 12, arriveAt: now + 60000, goods: { gem: 10 } },
      { id: 'c_far', kind: 'caravan', state: 'move', userId: 'u2', allianceId: 'a2', toX: 90, toY: 90, arriveAt: now + 15000, goods: { gem: 12 } },
      { id: 'c_ok', kind: 'caravan', state: 'move', userId: 'u3', allianceId: 'a3', toX: 20, toY: 20, arriveAt: now + 45000, goods: { gem: 8, gold: 400 } }
    ],
    myCity: { x: 10, y: 10 },
    myId: 'me',
    myAllianceId: 'a1',
    dayStats: { rob: 1, robMax: 3 },
    shelterLv: 17,
    nowMs: now
  });
  assert.equal(rob.ok, true);
  assert.equal(rob.march.id, 'c_ok');
  assert.equal(rob.estGemSteal, 3);

  // 6. 世界首领存活 + 有次数 -> 自动进场拿极品矿与圣物
  const wb = P.evaluateWorldBossParticipation({
    wbossData: { wboss: { state: 'live', hp: 50000, max: 100000 }, left: 2, perDay: 3 },
    phase: 'day',
    down: false,
    arena: null,
    heroHpPct: 0.95,
    combatAllies: 10
  });
  assert.equal(wb.shouldFight, true);
  assert.equal(wb.arg.id, 'world');

  // 7. v4.4.2: Lv.18+ 赚钱打金模式 (goldfarm) 连绑定钻也一并省下攒 850 钻 20 连抽洗卡，且默认关闭无收益普通大怪
  const gfCfg = A.applyPresetToConfig(JSON.parse(JSON.stringify(A.DEFAULT_CONFIG)), 'goldfarm');
  assert.equal(gfCfg.world.bossMode, 'off');
  assert.equal(gfCfg.market.protectTradableGems, true);

  const lv18Goldfarm = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 6,
    weaponIdx: 17,
    storeLv: 4,
    mineLv: 5,
    inv: { wood: 4000, stone: 4000, gold: 4000, gem: 200 },
    gemBound: 100,
    protectTradableGems: true,
    presetMode: 'goldfarm',
    squad: [...new Array(6).fill({ t: 'worker' }), ...new Array(12).fill({ t: 'shield' })],
    squadCap: 21,
    recruitLv: 17,
    workers: 6,
    minersOut: true,
    campCfg: gfCfg.camp
  });
  // 升 Lv.19 老家需要 28 钻 -> 拦截！但仓库 Lv.4->5 (不耗钻，只花木/石/金) 依然可以免费升！
  assert.notEqual(lv18Goldfarm.upgradePlan?.action, 'shelter');
  assert.equal(lv18Goldfarm.upgradePlan?.action, 'store');

  // 8. v4.5.0: 赚钱打金模式 (goldfarm) 自动扩编无敌矿工至 squadCap - 3 (21 人口 -> 18 名矿工)，满额后绝不误招耗钻战斗兵
  const gfMinersExpand = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 6,
    weaponIdx: 17,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 100, stone: 100, gold: 400, gem: 163 },
    gemBound: 4,
    protectTradableGems: true,
    presetMode: 'goldfarm',
    squad: [...new Array(15).fill({ t: 'worker' }), ...new Array(3).fill({ t: 'shield' })], // 18/21 -> 应继续补至 18 矿工！
    squadCap: 21,
    recruitLv: 17,
    workers: 15,
    minersOut: true,
    campCfg: gfCfg.camp
  });
  assert.equal(gfMinersExpand.hirePlan?.unitKey, 'worker', 'Goldfarm must expand invincible miners up to 18/21 (leaving 3 combat slots)');

  const gfMinersFull = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 6,
    weaponIdx: 17,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 100, stone: 100, gold: 400, gem: 163 },
    gemBound: 0,
    protectTradableGems: true,
    presetMode: 'goldfarm',
    squad: [...new Array(18).fill({ t: 'worker' }), ...new Array(2).fill({ t: 'shield' })], // 20/21, 矿工已达 18/18 上限
    squadCap: 21,
    recruitLv: 17,
    workers: 18,
    minersOut: true,
    campCfg: gfCfg.camp
  });
  assert.equal(gfMinersFull.hirePlan, null, 'Once 18 miners are full, must NOT burn tradable gems on extra combat troops');

  // 9. v4.5.0: 打金模式优先扫可交易钻(gem)胜过 45m 远金箱(chest) + 7 钻清光提前 6s 预回营 + USDT 一键填参甜点 200 钻
  const gfGemOverFarChest = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'chest', x: 0, z: 56, alive: true }, // 44m 远金宝箱（绑定钻）
      { id: 2, kind: 'gem', x: 10, z: 32, alive: true } // 22m 可交易钻
    ],
    food: 95,
    preferTradableGems: true
  });
  assert.equal(gfGemOverFarChest?.kind, 'gem', 'Goldfarm must prioritize tradable gem over distant bound-gem chest');

  const preReturn = P.planHarvestResetCycle({
    enabled: true,
    unlockedCount: 3,
    phase: 'day',
    left: 45,
    ch: 1,
    dayCh: 1,
    nightCh: 0,
    inCamp: false,
    nodes: [{ id: 1, kind: 'chest', x: 40, z: 40, alive: true }], // 7 钻已清光，只剩 1 角落金箱
    nowMs: 100000,
    lastCycleAtMs: 90000, // 距 14s 冷却还剩 4s (<= 6.5s) -> 提前回营！
    cooldownMs: 14000,
    gemsOnly: true,
    minLeftSec: 12,
    canTravelFn: () => true
  });
  assert.equal(preReturn.shouldCycle, true);
  assert.equal(preReturn.needReturnCamp, true);
  assert.equal(preReturn.preReturning, true);

  const usdtSmart = P.computeSmartMarketDefaults({ gemLowestUnit: 0.003875, bemUsd: 7 }, 'USDT');
  assert.equal(usdtSmart.batchQty, 200, 'USDT smart default should target ~200 gems (11.7% tax sweet spot)');
});

test('v4.6.0 full-auto lifecycle (auto->smart->goldfarm), dynamic market selector & archer-first wall defense', () => {
  // 1. 一条龙动态阶段切换：Lv.17 保持 smart 冲级，达 Lv.18+双图+4矿工 自动转 goldfarm 打金
  const pre18 = P.resolveEffectivePreset({
    presetMode: 'auto',
    shelterLv: 17,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 3
  });
  assert.equal(pre18.effectiveMode, 'smart');
  assert.equal(pre18.stageTag, 'goldfarm_prep');

  const at18 = P.resolveEffectivePreset({
    presetMode: 'auto',
    shelterLv: 18,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 3
  });
  assert.equal(at18.effectiveMode, 'goldfarm');
  assert.equal(at18.stageTag, 'goldfarm_live');

  // 2. 全动态市场校准：严格锁定当前币种（默认 USDT，不因 BEM 有价无市而擅自切币种）且内置反钓鱼硬底线
  const dynUsdt = P.computeDynamicMarketConfig({
    orderBook: { gemLowestUnit: 0.003, bemUsd: 7 },
    bemUsd: 7,
    currentCfg: { token: 'USDT' }
  });
  assert.equal(dynUsdt.token, 'USDT');
  assert.equal(dynUsdt.autoSellGem, true);
  assert.equal(dynUsdt.autoSellRelic, true);
  assert.equal(dynUsdt.autoReprice, true);
  assert.equal(dynUsdt.protectTradableGems, true);
  assert.equal(dynUsdt.reserveGems, 0);
  assert.equal(dynUsdt.batchQty, 250, 'At 0.003 USDT/gem, 250 gems = 0.75 USDT (exact 12% fee)');
  assert.ok(dynUsdt.floorUnitPrice >= 0.002);

  const dynAntiBait = P.computeDynamicMarketConfig({
    orderBook: { gemLowestUnit: 0.0001, bemUsd: 7 }, // 极端钓鱼低价单
    bemUsd: 7,
    currentCfg: { token: 'USDT' }
  });
  assert.equal(dynAntiBait.token, 'USDT');
  assert.equal(dynAntiBait.floorUnitPrice, 0.0004, 'Anti-phishing hard floor must clamp USDT >= 0.0004');

  const dynBem = P.computeDynamicMarketConfig({
    orderBook: { gemLowestUnit: 0.0007, bemUsd: 7 },
    bemUsd: 7,
    currentCfg: { token: 'BEM' }
  });
  assert.equal(dynBem.token, 'BEM', 'Must respect user-selected BEM without flipping');
  assert.ok(dynBem.floorUnitPrice >= 0.0003);

  // 3. 守城招兵重构：不批量招白色盾卫/近战刺客，主力战斗位全招 11m 射程弩手（盾卫最多 1~2 只）
  const squadAfterCore = [
    ...new Array(4).fill({ t: 'worker' }),
    ...new Array(4).fill({ t: 'archer' }),
    { t: 'shield' }
  ];
  const nextHire = P.planSmartHiring({
    shelterLv: 10,
    barracksLv: 5,
    squad: squadAfterCore,
    squadCap: 12,
    inv: { gold: 999, gem: 50 },
    recruitLv: 8,
    allowGemHire: true,
    presetMode: 'smart'
  });
  assert.equal(nextHire?.unitKey, 'archer', 'After 1 shield tank in 8 combat slots, must fill remaining slots with 11m archers (no more shields or melee assassins)');

  // 4. v4.6.3 打金模式到达 Lv.18+ 硬锁老家不升级（即使木石金钻都充裕也绝不升 Lv.19/20 烧钻）
  const gfLockedShelter = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 5,
    weaponIdx: 18,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 9999, stone: 9999, gold: 9999, gem: 200 },
    gemBound: 0,
    protectTradableGems: false, // 即使关闭保护也绝不升 Lv.19
    squad: new Array(18).fill({ t: 'worker' }),
    squadCap: 21,
    recruitLv: 14,
    workers: 18,
    minersOut: true,
    presetMode: 'goldfarm',
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.notEqual(gfLockedShelter.upgradePlan?.action, 'shelter', 'Goldfarm at Lv.18+ must hard-lock shelter upgrade to prevent burning gems on Lv.19/20');
});

test('v5.0.0 100x efficiency suite: exact Held-Karp gem TSP, outlier pruning, drive-by crate haste, ranged weapon lock & safe snipe', () => {
  // 1. Held-Karp TSP 精确最短环路：比贪心选点显著缩短总跑图距离，且主动避开已被矿工围挖的钻矿
  const gems = [
    { id: 1, kind: 'gem', x: 35, z: 10, alive: true },
    { id: 2, kind: 'gem', x: 42, z: -25, alive: true },
    { id: 3, kind: 'gem', x: 15, z: -45, alive: true },
    { id: 4, kind: 'gem', x: -35, z: -30, alive: true },
    { id: 5, kind: 'gem', x: -40, z: 15, alive: true },
    { id: 6, kind: 'gem', x: -10, z: 42, alive: true },
    { id: 7, kind: 'gem', x: 20, z: 38, alive: true }
  ];
  const tour = P.planOptimalGemTour({
    hero: { x: 0, z: 8 },
    gemNodes: gems,
    workerNodes: new Set([1]), // 矿工正在挖 #1，主角避开不撞车
    heroSpeed: 8.64,
    mineSecPerGem: 1.2,
    canCycleNow: false
  });
  assert.ok(tour.nextGem && tour.nextGem.id !== 1, 'TSP should skip gem currently mined by worker');
  assert.equal(tour.tourCount, 6);
  assert.ok(tour.tourDist <= 300, `Expected compact TSP loop <=300m, got ${tour.tourDist}m`);

  // 2. 孤钻边际收益剪枝：仅剩 1 颗 74m 远角孤钻且可切图重刷时，果断放弃回营秒刷 7 颗新钻！
  const pruneRes = P.planOptimalGemTour({
    hero: { x: 10, z: 10 },
    gemNodes: [{ id: 99, kind: 'gem', x: -55, z: -55, alive: true }],
    heroSpeed: 8.64,
    mineSecPerGem: 1.6,
    canCycleNow: true
  });
  assert.equal(pruneRes.shouldAbortToCycle, true, 'Must abort lone 74m outlier gem to reset fresh 7-gem map');

  // 3. 顺路 4.2m 秒破木箱白嫖 haste 1.4x 疾风加速
  const driveBy = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 10, kind: 'crate', x: 2, z: 14, alive: true }, // 2.8m 顺路木箱
      { id: 11, kind: 'gem', x: 35, z: 25, alive: true }
    ],
    food: 95,
    preferTradableGems: true
  });
  assert.equal(driveBy?.kind, 'crate', 'Should smash <=4.2m crate in 1 swing for haste potion & food');

  // 4. 远程武器永久锁：打金阶段手握 #17 反曲弓(15m多箭) 时绝不再误升近战 #19 巨斧，仓库/金矿满 Lv.5 也不再折腾回营
  const rangedLock = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 5,
    weaponIdx: 17, // #17 反曲弓
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 9999, stone: 9999, gold: 9999, gem: 200 },
    gemBound: 100,
    protectTradableGems: true,
    squad: new Array(18).fill({ t: 'worker' }),
    squadCap: 21,
    awayTroops: 3,
    recruitLv: 14,
    workers: 18,
    minersOut: true,
    presetMode: 'goldfarm',
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(rangedLock.upgradePlan?.action, null, 'Goldfarm at Lv.18 with #17 Recurve Bow and Lv.5 store/mine must lock upgrades & stay farming');

  // 5. 远程主角守夜安全狙击站位：离墙根退回营内安全圈，不贴 7.75m 挨吐口水
  const snipePt = P.planWallInterceptPoint({ x: 0, z: 10.0, radius: 0.5 }, { range: 15, reach: 2.2 });
  assert.equal(snipePt.reachable, true);
  assert.ok(Math.hypot(snipePt.point.x, snipePt.point.z) <= 5.0, 'Ranged hero should snipe from safe interior radius, not hug 7.75m wall');

  // 6. v5.1.0 Lv.20+ 误拿近战 #19 巨斧时，特批用绑定钻优先跃迁到 #21 连弩（绝不烧可交易钻）
  const escapeToRepeater = P.evaluateCampErrands({
    shelterLv: 20,
    barracksLv: 5,
    weaponIdx: 19, // 近战巨斧
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 2000, stone: 500, gold: 1500, gem: 80 },
    gemBound: 30, // 30 绑定钻 >= 24 (升 #20 毒刃)
    protectTradableGems: true,
    squad: new Array(17).fill({ t: 'worker' }),
    squadCap: 21,
    awayTroops: 4,
    recruitLv: 14,
    workers: 17,
    minersOut: true,
    presetMode: 'goldfarm',
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(escapeToRepeater.upgradePlan?.action, 'weapon', 'Lv.20 stuck on melee #19 Greataxe should use bound gems to climb toward #21 Repeater');

  // 7. v5.1.0 3 大核心加速圣物未满 5 层前，22m 内顺路金宝箱必抓
  const coreRelicChest = P.selectGatherTarget({
    hero: { x: 0, z: 10 },
    nodes: [
      { id: 20, kind: 'chest', x: 0, z: 28, alive: true }, // 18m <= 22m
      { id: 21, kind: 'gem', x: 35, z: 35, alive: true }
    ],
    food: 95,
    preferTradableGems: true,
    needCoreRelics: true
  });
  assert.equal(coreRelicChest?.kind, 'chest', 'Should grab <=22m chest while boots/magnet/feather relics are under Lv.5');
});

test('v5.2.0 anti-self-undercutting market: 0% price-match equilibrium, 150-gem depth filter & stampede guard', () => {
  // 1. 深度过滤零头单：前面 60 钻@0.0030 + 76 钻@0.003158 合计仅 136 钻 (<150)，真实深度参考价应落在第 3 档 0.00320！
  const liveLikeBook = P.analyzeMarketOrderBook({
    gemList: [
      { kind: 'gem', token: 'USDT', qty: 60, price: 18, mine: false, seller: 'dust1' }, // 0.003000
      { kind: 'gem', token: 'USDT', qty: 76, price: 24, mine: false, seller: 'dust2' }, // 0.003158
      { kind: 'gem', token: 'USDT', qty: 100, price: 32, mine: false, seller: 'real1' }, // 0.003200 (cum 236 >= 150)
      { kind: 'gem', token: 'USDT', qty: 200, price: 66, mine: false, seller: 'real2' }  // 0.003300
    ],
    token: 'USDT',
    bemUsd: 7
  });
  assert.equal(liveLikeBook.gemLowestUnit, 0.003);
  assert.equal(liveLikeBook.gemDepthRefUnit, 0.0032, 'Depth ref must skip <150 gem dust orders and anchor to 0.0032');

  // 2. 全员默认 0% 平价排队：动态市场配置必须返回 undercutPct === 0，且不会把 0 误当成 falsy 变成 1%
  const dyn = P.computeDynamicMarketConfig({ orderBook: liveLikeBook, bemUsd: 7, currentCfg: { token: 'USDT' } });
  assert.equal(dyn.undercutPct, 0);
  assert.equal(dyn.repriceMinAgeMin, 15);
  assert.equal(dyn.fixedUnitPrice, 0.0032);

  // 3. 10 个同插件号依次挂单：全部严格停在 0.0032 平价排队，绝不触发互相压价或撤单重挂！
  const listA = P.planAutoGemListing({
    enabled: true,
    shelterLv: 18,
    invGem: 300,
    gemBound: 0,
    marketCfg: dyn,
    myListingsCount: 0,
    marketRef: liveLikeBook,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(listA.shouldList, true);
  assert.equal(Number(listA.unitPrice.toFixed(4)), 0.0032, 'Must match 0.0032 at 0% undercut without slashing');

  const noSelfSpiral = P.planMarketReprice({
    enabled: true,
    myListings: [{ id: 'a1', kind: 'gem', token: 'USDT', qty: 250, price: 80, status: 'open', at: 0 }], // 0.00320
    marketRef: liveLikeBook, // 第 1 名有 60 钻 0.0030，但真实深度仍在 0.00320
    marketCfg: { ...dyn, repriceMinAgeMs: 15 * 60000 },
    nowMs: 2_000_000,
    lastRepriceAtMs: 0
  });
  assert.equal(noSelfSpiral.shouldReprice, false, 'Must NOT cancel & reprice when dust order is lower but real depth stays at 0.0032');
});

test('v5.2.2 inactive-space rAF keepalive: passive when native active, rescues stalled rAF without double-firing', () => {
  let fakeNow = 1000;
  let nextNativeId = 1;
  const nativeQueue = new Map();
  let intervalFn = null;
  let intervalCleared = false;

  const fakeWin = {
    performance: { now: () => fakeNow },
    requestAnimationFrame(cb) {
      const id = nextNativeId++;
      nativeQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      nativeQueue.delete(id);
    },
    setInterval(fn) {
      intervalFn = fn;
      intervalCleared = false;
      return 99;
    },
    clearInterval() {
      intervalFn = null;
      intervalCleared = true;
    }
  };

  const ctrl = A.installRafKeepAlive(fakeWin);
  assert.ok(ctrl);

  // 1. 前台正常原生 rAF 活跃：fallback 绝不介入，回调严格只跑 1 次
  let calls = 0;
  fakeWin.requestAnimationFrame(() => { calls++; });
  fakeNow += 16;
  intervalFn?.();
  assert.equal(calls, 0, 'Fallback must stay passive while native rAF is recent (<110ms)');
  assert.equal(ctrl.fallbackTicks, 0);
  for (const [id, cb] of Array.from(nativeQueue.entries())) {
    nativeQueue.delete(id);
    cb(fakeNow);
  }
  assert.equal(calls, 1);

  // 2. 切到非活动 Space 后原生 rAF 停帧超过 110ms：保活泵按真实墙钟接管，且取消原生句柄绝不重复触发
  let rescued = 0;
  let rescuedTs = 0;
  const h = fakeWin.requestAnimationFrame((ts) => { rescued++; rescuedTs = ts; });
  assert.equal(typeof h, 'number');
  fakeNow += 150;
  intervalFn?.();
  assert.equal(rescued, 1, 'Stalled rAF callback must be rescued by keepalive pump');
  assert.equal(rescuedTs, fakeNow);
  assert.equal(ctrl.fallbackTicks, 1);
  assert.equal(nativeQueue.size, 0, 'Native rAF handle must be canceled to prevent duplicate firing');

  // 3. cancelAnimationFrame 取消待执行回调后，即使停帧也不触发
  let canceledRan = 0;
  const h2 = fakeWin.requestAnimationFrame(() => { canceledRan++; });
  fakeWin.cancelAnimationFrame(h2);
  fakeNow += 200;
  intervalFn?.();
  assert.equal(canceledRan, 0);
  assert.equal(intervalCleared, true);
});

test('v5.2.3 empty orderbook guard: follow_market auto-list refuses to dump or overprice on transient empty book', () => {
  const emptyBook = P.analyzeMarketOrderBook({ gemList: [], token: 'USDT', bemUsd: 7 });
  assert.equal(emptyBook.gemLowestUnit, null);
  assert.equal(emptyBook.gemDepthRefUnit, null);

  const autoBlocked = P.planAutoGemListing({
    enabled: true,
    manual: false,
    shelterLv: 20,
    invGem: 300,
    gemBound: 0,
    marketCfg: {
      token: 'USDT',
      priceMode: 'follow_market',
      floorUnitPrice: 0.002,
      fixedUnitPrice: 0.006,
      batchQty: 150,
      reserveGems: 0,
      undercutPct: 0,
      maxListings: 10
    },
    myListingsCount: 0,
    marketRef: emptyBook,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(autoBlocked.shouldList, false);
  assert.equal(autoBlocked.reason, 'no_market_ref');
});

test('v5.2.5 dusk double-bounce guard: allowNightGather stays in nightCh when left<=10s instead of bouncing to dayCh and back', () => {
  const res = P.planChapterAndNightTransition({
    seamlessMode: true,
    allowNightGather: true,
    phase: 'day',
    left: 4,
    ch: 0,
    inCamp: true,
    wallsUp: true,
    hero: { x: 0, z: 2 },
    speed: F.HERO_BASE_SPEED,
    dayCh: 1,
    nightCh: 0,
    duskSwitched: false,
    seamlessBufferSec: 2.5,
    canTravelFn: () => true
  });
  assert.equal(res.travelTo, null, 'Must NOT bounce from Desert(0) to Grass(1) with only 4s left before night');
  assert.equal(res.needReturnCamp, false);
});

test('v6.0.0 two-mode architecture: smart (升级) never locks at Lv.18, goldfarm (打金) auto-transitions prep->live & migrates legacy modes', () => {
  // 1. 升级模式 (smart)：即使已达 Lv.20+双图+10矿工，仍保持 smart 全力冲级，绝不自动切打金锁级
  const smart20 = P.resolveEffectivePreset({
    presetMode: 'smart',
    shelterLv: 20,
    barracksLv: 6,
    workers: 10,
    unlockedCount: 4
  });
  assert.equal(smart20.effectiveMode, 'smart');
  assert.equal(smart20.isAutoManaged, false);
  assert.equal(smart20.stageTag, 'smart');

  // 2. 打金模式 (goldfarm)：Lv.17 处于起号期 goldfarm_prep (effectiveMode=smart)，Lv.18+ 自动转入 goldfarm_live
  const gfPrep = P.resolveEffectivePreset({
    presetMode: 'goldfarm',
    shelterLv: 17,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 3
  });
  assert.equal(gfPrep.effectiveMode, 'smart');
  assert.equal(gfPrep.isAutoManaged, true);
  assert.equal(gfPrep.stageTag, 'goldfarm_prep');

  const gfLive = P.resolveEffectivePreset({
    presetMode: 'goldfarm',
    shelterLv: 18,
    barracksLv: 5,
    workers: 6,
    unlockedCount: 2
  });
  assert.equal(gfLive.effectiveMode, 'goldfarm');
  assert.equal(gfLive.isAutoManaged, true);
  assert.equal(gfLive.stageTag, 'goldfarm_live');

  // 3. 旧模式平滑迁移：assist -> smart，auto -> goldfarm
  const legacyAssist = P.resolveEffectivePreset({
    presetMode: 'assist',
    shelterLv: 20,
    barracksLv: 6,
    workers: 8,
    unlockedCount: 3
  });
  assert.equal(legacyAssist.effectiveMode, 'smart');
  assert.equal(legacyAssist.stageTag, 'smart');
});

test('v6.1.0 smart mode scales miners to ~40% (17->11 at Lv.24 cap 27) while goldfarm preserves all miners', () => {
  const squad17Workers = [
    ...new Array(17).fill({ t: 'worker' }),
    ...new Array(6).fill({ t: 'archer' })
  ];
  const smartErrands = P.evaluateCampErrands({
    shelterLv: 24,
    barracksLv: 6,
    weaponIdx: 21,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 100, stone: 100, gold: 100, gem: 0 },
    squad: squad17Workers,
    squadCap: 27,
    workers: 17,
    minersOut: true,
    presetMode: 'smart',
    allowDismissExcessWorkers: true
  });
  assert.equal(smartErrands.dismissExcessWorker, true);
  assert.equal(smartErrands.targetWorkers, 11);
  assert.equal(smartErrands.excessWorkers, 6);
  assert.equal(smartErrands.shouldReturnFromField, true);

  const gfErrands = P.evaluateCampErrands({
    shelterLv: 24,
    barracksLv: 6,
    weaponIdx: 21,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 100, stone: 100, gold: 100, gem: 0 },
    squad: squad17Workers,
    squadCap: 27,
    workers: 17,
    minersOut: true,
    presetMode: 'goldfarm',
    allowDismissExcessWorkers: false
  });
  assert.equal(gfErrands.dismissExcessWorker, false);
});

test('v6.1.1 universal ranged-weapon guard: never strands in melee on any mode, allows leapfrog when full cost affordable', () => {
  // 1. 当前手握 #23 霜之矛(近战)，放行升 #24 风暴弓(远程)
  assert.equal(
    P.canForgeWeaponSafely({ weaponIdx: 23, shelterLv: 24, inv: { gold: 99999, stone: 9999, gem: 999 }, presetMode: 'smart' }),
    true
  );
  // 2. 拿到 #24 风暴弓(远程)在 Lv.24 时，绝不退化成 #25 熔岩锤(近战)（因为下一把远程 #26 需要 Lv.25）
  assert.equal(
    P.canForgeWeaponSafely({ weaponIdx: 24, shelterLv: 24, inv: { gold: 99999, stone: 9999, gem: 999 }, presetMode: 'smart' }),
    false
  );
  // 3. 手握 #21 连弩(远程)在 Lv.24，如果资源只够锻 #22 烈焰弯刀但不够一口气直达 #24 风暴弓 -> 严禁锻造卡死在近战！
  const c22 = F.weaponCost(22);
  assert.equal(
    P.canForgeWeaponSafely({ weaponIdx: 21, shelterLv: 24, inv: { gold: c22.gold, stone: c22.stone, gem: c22.gem }, presetMode: 'smart' }),
    false
  );
  // 4. 资源攒够一口气连锻 #22+#23+#24 直达 #24 风暴弓 -> 允许在营地内连跳！
  assert.equal(
    P.canForgeWeaponSafely({ weaponIdx: 21, shelterLv: 24, inv: { gold: 99999, stone: 9999, gem: 999 }, presetMode: 'smart' }),
    true
  );
  // 5. 小号手握 #11 火焰法杖(远程)在 Lv.11，绝不锻成 #12 战锤(近战)
  assert.equal(
    P.canForgeWeaponSafely({ weaponIdx: 11, shelterLv: 11, inv: { gold: 99999, stone: 9999, gem: 999 }, presetMode: 'smart' }),
    false
  );
});

test('v6.2.0 main quest directives cover wally (alliance) and king1 (royal city >=10 combat troops)', () => {
  const allyDir = P.resolveQuestDirective({
    activeMainQuest: { id: 'wally', goal: { k: 'ally', n: 1 }, world: 'ally' },
    leftVillage: true,
    phase: 'day',
    left: 60
  });
  assert.equal(allyDir.wantAlly, true);
  assert.equal(allyDir.priority, 'join_or_create_ally');

  const kingNotEnough = P.resolveQuestDirective({
    activeMainQuest: { id: 'king1', goal: { k: 'king', n: 1 }, world: 'king' },
    leftVillage: true,
    phase: 'day',
    left: 60,
    squad: [...new Array(11).fill({ t: 'worker' }), ...new Array(6).fill({ t: 'archer' })]
  });
  assert.equal(kingNotEnough.wantAlly, true);
  assert.equal(kingNotEnough.wantKing, false, 'Must wait until >=10 non-worker combat troops before marching to royal city');

  const kingReady = P.resolveQuestDirective({
    activeMainQuest: { id: 'king1', goal: { k: 'king', n: 1 }, world: 'king' },
    leftVillage: true,
    phase: 'day',
    left: 60,
    squad: [...new Array(11).fill({ t: 'worker' }), ...new Array(12).fill({ t: 'archer' })]
  });
  assert.equal(kingReady.wantAlly, true);
  assert.equal(kingReady.wantKing, true);
  assert.equal(kingReady.priority, 'king_battle_now');
});

test('v6.3.0 background keepalive v2 upgrades v1 seamlessly, drives beat listeners & rescues stalled rAF', () => {
  let now = 1000;
  let intervalFn = null;
  let nativeCb = null;
  let cancelledNative = 0;
  const fakeWin = {
    performance: { now: () => now },
    requestAnimationFrame(cb) {
      nativeCb = cb;
      return 101;
    },
    cancelAnimationFrame() {
      cancelledNative++;
      nativeCb = null;
    },
    setInterval(fn) {
      intervalFn = fn;
      return 1;
    },
    clearInterval() {
      intervalFn = null;
    }
  };
  // 模拟旧版 v1 keepalive 已挂载，v6.3.0 热更新必须无损接管升级为 version=2
  let oldStopped = false;
  fakeWin.__SC_RAF_KEEPALIVE__ = { stopPump() { oldStopped = true; } };
  const ctrl = A.installRafKeepAlive(fakeWin);
  assert.equal(oldStopped, true);
  assert.equal(ctrl.version, 2);

  let beats = 0;
  const onBeat = () => { beats++; };
  ctrl.addBeatListener(onBeat);
  assert.ok(typeof intervalFn === 'function');

  let rafRan = 0;
  fakeWin.requestAnimationFrame(() => { rafRan++; });
  now = 1150; // 模拟切页导致原生 rAF 停帧 >95ms
  intervalFn();
  assert.equal(beats, 1);
  assert.equal(rafRan, 1);
  assert.equal(cancelledNative, 1);
  ctrl.removeBeatListener(onBeat);
  ctrl.stopPump();
});

test('v6.3.2 unblocks goldfarm Lv.14->18 shelter prep and ends smart gold-drain spiral', () => {
  // 1. 打金起号期 Lv.14：绑定钻=0 但可交易钻=216、木石金溢满，必须特批用少量可交易钻先冲上 Lv.18 启市，绝不卡死在 Lv.14
  const prepUnlock = P.evaluateCampErrands({
    shelterLv: 14,
    barracksLv: 4,
    weaponIdx: 15,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 3000, stone: 3000, gold: 3800, gem: 216 },
    gemBound: 0,
    protectTradableGems: true,
    presetMode: 'goldfarm',
    squad: [...new Array(5).fill({ t: 'worker' }), ...new Array(10).fill({ t: 'archer' })],
    squadCap: 15,
    recruitLv: 11,
    workers: 5,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(prepUnlock.upgradePlan?.action, 'shelter', 'goldfarm_prep Lv.14 must upgrade shelter using tradable gems when bound=0');

  // 2. Lv.18+ 打金变现期仍然严格锁死老家，绝不继续升 Lv.19
  const liveLock = P.evaluateCampErrands({
    shelterLv: 18,
    barracksLv: 5,
    weaponIdx: 18,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 9000, stone: 9000, gold: 9000, gem: 500 },
    gemBound: 0,
    protectTradableGems: true,
    presetMode: 'goldfarm',
    squad: [...new Array(12).fill({ t: 'worker' }), ...new Array(6).fill({ t: 'archer' })],
    squadCap: 18,
    recruitLv: 14,
    workers: 12,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(liveLock.upgradePlan?.action, null, 'goldfarm_live Lv.18+ must stay locked');

  // 3. 兵营 Lv.2+ 缺金买弩手时绝不降级买 20 金近战弯刀兵炮灰，且木石齐唯独缺金时保金冲老家并大幅提高金矿权重
  const noSword = P.planSmartHiring({
    barracksLv: 5,
    shelterLv: 17,
    squad: [...new Array(6).fill({ t: 'worker' }), ...new Array(5).fill({ t: 'archer' })],
    squadCap: 18,
    inv: { wood: 10000, stone: 9000, gold: 25, gem: 400 },
    recruitLv: 14,
    allowGemHire: true,
    presetMode: 'smart'
  });
  assert.equal(noSword, null, 'Must not waste last 25g on melee sword once archers are unlocked');

  const goldPriority = P.computeUpgradeNeedWeights(
    { shelterLv: 17, barracksLv: 5, weaponIdx: 18, storeLv: 3, mineLv: 5, inv: { wood: 10000, stone: 9000, gold: 64, gem: 400 } },
    { shelter: true, barracks: true, weapon: true, store: true, mine: true }
  );
  assert.ok(goldPriority.gold >= 50 && goldPriority.wood === 0 && goldPriority.stone === 0, 'Should heavily prioritize gold ore when wood/stone are full');
});

test('v6.3.3 smart mode stops chasing 85m distant chests when urgently needing wood/stone/gold', () => {
  const farChestTarget = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'chest', x: 50, z: -50, alive: true }, // ~80m 远宝箱
      { id: 2, kind: 'gold', x: 6, z: 18, alive: true }, // 8.5m 脚边金矿
      { id: 3, kind: 'tree', x: -5, z: 16, alive: true } // 6.4m 脚边木头
    ],
    food: 95,
    needWeights: { wood: 20, stone: 18, gold: 25, gem: 0 },
    preferUpgradeMats: true
  });
  assert.ok(farChestTarget?.kind === 'gold' || farChestTarget?.kind === 'tree', 'Smart mode needing wood/stone/gold must harvest nearby gold/wood instead of sprinting 80m for a chest');

  const nearChestTarget = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'chest', x: 8, z: 22, alive: true }, // 12.8m 顺路宝箱
      { id: 2, kind: 'gold', x: 6, z: 18, alive: true }
    ],
    food: 95,
    needWeights: { wood: 20, stone: 18, gold: 25, gem: 0 },
    preferUpgradeMats: true
  });
  assert.equal(nearChestTarget?.kind, 'chest', 'Smart mode should still pick up chests within 22m on the way');

  // 顺路路过 <=16m 的可交易钻必摸，即使已锁定远处石头也要在路过 <=10.5m 时顺手先敲掉钻矿
  const nearGemUnlocked = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'gem', x: 8, z: 20, alive: true }, // 11.3m 顺路钻矿
      { id: 2, kind: 'rock', x: 4, z: 17, alive: true } // 6.4m 石头
    ],
    food: 95,
    needWeights: { wood: 20, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true
  });
  assert.equal(nearGemUnlocked?.kind, 'gem', 'Smart mode should grab passing tradable gem within 16m');

  const passingGemLocked = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    lockedNodeId: 2,
    nodes: [
      { id: 1, kind: 'gem', x: 5, z: 16, alive: true }, // 6.4m 路过脚边钻矿
      { id: 2, kind: 'rock', x: 14, z: 24, alive: true } // 18.4m 原锁定石头
    ],
    food: 95,
    needWeights: { wood: 20, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true
  });
  assert.equal(passingGemLocked?.kind, 'gem', 'Smart mode heading to distant rock must grab passing gem within 10.5m');
});

test('v7.0.0 ROI upgrade engine unstarves weapon #31 Pharaoh Scepter & Value/Time 2-step cluster gather', () => {
  // 1. 复现大号 Pe 截图场景：Lv.30 太阳神之矛(#30近战)，木13.9K/石7855/金48.1K/钻670；
  //    升 Lv.31 主城差 2600 石头，但升 #31 法老权杖(传说远程)仅需 6462金/40钻/307石 -> 必须立刻提权锻造法老权杖！
  const peErrands = P.evaluateCampErrands({
    shelterLv: 30,
    barracksLv: 10,
    weaponIdx: 30, // 太阳神之矛（近战）
    storeLv: 8,
    mineLv: 9,
    inv: { wood: 13900, stone: 7855, gold: 48100, gem: 670 },
    gemBound: 98,
    protectTradableGems: false,
    presetMode: 'smart',
    squad: [...new Array(10).fill({ t: 'worker' }), ...new Array(21).fill({ t: 'archer' })],
    squadCap: 33,
    awayTroops: 2,
    recruitLv: 29,
    workers: 10,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(peErrands.upgradePlan?.action, 'weapon', 'Must immediately forge #31 Pharaoh Scepter instead of being starved by Lv.31 shelter stone reservation');

  // 2. 已握远程 #31 法老权杖，若 #32 不死鸟弓解锁且木石占比 <=18%，也不应被主城巨额石头预留饿死
  const rangedUpgrade = P.planCampUpgrades(
    {
      inv: { wood: 13900, stone: 7855, gold: 48100, gem: 670 },
      shelterLv: 31,
      barracksLv: 10,
      weaponIdx: 31,
      storeLv: 8,
      mineLv: 9
    },
    { shelter: true, barracks: true, weapon: true, store: true, mine: true }
  );
  assert.equal(rangedUpgrade.action, 'weapon', 'Low-stone-footprint ranged weapon #32 must not be starved by shelter');

  // 3. 2 步集群前瞻：两个等距急缺石头，优先选身边还紧挨着另一块急缺石头的集群点
  const clusterPick = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    nodes: [
      { id: 1, kind: 'rock', x: -12, z: 12, alive: true }, // 左侧孤立石头 12m
      { id: 2, kind: 'rock', x: 12, z: 12, alive: true }, // 右侧集群石头 A 12m
      { id: 3, kind: 'rock', x: 14, z: 14, alive: true } // 右侧集群石头 B（紧挨 A 仅 2.8m）
    ],
    food: 95,
    needWeights: { wood: 0, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true,
    weaponGather: 7,
    weaponCd: 0.42
  });
  assert.equal(clusterPick?.id, 2, '2-step lookahead should prefer clustered bottleneck rock over isolated rock at equal distance');

  // 4. 行进走廊零绕路顺手摸：前往 20m 外石头途中，直线走廊 1m 旁恰好有 1 刀急缺石头，顺手敲掉再前进
  const corridorPick = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    lockedNodeId: 10,
    nodes: [
      { id: 10, kind: 'rock', x: 0, z: 32, alive: true }, // 20m 锁定石头
      { id: 11, kind: 'rock', x: 1.2, z: 18, alive: true } // 6.1m 走廊正中石头（垂直偏离 1.2m）
    ],
    food: 95,
    needWeights: { wood: 0, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true,
    weaponGather: 7,
    weaponCd: 0.42
  });
  assert.equal(corridorPick?.id, 11, 'Corridor drive-by should scoop bottleneck rock directly along walking segment');

  // 5. v7.0.1 零折返：无论当前锁定远处的宝箱、钻矿还是石头，只要路过木箱/金宝箱（脚边 <=4.8m 或走廊 <=3.5m），一律先敲近的再往前，绝不走过再跑回来打！
  const passCrateOnWayToChest = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    lockedNodeId: 20,
    nodes: [
      { id: 20, kind: 'chest', x: 0, z: 28, alive: true }, // 16m 远处金宝箱
      { id: 21, kind: 'crate', x: 2.0, z: 17, alive: true } // 5.4m 路过走廊木箱
    ],
    food: 95,
    needWeights: { wood: 0, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true,
    weaponGather: 7,
    weaponCd: 0.42
  });
  assert.equal(passCrateOnWayToChest?.id, 21, 'Must hit passing crate on the way to a farther chest instead of walking past and backtracking');

  const passChestOnWayToRock = P.selectGatherTarget({
    hero: { x: 0, z: 12 },
    lockedNodeId: 30,
    nodes: [
      { id: 30, kind: 'rock', x: 0, z: 21, alive: true }, // 9m 石头
      { id: 31, kind: 'chest', x: 1.5, z: 16, alive: true } // 4.3m 路过脚边金宝箱
    ],
    food: 95,
    needWeights: { wood: 0, stone: 25, gold: 0, gem: 0 },
    preferUpgradeMats: true,
    weaponGather: 7,
    weaponCd: 0.42
  });
  assert.equal(passChestOnWayToRock?.id, 31, 'Must hit passing chest at 4.3m before walking to 9m rock');
});

test('v7.0.2 fixes goldfarm_prep effectiveMode=smart shelter deadlock & adaptive $0.00080 USDT market calibration', () => {
  // 1. 打金起号期真实调用链路：resolveEffectivePreset 返回 effectiveMode='smart'，rawPresetMode='goldfarm'，protectTradableGems=true，gemBound=0；
  // 即使 mine/store 可升级且无需钻，也必须立刻特批用少量可交易钻直冲老家 Lv.18，绝不能被卡在 Lv.14/17！
  const prepSmartMode = P.evaluateCampErrands({
    shelterLv: 17,
    barracksLv: 5,
    weaponIdx: 18,
    storeLv: 5,
    mineLv: 5,
    inv: { wood: 29000, stone: 27000, gold: 11000, gem: 860 },
    gemBound: 1,
    protectTradableGems: true,
    presetMode: 'smart',
    rawPresetMode: 'goldfarm',
    squad: [...new Array(6).fill({ t: 'worker' }), ...new Array(10).fill({ t: 'archer' })],
    squadCap: 18,
    recruitLv: 11,
    workers: 6,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp
  });
  assert.equal(prepSmartMode.upgradePlan?.action, 'shelter', 'goldfarm_prep with effectiveMode=smart must still upgrade shelter to Lv.18 instead of mine/store or stalling');
  assert.equal(prepSmartMode.shouldReturnFromField, true);

  // 2. 全服 USDT 盘口回落到 $0.00080/钻时：动态校准自动下调保底至 $0.00064、每单封顶 300 钻 ($0.24, 12.5%税率)，不再死锁 $0.0020 / 1000 钻！
  const liveBook80 = P.analyzeMarketOrderBook({
    gemList: [
      { kind: 'gem', token: 'USDT', qty: 200, price: 16, mine: false, seller: 's1' }, // 0.00080
      { kind: 'gem', token: 'USDT', qty: 200, price: 16, mine: false, seller: 's2' }, // 0.00080
      { kind: 'gem', token: 'USDT', qty: 200, price: 17, mine: false, seller: 's3' }  // 0.00085
    ],
    token: 'USDT',
    bemUsd: 7
  });
  const dyn80 = P.computeDynamicMarketConfig({ orderBook: liveBook80, bemUsd: 7, currentCfg: { token: 'USDT' } });
  assert.equal(dyn80.floorUnitPrice, 0.00064);
  assert.equal(dyn80.batchQty, 300, 'USDT batchQty must cap at 300 gems for fast turnover');
  assert.equal(dyn80.undercutPct, 0);

  const listPlan = P.planAutoGemListing({
    enabled: true,
    shelterLv: 18,
    invGem: 450,
    gemBound: 30,
    marketCfg: dyn80,
    myListingsCount: 0,
    marketRef: liveBook80,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(listPlan.shouldList, true);
  assert.equal(listPlan.qty, 300);
  assert.equal(listPlan.displayPrice, '0.24');

  // 3. 历史遗留的 $0.0020/钻死单 (800钻/$1.60) 满 15 分钟后必须自动撤单重挂到 $0.00080/钻
  const repricePlan = P.planMarketReprice({
    enabled: true,
    myListings: [{ id: 'old1', kind: 'gem', token: 'USDT', qty: 800, price: 160, status: 'open', at: 0 }],
    marketRef: liveBook80,
    marketCfg: { ...dyn80, repriceMinAgeMs: 15 * 60000 },
    nowMs: 2_000_000,
    lastRepriceAtMs: 0
  });
  assert.equal(repricePlan.shouldReprice, true, 'Stale $0.0020 listing must auto-reprice down to live $0.00080 parity');
  assert.equal(repricePlan.cancelId, 'old1');
});

test('v7.1.0 smart mode enables surplus USDT gem auto-sell with dynamic upgrade reserve & maxListings=1', () => {
  // 1. 动态安全留底随等级递增（未来2级老家+2级武器+兵营+招兵缓冲，最低400）
  const r18 = P.computeSmartGemReserve({ shelterLv: 18, weaponIdx: 18, barracksLv: 5 });
  const r39 = P.computeSmartGemReserve({ shelterLv: 39, weaponIdx: 36, barracksLv: 12 });
  const r44 = P.computeSmartGemReserve({ shelterLv: 44, weaponIdx: 38, barracksLv: 13 });
  assert.equal(r18, 400);
  assert.ok(r39 >= 600 && r39 <= 700, `Lv.39 reserve should be ~650, got ${r39}`);
  assert.ok(r44 > r39, `Lv.44 reserve (${r44}) must grow above Lv.39 (${r39})`);

  // 2. applyPresetToConfig('smart') 默认开启溢余钻变现，绝不锁钻不抽卡不乱卖圣物/卡，且单号最多挂 1 单
  const smartCfg = A.applyPresetToConfig(JSON.parse(JSON.stringify(A.DEFAULT_CONFIG)), 'smart');
  assert.equal(smartCfg.market.dynamicAuto, true);
  assert.equal(smartCfg.market.autoSellGem, true);
  assert.equal(smartCfg.market.autoReprice, true);
  assert.equal(smartCfg.market.protectTradableGems, false, 'smart mode must never block upgrades from spending tradable gems');
  assert.equal(smartCfg.market.autoSellRelic, false);
  assert.equal(smartCfg.market.autoSellCard, false);
  assert.equal(smartCfg.market.autoGacha20, false);
  assert.equal(smartCfg.market.maxListings, 1);

  // 3. computeDynamicMarketConfig(presetMode='smart') 保留不护钻/不抽卡/maxListings=1 并动态算留底
  const liveBook130 = P.analyzeMarketOrderBook({
    gemList: [
      { kind: 'gem', token: 'USDT', qty: 300, price: 39, mine: false, seller: 's1' }, // 0.00130
      { kind: 'gem', token: 'USDT', qty: 300, price: 39, mine: false, seller: 's2' }
    ],
    token: 'USDT',
    bemUsd: 7
  });
  const dynSmart = P.computeDynamicMarketConfig({
    orderBook: liveBook130,
    bemUsd: 7,
    currentCfg: smartCfg.market,
    presetMode: 'smart',
    shelterLv: 39,
    weaponIdx: 36,
    barracksLv: 12
  });
  assert.equal(dynSmart.protectTradableGems, false);
  assert.equal(dynSmart.autoGacha20, false);
  assert.equal(dynSmart.autoSellRelic, false);
  assert.equal(dynSmart.autoSellCard, false);
  assert.equal(dynSmart.maxListings, 1);
  assert.equal(dynSmart.reserveGems, r39);
  assert.equal(dynSmart.batchQty, 300);

  // 4. 囤 1,500 钻的 Lv.39 冲级号：0 单时立刻挂 300 钻 @ $0.39；已有 1 单时不连发防砸盘；钻低于留底+300 时停卖保冲级
  const sellOk = P.planAutoGemListing({
    enabled: true,
    shelterLv: 39,
    invGem: 1500,
    gemBound: 50,
    marketCfg: dynSmart,
    myListingsCount: 0,
    marketRef: liveBook130,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(sellOk.shouldList, true);
  assert.equal(sellOk.qty, 300);
  assert.equal(sellOk.displayPrice, '0.39');

  const capAt1 = P.planAutoGemListing({
    enabled: true,
    shelterLv: 39,
    invGem: 1500,
    gemBound: 50,
    marketCfg: dynSmart,
    myListingsCount: 1,
    marketRef: liveBook130,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(capAt1.shouldList, false);
  assert.equal(capAt1.reason, 'max_listings');

  const keepUpgradeReserve = P.planAutoGemListing({
    enabled: true,
    shelterLv: 39,
    invGem: r39 + 200,
    gemBound: 0,
    marketCfg: dynSmart,
    myListingsCount: 0,
    marketRef: liveBook130,
    nowMs: 500000,
    lastListAtMs: 0
  });
  assert.equal(keepUpgradeReserve.shouldList, false);
  assert.equal(keepUpgradeReserve.reason, 'insufficient_tradable_gems');

  // 5. 从 v40 升级到 v41 自动迁移旧 smart 配置开启溢余卖钻
  const migrated = A.migrateSavedConfig(A.DEFAULT_CONFIG, {
    version: 40,
    presetMode: 'smart',
    market: { autoSellGem: false, dynamicAuto: false }
  });
  assert.equal(migrated.version, 42);
  assert.equal(migrated.market.autoSellGem, true);
  assert.equal(migrated.market.maxListings, 1);
  assert.equal(migrated.market.protectTradableGems, false);
  assert.equal(migrated.world.bossMode, 'hunt');
});

test('v7.2.0 full-map world boss hunt engine: power-safe kill cap, chipped Lv.9/10 snipe & hourly quota pacing', () => {
  // 1. 165K 战力安全击杀上限 ~627K HP：拒绝满血 Lv.10 (1588K) 与满血 Lv.9 (756K)，秒选 Lv.8 (360K)！
  const bosses = [
    { id: 10, lv: 10, hp: 1588560, max: 1588560 },
    { id: 9, lv: 9, hp: 756457, max: 756457 },
    { id: 8, lv: 8, hp: 360218, max: 360218 },
    { id: 7, lv: 7, hp: 171532, max: 171532 },
    { id: 6, lv: 6, hp: 81682, max: 81682 }
  ];
  const pick1 = P.selectWorldBossHuntTarget({ bosses, shelterLv: 39, power: 165000, minuteOfHour: 10 });
  assert.equal(pick1?.boss?.id, 8, '165K power must safely snipe Lv.8 instead of suiciding into full-HP Lv.9/10');
  assert.equal(pick1?.effectiveMinLv, 6);

  // 1b. 480K 斧王+法师爆发队 (480K * 3.8 = 1.82M >= 1.59M)：直接解锁满血单刷 Lv.10 (+20钻)！
  const pickLv10 = P.selectWorldBossHuntTarget({ bosses, shelterLv: 40, power: 480000, minuteOfHour: 10 });
  assert.equal(pickLv10?.boss?.id, 10, '480K burst squad must unlock full-HP Lv.10 solo kill');

  // 2. 一旦 Lv.10 被人打成残血 (hp=300K <= 627K)，165K 战力也最高优先级秒抢收割 +20 钻！
  const pickChipped10 = P.selectWorldBossHuntTarget({
    bosses: [{ id: 10, lv: 10, hp: 300000, max: 1588560 }, ...bosses.slice(1)],
    shelterLv: 39,
    power: 165000,
    minuteOfHour: 10
  });
  assert.equal(pickChipped10?.boss?.id, 10, 'Must immediately snipe chipped Lv.10 boss within killable HP');

  // 3. 高吞吐配额节拍：0~14 分 Lv.6+；15~44 分补 Lv.5+；45~59 分补 Lv.4+ 吃满每小时 40 次配额
  const lowOnly = [
    { id: 5, lv: 5, hp: 38896, max: 38896 },
    { id: 4, lv: 4, hp: 18522, max: 18522 }
  ];
  assert.equal(P.selectWorldBossHuntTarget({ bosses: lowOnly, shelterLv: 39, power: 165000, minuteOfHour: 10 }), null, 'First 15 min must hold quota for Lv.6+');
  const pickMid = P.selectWorldBossHuntTarget({ bosses: lowOnly, shelterLv: 39, power: 165000, minuteOfHour: 25 });
  assert.equal(pickMid?.boss?.id, 5, 'After min 15 should allow Lv.5 to utilize hourly quota');
  const pickLate = P.selectWorldBossHuntTarget({ bosses: [{ id: 4, lv: 4, hp: 18522, max: 18522 }], shelterLv: 39, power: 165000, minuteOfHour: 50 });
  assert.equal(pickLate?.boss?.id, 4, 'After min 45 should allow Lv.4 to top off unused quota');

  // 4. 方案 A 隔离验证：smart 默认启用 bossMode=hunt，goldfarm 保持 bossMode=off 稳产现金流
  const smartCfg = A.applyPresetToConfig(JSON.parse(JSON.stringify(A.DEFAULT_CONFIG)), 'smart');
  const gfCfg = A.applyPresetToConfig(JSON.parse(JSON.stringify(A.DEFAULT_CONFIG)), 'goldfarm');
  assert.equal(smartCfg.world.bossMode, 'hunt');
  assert.equal(gfCfg.world.bossMode, 'off');
});

test('v7.3.0 fleet mutex boss claim exclusion & 2.4x axe+mage burst squad upgrade', () => {
  // 1. 集群互斥锁剔除：队友已锁定的 #8 绝不撞车，立刻转抢未锁定的 #7！
  const bosses = [
    { id: 8, lv: 8, hp: 360218, max: 360218 },
    { id: 7, lv: 7, hp: 171532, max: 171532 }
  ];
  const pickMutex = P.selectWorldBossHuntTarget({
    bosses,
    shelterLv: 39,
    power: 165000,
    minuteOfHour: 10,
    claimedIds: ['8']
  });
  assert.equal(pickMutex?.boss?.id, 7, 'Must skip teammate-claimed boss #8 and pick unclaimed #7');

  // 2. 大怪爆发队配兵 (barracksLv>=9)：10 矿工 + 2 商队弩手 + 2 盾卫后，优先招 60% 斧王 (20 DPS) + 40% 火法师 (10 DPS)
  const baseSquad = [
    ...new Array(10).fill({ t: 'worker' }),
    ...new Array(2).fill({ t: 'archer' }),
    ...new Array(2).fill({ t: 'shield' })
  ];
  const hireAxe = P.planSmartHiring({
    barracksLv: 10,
    shelterLv: 39,
    squad: baseSquad,
    squadCap: 34,
    inv: { wood: 10000, stone: 10000, gold: 30000, gem: 500 },
    recruitLv: 30,
    allowGemHire: true,
    presetMode: 'smart',
    bossHuntMode: true
  });
  assert.equal(hireAxe?.unitKey, 'axe', 'Boss hunt mode at barracks Lv.10 must recruit high-DPS axe lord');

  const hireMage = P.planSmartHiring({
    barracksLv: 10,
    shelterLv: 39,
    squad: [...baseSquad, ...new Array(6).fill({ t: 'axe' }), ...new Array(2).fill({ t: 'mage' })],
    squadCap: 34,
    inv: { wood: 10000, stone: 10000, gold: 30000, gem: 500 },
    recruitLv: 30,
    allowGemHire: true,
    presetMode: 'smart',
    bossHuntMode: true
  });
  assert.equal(hireMage?.unitKey, 'mage', 'After 6 axes vs 2 mages, must balance with fire mage (60/40 ratio)');

  // 3. 满编白板弩手队 (20 弩) 白天在营且资源充裕时，触发无损逐步换装 (upgradeTroopDismiss='archer')
  const oldArcherSquad = [
    ...new Array(10).fill({ t: 'worker' }),
    ...new Array(22).fill({ t: 'archer' }),
    ...new Array(2).fill({ t: 'shield' })
  ];
  const swapErrands = P.evaluateCampErrands({
    shelterLv: 39,
    barracksLv: 10,
    weaponIdx: 37,
    storeLv: 8,
    mineLv: 8,
    inv: { wood: 5000, stone: 5000, gold: 25000, gem: 500 },
    squad: oldArcherSquad,
    squadCap: 34,
    recruitLv: 30,
    workers: 10,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp,
    presetMode: 'smart',
    phase: 'day',
    allowDismissExcessWorkers: true,
    bossMode: 'hunt'
  });
  assert.equal(swapErrands.upgradeTroopDismiss, 'archer', 'Full archer squad in hunt mode must gradually swap ordinary archers to axe/mage');

  // 4. v7.3.3 修复 #7 场景：大怪流仅有 4 个战斗兵且老家差金币时，必须先招满 >=12 战斗兵 (斧王/法师) 恢复打大怪能力，绝不被老家保金锁死在 14/33！
  const w7Starved = P.evaluateCampErrands({
    shelterLv: 34,
    barracksLv: 11,
    weaponIdx: 31,
    storeLv: 4,
    mineLv: 11,
    inv: { wood: 64000, stone: 59000, gold: 4500, gem: 775 },
    squad: [
      ...new Array(10).fill({ t: 'worker' }),
      ...new Array(2).fill({ t: 'shield' }),
      ...new Array(2).fill({ t: 'archer' })
    ],
    squadCap: 33,
    recruitLv: 31,
    workers: 10,
    minersOut: true,
    campCfg: A.DEFAULT_CONFIG.camp,
    presetMode: 'smart',
    phase: 'day',
    allowDismissExcessWorkers: true,
    bossMode: 'hunt'
  });
  assert.equal(w7Starved.hirePlan?.unitKey, 'axe', 'Hunt mode with only 4 combat troops must recruit axe instead of starving for shelter gold');
});

test('v7.3.4 dynamic market calibration strictly preserves manual user toggles (never re-enables autoSellGem)', () => {
  const book = P.analyzeMarketOrderBook({
    gemList: [
      { kind: 'gem', token: 'USDT', qty: 300, price: 34, mine: false, seller: 's1' },
      { kind: 'gem', token: 'USDT', qty: 300, price: 35, mine: false, seller: 's2' }
    ],
    token: 'USDT',
    bemUsd: 7
  });

  // 1. 冲级模式 (smart)：用户手动关掉「自动卖钻」后，全动态调参校准价格时绝不能重新打开 autoSellGem
  const smartManualOff = P.computeDynamicMarketConfig({
    orderBook: book,
    bemUsd: 7,
    currentCfg: {
      token: 'USDT',
      dynamicAuto: true,
      autoSellGem: false,
      autoSellRelic: false,
      autoSellCard: false,
      autoGacha20: false,
      autoReprice: false,
      protectTradableGems: true
    },
    presetMode: 'smart',
    shelterLv: 36,
    weaponIdx: 32,
    barracksLv: 11
  });
  assert.equal(smartManualOff.autoSellGem, false, 'Manual autoSellGem=false must never be flipped back to true');
  assert.equal(smartManualOff.autoReprice, false, 'Manual autoReprice=false must be preserved');
  assert.equal(smartManualOff.protectTradableGems, true, 'Manual protectTradableGems=true must be preserved');
  assert.ok(smartManualOff.floorUnitPrice >= 0.0004, 'Price calibration still runs normally');
  assert.ok(smartManualOff.reserveGems >= 400, 'Reserve calculation still runs normally');

  // 2. 打金模式 (goldfarm)：用户手动关闭任意开关时同样必须保留
  const goldManualOff = P.computeDynamicMarketConfig({
    orderBook: book,
    bemUsd: 7,
    currentCfg: {
      token: 'USDT',
      dynamicAuto: true,
      autoSellGem: false,
      autoSellRelic: false,
      autoSellCard: false,
      autoGacha20: false,
      protectTradableGems: false
    },
    presetMode: 'goldfarm',
    shelterLv: 18
  });
  assert.equal(goldManualOff.autoSellGem, false);
  assert.equal(goldManualOff.autoSellRelic, false);
  assert.equal(goldManualOff.autoSellCard, false);
  assert.equal(goldManualOff.autoGacha20, false);
  assert.equal(goldManualOff.protectTradableGems, false);
});
