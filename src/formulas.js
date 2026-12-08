/**
 * Suncrown (烈日王城) 精确游戏数值公式与常量表
 * 严格提取自线上前端 JS Bundle，供纯函数决策器、运行时与单元测试共用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__SC_FORMULAS__ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const WORLD_BOUND = 58;
  const CAMP_R = 8.3;
  const WALL_R = 9.0;
  const MAP_R = 7.2;
  const GATE_HALF_ANGLE = 0.2;
  const HERO_RADIUS = 0.5;
  const WALL_COLLISION_THICKNESS = 0.45 + HERO_RADIUS; // 0.95
  const HERO_BASE_SPEED = 8.64;

  const DAY_LEN = 90;
  const NIGHT_LEN = 65;
  const DUSK_WARN = 18;

  const MAX_SHELTER_LV = 150; // di.length (30) * 5
  const MAX_BUILDING_LV = 50; // barracks / mine / store
  const MAX_WEAPON_IDX = 73; // 74 weapons: 0..73
  const MAX_PASS_TIER = 30;
  // 源码 ni/ri 确认的远程武器索引（sling/bow/crossbow/staff，range 11~16m，可隔墙守城+无伤风筝）
  const RANGED_WEAPON_INDICES = new Set([2, 5, 9, 11, 13, 15, 17, 18, 21, 24, 26, 28, 31, 32, 34, 37, 40, 43, 46, 47, 52, 54, 56, 59, 62, 64, 68, 70]);
  // 打金停级最优远程武器锁点：Lv.18 停 #17 反曲弓(15m多箭) / #18 雷霆法杖(14m闪电链)，绝不退化到近战 #19 巨斧；若已到 Lv.20+ 拿 #21 连弩(16m·0.385s·gather5) 后永久锁定
  const GOLDFARM_RANGED_LOCK_INDICES = new Set([17, 18, 21, 24, 26, 28, 31, 32, 34]);

  function isRangedWeaponIdx(wIdx) {
    return RANGED_WEAPON_INDICES.has(Math.floor(Number(wIdx) || 0));
  }

  const CHAPTERS = [
    { idx: 0, key: 'desert', unlock: 0, zh: '沙漠', en: 'Desert', mul: 1.0, boss: 'giant', questGate: -1 },
    { idx: 1, key: 'grass', unlock: 6, zh: '草地', en: 'Grassland', mul: 1.5, boss: 'pharaoh', questGate: 22 },
    { idx: 2, key: 'gobi', unlock: 13, zh: '戈壁', en: 'Gobi', mul: 2.2, boss: 'pharaoh', questGate: 44 },
    { idx: 3, key: 'city', unlock: 21, zh: '城池', en: 'City', mul: 3.2, boss: 'titan', questGate: 69 },
    { idx: 4, key: 'snow', unlock: 36, zh: '雪原', en: 'Snowfield', mul: 4.4, boss: 'colossus', questGate: 103 },
    { idx: 5, key: 'salt', unlock: 42, zh: '盐湖', en: 'Salt lake', mul: 5.8, boss: 'sphinx', questGate: -1 },
    { idx: 6, key: 'volcano', unlock: 50, zh: '火山', en: 'Volcano', mul: 7.4, boss: 'behemoth', questGate: -1 },
    { idx: 7, key: 'canyon', unlock: 58, zh: '峡谷', en: 'Canyon', mul: 9.2, boss: 'overlord', questGate: -1 },
    { idx: 8, key: 'swamp', unlock: 67, zh: '沼泽', en: 'Swamp', mul: 11.2, boss: 'colossus', questGate: -1 },
    { idx: 9, key: 'coast', unlock: 76, zh: '海岸', en: 'Coast', mul: 13.4, boss: 'sphinx', questGate: -1 },
    { idx: 10, key: 'jungle', unlock: 86, zh: '雨林', en: 'Jungle', mul: 15.8, boss: 'behemoth', questGate: -1 },
    { idx: 11, key: 'moon', unlock: 96, zh: '月漠', en: 'Moon dunes', mul: 18.4, boss: 'overlord', questGate: -1 },
    { idx: 12, key: 'glacier', unlock: 107, zh: '冰川', en: 'Glacier', mul: 21.2, boss: 'colossus', questGate: -1 },
    { idx: 13, key: 'ruins', unlock: 118, zh: '遗迹', en: 'Ruins', mul: 24.2, boss: 'sphinx', questGate: -1 },
    { idx: 14, key: 'sky', unlock: 130, zh: '神殿', en: 'Sky temple', mul: 27.4, boss: 'behemoth', questGate: -1 },
    { idx: 15, key: 'throne', unlock: 141, zh: '王座', en: 'Throne', mul: 30.8, boss: 'overlord', questGate: -1 }
  ];

  // 老家外观与箭塔解锁阶梯 di（style = Math.floor((lv-1)/5), lv 1..10 无箭塔, lv 11+ 解锁箭塔）
  const SHELTER_TOWER_BASES = [
    { key: 'fence', towers: 0, tower: null },
    { key: 'stone', towers: 0, tower: null },
    { key: 'fort', towers: 1, tower: 'arrow' },
    { key: 'citadel', towers: 2, tower: 'fire' },
    { key: 'palace', towers: 3, tower: 'fire' },
    { key: 'golden', towers: 4, tower: 'spark' },
    { key: 'temple', towers: 6, tower: 'sun' }
  ];

  const RESOURCE_RADII = {
    tree: 0.85,
    palm: 0.5,
    rock: 1.15,
    gold: 1.0,
    gem: 1.0,
    crate: 0.75,
    chest: 0.8
  };

  const NODE_SPAWN_CFG = {
    tree: { n: 44, hp: 3, respawn: 75, far: 10.2 },
    palm: { n: 10, hp: 2, respawn: 110, far: 10.2 },
    rock: { n: 40, hp: 4, respawn: 85, far: 10.2 },
    gold: { n: 14, hp: 6, respawn: 120, far: 18 },
    gem: { n: 7, hp: 10, respawn: 200, far: 30 },
    crate: { n: 12, hp: 2, respawn: 100, far: 12 },
    chest: { n: 2, hp: 8, respawn: 900, far: 36 }
  };

  const CARAVAN_ROB_STEAL_RATIO = 0.4; // 被截只抢40%，保底留60%
  const CARAVAN_MIN_HOME_LV = 12;
  const CARAVAN_DAILY_MAX = 2;

  // 全部 16 种圣物（与游戏源码 _i 严格一致；coreFarm 标记核心发育/采集/生存圣物）
  const RELICS = [
    { key: 'amulet', zh: '法老护符', side: 'hero', rar: 3, coreFarm: true },
    { key: 'lionheart', zh: '狮心', side: 'hero', rar: 3, coreFarm: true },
    { key: 'feather', zh: '风之羽', side: 'hero', rar: 3, coreFarm: true },
    { key: 'boots', zh: '沙行靴', side: 'hero', rar: 2, coreFarm: true },
    { key: 'fang', zh: '吸血獠牙', side: 'hero', rar: 4, coreFarm: true },
    { key: 'scarab', zh: '圣甲虫甲', side: 'hero', rar: 3, coreFarm: false },
    { key: 'waterskin', zh: '骆驼水囊', side: 'hero', rar: 2, coreFarm: false },
    { key: 'magnet', zh: '磁石', side: 'hero', rar: 2, coreFarm: true },
    { key: 'lucky', zh: '幸运金币', side: 'hero', rar: 3, coreFarm: false },
    { key: 'crit', zh: '鹰眼', side: 'hero', rar: 4, coreFarm: true },
    { key: 'brick', zh: '金砖', side: 'camp', rar: 3, coreFarm: true },
    { key: 'sunstone', zh: '太阳石', side: 'camp', rar: 3, coreFarm: false },
    { key: 'warhorn', zh: '战号', side: 'camp', rar: 3, coreFarm: false },
    { key: 'thorns', zh: '荆棘墙', side: 'camp', rar: 3, coreFarm: false },
    { key: 'spring', zh: '绿洲泉', side: 'camp', rar: 4, coreFarm: true },
    { key: 'lantern', zh: '守夜灯', side: 'camp', rar: 2, coreFarm: false }
  ];
  const RELIC_MAP = Object.fromEntries(RELICS.map((r) => [r.key, r]));

  // 交易市场常量（与游戏源码 sc/cc/lc 严格一致）
  const MARKET_CFG = {
    FEE_BPS: 1200, // 12% 手续费
    BEM_STEP: 1e6, // 0.01 BEM 最小步长
    BEM_UNIT: 1e8, // 1 BEM = 1e8 内部单位
    USDT_UNIT: 100, // 1 USDT = 100 美分
    BOUNDS: {
      USDT: { min: 10, max: 1e6 }, // 0.10 ~ 10000.00 USDT
      BEM: { min: 1e6, max: 1e14 } // 0.01 ~ 1,000,000.00 BEM
    },
    MAX_ACTIVE_LISTINGS: 30,
    MAX_GEM_PER_LISTING: 1e6,
    MIN_SELL_HOME_LV: 18 // 游戏源码 sell_lv 硬门槛：老家必须 >= 18 级才能挂卖单
  };

  const GACHA_PACKS = { 5: 325, 10: 525, 20: 850 };

  const UNITS = {
    worker: { key: 'worker', unlock: 1, cost: { gold: 15 }, role: 'worker', zh: '采矿工' },
    archer: { key: 'archer', unlock: 2, cost: { gold: 32 }, role: 'ranged', zh: '弩手' },
    sword: { key: 'sword', unlock: 3, cost: { gold: 20 }, role: 'melee', zh: '弯刀兵' },
    shield: { key: 'shield', unlock: 4, cost: { gold: 45 }, role: 'tank', zh: '盾卫' },
    assassin: { key: 'assassin', unlock: 5, cost: { gold: 60 }, role: 'fast', zh: '刺客' },
    mage: { key: 'mage', unlock: 7, cost: { gold: 90, gem: 1 }, role: 'mage', zh: '火法师' },
    axe: { key: 'axe', unlock: 9, cost: { gold: 140, gem: 2 }, role: 'cleave', zh: '斧王' },
    e_general: { key: 'e_general', unlock: 999, cost: { gold: 0 }, role: 'tank', elite: 3, zh: '沙暴将军' },
    e_flamesage: { key: 'e_flamesage', unlock: 999, cost: { gold: 0 }, role: 'mage', elite: 3, zh: '烈焰术士' },
    e_lion: { key: 'e_lion', unlock: 999, cost: { gold: 0 }, role: 'cleave', elite: 3, zh: '狮王' },
    e_frost: { key: 'e_frost', unlock: 999, cost: { gold: 0 }, role: 'mage', elite: 4, zh: '冰霜女巫' },
    e_paladin: { key: 'e_paladin', unlock: 999, cost: { gold: 0 }, role: 'tank', elite: 4, zh: '黄金圣骑' },
    e_storm: { key: 'e_storm', unlock: 999, cost: { gold: 0 }, role: 'ranged', elite: 5, zh: '风暴游侠' },
    e_titan: { key: 'e_titan', unlock: 999, cost: { gold: 0 }, role: 'cleave', elite: 5, zh: '沙海巨人' },
    e_sun: { key: 'e_sun', unlock: 999, cost: { gold: 0 }, role: 'mage', elite: 5, zh: '太阳神使' }
  };

  // 老家木头基准表 mi (0..35)
  const SHELTER_WOOD_TABLE = [
    0, 12, 16, 22, 30, 40, 55, 110, 180, 260, 350, 450, 570,
    900, 1120, 1380, 1660, 1980, 2340, 2740, 3200, 3800, 4400, 5000,
    5700, 6450, 7250, 8100, 9000, 10000, 11100, 12300, 13600, 15000, 16500, 18200
  ];

  function shelterWoodBase(lv) {
    if (lv <= 35) return SHELTER_WOOD_TABLE[Math.max(0, lv | 0)];
    return Math.round((SHELTER_WOOD_TABLE[35] * Math.pow(1.028, lv - 35)) / 10) * 10;
  }

  function shelterTowerInfo(lv) {
    if (!lv || lv <= 0) return { style: 0, sub: 0, towers: 0, tower: null };
    const e = Math.min(MAX_SHELTER_LV, Math.floor(lv));
    const style = Math.floor((e - 1) / 5);
    const sub = (e - 1) % 5;
    if (style < SHELTER_TOWER_BASES.length) {
      const def = SHELTER_TOWER_BASES[style];
      const towers = def.towers ? def.towers + (sub >= 3 && def.towers < 12 ? 1 : 0) : 0;
      return { style, sub, towers, tower: def.tower };
    }
    const baseTowers = Math.min(12, 6 + Math.floor((style - 5) / 2));
    const towers = baseTowers + (sub >= 3 && baseTowers < 12 ? 1 : 0);
    return { style, sub, towers, tower: 'sun' };
  }

  function shelterInfo(lv) {
    if (!lv || lv <= 0) return { lv: 0, hp: 0, cost: {}, towers: 0, tower: null };
    const e = Math.min(MAX_SHELTER_LV, Math.floor(lv));
    const i = shelterWoodBase(e);
    const cost = { wood: i };
    if (e >= 4) cost.stone = Math.round(i * 0.85);
    if (e >= 9) cost.gold = Math.round(i * 0.45);
    if (e >= 14) cost.gem = e <= 35 ? Math.ceil(i / 100) : 182 + 6 * (e - 35);
    const hp = Math.round(160 + 140 * Math.pow(e - 1, 1.3));
    const tInfo = shelterTowerInfo(e);
    return { lv: e, hp, cost, towers: tInfo.towers, tower: tInfo.tower };
  }

  function shelterUpgradeCost(nextLv) {
    return shelterInfo(nextLv).cost;
  }

  function scaleAfter10(baseFn, lv) {
    if (lv <= 10) return baseFn(lv);
    const base10 = baseFn(10);
    const cur = baseFn(lv);
    const out = {};
    for (const k of Object.keys(base10)) {
      out[k] = k === 'gem' ? cur.gem : Math.round(base10[k] * Math.pow(1.12, lv - 10));
    }
    if (cur.gem && !out.gem) out.gem = cur.gem;
    return out;
  }

  function barracksBaseCost(lv) {
    const c = {
      wood: Math.round(25 * Math.pow(1.7, lv - 1)),
      stone: Math.round(20 * Math.pow(1.7, lv - 1)),
      gold: Math.round(15 * Math.pow(1.7, lv - 1))
    };
    if (lv >= 4) c.gem = 2 * (lv - 3);
    return c;
  }

  function barracksCost(lv) {
    return scaleAfter10(barracksBaseCost, lv);
  }

  function barracksHomeReq(lv) {
    if (lv <= 1) return 0;
    if (lv === 2) return 2;
    if (lv === 3) return 4;
    return (lv - 1) * 3;
  }

  function storeBaseCost(lv) {
    const c = {
      wood: Math.round(30 * Math.pow(1.65, lv - 1)),
      stone: Math.round(20 * Math.pow(1.65, lv - 1))
    };
    if (lv >= 3) c.gold = Math.round(20 * Math.pow(1.5, lv - 3));
    if (lv >= 6) c.gem = lv - 4;
    return c;
  }

  function storeCost(lv) {
    return scaleAfter10(storeBaseCost, lv);
  }

  function mineBaseCost(lv) {
    const c = {
      wood: Math.round(25 * Math.pow(1.65, lv - 1)),
      stone: Math.round(25 * Math.pow(1.65, lv - 1))
    };
    if (lv >= 3) c.gold = Math.round(15 * Math.pow(1.55, lv - 3));
    if (lv >= 6) c.gem = lv - 4;
    return c;
  }

  function mineCost(lv) {
    return scaleAfter10(mineBaseCost, lv);
  }

  function storeHomeReq(lv) {
    return Math.max(0, (lv - 1) * 3);
  }

  function mineHomeReq(lv) {
    return Math.max(0, (lv - 1) * 3);
  }

  function weaponHomeReq(wIdx) {
    return wIdx <= 35 ? Math.max(0, wIdx - 1) : 35 + (wIdx - 35) * 3;
  }

  function weaponBaseCost(wIdx) {
    const c = { gold: Math.round(8 * Math.pow(1.25, wIdx - 1)) };
    if (wIdx >= 8) c.gem = Math.max(1, Math.floor((wIdx - 4) * 1.5));
    if (wIdx >= 20) c.stone = Math.round(60 * Math.pow(1.16, wIdx - 20));
    return c;
  }

  function weaponCost(wIdx) {
    if (wIdx <= 0) return {};
    if (wIdx <= 35) return weaponBaseCost(wIdx);
    const t = weaponBaseCost(35);
    const n = wIdx - 35;
    return {
      gold: Math.round(t.gold * Math.pow(1.06, n)),
      gem: t.gem + 2 * n,
      stone: Math.round(t.stone * Math.pow(1.06, n))
    };
  }

  function recruitLevel(barracksLv) {
    if (barracksLv <= 0) return 0;
    if (barracksLv <= 10) return 1 + Math.round(((barracksLv - 1) * 29) / 9);
    return Math.min(60, 30 + Math.round((barracksLv - 10) * 0.75));
  }

  function unitPowerFactor(lv) {
    return lv <= 30 ? Math.pow(1.18, lv - 1) : Math.pow(1.18, 29) * Math.pow(1.04, lv - 30);
  }

  function unitHireCost(unitKey, lv) {
    const u = UNITS[unitKey];
    if (!u || !u.cost) return null;
    const cost = { gold: Math.round((u.cost.gold || 0) * Math.pow(unitPowerFactor(lv), 0.55)) };
    const gem = (u.cost.gem || 0) + (lv >= 11 ? Math.floor(lv / 5) : 0);
    if (gem > 0) cost.gem = gem;
    return cost;
  }

  function squadCap(barracksLv, vipLv = 0) {
    if (!barracksLv) return 0;
    const base = barracksLv <= 10 ? 3 + barracksLv * 3 : 33 + Math.floor((barracksLv - 10) / 2);
    const vipBonus = 3 * Math.floor(Math.max(0, Math.min(8, Math.floor(+vipLv || 0))) / 2);
    return base + vipBonus;
  }

  function eliteCap(barracksLv, vipLv = 0) {
    const b = Math.max(0, Math.min(MAX_BUILDING_LV, Math.floor(+barracksLv || 0)));
    const v = Math.max(0, Math.floor(+vipLv || 0));
    return 3 + Math.floor(b / 10) + (v >= 6 ? 2 : v >= 3 ? 1 : 0);
  }

  function mineGoldPerMin(mineLv) {
    if (!mineLv) return 0;
    return Math.round(mineLv <= 10 ? mineLv * Math.pow(1.12, mineLv - 1) : 28 * Math.pow(1.08, mineLv - 10));
  }

  function storeProtect(storeLv, vipLv = 0) {
    if (!storeLv) return 0;
    const vipMul = 1 + 0.05 * Math.max(0, +vipLv || 0);
    const base = storeLv <= 10 ? Math.pow(1.6, storeLv - 1) : Math.pow(1.6, 9) * Math.pow(1.1, storeLv - 10);
    return Math.round(120 * base * vipMul);
  }

  function nftDailyYield(netlistSize, nftLv, shelterLv) {
    const mult = Math.max(1, Math.min(4, (+netlistSize || 0) / 100));
    const lvFactor = Math.pow(1.05, Math.max(1, Math.min(29, nftLv | 0)) - 15);
    const r = mult * lvFactor;
    const homeBase = Math.max(300, Math.round((shelterWoodBase(Math.max(1, Math.min(MAX_SHELTER_LV, shelterLv | 0))) * 0.2) / 50) * 50) * 0.5 * r;
    return {
      gem: Math.round(10 * r),
      wood: Math.round(homeBase),
      stone: Math.round(homeBase),
      gold: Math.round(homeBase)
    };
  }

  function canTravelChapter(targetCh, { shelterLv = 0, questMain = 0, currentCh = 0 } = {}) {
    if (targetCh < 0 || targetCh >= CHAPTERS.length) return false;
    const ch = CHAPTERS[targetCh];
    if (shelterLv < ch.unlock) return false;
    if (ch.questGate >= 0 && questMain < ch.questGate && currentCh < targetCh) return false;
    return true;
  }

  function getUnlockedChapters(ctx) {
    return CHAPTERS.filter((c) => canTravelChapter(c.idx, ctx));
  }

  /**
   * 计算下一张尚未解锁的地图及其精确前置条件（避免已达老家等级却仍提示“Lv.6 解锁草地”）
   */
  function getNextChapterUnlockInfo({ shelterLv = 0, questMain = 0, currentCh = 0, cleared = [] } = {}) {
    const lv = Math.max(0, Math.floor(+shelterLv || 0));
    const qm = Math.max(0, Math.floor(+questMain || 0));
    const cur = Math.max(0, Math.floor(+currentCh || 0));
    const next = CHAPTERS.find((c) => !canTravelChapter(c.idx, { shelterLv: lv, questMain: qm, currentCh: cur }));
    if (!next) return null;
    const needLv = Math.max(0, next.unlock - lv);
    const needQuest = next.questGate >= 0 && cur < next.idx && qm < next.questGate ? next.questGate : -1;
    const parts = [];
    if (needLv > 0) parts.push(`老家 Lv.${next.unlock}`);
    if (needQuest >= 0) {
      const prevCh = Math.max(0, next.idx - 1);
      const prevCleared = Array.isArray(cleared) ? Math.max(0, Math.floor(+cleared[prevCh] || 0)) : 0;
      const postHint = prevCleared < 6 ? `·据点 ${prevCleared}/6` : '';
      parts.push(`主线 #${needQuest + 1}(当前 #${qm + 1}${postHint})`);
    }
    return {
      chapter: next,
      needLv,
      needQuest,
      summary: `解锁【${next.zh} ×${next.mul}】需 ${parts.join(' + ')}`
    };
  }

  /**
   * 推荐打大怪等级：老家推荐基础等级 + 可配偏移量（无下限，仅至少为 1 级怪）
   * 参考官方文案：Math.min(10, Math.floor(shelterLv / 4) + 1)
   */
  function getBossRecommendedLv(shelterLv, offset = 0) {
    const base = Math.min(10, Math.floor(Math.max(0, +shelterLv || 0) / 4) + 1);
    return Math.max(1, base + Math.round(+offset || 0));
  }

  function canAfford(inv, cost) {
    if (!inv || !cost) return false;
    for (const [k, v] of Object.entries(cost)) {
      if ((Number(inv[k]) || 0) < v) return false;
    }
    return true;
  }

  function outpostInfo(ch, clearedCount = 0) {
    const t = Math.max(0, Math.floor(+ch || 0)) * 6 + Math.max(0, Math.floor(+clearedCount || 0)) + 1;
    const capTier = 24;
    const n = Math.min(28, 4 + t);
    const hpMul = t <= capTier ? 1.6 * Math.pow(1.24, t) : 1.6 * Math.pow(1.24, capTier) * Math.pow(1.045, t - capTier);
    const dmgMul = t <= capTier ? Math.pow(1.09, t) : Math.pow(1.09, capTier) * Math.pow(1.02, t - capTier);
    const power = Math.round(n * 30 * hpMul * 0.6 + n * 8 * dmgMul * 12);
    return { t, n, hpMul, dmgMul, leader: t >= 3, power };
  }

  // 主线任务完全表（与线上 ba[0..102] + ya() 顺序及 goal 一一对应）
  const qHome = (n) => ({ id: `home${n}`, goal: { k: 'home', n } });
  const qForge = (n) => ({ id: `forge${n}`, goal: { k: 'weapon', n } });
  const qPost = (ch, n) => ({
    id: `${ch < 4 ? ['', 'g', 'b', 'c'][ch] : `p${ch}_`}post${n}`,
    goal: ch ? { k: 'posts', ch, n } : { k: 'posts', n }
  });
  const qBar = (n) => ({ id: `barracks${n}`, goal: { k: 'barracks', n } });
  const qMine = (n) => ({ id: `mine${n}`, goal: { k: 'mine', n } });
  const qStore = (n) => ({ id: `store${n}`, goal: { k: 'store', n } });
  const qBoss = (n) => ({ id: `boss${n}`, goal: { k: 'boss', n }, world: 'boss' });
  const qAttack = (n) => ({ id: `attack${n}`, goal: { k: 'attack', n }, world: 'attack' });
  const qNboss = (n) => ({ id: `nboss${n}`, goal: { k: 'bossKills', n } });
  const qRelic = (n) => ({ id: `relic${n}`, goal: { k: 'relics', n } });
  const qMap = (n) => ({ id: `map${n}`, goal: { k: 'map', n } });

  function buildLateQuests() {
    const out = [];
    for (let ch = 4; ch < CHAPTERS.length; ch++) {
      const n = Math.max(36, CHAPTERS[ch].unlock);
      const r = ch + 1 < CHAPTERS.length ? CHAPTERS[ch + 1].unlock - 1 : MAX_SHELTER_LV;
      const span = r - n + 1;
      const a = ch - 3;
      out.push(qMap(ch), qPost(ch, 1));
      for (let o = n; o <= r; o++) {
        out.push(qHome(o));
        for (let w = 36; w <= MAX_WEAPON_IDX; w++) {
          if (weaponHomeReq(w) === o) out.push(qForge(w));
        }
        for (let b = 11; b <= MAX_BUILDING_LV; b++) {
          if (barracksHomeReq(b) === o) out.push(qBar(b));
        }
        for (let s = 12; s <= MAX_BUILDING_LV; s += 2) {
          if (storeHomeReq(s) === o) out.push(qMine(s), qStore(s));
        }
        if (o === n + Math.floor(span / 3)) out.push(qPost(ch, 3), qAttack(10 + a * 5));
        if (o === n + Math.floor((span * 2) / 3)) {
          out.push(qPost(ch, 6), qNboss(40 + a * 15), qRelic(26 + a * 2), qBoss(30 + a * 10));
        }
      }
    }
    return out;
  }

  const MAIN_QUESTS = [
    { id: 'gather', goal: { k: 'gathered', n: 5 } },
    { id: 'wall1', goal: { k: 'home', n: 1 } },
    { id: 'forge1', goal: { k: 'weapon', n: 1 } },
    { id: 'night1', goal: { k: 'survived', n: 1 } },
    { id: 'home2', goal: { k: 'home', n: 2 } },
    { id: 'barracks1', goal: { k: 'barracks', n: 1 } },
    { id: 'miner2', goal: { k: 'unit', t: 'worker', n: 2 } },
    { id: 'barracks2', goal: { k: 'barracks', n: 2 } },
    { id: 'archer3', goal: { k: 'unit', t: 'archer', n: 3 } },
    { id: 'post1', goal: { k: 'posts', n: 1 } },
    qHome(3),
    qMine(1),
    { id: 'night3', goal: { k: 'survived', n: 3 } },
    { id: 'home4', goal: { k: 'home', n: 4 } },
    qBar(3),
    { id: 'post3', goal: { k: 'posts', n: 3 } },
    qStore(1),
    { id: 'forge5', goal: { k: 'weapon', n: 5 } },
    qHome(5),
    qNboss(1),
    { id: 'home6', goal: { k: 'home', n: 6 } },
    { id: 'post6', goal: { k: 'posts', n: 6 } },
    { id: 'leave', goal: { k: 'map', n: 1 } },
    { id: 'wopen', goal: { k: 'city', n: 1 } },
    { id: 'wboss', goal: { k: 'boss', n: 1 }, world: 'boss' },
    qHome(7),
    qPost(1, 1),
    { id: 'wally', goal: { k: 'ally', n: 1 }, world: 'ally' },
    qForge(8),
    qHome(8),
    qPost(1, 3),
    qMine(3),
    qBoss(3),
    qHome(9),
    qBar(4),
    qStore(3),
    qHome(10),
    qRelic(3),
    qPost(1, 6),
    qForge(11),
    qHome(11),
    qNboss(5),
    qHome(12),
    qHome(13),
    { id: 'gobi', goal: { k: 'map', n: 2 } },
    qPost(2, 1),
    qStore(4),
    { id: 'attack1', goal: { k: 'attack', n: 1 }, world: 'attack' },
    qHome(14),
    qForge(14),
    qPost(2, 3),
    qMine(5),
    qBoss(5),
    qHome(15),
    qBar(6),
    qRelic(8),
    qHome(16),
    qPost(2, 6),
    qAttack(3),
    qHome(17),
    qStore(6),
    qNboss(15),
    qHome(18),
    qForge(18),
    qBar(7),
    qHome(19),
    qBoss(10),
    qHome(20),
    qHome(21),
    { id: 'city', goal: { k: 'map', n: 3 } },
    qPost(3, 1),
    { id: 'king1', goal: { k: 'king', n: 1 }, world: 'king' },
    qHome(22),
    qBar(8),
    qPost(3, 3),
    qMine(8),
    qHome(23),
    qForge(23),
    qHome(24),
    qBar(9),
    qPost(3, 6),
    qHome(25),
    qAttack(10),
    qRelic(15),
    qHome(26),
    qStore(8),
    qHome(27),
    qBar(10),
    qForge(28),
    qHome(28),
    qNboss(40),
    qHome(29),
    qHome(30),
    qMine(10),
    qHome(31),
    qBoss(30),
    qHome(32),
    qForge(32),
    qHome(33),
    qRelic(25),
    qHome(34),
    qHome(35),
    qForge(35),
    ...buildLateQuests()
  ];

  const DAILY_QUESTS = [
    { id: 'd_night', goal: { k: 'survived', n: 1 } },
    { id: 'd_gather', goal: { k: 'gathered', n: 30 } },
    { id: 'd_kill', goal: { k: 'kills', n: 60 } },
    { id: 'd_boss', goal: { k: 'boss', n: 1 }, world: true }
  ];

  function toNum(v) {
    const n = +v;
    return Number.isFinite(n) ? n : 0;
  }

  function evaluateQuestMetric(kind, questState = {}, facts = {}, dailyCh = 0) {
    switch (kind) {
      case 'kills':
        return toNum(questState.vk ?? questState.kills);
      case 'city':
      case 'ally':
      case 'boss':
      case 'rally':
      case 'attack':
      case 'king':
        return toNum(facts[kind]);
      case 'posts':
        return Array.isArray(questState.cleared) ? toNum(questState.cleared[dailyCh]) : 0;
      default:
        return evaluateQuestGoal({ k: kind, n: Infinity }, questState, facts).cur;
    }
  }

  function evaluateQuestGoal(goal, questState = {}, facts = {}) {
    if (!goal) return { cur: 0, need: 0, done: false };
    let a = 0;
    switch (goal.k) {
      case 'gathered':
        a = toNum(questState.vg ?? questState.gathered);
        break;
      case 'home':
        a = toNum(questState.shelter?.lv);
        break;
      case 'weapon':
        a = toNum(questState.hero?.w);
        break;
      case 'survived':
        a = toNum(questState.survived);
        break;
      case 'barracks':
        a = toNum(questState.barracks);
        break;
      case 'mine':
        a = toNum(questState.mine);
        break;
      case 'store':
        a = toNum(questState.store);
        break;
      case 'squad':
        a = Array.isArray(questState.squad) ? questState.squad.length : 0;
        break;
      case 'unit':
        a = Array.isArray(questState.squad) ? questState.squad.filter((u) => u && u.t === goal.t).length : 0;
        break;
      case 'posts':
        if (goal.ch == null) {
          a = Array.isArray(questState.cleared) ? questState.cleared.reduce((s, x) => s + toNum(x), 0) : 0;
        } else {
          a = toNum(questState.cleared?.[goal.ch]);
        }
        break;
      case 'kills':
        a = toNum(questState.vk ?? questState.kills);
        break;
      case 'city':
      case 'ally':
      case 'boss':
      case 'rally':
      case 'attack':
      case 'king':
        a = toNum(facts[goal.k]);
        break;
      case 'map':
        a = toNum(questState.ch);
        break;
      case 'bossKills':
        a = toNum(questState.bossKills);
        break;
      case 'relics':
        a = Object.values(questState.relics || {}).reduce((s, x) => s + toNum(x), 0);
        break;
      default:
        a = 0;
    }
    const need = goal.n === Infinity ? Infinity : toNum(goal.n);
    return { cur: Math.min(a, need), need, done: a >= need };
  }

  function getActiveMainQuest(questMain = 0) {
    const idx = Math.max(0, Math.floor(+questMain || 0));
    return MAIN_QUESTS[idx] || null;
  }

  function getClaimableMainQuest(questState = {}, facts = {}) {
    const idx = Math.max(0, Math.floor(+questState?.quest?.main || 0));
    const q = MAIN_QUESTS[idx];
    if (!q) return null;
    const progress = evaluateQuestGoal(q.goal, questState, facts);
    if (!progress.done) return null;
    return { id: q.id, quest: q, index: idx, progress };
  }

  function getClaimableDailyQuests(questState = {}, facts = {}, leftVillage = false, todayUtc = new Date().toISOString().slice(0, 10)) {
    const daily = questState?.quest?.daily;
    if (!daily || (daily.date && daily.date !== todayUtc)) return [];
    const doneIds = Array.isArray(daily.done) ? daily.done : [];
    const base = daily.base || {};
    const out = [];
    for (const q of DAILY_QUESTS) {
      if (q.world && !leftVillage) continue;
      if (doneIds.includes(q.id)) continue;
      const curVal = Math.max(0, evaluateQuestMetric(q.goal.k, questState, facts) - toNum(base[q.goal.k]));
      if (curVal >= q.goal.n) {
        out.push({ id: q.id, quest: q, cur: Math.min(curVal, q.goal.n), need: q.goal.n });
      }
    }
    return out;
  }

  /**
   * 按老家等级与箭塔解锁阶梯划分成长阶段（用于智能阶段预设与面板引导）
   */
  const STAGES = [
    {
      id: 'village',
      minLv: 0,
      maxLv: 5,
      title: '阶段一 · 新手村按任务速升期',
      goal: '无箭塔稳守黑夜：紧跟主线任务领奖、招2矿工+3弩手、攒木石冲 Lv.6 出村'
    },
    {
      id: 'transition',
      minLv: 6,
      maxLv: 10,
      title: '阶段二 · 石墙冲箭塔期 (关无视黑夜)',
      goal: '无箭塔前严禁夜晚外出！白天高产图扫荡+派矿工，黑夜回营协防速冲 Lv.11 出箭塔'
    },
    {
      id: 'merchant',
      minLv: 11,
      maxLv: 20,
      title: '阶段三 · 箭塔解锁 · 双图通宵 + 商队起飞期',
      goal: '已激活箭塔！无缝切图通宵：先扫全图钻石矿+金宝箱再回近圈边采边守 + 每日2趟商队'
    },
    {
      id: 'endgame',
      minLv: 21,
      maxLv: 150,
      title: '阶段四 · 高阶城池全自动期',
      goal: '多座高阶塔护城：日夜双图先扫钻箱再近圈协防 + 商队 + 世界大怪 + 全自动领奖'
    }
  ];

  function getGrowthStage(shelterLv = 0) {
    const lv = Math.max(0, Math.floor(Number(shelterLv) || 0));
    return STAGES.find((s) => lv >= s.minLv && lv <= s.maxLv) || STAGES[STAGES.length - 1];
  }

  function caravanTravelMs(dist) {
    const clamped = Math.max(480, Math.min(1500, (Number(dist) || 0) * 6));
    return Math.round(clamped * 1000);
  }

  function caravanReward(homeLv, dist) {
    const lv = Math.max(1, Math.min(MAX_SHELTER_LV, Math.floor(+homeLv || 1)));
    const mult = 1 + (Number(dist) || 0) / 80;
    const base = shelterWoodBase(lv);
    return {
      gold: Math.round((base * 0.15 * mult) / 10) * 10,
      gem: Math.round(4 * mult)
    };
  }

  return {
    WORLD_BOUND,
    CAMP_R,
    WALL_R,
    MAP_R,
    GATE_HALF_ANGLE,
    HERO_RADIUS,
    WALL_COLLISION_THICKNESS,
    HERO_BASE_SPEED,
    DAY_LEN,
    NIGHT_LEN,
    DUSK_WARN,
    MAX_SHELTER_LV,
    MAX_BUILDING_LV,
    MAX_WEAPON_IDX,
    MAX_PASS_TIER,
    RANGED_WEAPON_INDICES,
    GOLDFARM_RANGED_LOCK_INDICES,
    isRangedWeaponIdx,
    CHAPTERS,
    SHELTER_TOWER_BASES,
    STAGES,
    MAIN_QUESTS,
    DAILY_QUESTS,
    RESOURCE_RADII,
    NODE_SPAWN_CFG,
    CARAVAN_ROB_STEAL_RATIO,
    CARAVAN_MIN_HOME_LV,
    CARAVAN_DAILY_MAX,
    RELICS,
    RELIC_MAP,
    MARKET_CFG,
    GACHA_PACKS,
    UNITS,
    shelterWoodBase,
    shelterTowerInfo,
    shelterInfo,
    shelterUpgradeCost,
    barracksCost,
    barracksHomeReq,
    storeCost,
    storeHomeReq,
    mineCost,
    mineHomeReq,
    weaponCost,
    weaponHomeReq,
    recruitLevel,
    unitPowerFactor,
    unitHireCost,
    squadCap,
    eliteCap,
    mineGoldPerMin,
    storeProtect,
    nftDailyYield,
    outpostInfo,
    evaluateQuestMetric,
    evaluateQuestGoal,
    getActiveMainQuest,
    getClaimableMainQuest,
    getClaimableDailyQuests,
    canTravelChapter,
    getUnlockedChapters,
    getNextChapterUnlockInfo,
    getBossRecommendedLv,
    getGrowthStage,
    canAfford,
    caravanTravelMs,
    caravanReward
  };
});
