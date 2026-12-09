/**
 * Suncrown (烈日王城) 主运行期引擎与控制面板 (world: "MAIN")
 * 架构：生命周期阶段预设 (Lv.0-5 / Lv.6-11 / Lv.12-20 / Lv.21+) + 实时状态驱动。
 * 严格零作弊：
 *  - 仅通过只读 Object.assign 钩子捕获原生 game / hud / world / net 实例；
 *  - 仅通过标准 KeyboardEvent (W/A/S/D + Space) 驱动角色移动与攻击；
 *  - 营地建设、切图、大地图、商队与领奖仅调用游戏原生 HUD / Game / Net 方法。
 */
(function (root, factory) {
  const F = typeof module === 'object' && module.exports ? require('./formulas') : root.__SC_FORMULAS__;
  const N = typeof module === 'object' && module.exports ? require('./nav') : root.__SC_NAV__;
  const P = typeof module === 'object' && module.exports ? require('./planner') : root.__SC_PLANNER__;
  const api = factory(F, N, P, root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__SC_AUTOPILOT__ = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F, N, P, root) {
  'use strict';

  const DEFAULT_CONFIG = {
    version: 42,
    enabled: false,
    presetMode: 'goldfarm', // 双模式精简架构：'smart' (🚀 升级) | 'goldfarm' (💰 打金，含 Lv.0-17 护钻起号 -> Lv.18+ 自动变现)
    // 采集设置
    gather: {
      chest: true,
      gem: true,
      crate: true,
      tree: true,
      rock: true,
      gold: true,
      palm: true,
      hungerThreshold: 38,
      safePostRadius: 22.5,
      pauseOnPostCombat: true,
      autoClearPosts: true
    },
    // 切图与守夜设置
    chapterSwitch: {
      seamlessMode: true,
      harvestCycle: false,
      autoSelectMaps: true,
      dayCh: 3,
      nightCh: 2,
      nightCollectRadius: 24,
      nightSweepHighValue: true,
      forceNightGatherWithoutTowers: false,
      seamlessBufferSec: 2.5,
      returnHomeBeforeSec: 4
    },
    // 围墙与避险（默认按老家最大血量 55% 百分比，破墙自动 +10%；白天有闲余木石先冲建筑）
    wall: {
      autoRepair: true,
      usePctThreshold: true,
      repairThresholdPct: 0.55,
      repairThreshold: 1000,
      maxRepairsPerNight: 3
    },
    // 营地建造优先级
    camp: {
      upgradeShelter: true,
      upgradeBarracks: true,
      upgradeWeapon: true,
      upgradeStore: true,
      upgradeMine: true,
      autoSendMiners: true,
      autoNftCollect: true,
      autoDeployElites: true,
      autoHire: true,
      hireUnit: 'archer',
      allowGemHire: true
    },
    // 自动跑商队
    caravan: {
      enabled: true,
      unit: 'archer'
    },
    // 白天大地图大怪、世界首领、绿洲、截商队与攻城
    world: {
      bossMode: 'quest', // 'off' | 'quest' | 'always' | 'hunt' (全图抢高阶大怪刷钻流)
      bossCampWorld: true,
      bossLevelOffset: 0,
      bossHuntMinLv: 0, // 0=按老家等级自动(Lv.32+默认Lv.7+)；可手动指定 1~10
      alliancePolicy: 'join_or_create', // 'join_or_create' | 'join' | 'create' | 'off'
      autoWorldBoss: false, // 默认关闭：避免世界首领反复打断主线/清据点与刷钻（需要摸奖时可在设置中手动开启）
      autoGemOasis: true, // 自动派闲置矿工/兵占领空闲极品矿绿洲
      autoRobCaravan: true, // 每日免费 3 次自动截敌方商队白抢 40% 金币+可交易钻
      raidEnabled: false,
      raidMaxRatio: 0.65,
      raidExcludeMage: true
    },
    // 自动领奖（主线 / 日常 / 签到 / 战令 / VIP / 周榜 / 联盟与王城礼物）
    claims: {
      autoQuest: true,
      autoSign: true,
      autoPass: true,
      autoVip: true,
      autoWeekly: true,
      autoAllyGifts: true
    },
    // 交易市场与打金变现设置（一条龙模式达 Lv.18 后全动态自动接管；严格保底防贱卖）
    market: {
      dynamicAuto: false, // 开启后随全服实时盘口自动比价择优币种并动态校准保底价/每单钻数
      autoSellGem: false,
      autoSellRelic: false,
      autoSellCard: false, // 自动把闲置非VIP可交易极品卡按全服参考价挂单变现
      autoGacha20: false, // 绑定钻攒满 850 颗自动 20 连抽洗可卖极品卡（严禁动用可交易钻）
      autoReprice: false, // 挂单被压价超时后自动撤单重挂到第一名（严格受保底价保护）
      repriceMinAgeMin: 15, // 至少挂满多少分钟未成交且被压价才撤单重挂
      protectTradableGems: false,
      token: 'BEM', // 'BEM' | 'USDT'
      priceMode: 'follow_market', // 'follow_market' | 'fixed'
      undercutPct: 0, // 跟全服真实深度价压低百分比 (默认 0% 平价排队，杜绝多号/朋友间互相砸盘卷地板)
      floorUnitPrice: 0.0007, // 每颗钻保底单价（铁律，绝不低于此价；实测市价约 0.0009 BEM）
      fixedUnitPrice: 0.0009, // 固定单价模式或全服无参考价时的单价
      reserveGems: 80, // 留底可交易钻石（不卖）
      batchQty: 300, // 每单挂卖颗数（300钻≈0.27 BEM，把 BEM 向上取整手续费损耗压到 ~14%）
      maxListings: 10, // 最多同时在售挂单数（服务端硬上限 30）
      relicPolicy: 'overflow5', // 'overflow5' | 'non_core' | 'all_spare'
      floorRelicPrice: 0.15, // 每层圣物保底总价（0.15 BEM ≈ $1.05）
      cooldownMs: 180000
    },
    // 界面状态
    ui: {
      collapsed: false,
      showAdvanced: false,
      advTab: 'gather',
      logsCollapsed: false,
      lowPower: 'off', // 'off' | 'eco' (12fps/0.6x) | 'ultra' (3fps/0.45x) | 'zero' (0fps 纯无渲染后台挂机)
      monitorUrl: '', // 可选：局域网集群看板上报地址，如 http://192.168.x.x:18888/api/report
      monitorLabel: '', // 可选：集群看板显示名称
      posRight: 12,
      posTop: 64
    }
  };

  /**
   * 增量合并默认配置：永不覆盖用户已保存的自定义参数
   */
  function mergeConfigPreserveUser(defaults, saved) {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return JSON.parse(JSON.stringify(defaults));
    }
    const out = Array.isArray(saved) ? saved.slice() : { ...saved };
    for (const [k, v] of Object.entries(defaults)) {
      if (out[k] === undefined) {
        out[k] = v && typeof v === 'object' && !Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : v;
      } else if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = mergeConfigPreserveUser(v, out[k]);
      }
    }
    return out;
  }

  /**
   * 版本迁移：custom 用户全部参数原封不动保留；仅对旧版 smart 预设自动同步新版本百倍提效开关
   */
  function migrateSavedConfig(defaults, saved) {
    const merged = mergeConfigPreserveUser(defaults, saved);
    const oldVer = Number(saved?.version) || 0;
    // 若用户从 v4.3.0 升级且仍保持旧占位默认值 (0.01 / 0.02 / 100)，自动校准到实测市价默认值（不覆盖自定义值）
    if (
      oldVer === 31 &&
      merged.market &&
      merged.market.token === 'BEM' &&
      merged.market.floorUnitPrice === 0.01 &&
      merged.market.fixedUnitPrice === 0.02 &&
      merged.market.batchQty === 100
    ) {
      merged.market.floorUnitPrice = defaults.market.floorUnitPrice;
      merged.market.fixedUnitPrice = defaults.market.fixedUnitPrice;
      merged.market.batchQty = defaults.market.batchQty;
      if (merged.market.floorRelicPrice === 1) merged.market.floorRelicPrice = defaults.market.floorRelicPrice;
    }
    // 修复旧版「破墙 +10% 永久卡死在 95%」导致的木/石漏水黑洞：从 <v33 升级时把异常偏高的修墙线自动回调至 60%
    if (oldVer > 0 && oldVer < 33 && merged.wall && Number(merged.wall.repairThresholdPct) >= 0.85) {
      merged.wall.repairThresholdPct = 0.60;
    }
    // v6.0.0 (cfg v37) 双模式迁移：旧版 'auto' 合并入 'goldfarm'，旧版 'assist' 归并入 'smart'
    if (merged.presetMode === 'auto') merged.presetMode = 'goldfarm';
    else if (merged.presetMode === 'assist') merged.presetMode = 'smart';

    if (oldVer > 0 && oldVer < 36 && merged.market && (merged.presetMode === 'goldfarm' || merged.market.dynamicAuto)) {
      if (Number(merged.market.undercutPct) === 1) merged.market.undercutPct = 0;
      if (Number(merged.market.repriceMinAgeMin) === 10) merged.market.repriceMinAgeMin = 15;
    }
    if (saved && (merged.presetMode === 'smart' || merged.presetMode === 'goldfarm') && oldVer < defaults.version) {
      applyPresetToConfig(merged, merged.presetMode);
      merged.version = defaults.version;
    } else if (oldVer < defaults.version) {
      merged.version = defaults.version;
    }
    return merged;
  }

  function applyPresetToConfig(cfg, presetMode) {
    const mode = presetMode === 'auto' ? 'goldfarm' : presetMode === 'assist' ? 'smart' : presetMode === 'smart' ? 'smart' : 'goldfarm';
    cfg.presetMode = mode;

    // 公共基础效率开关（双模式共用）
    cfg.gather.autoClearPosts = true;
    cfg.gather.safePostRadius = 22.5;
    cfg.chapterSwitch.seamlessMode = true;
    cfg.chapterSwitch.autoSelectMaps = true;
    cfg.chapterSwitch.nightCollectRadius = 24;
    cfg.chapterSwitch.nightSweepHighValue = true;
    cfg.chapterSwitch.forceNightGatherWithoutTowers = false;
    cfg.wall.autoRepair = true;
    cfg.wall.usePctThreshold = true;
    cfg.camp.autoSendMiners = true;
    cfg.camp.autoNftCollect = true;
    cfg.camp.autoDeployElites = true;
    cfg.camp.autoHire = true;
    cfg.camp.allowGemHire = true;
    cfg.caravan.enabled = true;
    cfg.caravan.unit = 'archer';
    cfg.claims.autoQuest = true;
    cfg.claims.autoSign = true;
    cfg.claims.autoPass = true;
    cfg.claims.autoVip = true;
    cfg.claims.autoWeekly = true;
    cfg.claims.autoAllyGifts = true;
    cfg.world.autoWorldBoss = false;
    if (!cfg.world.alliancePolicy) cfg.world.alliancePolicy = 'join_or_create';
    cfg.world.autoGemOasis = true;
    cfg.world.autoRobCaravan = true;

    if (mode === 'smart') {
      // 🚀 升级模式：全力冲老家/兵营/武器/主线/高阶新图，不锁 Lv.18；默认开启「全图抢高阶大怪刷钻流」(40只/h) + 每日世界首领；
      // 同时默认开启「溢余钻平滑变现」：动态留足未来 2 级老家+武器+招兵钻，超出部分 0% 平价卖 USDT 且单号最多挂 1 单防砸盘
      cfg.gather.hungerThreshold = Math.max(38, Number(cfg.gather.hungerThreshold) || 38);
      cfg.chapterSwitch.harvestCycle = false;
      cfg.world.bossMode = 'hunt';
      cfg.world.autoWorldBoss = true;
      if (cfg.market) {
        cfg.market.dynamicAuto = true;
        cfg.market.token = 'USDT';
        cfg.market.priceMode = 'follow_market';
        cfg.market.undercutPct = 0;
        cfg.market.repriceMinAgeMin = 15;
        cfg.market.reserveGems = 600;
        cfg.market.maxListings = 1;
        cfg.market.autoSellGem = true;
        cfg.market.autoReprice = true;
        cfg.market.autoSellRelic = false;
        cfg.market.autoSellCard = false;
        cfg.market.autoGacha20 = false;
        cfg.market.protectTradableGems = false;
      }
    } else {
      // 💰 打金模式：Lv.0-17 自动护钻速冲起号（起号期自动放行主线大怪/联盟/攻城打通戈壁），达 Lv.18+ 自动锁级刷钻 + 全动态 USDT 市场变现
      cfg.gather.hungerThreshold = Math.max(32, Number(cfg.gather.hungerThreshold) || 32);
      cfg.chapterSwitch.harvestCycle = true;
      cfg.world.bossMode = 'off';
      if (cfg.market) {
        cfg.market.dynamicAuto = true;
        cfg.market.token = 'USDT';
        cfg.market.undercutPct = 0;
        cfg.market.reserveGems = 0;
        cfg.market.repriceMinAgeMin = 15;
        cfg.market.protectTradableGems = true;
        cfg.market.autoSellGem = true;
        cfg.market.autoSellRelic = true;
        cfg.market.autoSellCard = true;
        cfg.market.autoGacha20 = true;
        cfg.market.autoReprice = true;
      }
    }
    return cfg;
  }

  /**
   * macOS 非活动桌面/遮挡防冻保活：
   * - 前台可见时原生 requestAnimationFrame 正常触发（< 110ms），零介入、零开销；
  /**
   * 后台标签页 / macOS 跨桌面全速保活时钟 (v6.3.0 升级版)：
   * - 优先用 Blob Web Worker 33ms 独立心跳（不受 Chrome 后台标签页 1000ms 主线程定时器限速）；
   * - 前台原生 rAF 正常时零介入、零双跑；
   * - 切标签页或切 macOS 桌面导致原生 rAF 停帧超 95ms 时，自动按 30Hz 驱动 rAF 回调并派发后台 beat 给挂机 tick/看板上报；
   * - 支持从旧版 v1 keepalive 免刷新无损热升级。
   */
  function installRafKeepAlive(win = typeof window !== 'undefined' ? window : null) {
    if (!win || typeof win.requestAnimationFrame !== 'function') {
      return win?.__SC_RAF_KEEPALIVE__ || null;
    }
    if (win.__SC_RAF_KEEPALIVE__ && win.__SC_RAF_KEEPALIVE__.version >= 2) {
      return win.__SC_RAF_KEEPALIVE__;
    }
    if (win.__SC_RAF_KEEPALIVE__ && typeof win.__SC_RAF_KEEPALIVE__.stopPump === 'function') {
      try {
        win.__SC_RAF_KEEPALIVE__.stopPump();
      } catch {}
    }
    const origRAF = win.requestAnimationFrame.bind(win);
    const origCAF = typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : () => {};
    const nowFn = () => (win.performance && typeof win.performance.now === 'function' ? win.performance.now() : Date.now());
    const setInt = typeof win.setInterval === 'function' ? win.setInterval.bind(win) : setInterval;
    const clrInt = typeof win.clearInterval === 'function' ? win.clearInterval.bind(win) : clearInterval;

    const pending = new Map();
    const beatListeners = new Set();
    let nextHandle = 1;
    let lastNativeAt = nowFn();
    let pumpTimer = null;
    let worker = null;
    let workerUrl = null;
    let workerRunning = false;
    let fallbackTicks = 0;

    function runBeat() {
      const now = nowFn();
      if (beatListeners.size > 0) {
        for (const fn of beatListeners) {
          try {
            fn(now);
          } catch {}
        }
      }
      if (pending.size === 0) {
        if (beatListeners.size === 0) stopPumpInternal();
        return;
      }
      // 单池模式直接由 44ms (~22.7fps) 定时批次驱动（严守游戏 dt=0.05s 上限，100% 满速且立省 62% 帧循环与 vsync 唤醒）
      if (!win.__SC_POOL_WIN__ && now - lastNativeAt < 95) return;
      const batch = Array.from(pending.entries());
      pending.clear();
      fallbackTicks++;
      for (const [, entry] of batch) {
        if (entry.done) continue;
        entry.done = true;
        try {
          origCAF(entry.nativeId);
        } catch {}
        try {
          entry.cb(now);
        } catch (err) {
          setTimeout(() => {
            throw err;
          }, 0);
        }
      }
    }

    function initWorkerOnce() {
      // 后台单池已由 Chrome 参数解除后台定时器节流，免建 40 个独立 V8 Worker 线程（立省 ~40 线程与数百 MB 内存）
      if (win.__SC_POOL_WIN__) return false;
      if (worker || typeof win.Worker !== 'function' || typeof win.Blob !== 'function' || typeof win.URL?.createObjectURL !== 'function') {
        return false;
      }
      try {
        const src = `let t=null;self.onmessage=e=>{if(e.data==='start'&&!t){t=setInterval(()=>self.postMessage(1),33);}else if(e.data==='stop'&&t){clearInterval(t);t=null;}};`;
        const blob = new win.Blob([src], { type: 'application/javascript' });
        workerUrl = win.URL.createObjectURL(blob);
        worker = new win.Worker(workerUrl);
        worker.onmessage = runBeat;
        worker.onerror = () => {
          try {
            worker?.terminate();
          } catch {}
          worker = null;
          workerRunning = false;
          if (pending.size > 0 || beatListeners.size > 0) ensurePump();
        };
        return true;
      } catch {
        worker = null;
        return false;
      }
    }

    function stopPumpInternal() {
      if (worker && workerRunning) {
        try {
          worker.postMessage('stop');
        } catch {}
        workerRunning = false;
      }
      if (pumpTimer != null) {
        clrInt(pumpTimer);
        pumpTimer = null;
      }
    }

    function ensurePump() {
      if (pending.size === 0 && beatListeners.size === 0) return;
      if (worker || initWorkerOnce()) {
        if (!workerRunning) {
          try {
            worker.postMessage('start');
            workerRunning = true;
          } catch {
            worker = null;
            workerRunning = false;
          }
        }
        if (workerRunning) return;
      }
      if (pumpTimer != null) return;
      pumpTimer = setInt(runBeat, win.__SC_POOL_WIN__ ? 44 : 33);
    }

    win.requestAnimationFrame = function scKeepAliveRAF(cb) {
      if (typeof cb !== 'function') return origRAF(cb);
      const id = nextHandle++;
      const entry = { cb, done: false, nativeId: 0 };
      pending.set(id, entry);
      if (!win.__SC_POOL_WIN__) {
        entry.nativeId = origRAF((ts) => {
          lastNativeAt = nowFn();
          if (entry.done) return;
          entry.done = true;
          pending.delete(id);
          cb(ts);
        });
      }
      ensurePump();
      return id;
    };

    win.cancelAnimationFrame = function scKeepAliveCAF(id) {
      const entry = pending.get(id);
      if (entry) {
        entry.done = true;
        pending.delete(id);
        try {
          origCAF(entry.nativeId);
        } catch {}
        return;
      }
      try {
        origCAF(id);
      } catch {}
    };

    const ctrl = {
      version: 2,
      get hasWorker() {
        return Boolean(worker);
      },
      get fallbackTicks() {
        return fallbackTicks;
      },
      get lastNativeAt() {
        return lastNativeAt;
      },
      get pendingSize() {
        return pending.size;
      },
      addBeatListener(fn) {
        if (typeof fn === 'function') {
          beatListeners.add(fn);
          ensurePump();
        }
      },
      removeBeatListener(fn) {
        beatListeners.delete(fn);
        if (pending.size === 0 && beatListeners.size === 0) stopPumpInternal();
      },
      stopPump() {
        stopPumpInternal();
      }
    };
    win.__SC_RAF_KEEPALIVE__ = ctrl;
    return ctrl;
  }

  /**
   * 后台可见性与防休眠保活：
   * - 挂机开启期间让 document.hidden=false / visibilityState='visible'，确保游戏源码 kd() 切标签页或切 macOS 桌面时仍照常向服务端自动存档、不丢进度；
   * - 捕获拦截 visibilitychange/blur 防止游戏清掉 WASD 按键；
   * - 持有非阻塞 Web Lock 防止 Chrome 内存节省/冻结机制挂起标签页。
   */
  function installBackgroundKeepAliveGuard(win = typeof window !== 'undefined' ? window : null) {
    if (!win || !win.document || win.__SC_BG_GUARD_INSTALLED__) return;
    win.__SC_BG_GUARD_INSTALLED__ = true;
    const doc = win.document;
    const isActive = () => Boolean(win.__SC_AP_CTX__?.runtime?.config?.enabled);

    try {
      const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
      const visDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
      if (hiddenDesc?.get) {
        Object.defineProperty(doc, 'hidden', {
          configurable: true,
          get() {
            return isActive() ? false : hiddenDesc.get.call(this);
          }
        });
      }
      if (visDesc?.get) {
        Object.defineProperty(doc, 'visibilityState', {
          configurable: true,
          get() {
            return isActive() ? 'visible' : visDesc.get.call(this);
          }
        });
      }
    } catch {}

    const blockWhenActive = (e) => {
      if (isActive()) {
        e.stopImmediatePropagation();
      }
    };
    doc.addEventListener('visibilitychange', blockWhenActive, true);
    win.addEventListener('blur', blockWhenActive, true);

    // 申请 Web Lock 阻止 Chrome 内存节省程序冻结/休眠后台游戏标签页
    try {
      if (win.navigator?.locks?.request && !win.__SC_BG_LOCK_HELD__) {
        win.__SC_BG_LOCK_HELD__ = true;
        win.navigator.locks.request('sc_tab_keepalive', () => new Promise(() => {})).catch(() => {});
      }
    } catch {}
  }

  function startBrowserAutopilot() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;

    // 第一时间挂载防冻 rAF 保活（必须在游戏模块注册主循环前就位）
    installRafKeepAlive(window);

    const EXT_VERSION = (typeof globalThis !== 'undefined' && globalThis.__SC_EXT_VERSION__) || '5.2.2';
    let isHotReload = false;
    let preservedHotState = null;

    // 0. 零刷新热更新：若页面已有运行中的旧实例，先无损交接 refs/状态并彻底卸载旧定时器与监听
    if (typeof window.__SC_AP_DISPOSE__ === 'function') {
      try {
        preservedHotState = window.__SC_AP_DISPOSE__() || window.__SC_AP_HOT_STATE__ || null;
        isHotReload = true;
      } catch {}
    } else if (window.__SC_AP_STARTED__ && window.__SC_AP_CTX__) {
      // 兼容从 v2.4.0 及更早无 dispose 钩子的在线实例直接热升级，无需刷新游戏页面
      try {
        const oldCtx = window.__SC_AP_CTX__;
        if (oldCtx.refs && typeof oldCtx.refs === 'object') {
          window.__SC_REFS__ = { ...(window.__SC_REFS__ || {}), ...oldCtx.refs };
        }
        if (oldCtx.runtime) {
          preservedHotState = {
            config: oldCtx.runtime.config ? JSON.parse(JSON.stringify(oldCtx.runtime.config)) : null,
            logs: Array.isArray(oldCtx.runtime.logs) ? oldCtx.runtime.logs.slice(0, 30) : [],
            repairsThisNight: Number(oldCtx.runtime.repairsThisNight) || 0,
            duskSwitched: Boolean(oldCtx.runtime.duskSwitched),
            prevPhase: oldCtx.runtime.prevPhase ?? null,
            prevDay: oldCtx.runtime.prevDay ?? null,
            prevWallHp: oldCtx.runtime.prevWallHp ?? null
          };
          oldCtx.runtime.config.enabled = false;
          if (oldCtx.runtime.config.ui) oldCtx.runtime.config.ui.collapsed = true;
        }
        if (oldCtx.refs) {
          oldCtx.refs.game = null;
          oldCtx.refs.hud = null;
        }
        document.getElementById('sc-autopilot-root')?.remove();
        isHotReload = true;
      } catch {}
    }
    window.__SC_AP_STARTED__ = true;

    const BRIDGE_REQ = 'SC_BRIDGE_TO_MAIN';
    const BRIDGE_RES = 'SC_MAIN_TO_BRIDGE';
    const refs = (window.__SC_REFS__ = window.__SC_REFS__ || { game: null, hud: null, world: null, market: null, net: null, cfg: null, stage: null });

    const runtime = {
      config: preservedHotState?.config
        ? migrateSavedConfig(DEFAULT_CONFIG, preservedHotState.config)
        : mergeConfigPreserveUser(DEFAULT_CONFIG, null),
      manualYieldUntil: 0,
      globalBackoffUntil: 0,
      backoffReason: '',
      botHeldKeys: new Set(),
      lockedNodeId: null,
      lockedEnemyId: null,
      stallState: null,
      slideState: null,
      postAvoidState: {},
      nodeBlacklist: {},
      duskSwitched: Boolean(preservedHotState?.duskSwitched),
      prevPhase: preservedHotState?.prevPhase ?? null,
      prevDay: preservedHotState?.prevDay ?? null,
      prevWallHp: preservedHotState?.prevWallHp ?? null,
      repairsThisNight: Number(preservedHotState?.repairsThisNight) || 0,
      hiredThisNight: 0,
      lastRepairWaitUntil: 0,
      manualWorldClosedNight: null,
      botEscapeWorldOpen: false,
      botBossCampingOpen: false,
      botBossCampOpenedAt: 0,
      bossCampManualPauseUntil: 0,
      forceReturnCamp: false,
      lastEconAt: 0,
      lastClaimAt: 0,
      econCooldowns: {},
      claimCooldowns: {},
      lastWorldPollAt: 0,
      lastBossFightAt: 0,
      bossHourUntil: 0,
      bossScanSectorIdx: Math.floor(Math.random() * 5),
      lastBossScanAt: 0,
      bossScanBusy: false,
      bossClaimPending: false,
      bossBrokerDownUntil: 0,
      bossBrokerClaimedIds: [],
      bossBrokerPending: new Map(),
      bossBrokerReqSeq: 1,
      bossOwnerRand: Math.random().toString(36).slice(2, 8),
      worldBossCache: {},
      bossDeadReport: [],
      bossHuntStats: preservedHotState?.bossHuntStats || { kills: 0, stolen: 0, gems: 0, lastAt: 0 },
      failedBossUntil: {},
      worldOpenGuardSince: 0,
      lastCaravanAttemptAt: 0,
      lastRaidAttemptAt: 0,
      lastSiegeTriggerAt: 0,
      siegeTriggerPending: false,
      lastQuestSyncAt: 0,
      moveDesyncSince: 0,
      marketBusy: false,
      lastMarketPollAt: 0,
      lastMarketListAt: 0,
      lastRepriceAt: 0,
      marketFailUntil: 0,
      marketJitterMs: Math.floor(Math.random() * 45000), // 多号随机错峰 0~45s，避免同秒齐刷刷撞单
      marketSnapshot: null,
      marketLastError: '',
      lastWorldBossPollAt: 0,
      lastWorldBossFightAt: 0,
      lastOasisAttemptAt: 0,
      lastRobAttemptAt: 0,
      lastAllyGiftPollAt: 0,
      profitStats: preservedHotState?.profitStats || {
        startAt: Date.now(),
        lastTradable: null,
        farmedTradable: 0,
        suppressGainUntil: 0
      },
      choppingNodeId: null,
      eatingEmergency: false,
      healingRetreat: false,
      lastNightHoldWall: false,
      lastHarvestCycleAt: Number(preservedHotState?.lastHarvestCycleAt) || 0,
      lastTravelAt: 0,
      harvestCycleCh: null,
      mapHighValueHarvested: 0,
      prevAliveHighValueIds: new Set(),
      prevMapCh: null,
      outpostFailLog: preservedHotState?.outpostFailLog ? { ...preservedHotState.outpostFailLog } : {},
      outpostProbe: null,
      disengagingOutpost: null,
      campErrandWaitSince: 0,
      campErrandReturnCdUntil: 0,
      lastHireSquadLen: null,
      hireNoGrowthCount: 0,
      hireBlockedUntil: Number(preservedHotState?.hireBlockedUntil) || 0,
      hireBlockedSquadLen: preservedHotState?.hireBlockedSquadLen ?? null,
      navCache: null,
      mission: { id: 'IDLE', until: 0 },
      updateInfo: null,
      updateDismissedVer: null,
      popupSeenAt: {},
      lastCombatMode: null,
      rateSamples: [],
      actionText: '待机',
      logs: Array.isArray(preservedHotState?.logs) ? preservedHotState.logs.slice(0, 36) : []
    };

    function addLog(msg) {
      const d = new Date();
      const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      runtime.logs.unshift(`[${ts}] ${msg}`);
      if (runtime.logs.length > 36) runtime.logs.length = 36;
    }

    if (isHotReload) {
      addLog(`🔥 已免刷新热更新至 v${EXT_VERSION}`);
    }

    function setBackoff(ms, reason) {
      const until = Date.now() + ms;
      if (until > runtime.globalBackoffUntil) {
        runtime.globalBackoffUntil = until;
        runtime.backoffReason = reason || '限流退避';
        addLog(`触发全局退避 ${(ms / 1000).toFixed(0)}s (${runtime.backoffReason})`);
      }
    }

    // ---------------- 1. 只读 Object.assign 钩子捕获原生实例（单次安装，热更新零嵌套） ----------------
    // 重要：world (kl) 在 constructor 里先执行 Object.assign(this, ...)，之后才赋值 this.isOpen = !1，
    // 因此绝对不能在 hook 里判断 'isOpen' in target，而是直接匹配 onBossFight / onSiegeFight / open！
    function hookGameLoad(g) {
      if (!g || g.__scLoadHooked || typeof g.load !== 'function') return;
      g.__scLoadHooked = true;
      const origLoad = g.load;
      g.load = function (...args) {
        const prevGem = Math.floor(Number(g.inv?.gem) || 0);
        const prevCh = g.ch;
        const hadPlay = Number(g.day) > 0;
        const ret = origLoad.apply(this, args);
        try {
          if (ret && hadPlay) {
            const newGem = Math.floor(Number(g.inv?.gem) || 0);
            if (newGem < prevGem || g.ch !== prevCh) {
              window.__SC_ON_LOG__?.(
                `⚠️ 服务端存档重载 (g.load)：钻 ${prevGem}→${newGem} (${newGem - prevGem}) · 图 ${prevCh}→${g.ch}`
              );
            }
          }
          if (ret && typeof window.__SC_ON_GAME_LOAD__ === 'function') {
            window.__SC_ON_GAME_LOAD__();
          }
        } catch {}
        return ret;
      };
    }

    function hookNetDiagnostics(net) {
      if (!net || net.__scNetDiagHooked) return;
      net.__scNetDiagHooked = true;
      if (typeof net.onFix === 'function') {
        const origOnFix = net.onFix.bind(net);
        net.onFix = function (fix) {
          const g = window.__SC_REFS__?.game;
          const beforeGem = g ? Math.floor(Number(g.inv?.gem) || 0) : null;
          const ret = origOnFix(fix);
          const fixGem = fix?.inv && Number.isFinite(+fix.inv.gem) ? Math.floor(+fix.inv.gem) : null;
          const delta = beforeGem != null && fixGem != null ? fixGem - beforeGem : 0;
          if (delta < 0) {
            // 服务端回滚的未入袋钻石必须同步从 farmedTradable 扣除，防止毛产速率被高估
            try {
              const ps = window.__SC_AP_CTX__?.runtime?.profitStats;
              if (ps) {
                ps.farmedTradable = Math.max(0, (Number(ps.farmedTradable) || 0) + delta);
                if (g) ps.lastTradable = P.computeTradableGems(g.inv?.gem || 0, g.gemBound || 0).tradable;
              }
            } catch {}
          }
          if (fix?.full || delta < 0) {
            window.__SC_ON_LOG__?.(
              `⚠️ 服务端校验修正 (onFix)：钻 ${beforeGem}→${fixGem ?? '?'} (${delta})${fix?.full ? ' [full重载]' : ''}`
            );
          }
          return ret;
        };
      }
      if (typeof net.onStale === 'function') {
        const origOnStale = net.onStale.bind(net);
        net.onStale = async function (...args) {
          const g = window.__SC_REFS__?.game;
          const beforeGem = g ? Math.floor(Number(g.inv?.gem) || 0) : null;
          const beforeCh = g ? g.ch : null;
          const ret = await origOnStale(...args);
          const g2 = window.__SC_REFS__?.game;
          const afterGem = g2 ? Math.floor(Number(g2.inv?.gem) || 0) : null;
          const afterCh = g2 ? g2.ch : null;
          window.__SC_ON_LOG__?.(
            `⚠️ 服务端存档冲突 (409 onStale)：钻 ${beforeGem}→${afterGem} (${(afterGem ?? 0) - (beforeGem ?? 0)}) · 图 ${beforeCh}→${afterCh}`
          );
          return ret;
        };
      }
    }

    function getBossBrokerOwner() {
      return String(refs.world?.myId || runtime.config.ui?.monitorLabel || refs.hud?.nameEl?.textContent?.trim() || `tab_${runtime.bossOwnerRand}`);
    }

    function getBossBrokerBaseUrl() {
      const mUrl = String(runtime.config.ui?.monitorUrl || '').trim();
      if (mUrl) {
        try {
          const u = new URL(mUrl);
          return `${u.origin}/api/boss`;
        } catch {}
      }
      return 'http://127.0.0.1:18888/api/boss';
    }

    async function bossBrokerCall(endpoint, payload) {
      const now = Date.now();
      if (now < (runtime.bossBrokerDownUntil || 0)) return null;
      const base = getBossBrokerBaseUrl();
      const url = `${base}/${endpoint}`;
      const body = { owner: getBossBrokerOwner(), ...(payload || {}) };
      const useBridge = Boolean(String(runtime.config.ui?.monitorUrl || '').trim());
      if (useBridge) {
        return new Promise((resolve) => {
          const reqId = runtime.bossBrokerReqSeq++;
          const timer = setTimeout(() => {
            runtime.bossBrokerPending.delete(reqId);
            resolve(null);
          }, 1200);
          runtime.bossBrokerPending.set(reqId, (data) => {
            clearTimeout(timer);
            resolve(data);
          });
          try {
            window.postMessage({ source: BRIDGE_RES, type: 'BOSS_BROKER', reqId, url, payload: body }, window.location.origin);
          } catch {
            clearTimeout(timer);
            runtime.bossBrokerPending.delete(reqId);
            resolve(null);
          }
        });
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 700) : null;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl?.signal
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch {
        runtime.bossBrokerDownUntil = Date.now() + 60000;
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function ensureBossHooks(net, world, hud) {
      if (net && !net.__scBossApiHooked) {
        net.__scBossApiHooked = true;
        if (typeof net.bossStart === 'function') {
          const origBossStart = net.bossStart.bind(net);
          net.bossStart = async function (bossId) {
            try {
              const res = await origBossStart(bossId);
              window.__SC_ON_BOSS_EVENT__?.({ type: 'start_ok', bossId, res });
              return res;
            } catch (err) {
              window.__SC_ON_BOSS_EVENT__?.({ type: 'start_err', bossId, code: err?.message || 'err' });
              throw err;
            }
          };
        }
        if (typeof net.bossEnd === 'function') {
          const origBossEnd = net.bossEnd.bind(net);
          net.bossEnd = async function (payload) {
            const res = await origBossEnd(payload);
            window.__SC_ON_BOSS_EVENT__?.({ type: 'end_ok', payload, res });
            return res;
          };
        }
      }
      if (world && typeof world.onPush === 'function' && !world.__scBossPushHooked) {
        world.__scBossPushHooked = true;
        const origOnPush = world.onPush.bind(world);
        world.onPush = function (ev) {
          const ret = origOnPush(ev);
          try {
            if (ev && ev.type === 'boss' && ev.boss) {
              window.__SC_ON_BOSS_EVENT__?.({ type: 'push_boss', boss: ev.boss });
            }
          } catch {}
          return ret;
        };
      }
      if (hud && typeof hud.arenaResult === 'function' && !hud.__scBossResHooked) {
        hud.__scBossResHooked = true;
        const origArenaResult = hud.arenaResult.bind(hud);
        hud.arenaResult = function (payload) {
          try {
            if (payload && !payload.world) {
              window.__SC_ON_BOSS_EVENT__?.({ type: 'arena_result', res: payload });
            }
          } catch {}
          return origArenaResult(payload);
        };
      }
    }

    window.__SC_ON_BOSS_EVENT__ = (ev) => {
      if (!ev) return;
      const now = Date.now();
      const cache = runtime.worldBossCache || (runtime.worldBossCache = {});
      if (ev.type === 'push_boss' && ev.boss && ev.boss.id != null) {
        if (Number(ev.boss.hp) > 0) cache[ev.boss.id] = { ...ev.boss, _seenAt: now };
        else {
          delete cache[ev.boss.id];
          runtime.bossDeadReport.push(ev.boss.id);
        }
      } else if (ev.type === 'start_err') {
        const code = String(ev.code || '');
        if (ev.bossId != null) {
          if (code === 'boss_gone' || code === 'gone') runtime.bossDeadReport.push(ev.bossId);
          bossBrokerCall('release', { bossId: ev.bossId, killed: code === 'boss_gone' || code === 'gone' });
        }
        if (code === 'boss_hour') {
          runtime.bossHourUntil = now + 180000;
          addLog('🏆 本小时 40 场大怪已打满 · 自动切回挖矿发育，3分钟后复检');
        } else if (code === 'rate' || code === 'busy') {
          setBackoff(12000, `boss_${code}`);
        } else if (ev.bossId != null) {
          runtime.failedBossUntil[ev.bossId] = now + 25000;
          delete cache[ev.bossId];
        }
      } else if (ev.type === 'arena_result' && ev.res) {
        const r = ev.res;
        const got = r.got || {};
        const gemGot = Math.max(0, Math.floor(Number(got.gem) || 0));
        const goldGot = Math.max(0, Math.floor(Number(got.gold) || 0));
        const dead = Boolean(r.killed || r.gone || Number(r.hp) <= 0);
        if (runtime.lastHuntBossId != null) {
          if (dead) {
            delete cache[runtime.lastHuntBossId];
            runtime.bossDeadReport.push(runtime.lastHuntBossId);
          }
          bossBrokerCall('release', { bossId: runtime.lastHuntBossId, killed: dead });
        }
        runtime.bossHuntStats = runtime.bossHuntStats || { kills: 0, stolen: 0, gems: 0, lastAt: 0 };
        runtime.bossHuntStats.lastAt = now;
        const secTxt = r.sec != null ? `${r.sec}s` : '?s';
        const lvTxt = r.lv || runtime.lastHuntBossLv || '?';
        if (r.killed || gemGot > 0) {
          runtime.bossHuntStats.kills++;
          runtime.bossHuntStats.gems += gemGot;
          const relTxt = got.relic ? ` +圣物(${got.relic})` : '';
          addLog(`🐉 斩杀 Lv.${lvTxt} 大怪 (${secTxt})：+${gemGot} 钻 +${goldGot} 金${relTxt}`);
        } else if (r.gone) {
          runtime.bossHuntStats.stolen = (runtime.bossHuntStats.stolen || 0) + 1;
          addLog(`⚔️ Lv.${lvTxt} 大怪被他服抢先 (${secTxt})：+${goldGot} 金`);
        }
      }
    };

    window.__SC_ON_GAME_LOAD__ = () => {
      runtime.lastEconAt = Date.now();
      runtime.lastClaimAt = Date.now();
    };
    window.__SC_ON_LOG__ = addLog;
    window.__SC_ON_BACKOFF__ = setBackoff;
    window.__SC_HOOK_NET_DIAG__ = hookNetDiagnostics;
    if (refs.game) hookGameLoad(refs.game);
    if (refs.net) hookNetDiagnostics(refs.net);
    if (refs.net || refs.world || refs.hud) ensureBossHooks(refs.net, refs.world, refs.hud);

    if (!window.__SC_GLOBAL_HOOKS_INSTALLED__) {
      window.__SC_GLOBAL_HOOKS_INSTALLED__ = true;
      const origAssign = Object.assign;
      Object.assign = function (target, ...sources) {
        const res = origAssign.apply(this, arguments);
        try {
          const shared = window.__SC_REFS__;
          if (shared && target && typeof target === 'object') {
            if (target.stage && target.game && target.cfg) {
              if (!shared.stage) {
                shared.stage = target.stage;
                window.__SC_APPLY_LOW_POWER__?.();
              }
              if (!shared.game) {
                shared.game = target.game;
                shared.cfg = target.cfg;
                hookGameLoad(target.game);
              }
            }
            if (target.game && target.cfg && typeof target.onTravel === 'function' && typeof target.onClaim === 'function') {
              shared.hud = target;
              shared.game = target.game;
              shared.cfg = target.cfg;
              hookGameLoad(target.game);
              window.__SC_ON_LOG__?.('已连接游戏 HUD 与主控实例');
            }
            if (target.net && target.game && typeof target.onBossFight === 'function' && typeof target.onSiegeFight === 'function') {
              shared.world = target;
              shared.net = target.net;
              shared.game = target.game;
              hookGameLoad(target.game);
              window.__SC_HOOK_NET_DIAG__?.(target.net);
              window.__SC_ON_LOG__?.('已连接大地图与网络模块');
            }
            if (target.net && target.game && typeof target.flush === 'function' && typeof target.onChanged === 'function' && typeof target.elitesOut === 'function') {
              shared.market = target;
              shared.net = target.net;
              shared.game = target.game;
              hookGameLoad(target.game);
              window.__SC_HOOK_NET_DIAG__?.(target.net);
              window.__SC_ON_LOG__?.('已连接交易市场模块');
            }
            if (target.net && target.game && !shared.net) {
              shared.net = target.net;
              if (!shared.game) shared.game = target.game;
            }
          }
        } catch {
          // 永不干扰游戏初始化
        }
        return res;
      };

      if (typeof window.fetch === 'function') {
        const origFetch = window.fetch;
        window.fetch = function (...args) {
          const p = origFetch.apply(this, args);
          try {
            p.then((res) => {
              if (res && res.status === 429) {
                window.__SC_ON_BACKOFF__?.(15000, 'HTTP 429');
              }
            }).catch(() => {});
          } catch {}
          return p;
        };
      }
    }

    // ---------------- 2. 标准 KeyboardEvent 驱动 + 用户按键让权 ----------------
    const KEY_META = {
      w: { key: 'w', code: 'KeyW', keyCode: 87 },
      a: { key: 'a', code: 'KeyA', keyCode: 65 },
      s: { key: 's', code: 'KeyS', keyCode: 83 },
      d: { key: 'd', code: 'KeyD', keyCode: 68 },
      ' ': { key: ' ', code: 'Space', keyCode: 32 }
    };

    function emitKey(type, k) {
      const meta = KEY_META[k];
      if (!meta) return;
      try {
        const ev = new KeyboardEvent(type, {
          key: meta.key,
          code: meta.code,
          keyCode: meta.keyCode,
          which: meta.keyCode,
          bubbles: true,
          cancelable: true
        });
        window.dispatchEvent(ev);
      } catch {}
    }

    function setBotKeys(desiredSet) {
      for (const k of Array.from(runtime.botHeldKeys)) {
        if (!desiredSet.has(k)) {
          runtime.botHeldKeys.delete(k);
          emitKey('keyup', k);
        }
      }
      for (const k of desiredSet) {
        if (!runtime.botHeldKeys.has(k)) {
          runtime.botHeldKeys.add(k);
          emitKey('keydown', k);
        }
      }
    }

    function releaseAllBotKeys() {
      if (runtime.botHeldKeys.size > 0) {
        setBotKeys(new Set());
      }
    }

    function applyVectorToKeys(moveVec, attack, strictAxis = false) {
      const keys = new Set();
      if (moveVec) {
        const ax = moveVec.x || 0;
        const az = moveVec.z || 0;
        // 施密特触发器迟滞死区：按下需 > 0.36，松开需 < 0.14，彻底消除 0°/45° 临界角高频抖动
        const onTh = strictAxis ? 0.18 : 0.36;
        const offTh = strictAxis ? 0.08 : 0.14;

        const heldA = runtime.botHeldKeys.has('a');
        const heldD = runtime.botHeldKeys.has('d');
        const heldW = runtime.botHeldKeys.has('w');
        const heldS = runtime.botHeldKeys.has('s');

        if (ax < -(heldA ? offTh : onTh)) keys.add('a');
        else if (ax > (heldD ? offTh : onTh)) keys.add('d');

        if (az < -(heldW ? offTh : onTh)) keys.add('w');
        else if (az > (heldS ? offTh : onTh)) keys.add('s');
      }
      if (attack) {
        keys.add(' ');
        // 防游戏失焦/弹窗清空 wd 导致按键假死：若攻击冷却已就绪却超过 0.25s 未出刀，重发一次空格脉冲
        const g = refs.game;
        if (g && g.hero && g.hero.atkT < -0.25 && runtime.botHeldKeys.has(' ')) {
          runtime.botHeldKeys.delete(' ');
          emitKey('keyup', ' ');
        }
      }
      // 防移动键失步假死：若 bot 认为正按着 WASD，但游戏内 g.hero.moving 已为 false 超过 250ms（如战报弹窗/切窗口清空了游戏按键集），立即重发一次 keydown 脉冲！
      const wantsMove = keys.has('w') || keys.has('a') || keys.has('s') || keys.has('d');
      const gNow = refs.game;
      if (wantsMove && gNow && gNow.hero && !gNow.down && !gNow.arena && !gNow.hero.moving) {
        const tNow = Date.now();
        if (!runtime.moveDesyncSince) {
          runtime.moveDesyncSince = tNow;
        } else if (tNow - runtime.moveDesyncSince >= 250) {
          runtime.moveDesyncSince = tNow;
          for (const mk of ['w', 'a', 's', 'd']) {
            if (runtime.botHeldKeys.has(mk)) {
              runtime.botHeldKeys.delete(mk);
              emitKey('keyup', mk);
            }
          }
        }
      } else {
        runtime.moveDesyncSince = 0;
      }
      setBotKeys(keys);
    }

    function toggleEnabled(sourceLabel = 'F8') {
      runtime.config.enabled = !runtime.config.enabled;
      releaseAllBotKeys();
      persistConfig();
      addLog(`${sourceLabel} ${runtime.config.enabled ? '启动自动辅助' : '暂停自动辅助'}`);
      renderPanel();
    }

    const onKeyDown = (e) => {
      if (!e.isTrusted) return;
      const k = String(e.key || '').toLowerCase();
      // 支持 F8 或 Alt+P（避免部分 Mac 笔记本 F8 被系统设为媒体播放键）
      if (e.key === 'F8' || (e.altKey && k === 'p')) {
        e.preventDefault();
        toggleEnabled(e.key === 'F8' ? 'F8' : 'Alt+P');
        return;
      }
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        const path0 = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
        if (path0 && ['INPUT', 'SELECT', 'TEXTAREA'].includes(path0.tagName)) return;
        runtime.manualYieldUntil = Date.now() + 3500;
        releaseAllBotKeys();
      }
    };
    const onVisibilityChange = () => {
      if (!runtime.config.enabled && document.hidden) releaseAllBotKeys();
    };
    const onBlurKeepAlive = () => {
      if (!runtime.config.enabled) releaseAllBotKeys();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('blur', onBlurKeepAlive);
    window.addEventListener('focus', onBlurKeepAlive);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // ---------------- 3. 配置持久化通信 (MAIN <-> ISOLATED) ----------------
    function persistConfig() {
      try {
        window.postMessage({ source: BRIDGE_RES, type: 'SAVE_CFG', config: runtime.config }, window.location.origin);
      } catch {}
    }

    const onBridgeMessage = (ev) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data;
      if (!msg || msg.source !== BRIDGE_REQ) return;
      if (msg.type === 'LOAD_CFG' && msg.config) {
        runtime.config = migrateSavedConfig(DEFAULT_CONFIG, msg.config);
        try {
          const defLp = !msg.config?.ui?.lowPower && localStorage.getItem('sc_low_power_default');
          if (defLp && ['off', 'eco', 'ultra', 'zero'].includes(defLp)) {
            runtime.config.ui.lowPower = defLp;
          }
        } catch {}
        applyLowPowerMode();
        applyHostPosition();
        renderShell();
      } else if (msg.type === 'TOGGLE_UI') {
        runtime.config.ui.collapsed = !runtime.config.ui.collapsed;
        persistConfig();
        renderShell();
      } else if (msg.type === 'MONITOR_COMMANDS' && Array.isArray(msg.commands)) {
        for (const c of msg.commands) {
          if (!c || !c.action) continue;
          if (c.action === 'enable' || c.action === 'disable') {
            runtime.config.enabled = c.action === 'enable';
            persistConfig();
            renderShell();
          } else if (c.action === 'lowPower' && typeof window.__SC_SET_LOW_POWER__ === 'function') {
            window.__SC_SET_LOW_POWER__(c.value);
          } else if (c.action === 'preset' && typeof window.__SC_SET_PRESET__ === 'function') {
            window.__SC_SET_PRESET__(c.value);
          }
        }
      } else if (msg.type === 'BOSS_BROKER_RES' && msg.reqId != null) {
        const resolver = runtime.bossBrokerPending?.get(msg.reqId);
        if (resolver) {
          runtime.bossBrokerPending.delete(msg.reqId);
          resolver(msg.ok ? msg.data : null);
        }
      } else if (msg.type === 'UPDATE_INFO' && msg.info) {
        runtime.updateInfo = msg.info;
        if (msg.info.manual) {
          if (!msg.info.ok) addLog(`检查更新失败：${msg.info.error || '网络异常'}`);
          else if (msg.info.hasUpdate) addLog(`🆕 发现新版本 v${msg.info.remoteVersion}（双击一键更新或点顶部下载）`);
          else addLog(`当前已是最新版本 v${EXT_VERSION}`);
        }
        renderUpdateBanner();
      }
    };
    window.addEventListener('message', onBridgeMessage);

    try {
      const defLp = localStorage.getItem('sc_low_power_default');
      if (defLp && ['off', 'eco', 'ultra', 'zero'].includes(defLp) && runtime.config.ui.lowPower === 'off') {
        runtime.config.ui.lowPower = defLp;
      }
    } catch {}

    // ---------------- 3.5 多开 3D 渲染省电减负（仅降画质/帧率，零改游戏逻辑） ----------------
    function applyLowPowerMode() {
      const st = refs.stage;
      if (!st || !st.renderer || !st.composer) return;
      if (!st.__scOrigRender) {
        st.__scOrigRender = {
          maxRatio: st.maxRatio || 2,
          composerRender: st.composer.render.bind(st.composer),
          rendererRender: typeof st.renderer.render === 'function' ? st.renderer.render.bind(st.renderer) : null,
          stageResize: typeof st.resize === 'function' ? st.resize.bind(st) : null,
          stageSky: typeof st.sky === 'function' ? st.sky.bind(st) : null,
          hudUpdate: refs.hud && typeof refs.hud.update === 'function' ? refs.hud.update.bind(refs.hud) : null,
          shadowEnabled: Boolean(st.renderer.shadowMap?.enabled),
          bloomEnabled: st.bloom ? Boolean(st.bloom.enabled) : true
        };
      }
      const orig = st.__scOrigRender;
      const mode = runtime.config?.ui?.lowPower || 'off';
      const canvas = st.renderer.domElement;
      const w = Math.max(1, canvas?.clientWidth || window.innerWidth || 960);
      const h = Math.max(1, canvas?.clientHeight || window.innerHeight || 600);
      const isPoolWin = Boolean(window.__SC_POOL_WIN__);

      const setPoolZeroStyle = (on) => {
        try {
          const id = 'sc-pool-zero-css';
          let el = document.getElementById(id);
          if (on && isPoolWin) {
            if (!el) {
              el = document.createElement('style');
              el.id = id;
              el.textContent = `*,*::before,*::after{animation:none!important;transition:none!important;backdrop-filter:none!important;filter:none!important;box-shadow:none!important;}canvas,#hud,#sc-autopilot-root{display:none!important;}`;
              (document.head || document.documentElement).appendChild(el);
            }
          } else if (el) {
            el.remove();
          }
        } catch {}
      };

      if (mode === 'off') {
        setPoolZeroStyle(false);
        const hEl = document.getElementById('sc-autopilot-root');
        if (hEl) hEl.style.display = '';
        st.maxRatio = orig.maxRatio;
        if (st.renderer.shadowMap) st.renderer.shadowMap.enabled = orig.shadowEnabled;
        if (st.bloom) st.bloom.enabled = orig.bloomEnabled;
        st.renderer.setPixelRatio(Math.min(orig.maxRatio, window.devicePixelRatio || 1));
        st.composer.render = orig.composerRender;
        if (orig.rendererRender) st.renderer.render = orig.rendererRender;
        if (orig.stageResize) st.resize = orig.stageResize;
        if (orig.stageSky) st.sky = orig.stageSky;
        if (refs.hud && orig.hudUpdate) refs.hud.update = orig.hudUpdate;
        try {
          st.resize(w, h);
        } catch {}
        return;
      }

      if (mode === 'zero') {
        st.maxRatio = 1;
        if (st.renderer.shadowMap) st.renderer.shadowMap.enabled = false;
        if (st.bloom) st.bloom.enabled = false;
        const inGameReady = Boolean(refs.game && refs.hud && refs.net && !document.querySelector('form.lg-form'));
        try {
          st.renderer.setPixelRatio(1);
          st.renderer.setSize(1, 1, false);
          st.composer.setPixelRatio(1);
          st.composer.setSize(1, 1);
          const hEl = document.getElementById('sc-autopilot-root');
          // 仅后台单池小号进入游戏后才隐藏面板与离屏合成层，避免遮挡登录表单或正常浏览器页签
          if (hEl && isPoolWin && inGameReady) hEl.style.display = 'none';
          setPoolZeroStyle(inGameReady);
        } catch {}
        st.resize = function () {};
        if (orig.stageSky) st.sky = function () {};
        st.composer.render = function () {};
        if (isPoolWin && orig.rendererRender) {
          st.renderer.render = function () {};
        }
        // 后台单池 0fps 模式下将 HUD 纯 DOM 刷写节流至 2s 一次，避免 40 号高频无意义 DOM/合成层重绘
        if (isPoolWin && refs.hud && orig.hudUpdate) {
          let lastHudAt = 0;
          refs.hud.update = function (...args) {
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (now - lastHudAt < 2000) return;
            lastHudAt = now;
            return orig.hudUpdate(...args);
          };
        }
        return;
      }
      setPoolZeroStyle(false);
      if (orig.rendererRender) st.renderer.render = orig.rendererRender;
      if (refs.hud && orig.hudUpdate) refs.hud.update = orig.hudUpdate;
      const hEl = document.getElementById('sc-autopilot-root');
      if (hEl) hEl.style.display = '';

      const scale = mode === 'ultra' ? 0.45 : 0.6;
      const minFrameMs = mode === 'ultra' ? 333 : 83; // ultra≈3fps, eco≈12fps
      let lastDrawAt = 0;

      st.maxRatio = scale;
      if (st.renderer.shadowMap) st.renderer.shadowMap.enabled = false;
      if (st.bloom) st.bloom.enabled = false;
      if (orig.stageSky) st.sky = orig.stageSky;
      try {
        st.renderer.setPixelRatio(scale);
        st.renderer.setSize(w, h, false);
        // 缩小 EffectComposer 离屏 4x MSAA 浮点缓冲到 1x1，立即释放显存/统一内存
        st.composer.setPixelRatio(1);
        st.composer.setSize(1, 1);
        if (st.camera) {
          st.camera.aspect = w / h;
          st.camera.updateProjectionMatrix();
        }
      } catch {}

      st.resize = function (nw, nh) {
        const cw = Math.max(1, nw || w);
        const ch = Math.max(1, nh || h);
        try {
          st.renderer.setPixelRatio(scale);
          st.renderer.setSize(cw, ch, false);
          st.composer.setPixelRatio(1);
          st.composer.setSize(1, 1);
          if (st.camera) {
            st.camera.aspect = cw / ch;
            st.camera.updateProjectionMatrix();
          }
        } catch {}
      };

      st.composer.render = function () {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastDrawAt < minFrameMs) return;
        lastDrawAt = now;
        try {
          st.renderer.render(st.scene, st.camera);
        } catch {}
      };
    }

    window.__SC_APPLY_LOW_POWER__ = applyLowPowerMode;
    window.__SC_RENDER_ONE_FRAME__ = () => {
      const st = refs.stage;
      if (!st || !st.renderer || !st.scene || !st.camera) return false;
      const origRender = st.__scOrigRender?.rendererRender || st.renderer.render.bind(st.renderer);
      const zeroStyle = document.getElementById('sc-pool-zero-css');
      const hadZeroStyle = Boolean(zeroStyle);
      if (zeroStyle) zeroStyle.disabled = true;
      try {
        if (refs.hud && st.__scOrigRender?.hudUpdate) st.__scOrigRender.hudUpdate(0.016);
      } catch {}
      const canvas = st.renderer.domElement;
      const w = Math.max(320, canvas?.clientWidth || window.innerWidth || 400);
      const h = Math.max(240, canvas?.clientHeight || window.innerHeight || 300);
      try {
        st.renderer.setPixelRatio(1);
        st.renderer.setSize(w, h, false);
        st.camera.aspect = w / h;
        st.camera.updateProjectionMatrix();
        origRender(st.scene, st.camera);
        if (runtime.config?.ui?.lowPower === 'zero') {
          setTimeout(() => {
            try {
              st.renderer.setSize(1, 1, false);
              if (hadZeroStyle && zeroStyle) zeroStyle.disabled = false;
            } catch {}
          }, 450);
        }
        return true;
      } catch {
        if (hadZeroStyle && zeroStyle) zeroStyle.disabled = false;
        return false;
      }
    };
    window.__SC_SET_LOW_POWER__ = (mode) => {
      if (!['off', 'eco', 'ultra', 'zero'].includes(mode)) return false;
      runtime.config.ui.lowPower = mode;
      persistConfig();
      applyLowPowerMode();
      renderShell();
      return true;
    };
    window.__SC_SET_PRESET__ = (mode) => {
      const normalized = mode === 'auto' ? 'goldfarm' : mode === 'assist' ? 'smart' : mode;
      if (!['smart', 'goldfarm'].includes(normalized)) return false;
      applyPresetToConfig(runtime.config, normalized);
      runtime.autoPhaseTag = null;
      persistConfig();
      renderShell();
      return true;
    };
    if (refs.stage) applyLowPowerMode();

    try {
      window.postMessage({ source: BRIDGE_RES, type: 'REQUEST_CFG' }, window.location.origin);
    } catch {}

    // ---------------- 4. 网络门控与安全调用辅助 ----------------
    function canNetworkAction() {
      const now = Date.now();
      if (now < runtime.globalBackoffUntil) return false;
      const net = refs.net;
      if (!net) return false;
      if (net.busy || net.failing || net.merging) return false;
      if (Array.isArray(net.pins) && net.pins.length > 0) return false;
      return true;
    }

    function tryEconCall(actionKey, cooldownMs, fn, label) {
      const now = Date.now();
      if (!canNetworkAction()) return false;
      if (refs.hud?.claiming) return false;
      const minGap = actionKey === 'repair' ? 850 : 750;
      if (now - runtime.lastEconAt < minGap) return false;
      if (actionKey !== 'repair' && now - runtime.lastClaimAt < 1000) return false;
      if (now < (runtime.econCooldowns[actionKey] || 0)) return false;

      let res = false;
      try {
        res = fn();
      } catch {
        runtime.econCooldowns[actionKey] = now + 5000;
        return false;
      }
      if (res === false) return false;

      runtime.lastEconAt = now;
      runtime.campErrandWaitSince = now;
      runtime.econCooldowns[actionKey] = now + cooldownMs;
      if (label) addLog(label);
      return true;
    }

    function tryClaimCall(claimKey, cooldownMs, fn, label) {
      const now = Date.now();
      if (!canNetworkAction()) return false;
      if (refs.hud?.claiming) return false;
      if (now - runtime.lastEconAt < 1200) return false;
      if (now < (runtime.claimCooldowns[claimKey] || 0)) return false;
      runtime.claimCooldowns[claimKey] = now + cooldownMs;
      runtime.lastClaimAt = now;
      try {
        const res = fn();
        if (label) addLog(label);
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            runtime.claimCooldowns[claimKey] = Date.now() + 45000;
          });
        }
        return true;
      } catch {
        runtime.claimCooldowns[claimKey] = Date.now() + 45000;
        return false;
      }
    }

    function getEffectiveSpeed(g) {
      const hero = g.hero || {};
      const base = F.HERO_BASE_SPEED;
      const boots = 1 + 0.08 * (g.relics?.boots || 0);
      const hungry = (hero.food ?? 100) < 30 ? 0.82 : 1;
      const storm = (g.stormT || 0) > 0 ? 0.6 : 1;
      return base * boots * hungry * storm;
    }

    function buildQuestStateSnapshot(g) {
      if (typeof g.questState === 'function') {
        try {
          return g.questState();
        } catch {}
      }
      return {
        gathered: g.gathered || 0,
        kills: g.kills || 0,
        vg: g.vg,
        vk: g.vk,
        bossKills: g.bossKills || 0,
        relics: g.relics || {},
        shelter: g.shelter || { lv: 0 },
        hero: g.hero || { w: 0 },
        survived: g.survived || 0,
        barracks: g.barracks || 0,
        mine: g.mine || 0,
        store: g.store || 0,
        squad: g.squad || [],
        cleared: g.cleared || [],
        ch: g.ch || 0,
        quest: { main: g.questMain || 0, daily: g.daily || null }
      };
    }

    function hasActiveBossQuest(g) {
      // 仅在「当前主线任务」明确卡大怪时才触发打大怪，不再因为日常 d_boss 或支线反复拉进大怪竞技场打断发育！
      const mainQ = F.getActiveMainQuest(g.questMain || 0);
      return Boolean(mainQ && mainQ.world === 'boss');
    }

    function dismissSignModalSoon(hud) {
      setTimeout(() => {
        try {
          if (hud?.modal && !hud.modal.classList.contains('hidden') && hud.modal.querySelector?.('.d-signcard')) {
            hud.modal.classList.add('hidden');
          }
        } catch {}
      }, 1400);
    }

    function dismissGamePopups(hud) {
      const now = Date.now();
      if (now - (runtime.lastPopupDismissAt || 0) < 700) return;
      runtime.lastPopupDismissAt = now;
      const seen = runtime.popupSeenAt || (runtime.popupSeenAt = {});

      const readyAfter = (key, delayMs) => {
        if (!seen[key]) {
          seen[key] = now;
          return delayMs <= 0;
        }
        return now - seen[key] >= delayMs;
      };
      const clearSeen = (key) => {
        if (seen[key]) delete seen[key];
      };

      try {
        // 1) 主线引导提示条（「知道了」）& 添加主屏提示 (a2hs)
        if (hud?.tipBox && !hud.tipBox.classList.contains('hidden') && hud.tipOk) {
          hud.tipOk.click();
          addLog('自动关闭引导提示「知道了」');
        } else {
          const tipBtn = document.querySelector?.('.h-tip:not(.hidden) .h-tipok');
          if (tipBtn && typeof tipBtn.click === 'function') tipBtn.click();
        }

        // 2) 限时礼包弹出卡片 (.h-offer .h-ofx) —— 不影响左侧折叠角标 .h-offbadge
        const offerClose = document.querySelector?.('.h-offer .h-ofx');
        if (offerClose && typeof offerClose.click === 'function') {
          if (readyAfter('offer', 600)) {
            offerClose.click();
            clearSeen('offer');
            addLog('自动关闭限时礼包弹窗');
          }
        } else {
          clearSeen('offer');
        }

        // 3) 版本更新公告弹窗 (.wn-wrap .wn-ok)
        const wnOk = document.querySelector?.('.wn-wrap .wn-ok');
        if (wnOk && typeof wnOk.click === 'function') {
          wnOk.click();
          addLog('自动关闭版本更新公告');
        }

        // 4) 王城新国王公告弹窗 (.k-news) —— 严格只点「知道了」(.w-act.alt)，绝不误点「去看看」
        const newsOk = document.querySelector?.('.k-news .w-act.alt');
        if (newsOk && typeof newsOk.click === 'function') {
          newsOk.click();
          addLog('自动关闭王城公告弹窗');
        }

        // 5) 3D 抽卡全屏遮罩（如领战令触发自动抽卡停在拆包/结算界面）
        const dsSkip = document.querySelector?.('.ds-skip');
        const dsRoot = dsSkip?.parentElement;
        if (dsRoot && !dsRoot.classList.contains('hidden')) {
          const dsTotal = dsRoot.querySelector?.('.ds-total:not(.hidden)');
          if (dsTotal && readyAfter('draw_done', 1400)) {
            dsRoot.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
            clearSeen('draw_done');
            clearSeen('draw_skip');
          } else if (dsSkip && readyAfter('draw_skip', 2600)) {
            dsSkip.click();
            clearSeen('draw_skip');
          }
        } else {
          clearSeen('draw_skip');
          clearSeen('draw_done');
        }

        // 6) hud.modal 严格按系统推送弹窗白名单自动关闭（绝不误关用户手动打开的设置/商店/排行/任务/军团面板）
        const modal = hud?.modal || document.querySelector?.('#hud .modal, .modal');
        if (modal && !modal.classList.contains('hidden')) {
          const panel = modal.dataset?.panel || '';
          if (panel === 'offline' || modal.querySelector?.('.m-offcard')) {
            if (readyAfter('modal_offline', 900)) {
              const btn = modal.querySelector?.('.rmclose');
              if (btn) btn.click();
              else modal.classList.add('hidden');
              clearSeen('modal_offline');
              addLog('自动关闭离线战报弹窗');
            }
          } else if (panel === 'invwel' || modal.querySelector?.('.d-invwel')) {
            const btn = modal.querySelector?.('.rmclose');
            if (btn) btn.click();
            else modal.classList.add('hidden');
            addLog('自动关闭邀请欢迎弹窗');
          } else if (panel === 'sign' || modal.querySelector?.('.d-signcard')) {
            const claimBtn = modal.querySelector?.('.d-signcard .d-abtn.ok:not([disabled])');
            if (runtime.config.claims.autoSign && claimBtn) {
              claimBtn.click();
              addLog('自动点击弹窗领取 7 天签到');
            } else if (readyAfter('modal_sign', 1200)) {
              const btn = modal.querySelector?.('.rmclose');
              if (btn) btn.click();
              else modal.classList.add('hidden');
              clearSeen('modal_sign');
            }
          } else if (panel === 'arena' || panel === 'siege' || modal.querySelector?.('.d-arenacard')) {
            // 仅在已有结算关闭钮 .rmclose 时（排除 arenaWait 加载中状态）延迟 1.8s 自动关闭
            const closeBtn = modal.querySelector?.('.d-arenacard .rmclose');
            if (closeBtn && readyAfter('modal_arena', 1800)) {
              closeBtn.click();
              clearSeen('modal_arena');
              addLog('自动关闭大怪/攻城结算弹窗');
            }
          }
        } else {
          clearSeen('modal_offline');
          clearSeen('modal_sign');
          clearSeen('modal_arena');
        }
      } catch {}
    }

    function canRunClaims(g, now) {
      const c = runtime.config.claims;
      const hud = refs.hud;
      if (!hud || hud.claiming || !canNetworkAction()) return;

      if (c.autoSign && hud.signReady) {
        if (
          tryClaimCall(
            'sign',
            50000,
            () => {
              const p = hud.onSign?.();
              dismissSignModalSoon(hud);
              return p;
            },
            '自动领取 7 天签到'
          )
        ) {
          return;
        }
      }

      if (c.autoVip && hud.meta?.vip?.daily && !hud.meta.vip.claimed) {
        if (tryClaimCall('vip', 50000, () => hud.onVipClaim?.(), '自动领取 VIP 每日礼包')) return;
      }

      if (c.autoWeekly && hud.meta?.weekly?.mine && !hud.meta.weekly.mine.claimed) {
        if (tryClaimCall('weekly', 60000, () => hud.onWeekly?.(), '自动领取周榜奖励')) return;
      }

      if (c.autoPass && hud.meta?.pass) {
        const p = hud.meta.pass;
        const cappedTier = Math.min(F.MAX_PASS_TIER, Math.floor(Number(p.tier) || 0));
        if (cappedTier >= 1 && cappedTier <= F.MAX_PASS_TIER) {
          let hasUnclaimed = false;
          for (let t = 1; t <= cappedTier; t++) {
            if (!Array.isArray(p.free) || !p.free.includes(t)) {
              hasUnclaimed = true;
              break;
            }
            if (p.paid === p.season && (!Array.isArray(p.prem) || !p.prem.includes(t))) {
              hasUnclaimed = true;
              break;
            }
          }
          if (hasUnclaimed) {
            if (tryClaimCall('pass', 55000, () => hud.onPassClaimAll?.(), `自动领取战令奖励 (≤${cappedTier}级)`)) return;
          }
        }
      }

      if (!c.autoQuest) return;

      const qs = buildQuestStateSnapshot(g);
      const facts = g.facts || {};

      // 1. 主线任务完成后第一时间秒领（2.5s 冷却实现连续多任务秒链领）
      const mainReady = F.getClaimableMainQuest(qs, facts);
      if (mainReady) {
        if (
          tryClaimCall(
            `quest_main_${mainReady.id}`,
            2500,
            () => hud.onClaim?.(mainReady.id),
            `自动领取主线 #${mainReady.index + 1} (${mainReady.id})`
          )
        ) {
          return;
        }
      }

      // 2. 日常任务：全部已达标任务自动领取
      if (now - runtime.lastQuestSyncAt > 8000) {
        runtime.lastQuestSyncAt = now;
        const dailyList = F.getClaimableDailyQuests(qs, facts, Boolean(g.leftVillage));
        for (const dq of dailyList) {
          if (
            tryClaimCall(
              `quest_${dq.id}`,
              25000,
              () => hud.onClaim?.(dq.id),
              `自动领取日常 (${dq.id})`
            )
          ) {
            return;
          }
        }

        // 出村后若正好卡在 wopen ("打开大地图") 且还没拿到 city facts，主动轻量刷一次大地图完成该任务
        const curMain = F.getActiveMainQuest(g.questMain || 0);
        if (
          curMain?.id === 'wopen' &&
          g.leftVillage &&
          g.phase === 'day' &&
          g.left > 15 &&
          refs.world &&
          !refs.world.isOpen &&
          !(facts.city >= 1) &&
          now - (runtime.lastWorldPingAt || 0) > 25000
        ) {
          runtime.lastWorldPingAt = now;
          try {
            refs.world.open?.();
            setTimeout(() => {
              try {
                if (refs.world?.isOpen && !runtime.botBossCampingOpen && !runtime.botEscapeWorldOpen) {
                  refs.world.close?.();
                }
              } catch {}
            }, 900);
            addLog('自动打开大地图以完成「打开大地图」主线');
          } catch {}
        }
      }
    }

    async function dispatchFarthestCaravan(g, manual = false) {
      const world = refs.world;
      const net = refs.net;
      if (!world || !net || !canNetworkAction()) return false;
      const now = Date.now();
      if (!manual && now - runtime.lastCaravanAttemptAt < 12000) return false;
      runtime.lastCaravanAttemptAt = now;

      if (!world.data && typeof world.refresh === 'function') {
        try {
          await world.refresh();
        } catch {
          return false;
        }
      }

      const res = P.evaluateCaravanDispatch({
        enabled: manual ? true : runtime.config.caravan.enabled,
        caravanUnit: runtime.config.caravan.unit,
        shelterLv: g.shelter?.lv || 0,
        phase: g.phase,
        left: g.left,
        arena: g.arena,
        down: g.down,
        incomingCount: refs.hud?.inc?.size || 0,
        squad: g.squad || [],
        worldData: world.data,
        myId: world.myId
      });

      if (!res.ok) {
        if (manual) addLog(`商队未发车: ${res.reason}`);
        return false;
      }

      try {
        addLog(`派遣商队 [${res.unitKey}×1] -> 商站 #${res.post.id} (${Math.round(res.dist)}m, 预计+${res.reward.gem}钻)`);
        await world.onState?.('flush');
        await net.march({ type: 'post', id: res.post.id }, res.army);
        await world.onState?.('reload');
        await world.refresh?.();
        return true;
      } catch (err) {
        const msg = err?.message || '';
        if (msg === 'rate' || msg === 'busy') setBackoff(12000, `商队 ${msg}`);
        addLog(`商队发车失败: ${msg || 'err'}`);
        return false;
      }
    }

    async function tryWorldBossAndRaid(g, questDir = null) {
      const world = refs.world;
      const wCfg = runtime.config.world;
      if (!world || !canNetworkAction()) return false;
      const now = Date.now();

      const combatAlliesCount = (g.squad || []).filter((u) => u && (u.hp == null || u.hp > 0) && u.t !== 'worker').length;
      const heroHpOk = (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100) >= 0.72;
      const mainQNow = F.getActiveMainQuest(g.questMain || 0);
      const isMainBossQuest = Boolean(mainQNow && mainQNow.world === 'boss');
      const allowQuestBoss = wCfg.bossMode === 'quest' || runtime.autoPhaseTag === 'goldfarm_prep';
      const wantBoss =
        combatAlliesCount >= 2 &&
        heroHpOk &&
        (wCfg.bossMode === 'always' ||
          (allowQuestBoss && (isMainBossQuest || Boolean(questDir?.wantBoss)) && (g.power || 0) >= 240));

      if (wCfg.bossMode === 'hunt') {
        ensureBossHooks(refs.net, world, refs.hud);
        if (g.phase === 'day' && g.left >= 18 && !g.arena && !g.down && g.leftVillage && now >= (runtime.bossHourUntil || 0)) {
          // 1) 后台轮询扫描全图 5 大区块（每 3.0s 扫 1 个区块，并同步到集群共享雷达 + 拿回队友已锁定列表，21 号合力 0.5 秒覆盖全图！）
          const SECTORS = [
            [30, 30],
            [90, 30],
            [30, 90],
            [90, 90],
            [60, 60]
          ];
          const net = refs.net || world.net;
          if (net && typeof net.worldArea === 'function' && !runtime.bossScanBusy && now - (runtime.lastBossScanAt || 0) >= 3000) {
            runtime.bossScanBusy = true;
            runtime.lastBossScanAt = now;
            const [sx, sy] = SECTORS[runtime.bossScanSectorIdx % SECTORS.length];
            runtime.bossScanSectorIdx = (runtime.bossScanSectorIdx + 1) % SECTORS.length;
            net
              .worldArea(sx, sy, 35)
              .then(async (areaData) => {
                const cache = runtime.worldBossCache || (runtime.worldBossCache = {});
                const ts = Date.now();
                const seenIds = new Set();
                const freshList = [];
                const deadIds = [];
                for (const b of areaData?.bosses || []) {
                  if (!b || b.id == null) continue;
                  seenIds.add(b.id);
                  if (Number(b.hp) > 0) {
                    cache[b.id] = { ...b, _seenAt: ts };
                    freshList.push(b);
                  } else {
                    delete cache[b.id];
                    deadIds.push(b.id);
                  }
                }
                const a = areaData?.area;
                for (const [k, v] of Object.entries(cache)) {
                  if (!v || ts - (v._seenAt || 0) > 40000) {
                    delete cache[k];
                  } else if (a && v.x >= a.x0 && v.x <= a.x1 && v.y >= a.y0 && v.y <= a.y1 && !seenIds.has(v.id)) {
                    delete cache[k];
                    deadIds.push(v.id);
                  }
                }
                const syncRes = await bossBrokerCall('sync', { bosses: freshList, deadIds });
                if (syncRes && syncRes.ok) {
                  runtime.bossBrokerClaimedIds = Array.isArray(syncRes.claimedIds) ? syncRes.claimedIds : [];
                  for (const sb of Array.isArray(syncRes.bosses) ? syncRes.bosses : []) {
                    if (sb && sb.id != null && Number(sb.hp) > 0) {
                      cache[sb.id] = { ...sb, _seenAt: Math.max(ts, Number(sb.seenAt) || ts) };
                    }
                  }
                }
              })
              .catch(() => {})
              .finally(() => {
                runtime.bossScanBusy = false;
              });
          }

          // 2) 优先执行集群 CDP 中心排他派单（1 怪严格只派 1 个我方号，零撞车零代理依赖）；
          //    非集群独立号或本机大号走 broker/本地自主抢怪
          const squadOk = (g.squad?.length || 0) >= Math.max(4, Math.floor((g.cap || 0) * 0.65));
          const huntReady = combatAlliesCount >= Math.min(6, Math.max(2, (g.cap || 0) - (g.workers || 0))) && heroHpOk && squadOk;
          const fleetCoordActive = now - (Number(window.__SC_FLEET_BOSS_COORD__) || 0) < 8000;
          const assignedBoss = window.__SC_ASSIGNED_BOSS__;
          if (assignedBoss && now - (assignedBoss.assignedAt || 0) > 6000) {
            window.__SC_ASSIGNED_BOSS__ = null;
          }
          if (huntReady && assignedBoss && now - (assignedBoss.assignedAt || 0) <= 6000 && typeof world.onBossFight === 'function') {
            window.__SC_ASSIGNED_BOSS__ = null;
            runtime.lastBossFightAt = now;
            runtime.lastHuntBossLv = assignedBoss.lv;
            runtime.lastHuntBossId = assignedBoss.id;
            const hpPct = assignedBoss.max > 0 ? Math.round((assignedBoss.hp / assignedBoss.max) * 100) : 100;
            addLog(`🐉 集群独占派单：挑战 Lv.${assignedBoss.lv} 大怪 #${assignedBoss.id} (血量 ${hpPct}% · 门槛Lv.${assignedBoss.effectiveMinLv || '?'}+)`);
            Promise.resolve(world.onBossFight({ id: assignedBoss.id, lv: assignedBoss.lv, hp: assignedBoss.hp, max: assignedBoss.max })).finally(() => {
              setTimeout(() => {
                try {
                  const gCheck = refs.game;
                  if (gCheck && !gCheck.arena) {
                    runtime.failedBossUntil[assignedBoss.id] = Date.now() + 25000;
                    delete runtime.worldBossCache[assignedBoss.id];
                    runtime.bossDeadReport.push(assignedBoss.id);
                  }
                } catch {}
              }, 2600);
            });
            return true;
          }
          if (!fleetCoordActive && huntReady && !runtime.bossClaimPending && now - (runtime.lastBossFightAt || 0) >= 4200) {
            const cache = runtime.worldBossCache || (runtime.worldBossCache = {});
            for (const b of world.data?.bosses || []) {
              if (b && b.id != null && Number(b.hp) > 0) cache[b.id] = { ...b, _seenAt: now };
            }
            const poolBosses = Object.values(cache).filter((b) => b && Number(b.hp) > 0 && now - (b._seenAt || 0) <= 40000);
            const livePower = Number(g.power) || Number(g.summary?.()?.power) || 0;
            const pick = P.selectWorldBossHuntTarget({
              bosses: poolBosses,
              shelterLv: g.shelter?.lv || 1,
              power: livePower,
              minLv: Number(wCfg.bossHuntMinLv) > 0 ? Number(wCfg.bossHuntMinLv) : null,
              minuteOfHour: new Date(now).getMinutes(),
              failedIds: runtime.failedBossUntil,
              claimedIds: runtime.bossBrokerClaimedIds,
              nowMs: now
            });
            if (pick?.boss && typeof world.onBossFight === 'function') {
              const boss = pick.boss;
              runtime.bossClaimPending = true;
              bossBrokerCall('claim', { bossId: boss.id, ttlMs: 22000 })
                .then((claimRes) => {
                  runtime.bossClaimPending = false;
                  if (claimRes && claimRes.ok === false) {
                    runtime.failedBossUntil[boss.id] = Date.now() + 20000;
                    if (claimRes.reason === 'dead') delete runtime.worldBossCache[boss.id];
                    return;
                  }
                  const gNow = refs.game;
                  if (!gNow || gNow.arena || gNow.down || gNow.phase !== 'day' || gNow.left < 15) {
                    bossBrokerCall('release', { bossId: boss.id, killed: false });
                    return;
                  }
                  runtime.lastBossFightAt = Date.now();
                  runtime.lastHuntBossLv = boss.lv;
                  runtime.lastHuntBossId = boss.id;
                  const hpPct = boss.max > 0 ? Math.round((boss.hp / boss.max) * 100) : 100;
                  addLog(`🐉 独占抢怪：挑战 Lv.${boss.lv} 大怪 #${boss.id} (血量 ${hpPct}% · 门槛Lv.${pick.effectiveMinLv}+)`);
                  Promise.resolve(world.onBossFight({ id: boss.id, lv: boss.lv, hp: boss.hp, max: boss.max })).finally(() => {
                    setTimeout(() => {
                      try {
                        const gCheck = refs.game;
                        if (gCheck && !gCheck.arena) {
                          runtime.failedBossUntil[boss.id] = Date.now() + 25000;
                          delete runtime.worldBossCache[boss.id];
                          bossBrokerCall('release', { bossId: boss.id, killed: false });
                        }
                      } catch {}
                    }, 2600);
                  });
                })
                .catch(() => {
                  runtime.bossClaimPending = false;
                });
              return true;
            }
          }
        }
        // hunt 模式绝不滞留大地图
        if (world.isOpen && !g.arena && !runtime.botEscapeWorldOpen) {
          world.close?.();
        }
      } else if (wantBoss && g.phase === 'day' && !g.arena && !g.down && g.leftVillage) {
        if (wCfg.bossCampWorld && !world.isOpen && now >= runtime.bossCampManualPauseUntil && now - runtime.lastBossFightAt > 25000) {
          runtime.botBossCampingOpen = true;
          runtime.botBossCampOpenedAt = now;
          world.open();
          addLog('打开大地图检索合适大怪');
          return true;
        }

        if (world.data?.bosses?.length && now - runtime.lastBossFightAt > 12000) {
          const failedMap = runtime.failedBossUntil || (runtime.failedBossUntil = {});
          const eligibleBosses = world.data.bosses.filter((b) => b && !(failedMap[b.id] > now));
          const boss = P.selectWorldBoss(eligibleBosses, g.shelter?.lv || 1, wCfg.bossLevelOffset, {
            maxOverRecommended: wCfg.bossMode === 'quest' ? 1 : null
          });
          if (boss && typeof world.onBossFight === 'function') {
            runtime.lastBossFightAt = now;
            runtime.botBossCampingOpen = false;
            runtime.botBossCampOpenedAt = 0;
            addLog(`挑战大地图 Lv.${boss.lv} 大怪`);
            Promise.resolve(world.onBossFight({ id: boss.id, lv: boss.lv, hp: boss.hp, max: boss.max }))
              .catch((e) => {
                const m = e?.message || '';
                if (m === 'boss_hour' || m === 'rate' || m === 'busy') setBackoff(20000, `boss_${m}`);
              })
              .finally(() => {
                // 关键防死锁：若发起挑战 2.5s 后仍未进入竞技场且大地图依然开着，立刻关闭大地图并拉黑该大怪 5 分钟 + 冷却 90s，绝不冻住主世界！
                setTimeout(() => {
                  try {
                    const gNow = refs.game;
                    const wNow = refs.world;
                    if (gNow && !gNow.arena) {
                      failedMap[boss.id] = Date.now() + 300000;
                      runtime.lastBossFightAt = Date.now() + 90000;
                      if (wNow?.isOpen && !runtime.botEscapeWorldOpen) {
                        wNow.close?.();
                        addLog(`大怪 #${boss.id} 挑战未进场（可能已满次/不可达），已自动关闭大地图防停帧`);
                      }
                    }
                  } catch {}
                }, 2500);
              });
            return true;
          }
          // 大地图已加载完但没有匹配等级的大怪：立刻关闭大地图回老家继续刷资源（绝不永久冻住老家时钟！）
          if (world.isOpen && !runtime.botEscapeWorldOpen && (runtime.botBossCampingOpen || now - (runtime.worldOpenGuardSince || now) >= 4000)) {
            runtime.botBossCampingOpen = false;
            runtime.lastBossFightAt = now + 60000;
            world.close?.();
            addLog('大地图暂无可打大怪 · 自动返回老家继续发育');
            return false;
          }
        } else if (runtime.botBossCampingOpen && world.isOpen && now - (runtime.botBossCampOpenedAt || 0) >= 6500) {
          runtime.botBossCampingOpen = false;
          runtime.lastBossFightAt = now + 45000;
          world.close?.();
          addLog('大地图加载超时 · 自动返回老家防止冻结');
          return false;
        }
      } else if (runtime.botBossCampingOpen && world.isOpen) {
        runtime.botBossCampingOpen = false;
        world.close?.();
        addLog('条件变化 · 自动退出大地图返回老家');
      }

      // 兜底防大地图永久停帧看门狗：挂机开启时若非避险状态大地图连续打开超 15 秒且未进竞技场，自动关掉恢复主世界时钟
      if (world.isOpen && !g.arena && !runtime.botEscapeWorldOpen) {
        if (!runtime.worldOpenGuardSince) runtime.worldOpenGuardSince = now;
        else if (now - runtime.worldOpenGuardSince >= 15000) {
          runtime.worldOpenGuardSince = 0;
          runtime.botBossCampingOpen = false;
          runtime.lastBossFightAt = Math.max(runtime.lastBossFightAt || 0, now + 60000);
          try {
            world.close?.();
            addLog('🛡️ 防冻看门狗：大地图滞留超 15s，已自动关闭恢复主世界运行');
          } catch {}
        }
      } else {
        runtime.worldOpenGuardSince = 0;
      }

      // 攻城/王城部队到达城下自动点「开打」(onSiegeFight)：彻底根治「没来开打，部队返回」导致主线卡 0/1 的问题！
      const myMarches = (world.data?.marches || []).filter((m) => m && m.userId === world.myId && m.state !== 'done');
      const activeAttackMarch = myMarches.find((m) => m.kind === 'attack' || m.kind === 'king');
      const readySiegeMarch = myMarches.find((m) => m.state === 'wait');
      if (readySiegeMarch && !g.arena && !g.down && !runtime.siegeTriggerPending && now - (runtime.lastSiegeTriggerAt || 0) > 6000) {
        runtime.siegeTriggerPending = true;
        runtime.lastSiegeTriggerAt = now;
        addLog(`${readySiegeMarch.kind === 'king' ? '王城争夺' : '攻城'}部队已抵城下 · 自动点击「开打」进入战斗`);
        try {
          await world.onSiegeFight?.(readySiegeMarch);
          return true;
        } catch (err) {
          const m = err?.message || '';
          if (m === 'rate' || m === 'busy') setBackoff(12000, `siege_${m}`);
          addLog(`自动开打攻城失败: ${m || 'err'}`);
          return false;
        } finally {
          runtime.siegeTriggerPending = false;
        }
      }

      // 若有攻城/王城部队正在行军途中（即使大地图窗口未打开），每 4s 静默后台拉一次行军状态，确保一到城下立刻秒点「开打」
      if ((activeAttackMarch || now - runtime.lastRaidAttemptAt < 180000 || now - (runtime.lastKingAttemptAt || 0) < 180000) && now - runtime.lastWorldPollAt > 4000) {
        runtime.lastWorldPollAt = now;
        try {
          await world.refresh?.();
        } catch {}
      }

      // 主线「加入/创建联盟 (wally)」及王城前置：按用户配置的联盟策略自动加入开放联盟或自建联盟
      const allyPolicy = wCfg.alliancePolicy || 'join_or_create';
      const needAllyNow = Boolean(questDir?.wantAlly && allyPolicy !== 'off' && g.leftVillage && !world.data?.me?.allianceId);
      if (needAllyNow && !runtime.allyActionPending && now - (runtime.lastAllyAttemptAt || 0) > 35000 && refs.net) {
        runtime.allyActionPending = true;
        runtime.lastAllyAttemptAt = now;
        try {
          const mine = await refs.net.myAlliance?.().catch(() => null);
          if (mine?.alliance) {
            await world.refresh?.();
          } else {
            let joined = false;
            if (allyPolicy === 'join_or_create' || allyPolicy === 'join') {
              const listRes = await refs.net.alliances?.('').catch(() => null);
              const openList = (listRes?.list || [])
                .filter((a) => a && a.id && a.mode !== 'apply' && (Number(a.members) || 0) < 78)
                .sort((a, b) => (Number(b.power) || 0) - (Number(a.power) || 0));
              for (const cand of openList.slice(0, 3)) {
                try {
                  const jr = await refs.net.joinAlliance(cand.id);
                  if (!jr?.applied) {
                    joined = true;
                    addLog(`🤝 已自动加入开放联盟 [${cand.tag}] ${cand.name} 完成主线`);
                    await world.refresh?.();
                    break;
                  }
                } catch {}
              }
            }
            if (!joined && (allyPolicy === 'join_or_create' || allyPolicy === 'create')) {
              const suffix = Math.random().toString(36).slice(2, 5).toUpperCase();
              const tag = `S${suffix.slice(0, 3)}`.slice(0, 4);
              const name = `SunCrown_${suffix}`;
              await world.onState?.('flush');
              await refs.net.createAlliance(name, tag);
              await world.onState?.('reload');
              await world.refresh?.();
              addLog(`🏰 未找到可直加开放联盟 · 已自动创建联盟 [${tag}] ${name} 完成主线`);
            }
          }
        } catch (err) {
          const m = err?.message || '';
          if (m === 'rate' || m === 'busy') setBackoff(15000, `ally_${m}`);
          else addLog(`自动处理联盟任务暂缓: ${m || 'err'}`);
        } finally {
          runtime.allyActionPending = false;
        }
        return true;
      }

      // 主线「参加一次王城争夺 (king1)」：需已加入联盟 + 至少 10 名非矿工战斗兵，派兵到王城 (60,60) 并在城下自动开打
      const incomingCount = refs.hud?.inc?.size || 0;
      const wantKing = Boolean(questDir?.wantKing);
      if (wantKing && !world.data?.me?.allianceId && now - runtime.lastWorldPollAt > 12000) {
        runtime.lastWorldPollAt = now;
        try {
          await world.refresh?.();
        } catch {}
      }
      if (
        wantKing &&
        world.data?.me?.allianceId &&
        world.kingRel?.() !== 'ally' &&
        !activeAttackMarch &&
        incomingCount === 0 &&
        g.phase === 'day' &&
        g.left > 20 &&
        !g.arena &&
        !g.down &&
        now - (runtime.lastKingAttemptAt || 0) > 30000
      ) {
        const buildKingArmy = (excludeMage) => {
          const map = {};
          for (const u of g.squad || []) {
            if (!u || u.t === 'worker') continue;
            if (excludeMage && (u.t === 'e_flamesage' || u.t === 'mage')) continue;
            if (!map[u.t]) map[u.t] = { t: u.t, n: 0, cList: [] };
            map[u.t].n++;
            if (u.c) map[u.t].cList.push(u.c);
          }
          const arr = Object.values(map).map((x) => (x.cList.length ? { t: x.t, n: x.n, c: x.cList } : { t: x.t, n: x.n }));
          return { arr, total: arr.reduce((s, x) => s + x.n, 0) };
        };
        let pick = buildKingArmy(Boolean(wCfg.raidExcludeMage));
        if (pick.total < 10) pick = buildKingArmy(false);
        if (pick.total >= 10) {
          runtime.lastKingAttemptAt = now;
          try {
            addLog(`👑 自动外派 ${pick.total} 名战斗兵参加王城争夺（到城下将自动开打完成主线）`);
            await world.onState?.('flush');
            await refs.net.march({ type: 'king', id: 'king' }, pick.arr);
            await world.onState?.('reload');
            await world.refresh?.();
            return true;
          } catch (err) {
            const m = err?.message || '';
            if (m === 'rate' || m === 'busy') setBackoff(15000, `king_${m}`);
            else addLog(`王城争夺派兵暂缓: ${m || 'err'}`);
            return false;
          }
        }
      }

      const wantRaid = Boolean(wCfg.raidEnabled || questDir?.wantAttack);
      if (wantRaid && !world.data?.cities?.length && now - runtime.lastWorldPollAt > 12000) {
        runtime.lastWorldPollAt = now;
        try {
          await world.refresh?.();
        } catch {}
      }
      if (
        wantRaid &&
        !activeAttackMarch &&
        incomingCount === 0 &&
        g.phase === 'day' &&
        g.left > 22 &&
        !g.arena &&
        !g.down &&
        (g.shelter?.lv || 0) >= 12 &&
        world.data?.cities?.length &&
        now - runtime.lastRaidAttemptAt > 25000
      ) {
        const myCity = world.data.me?.city;
        const myPower = g.power || myCity?.power || 0;
        const targetCity = P.selectLowPowerCity(world.data.cities, {
          myId: world.myId,
          myAllianceId: world.data.me?.allianceId,
          myPower,
          maxRatio: questDir?.wantAttack && !wCfg.raidEnabled ? Math.min(0.55, wCfg.raidMaxRatio) : wCfg.raidMaxRatio,
          allowNpc: true
        });
        if (targetCity) {
          const armyMap = {};
          for (const u of g.squad || []) {
            if (!u || u.t === 'worker') continue;
            if (wCfg.raidExcludeMage && (u.t === 'e_flamesage' || u.t === 'mage')) continue;
            if (!armyMap[u.t]) armyMap[u.t] = { t: u.t, n: 0, cList: [] };
            armyMap[u.t].n++;
            if (u.c) armyMap[u.t].cList.push(u.c);
          }
          const army = Object.values(armyMap).map((x) => (x.cList.length ? { t: x.t, n: x.n, c: x.cList } : { t: x.t, n: x.n }));
          const totalSent = army.reduce((s, x) => s + x.n, 0);
          if (totalSent >= 3) {
            runtime.lastRaidAttemptAt = now;
            try {
              addLog(`外派 ${totalSent} 兵进攻 ${targetCity.name || '沙匪营地'} (战力 ${targetCity.defPower ?? targetCity.power})，到城下将自动开打`);
              await world.onState?.('flush');
              await refs.net.march({ type: 'city', id: targetCity.id }, army);
              await world.onState?.('reload');
              await world.refresh?.();
              return true;
            } catch (err) {
              const m = err?.message || '';
              if (m === 'rate' || m === 'busy') setBackoff(15000, `march_${m}`);
              return false;
            }
          }
        }
      }

      if (world.isOpen && now - runtime.lastWorldPollAt > 28000) {
        runtime.lastWorldPollAt = now;
        try {
          await world.loadArea?.();
        } catch {}
      }

      return false;
    }

    // ---------------- 2.5 交易市场实时行情扫描与安全自动变现引擎 ----------------
    async function refreshMarketSnapshot(force = false) {
      const net = refs.net || refs.market?.net;
      if (!net || typeof net.api !== 'function' || runtime.marketBusy) return runtime.marketSnapshot;
      const now = Date.now();
      if (!force && runtime.marketSnapshot && now - runtime.lastMarketPollAt < 75000) {
        return runtime.marketSnapshot;
      }
      runtime.marketBusy = true;
      runtime.lastMarketPollAt = now;
      try {
        const token = runtime.config.market?.token === 'BEM' ? 'BEM' : 'USDT';
        const [gemRes, relicRes, cardRes, mineRes, awayRes] = await Promise.all([
          net.api(`/market?kind=gem&token=${token}&sort=price&page=0`).catch(() => null),
          net.api(`/market?kind=relic&token=${token}&sort=price&page=0`).catch(() => null),
          net.api(`/market?kind=card&token=${token}&sort=price&page=0`).catch(() => null),
          net.api('/market/mine?lang=zh').catch(() => null),
          net.api('/world/elites-out').catch(() => null)
        ]);
        const bemUsd = Number(gemRes?.bemUsd || relicRes?.bemUsd || cardRes?.bemUsd || 0) || 0;
        const orderBook = P.analyzeMarketOrderBook({
          gemList: gemRes?.list || [],
          relicList: relicRes?.list || [],
          cardList: cardRes?.list || [],
          token,
          bemUsd
        });

        const mCfg = runtime.config.market;
        const lvNow = refs.game?.shelter?.lv || 0;
        // 仅当真正拉到全服钻石盘口有效报价时才动态校准，绝不在网络抖动返回空盘口时覆盖为过时默认价！
        const hasLiveGemBook = Boolean(orderBook && (orderBook.gemDepthRefUnit > 0 || orderBook.gemLowestUnit > 0));
        if (mCfg && hasLiveGemBook && mCfg.dynamicAuto && lvNow >= F.MARKET_CFG.MIN_SELL_HOME_LV) {
          const prevFloor = Number(mCfg.floorUnitPrice) || 0;
          const prevBatch = Number(mCfg.batchQty) || 0;
          const prevReserve = Number(mCfg.reserveGems) || 0;
          const dyn = P.computeDynamicMarketConfig({
            orderBook,
            bemUsd,
            currentCfg: { ...mCfg, token },
            presetMode: runtime.config.presetMode,
            shelterLv: lvNow,
            weaponIdx: refs.game?.hero?.w || 0,
            barracksLv: refs.game?.barracks || 0
          });
          Object.assign(mCfg, dyn);
          const changed =
            Math.abs(prevFloor - dyn.floorUnitPrice) > Math.max(0.00005, prevFloor * 0.03) ||
            prevBatch !== dyn.batchQty ||
            prevReserve !== dyn.reserveGems;
          if (changed) {
            persistConfig();
            const resNote = dyn.reserveGems > 0 ? ` · 安全留底 ${dyn.reserveGems} 钻` : '';
            addLog(`🤖 动态市场校准：${dyn.token} · 保底 ${dyn.floorUnitPrice} · 每单 ${dyn.batchQty} 钻${resNote}`);
          }
        }
        const awayCardIds = Array.isArray(awayRes?.cards) ? awayRes.cards : [];
        const soldArr = Array.isArray(mineRes?.sold) ? mineRes.sold : [];
        let soldBemRaw = 0;
        let soldUsdtRaw = 0;
        for (const s of soldArr) {
          if (!s) continue;
          if (s.token === 'USDT') soldUsdtRaw += Number(s.net) || 0;
          else soldBemRaw += Number(s.net) || 0;
        }
        const snapshot = {
          at: now,
          token,
          bemUsd,
          marketOn: mineRes?.rules ? Boolean(mineRes.rules.on) : true,
          balance: mineRes?.balance || { BEM: 0, USDT: 0 },
          listings: Array.isArray(mineRes?.listings) ? mineRes.listings : [],
          box: Array.isArray(mineRes?.box) ? mineRes.box : [],
          soldCount: soldArr.length,
          soldBemRaw,
          soldUsdtRaw,
          awayCardIds,
          orderBook
        };
        runtime.marketSnapshot = snapshot;
        runtime.marketLastError = '';
        return snapshot;
      } catch (err) {
        runtime.marketLastError = err?.message || 'net_err';
        return runtime.marketSnapshot;
      } finally {
        runtime.marketBusy = false;
      }
    }

    async function executeMarketListing(body, label) {
      const market = refs.market;
      const net = market?.net || refs.net;
      if (!market || typeof market.flush !== 'function' || typeof market.onChanged !== 'function') {
        addLog('市场挂单需刷新一次游戏页激活市场模块（当前仅可预览行情）');
        return { ok: false, reason: 'need_page_refresh' };
      }
      if (!net || !canNetworkAction() || runtime.marketBusy) {
        return { ok: false, reason: 'busy' };
      }
      runtime.marketBusy = true;
      try {
        await market.flush();
        await net.api('/market/list', { method: 'POST', body });
        await market.onChanged();
        runtime.lastMarketListAt = Date.now();
        addLog(`💰 自动挂单成功：${label}`);
        return { ok: true };
      } catch (err) {
        const msg = err?.message || 'unknown';
        runtime.marketFailUntil = Date.now() + 60000;
        if (msg === 'rate' || msg === 'busy') setBackoff(15000, `market_${msg}`);
        const cnErr = msg === 'sell_lv' ? '老家需达到 18 级才能挂卖单' : msg;
        addLog(`挂单失败 (${label}): ${cnErr}`);
        return { ok: false, reason: msg };
      } finally {
        runtime.marketBusy = false;
      }
    }

    async function triggerGemListing(g, manual = false) {
      const snap = await refreshMarketSnapshot(manual);
      if (!snap || snap.marketOn === false) {
        if (manual) addLog('当前交易市场未开放或网络读取失败');
        return false;
      }
      const mCfg = runtime.config.market || DEFAULT_CONFIG.market;
      const isSmartSurplus = runtime.config.presetMode === 'smart' && Boolean(mCfg.dynamicAuto);
      const effectiveMarketCfg = isSmartSurplus
        ? {
            ...mCfg,
            reserveGems: Math.max(
              Number(mCfg.reserveGems) || 0,
              P.computeSmartGemReserve({
                shelterLv: g.shelter?.lv || 0,
                weaponIdx: g.hero?.w || 0,
                barracksLv: g.barracks || 0
              })
            ),
            maxListings: Math.max(1, Math.min(Number(mCfg.maxListings) || 1, 1))
          }
        : mCfg;
      const plan = P.planAutoGemListing({
        enabled: Boolean(effectiveMarketCfg.autoSellGem),
        manual,
        shelterLv: g.shelter?.lv || 0,
        invGem: g.inv?.gem || 0,
        gemBound: g.gemBound || 0,
        marketCfg: effectiveMarketCfg,
        myListingsCount: snap.listings.length,
        marketRef: snap.orderBook,
        nowMs: Date.now(),
        lastListAtMs: runtime.lastMarketListAt
      });
      if (!plan.shouldList) {
        if (manual) {
          const reasonMap = {
            sell_lv: `老家需达到 Lv.${plan.minLv} 才能在交易市场挂卖单（当前 Lv.${plan.shelterLv}，请先冲级）`,
            insufficient_tradable_gems: `可交易钻不足（可卖 ${plan.tradable} 钻，需留底 ${plan.reserveGems} + 每单 ${plan.batchQty}）`,
            max_listings: `已达同时挂单上限 (${plan.myListingsCount}/${plan.maxListings})`,
            no_market_ref: '全服暂无同币种参考单，请填固定单价或切换币种',
            below_min_order_value: `总价 ${plan.rawTotalDec} 低于市场最低挂单门槛`,
            high_fee_rounding_loss: `单笔过小导致实际税率高达 ${plan.effectiveFeePct}%（已拦截，请调大每单数量）`
          };
          addLog(`暂不挂单：${reasonMap[plan.reason] || plan.reason}`);
        }
        return false;
      }
      const res = await executeMarketListing(
        { kind: 'gem', token: plan.token, price: plan.rawPrice, qty: plan.qty },
        `${plan.qty} 可交易钻 -> ${plan.displayPrice} ${plan.token} (单价 ${P.formatUnitPrice(plan.unitPrice)} · 税后实得 ${plan.netDec.toFixed(2)})`
      );
      if (res.ok) {
        await refreshMarketSnapshot(true);
        renderShell();
      }
      return res.ok;
    }

    async function triggerRelicListing(g, manual = false) {
      const snap = await refreshMarketSnapshot(manual);
      if (!snap || snap.marketOn === false) {
        if (manual) addLog('当前交易市场未开放或网络读取失败');
        return false;
      }
      const mCfg = runtime.config.market || DEFAULT_CONFIG.market;
      const plan = P.planAutoRelicListing({
        enabled: Boolean(mCfg.autoSellRelic),
        manual,
        shelterLv: g.shelter?.lv || 0,
        relics: g.relics || {},
        marketCfg: mCfg,
        myListingsCount: snap.listings.length,
        marketRef: snap.orderBook,
        nowMs: Date.now(),
        lastListAtMs: runtime.lastMarketListAt
      });
      if (!plan.shouldList) {
        if (manual) {
          addLog(
            plan.reason === 'sell_lv'
              ? `老家需达到 Lv.${plan.minLv} 才能在交易市场挂卖单（当前 Lv.${plan.shelterLv}）`
              : '暂无满足溢出/保底策略且有全服参考价的圣物可卖'
          );
        }
        return false;
      }
      const res = await executeMarketListing(
        { kind: 'relic', token: plan.token, price: plan.rawPrice, item: plan.item },
        `圣物【${plan.zh}】1层 (${plan.count}/5) -> ${plan.displayPrice} ${plan.token} (参考价 ${plan.marketRefDec.toFixed(2)} · 实得 ${plan.netDec.toFixed(2)})`
      );
      if (res.ok) {
        await refreshMarketSnapshot(true);
        renderShell();
      }
      return res.ok;
    }

    async function triggerCardListing(g, cardId) {
      const snap = await refreshMarketSnapshot(true);
      if (!snap || snap.marketOn === false) {
        addLog('市场数据未就绪，请稍后重试');
        return false;
      }
      const mCfg = runtime.config.market || DEFAULT_CONFIG.market;
      const token = mCfg.token === 'USDT' ? 'USDT' : 'BEM';
      const sellables = P.evaluateSellableCards({
        cards: g.cards || [],
        squad: g.squad || [],
        awayCardIds: snap.awayCardIds,
        marketRef: snap.orderBook,
        token
      });
      const card = sellables.find((c) => c.id === cardId);
      if (!card) {
        addLog('该极品卡当前不可出售（可能已上阵/外派/VIP专属）');
        return false;
      }
      if (!card.marketRefDec || card.marketRefDec <= 0) {
        addLog(`全服暂无【${card.zh} ${card.star}★】同款在售参考价，请手动进游戏市场定价避免贱卖`);
        return false;
      }
      const rawCardUndercut = mCfg.undercutPct;
      const undercutPct = Math.max(0, Math.min(20, rawCardUndercut != null && Number.isFinite(Number(rawCardUndercut)) ? Number(rawCardUndercut) : 0));
      const targetDec = Math.max(
        Math.max(0.1, Number(mCfg.floorRelicPrice) || 1),
        Math.round(card.marketRefDec * (1 - undercutPct / 100) * 100) / 100
      );
      const rawPrice = P.encodeMarketPrice(token, targetDec);
      if (!rawPrice) {
        addLog('计算价格超出市场合法范围');
        return false;
      }
      const netDec = P.rawToDecimalPrice(token, P.computeMarketNet(rawPrice, token));
      const res = await executeMarketListing(
        { kind: 'card', token, price: rawPrice, item: card.id },
        `极品卡【${card.zh} ${card.star}★】 -> ${P.formatMarketPrice(token, rawPrice)} ${token} (税后实得 ${netDec.toFixed(2)})`
      );
      if (res.ok) {
        await refreshMarketSnapshot(true);
        renderShell();
      }
      return res.ok;
    }

    async function executeMarketReprice(g, plan) {
      const market = refs.market;
      const net = market?.net || refs.net;
      if (!market || !net || !canNetworkAction() || runtime.marketBusy) return false;
      runtime.marketBusy = true;
      runtime.lastRepriceAt = Date.now();
      try {
        // 撤单退回的钻/圣物 12 秒内不计入“本局新刷可交易钻”统计，保证收益看板精确不虚高
        runtime.profitStats.suppressGainUntil = Date.now() + 12000;
        await net.api('/market/cancel', { method: 'POST', body: { id: plan.cancelId } });
        await market.onChanged();
        const desc =
          plan.kind === 'gem'
            ? `${plan.qty}钻 (原 ${P.formatUnitPrice(plan.oldUnit)} -> 新 ${P.formatUnitPrice(plan.newUnit)} ${plan.token})`
            : `圣物【${plan.zh}】 (原 ${plan.oldDec.toFixed(2)} -> 新 ${plan.newDec.toFixed(2)} ${plan.token})`;
        addLog(`🔄 挂单被压价 · 已自动撤单准备重挂第一名：${desc}`);
        // 撤单完成后立即可重挂（清掉发单冷却，让下一拍按最新最低价重挂）
        runtime.lastMarketListAt = 0;
        return true;
      } catch (err) {
        runtime.marketFailUntil = Date.now() + 60000;
        addLog(`防压价撤单失败: ${err?.message || 'err'}`);
        return false;
      } finally {
        runtime.marketBusy = false;
      }
    }

    async function claimMarketBoxIfAny() {
      const market = refs.market;
      const net = market?.net || refs.net;
      const box = runtime.marketSnapshot?.box;
      if (!market || !net || !Array.isArray(box) || !box.length || runtime.marketBusy || !canNetworkAction()) return false;
      runtime.marketBusy = true;
      try {
        const item = box[0];
        runtime.profitStats.suppressGainUntil = Date.now() + 12000;
        await market.flush();
        await net.api('/market/claim', { method: 'POST', body: { d: item.d } });
        await market.onChanged();
        addLog('📦 已自动领取交易市场待领箱物品');
        return true;
      } catch {
        return false;
      } finally {
        runtime.marketBusy = false;
      }
    }

    function tryMarketMaintenance(g, now) {
      const mCfg = runtime.config.market;
      if (!mCfg || g.arena || g.down || !canNetworkAction() || runtime.marketBusy) return;
      const uiOnMarketTab = Boolean(runtime.config.ui?.showAdvanced && runtime.config.ui?.advTab === 'market');
      const isGoldfarmLv18 = runtime.config.presetMode === 'goldfarm' && (g.shelter?.lv || 0) >= F.MARKET_CFG.MIN_SELL_HOME_LV;
      const isAutoLv18 = (isGoldfarmLv18 || Boolean(mCfg.dynamicAuto)) && (g.shelter?.lv || 0) >= F.MARKET_CFG.MIN_SELL_HOME_LV;
      const autoOn = Boolean(isAutoLv18 || mCfg.autoSellGem || mCfg.autoSellRelic || mCfg.autoSellCard || mCfg.autoGacha20 || mCfg.autoReprice);
      if (!autoOn && !uiOnMarketTab) return;

      if (now - runtime.lastMarketPollAt >= 90000) {
        refreshMarketSnapshot(false).then(() => {
          if (uiOnMarketTab) renderShell();
        });
        return;
      }
      if (!refs.market) return;
      if (runtime.marketSnapshot?.box?.length) {
        claimMarketBoxIfAny().then((ok) => {
          if (ok) refreshMarketSnapshot(true).then(() => uiOnMarketTab && renderShell());
        });
        return;
      }
      if (!autoOn || g.phase !== 'day') return;
      if ((g.shelter?.lv || 0) < F.MARKET_CFG.MIN_SELL_HOME_LV) return;
      if (now < (runtime.marketFailUntil || 0)) return;

      // 绑定钻洗钱机：严格校验「绑定钻 >= 850」(绝不动用可交易钻) 自动 20 连抽洗可卖极品卡（仅打金模式默认开启，冲级模式留钻升级）
      if (mCfg.autoGacha20 && typeof g.draw === 'function' && !g.drawPending) {
        const gSplit = P.computeTradableGems(g.inv?.gem || 0, g.gemBound || 0);
        if (gSplit.bound >= F.GACHA_PACKS[20] && now - (runtime.lastGachaAt || 0) > 30000) {
          runtime.lastGachaAt = now;
          if (tryEconCall('gacha20', 25000, () => g.draw(20), `🎲 绑定钻满 ${gSplit.bound} 颗 · 自动 20 连抽洗可卖极品卡！`)) {
            return;
          }
        }
      }

      // 优先检查是否有超时被压价的在售挂单需要撤单重挂第一名
      if (mCfg.autoReprice && runtime.marketSnapshot?.listings?.length) {
        const repPlan = P.planMarketReprice({
          enabled: true,
          myListings: runtime.marketSnapshot.listings,
          marketRef: runtime.marketSnapshot.orderBook,
          marketCfg: {
            ...mCfg,
            repriceMinAgeMs: Math.max(1, Number(mCfg.repriceMinAgeMin) || 15) * 60000
          },
          nowMs: now,
          lastRepriceAtMs: runtime.lastRepriceAt
        });
        if (repPlan.shouldReprice) {
          executeMarketReprice(g, repPlan).then((ok) => {
            if (ok) refreshMarketSnapshot(true).then(() => uiOnMarketTab && renderShell());
          });
          return;
        }
      }

      const jitterMs = Number(runtime.marketJitterMs) || 0;
      if (now - runtime.lastMarketListAt < Math.max(30000, Number(mCfg.cooldownMs) || 180000) + jitterMs) return;

      const tryNextSell = async () => {
        if (mCfg.autoSellRelic) {
          const didRelic = await triggerRelicListing(g, false);
          if (didRelic) return;
        }
        if (mCfg.autoSellCard && runtime.marketSnapshot) {
          const snap = runtime.marketSnapshot;
          const tok = mCfg.token === 'BEM' ? 'BEM' : 'USDT';
          const maxL = Math.max(1, Math.min(30, Number(mCfg.maxListings) || 10));
          const minFloor = Math.max(0.1, Number(mCfg.floorRelicPrice) || (tok === 'USDT' ? 0.8 : 0.14));
          if ((snap.listings?.length || 0) < maxL) {
            const sellables = P.evaluateSellableCards({
              cards: g.cards || [],
              squad: g.squad || [],
              awayCardIds: snap.awayCardIds || [],
              marketRef: snap.orderBook,
              token: tok
            });
            const bestCard = sellables.find((c) => c && c.marketRefDec >= minFloor);
            if (bestCard) {
              const didCard = await triggerCardListing(g, bestCard.id);
              if (didCard) return;
            }
          }
        }
        if (mCfg.autoSellGem) {
          await triggerGemListing(g, false);
        }
      };
      tryNextSell();
    }

    // ---------------- 2.6 大地图高收益自动化：停服补偿 / 世界首领(拿圣物) / 空极品矿绿洲 / 每日3次截商队 / 联盟与王城礼物 ----------------
    async function tryWorldEconomyTasks(g, now) {
      const world = refs.world;
      const net = world?.net || refs.net;
      if (!net || !canNetworkAction() || g.arena || g.down) return;
      const wCfg = runtime.config.world;
      const cCfg = runtime.config.claims;

      // 0) 自动检查并领取官方停服补偿（GET /meta -> POST /comp，每 10 分钟检查一次，新手村与出村全覆盖）
      if (now - (runtime.lastCompPollAt || 0) > 600000) {
        runtime.lastCompPollAt = now;
        try {
          const meta = await net.api('/meta');
          if (meta?.comp) {
            const cRes = await net.api('/comp', { method: 'POST', body: {} });
            await world?.onState?.('reload');
            const got = cRes?.got || meta.comp.give || {};
            const desc = Object.entries(got)
              .filter(([, v]) => Number(v) > 0)
              .map(([k, v]) => `${k}+${v}`)
              .join(' ');
            addLog(`🎁 自动领取官方停服补偿：${desc || '已到账'}`);
            return;
          }
        } catch {}
      }

      if (!world || !g.leftVillage) return;

      // 1) 自动领联盟礼物、王城礼物与官职俸禄（每 5 分钟静默检查一次）
      if (cCfg.autoAllyGifts !== false && now - runtime.lastAllyGiftPollAt > 300000) {
        runtime.lastAllyGiftPollAt = now;
        try {
          const gRes = await net.api('/world/gifts');
          if (Array.isArray(gRes?.list) && gRes.list.length > 0) {
            await net.api('/world/gifts', { method: 'POST', body: {} });
            await world.onState?.('reload');
            addLog(`🎁 自动领取 ${gRes.list.length} 份联盟礼物`);
          }
          if (gRes?.king) {
            await net.api('/world/king/gift', { method: 'POST', body: {} });
            await world.onState?.('reload');
            addLog('👑 自动领取王城全民礼物');
          }
          if (world.data?.me?.salary) {
            await net.api('/world/king/salary', { method: 'POST', body: {} });
            await world.onState?.('reload');
            addLog('💰 自动领取王城官职每日俸禄');
          }
        } catch {}
        return;
      }

      if (g.phase !== 'day' || g.left < 18) return;

      // 2) 世界首领 (wboss)：刷新且今日有次数时自动参战摸伤害，白嫖可交易极品矿 + 排名永久圣物
      if (wCfg.autoWorldBoss === true && now - runtime.lastWorldBossPollAt > 120000 && now - runtime.lastWorldBossFightAt > 90000) {
        runtime.lastWorldBossPollAt = now;
        try {
          const wbRes = await net.api('/world/wboss');
          const combatAllies = (g.squad || []).filter((u) => u && (u.hp == null || u.hp > 0) && u.t !== 'worker').length;
          const heroHpPct = (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100);
          const wbPlan = P.evaluateWorldBossParticipation({
            wbossData: wbRes,
            phase: g.phase,
            down: g.down,
            arena: g.arena,
            heroHpPct,
            combatAllies
          });
          if (wbPlan.shouldFight && typeof world.onBossFight === 'function') {
            runtime.lastWorldBossFightAt = now;
            addLog(`🐉 发现世界首领存活 (剩余挑战 ${wbPlan.leftFights} 次) · 自动进场摸奖拿极品矿与圣物！`);
            Promise.resolve(world.onBossFight(wbPlan.arg)).catch((err) => {
              const m = err?.message || '';
              if (m === 'rate' || m === 'busy') setBackoff(15000, `wboss_${m}`);
            });
            return;
          }
        } catch {}
      }

      // 后台每 75s 静默刷新一次大地图数据（不弹界面、不冻结时钟），确保能实时发现新上路的敌方商队与刚空出来的极品矿绿洲！
      const needWorldData =
        (wCfg.autoGemOasis !== false && now - runtime.lastOasisAttemptAt > 90000) ||
        (wCfg.autoRobCaravan !== false && (g.shelter?.lv || 0) >= F.CARAVAN_MIN_HOME_LV && now - runtime.lastRobAttemptAt > 60000);
      const worldStale = !world.data?.me?.city || now - runtime.lastWorldPollAt > 75000;
      if (needWorldData && worldStale && now - runtime.lastWorldPollAt > 20000) {
        runtime.lastWorldPollAt = now;
        try {
          await world.refresh?.();
        } catch {}
      }
      if (!world.data?.me?.city) return;

      // 3) 自动占领空闲「极品矿绿洲」(优先派 1~2 名闲置矿工吃 3 倍采集加成，全天候被动挖可交易钻)
      if (wCfg.autoGemOasis !== false && now - runtime.lastOasisAttemptAt > 90000) {
        runtime.lastOasisAttemptAt = now;
        const oaPlan = P.selectBestGemOasis({
          oases: world.data.oases || [],
          marches: world.data.marches || [],
          myCity: world.data.me.city,
          myId: world.myId,
          squad: g.squad || []
        });
        if (oaPlan.ok) {
          try {
            await world.onState?.('flush');
            await net.march({ type: 'oasis', id: oaPlan.oasis.id }, oaPlan.army);
            await world.onState?.('reload');
            await world.refresh?.();
            addLog(`🏝 自动派兵占领空闲 Lv.${oaPlan.oasis.lv} 极品矿绿洲 (被动产可交易钻)`);
            return;
          } catch (err) {
            const m = err?.message || '';
            if (m === 'rate' || m === 'busy') setBackoff(15000, `oasis_${m}`);
          }
        }
      }

      // 4) 每日免费 3 次自动截敌方商队（抢 40% 金币 + 可交易钻，2 只弩手即可零损秒切 1 炮灰商队，每 40s 扫描一次）
      const incomingCount = refs.hud?.inc?.size || 0;
      if (
        wCfg.autoRobCaravan !== false &&
        incomingCount === 0 &&
        (g.shelter?.lv || 0) >= F.CARAVAN_MIN_HOME_LV &&
        now - runtime.lastRobAttemptAt > 40000
      ) {
        runtime.lastRobAttemptAt = now;
        const robPlan = P.selectRobbableCaravan({
          marches: world.data.marches || [],
          myCity: world.data.me.city,
          myId: world.myId,
          myAllianceId: world.data.me.allianceId,
          dayStats: world.data.day || {},
          shelterLv: g.shelter?.lv || 0,
          nowMs: now
        });
        if (robPlan.ok) {
          // 商队守军通常只有 1 只炮灰弓箭手，派 2~4 只主力即可零损秒截，不掏空老家防御
          const armyMap = {};
          let pickedN = 0;
          for (const u of g.squad || []) {
            if (!u || u.t === 'worker') continue;
            if (wCfg.raidExcludeMage && (u.t === 'e_flamesage' || u.t === 'mage')) continue;
            if (pickedN >= 4) break;
            if (!armyMap[u.t]) armyMap[u.t] = { t: u.t, n: 0, cList: [] };
            armyMap[u.t].n++;
            if (u.c) armyMap[u.t].cList.push(u.c);
            pickedN++;
          }
          const army = Object.values(armyMap).map((x) => (x.cList.length ? { t: x.t, n: x.n, c: x.cList } : { t: x.t, n: x.n }));
          if (pickedN >= 2) {
            try {
              await world.onState?.('flush');
              await net.march({ type: 'caravan', id: robPlan.march.id }, army);
              await world.onState?.('reload');
              await world.refresh?.();
              addLog(`🐪 自动截击敌方商队 (预计抢 ~${robPlan.estGemSteal} 可交易钻 + 40% 金币)`);
              return;
            } catch (err) {
              const m = err?.message || '';
              if (m === 'rate' || m === 'busy') setBackoff(15000, `rob_${m}`);
            }
          }
        }
      }
    }

    function clearNavCache() {
      runtime.navCache = null;
    }

    /**
     * v4.0.0 全局 A* + 视线拉直 (String-Pulling) 丝滑路点跟随器：
     *  - 统一绕开石墙（严格走南门）、所有树石障碍和未清据点 21.5m 警戒圈；
     *  - 缓存平滑路点 (950ms 刷新或偏离时重算)，彻底消除局部避障冲突导致的来回抖动；
     *  - 若目标完全被围死不可达，直接返回 reachable: false 立即换点，绝不撞墙 6.5 秒！
     */
    function moveTowardsPoint(
      g,
      targetPt,
      { attack = false, allowObstacleSteer = true, unclearedPosts = [], ignoreNodeId = null } = {}
    ) {
      const hero = g.hero;
      const wallsUp = Boolean(g.wallsUp);
      const realDist = P.dist2D(hero.x, hero.z, targetPt.x, targetPt.z);
      if (realDist < 0.35 && (!wallsUp || P.isInsideCamp(hero.x, hero.z) === P.isInsideCamp(targetPt.x, targetPt.z))) {
        applyVectorToKeys(null, attack);
        return { x: 0, z: 0, reachable: true, blockingNode: null };
      }

      const now = Date.now();
      const targetIgnoreId = ignoreNodeId != null ? ignoreNodeId : runtime.lockedNodeId;
      let nextWp = targetPt;
      let reachable = true;
      let inGateCorridor = false;

      if (allowObstacleSteer && N && typeof N.findSmoothPath === 'function') {
        const postSig = `${g.ch || 0}:${(unclearedPosts || []).length}`;
        const cache = runtime.navCache;
        const needReplan =
          !cache ||
          cache.ch !== (g.ch || 0) ||
          cache.wallsUp !== wallsUp ||
          cache.postSig !== postSig ||
          cache.ignoreNodeId !== targetIgnoreId ||
          P.dist2D(cache.goalX, cache.goalZ, targetPt.x, targetPt.z) > 2.2 ||
          now - cache.at > 950 ||
          cache.wpIdx >= cache.waypoints.length;

        if (needReplan) {
          const safeR = Number(runtime.config.gather.safePostRadius) || 22.5;
          const res = N.findSmoothPath(hero, targetPt, {
            wallsUp,
            nodes: g.nodes || [],
            ignoreNodeId: targetIgnoreId,
            unclearedPosts: P.isInsideCamp(targetPt.x, targetPt.z) ? unclearedPosts : unclearedPosts,
            postHardRadius: Math.max(20.8, safeR - 1.0),
            postSoftRadius: safeR + 2.0
          });
          runtime.navCache = {
            goalX: targetPt.x,
            goalZ: targetPt.z,
            ignoreNodeId: targetIgnoreId,
            ch: g.ch || 0,
            wallsUp,
            postSig,
            waypoints: res.reachable && res.waypoints.length ? res.waypoints : [{ x: targetPt.x, z: targetPt.z }],
            wpIdx: 0,
            at: now,
            reachable: res.reachable
          };
        }

        const plan = runtime.navCache;
        reachable = plan.reachable;
        while (plan.wpIdx < plan.waypoints.length - 1 && P.dist2D(hero.x, hero.z, plan.waypoints[plan.wpIdx].x, plan.waypoints[plan.wpIdx].z) < 1.65) {
          plan.wpIdx++;
        }
        nextWp = plan.waypoints[Math.min(plan.wpIdx, plan.waypoints.length - 1)] || targetPt;

        // 若 Hero 偏离当前路点太远（被怪击退/推开），下一帧触发重算
        if (plan.wpIdx > 0 && P.dist2D(hero.x, hero.z, nextWp.x, nextWp.z) > 18) {
          plan.at = 0;
        }
      } else {
        const wp = P.planGateWaypoint(hero, targetPt, wallsUp);
        nextWp = wp;
        inGateCorridor = Boolean(wp.inGateCorridor);
      }

      const hr = Math.hypot(hero.x, hero.z);
      if (wallsUp && hr >= F.WALL_R - 1.6 && hr <= F.WALL_R + 1.8 && hero.z > 0 && Math.abs(hero.x) < 2.1) {
        inGateCorridor = true;
      }

      const dx = nextWp.x - hero.x;
      const dz = nextWp.z - hero.z;
      const d = Math.hypot(dx, dz);
      const dir = d > 1e-4 ? { x: dx / d, z: dz / d } : { x: 0, z: 1 };

      // 轻量贴脸挡路检查：若 1.35m 内突然冒出刚刷新的树/石，返回 blockingNode 顺手清障并让 A* 立刻重算
      let blockingNode = null;
      if (allowObstacleSteer && !inGateCorridor) {
        for (const n of g.nodes || []) {
          if (!n || !n.alive || n.id === targetIgnoreId) continue;
          const vx = n.x - hero.x;
          const vz = n.z - hero.z;
          const proj = vx * dir.x + vz * dir.z;
          if (proj <= 0 || proj > 1.8) continue;
          const perp = Math.abs(vx * dir.z - vz * dir.x);
          const safeR = (n.r || F.RESOURCE_RADII[n.kind] || 0.85) + F.HERO_RADIUS + 0.15;
          if (perp < safeR) {
            blockingNode = n;
            if (runtime.navCache) runtime.navCache.at = 0;
            break;
          }
        }
      }

      applyVectorToKeys(dir, attack, inGateCorridor);
      return { ...dir, reachable, blockingNode };
    }

    /**
     * 战斗走A统一安全路由：
     *  - 绝不让英雄在围墙闭环时盲目按直线 WASD 顶墙干等（如跨墙追踪敌军时强制走南门；或墙内定点隔墙打击）；
     *  - 若需回营/出城交战，平滑经南门走廊进出，彻底杜绝“近战主角躲在墙后面壁发呆”。
     */
    function routeAndApplyCombat(g, target, combat, { holdWall = false } = {}) {
      if (!combat) {
        releaseAllBotKeys();
        return;
      }
      if (combat.mode === 'approach' && target && g.wallsUp) {
        const heroIn = P.isInsideCamp(g.hero.x, g.hero.z);
        const tgtIn = P.isInsideCamp(target.x, target.z);
        if (holdWall && heroIn && !tgtIn) {
          const intercept = P.planWallInterceptPoint(target, g.weapon || {});
          const dPt = P.dist2D(g.hero.x, g.hero.z, intercept.point.x, intercept.point.z);
          if (dPt <= 0.45) {
            applyVectorToKeys(null, intercept.reachable && combat.attack);
            return;
          }
          moveTowardsPoint(g, intercept.point, {
            attack: intercept.reachable && combat.attack,
            allowObstacleSteer: false
          });
          return;
        }
        if (heroIn !== tgtIn || g.wallsUp) {
          moveTowardsPoint(g, target, {
            attack: combat.attack,
            allowObstacleSteer: true
          });
          return;
        }
      }
      applyVectorToKeys(combat.move, combat.attack);
    }

    function resolveRuntimeEffectiveMode(g) {
      const cfg = runtime.config;
      if (cfg.presetMode !== 'goldfarm') {
        runtime.autoPhaseTag = 'smart';
        return 'smart';
      }
      const shelterLv = g?.shelter?.lv || 0;
      const unlockedCount = P.resolveDefaultDayNightChapters({
        shelterLv,
        questMain: g?.questMain || 0,
        currentCh: g?.ch || 0,
        profitOptimal: false
      }).unlockedCount;
      const res = P.resolveEffectivePreset({
        presetMode: 'goldfarm',
        shelterLv,
        barracksLv: g?.barracks || 0,
        workers: g?.workers || 0,
        unlockedCount
      });
      if (runtime.autoPhaseTag !== res.stageTag) {
        const prevTag = runtime.autoPhaseTag;
        runtime.autoPhaseTag = res.stageTag;
        if (res.effectiveMode === 'goldfarm') {
          cfg.chapterSwitch.harvestCycle = true;
          cfg.world.bossMode = 'off';
          // 仅在刚从起号期 (goldfarm_prep) 达标毕业到打金期时自动打开全套变现开关；普通刷新/热更绝不覆盖用户手动关闭的开关
          if (prevTag === 'goldfarm_prep') {
            if (cfg.market) {
              cfg.market.dynamicAuto = true;
              cfg.market.protectTradableGems = true;
              cfg.market.autoSellGem = true;
              cfg.market.autoSellRelic = true;
              cfg.market.autoSellCard = true;
              cfg.market.autoGacha20 = true;
              cfg.market.autoReprice = true;
            }
            addLog(`💰 打金模式已成型 (Lv.${shelterLv}) → 自动开启锁级刷钻 + 全动态 USDT 市场变现`);
            persistConfig();
            renderShell();
          }
        } else {
          cfg.chapterSwitch.harvestCycle = false;
          cfg.world.bossMode = 'quest';
          if (prevTag) {
            if (cfg.market) cfg.market.protectTradableGems = true;
            addLog(`💰 打金起号期：全力速冲 Lv.18（全程保护可交易钻，达标自动转打金变现）`);
          }
        }
      }
      return res.effectiveMode;
    }

    function resolveChapterTargets(g, questDir = null) {
      const effMode = resolveRuntimeEffectiveMode(g);
      const ctx = {
        shelterLv: g.shelter?.lv || 0,
        questMain: g.questMain || 0,
        currentCh: g.ch || 0,
        profitOptimal: effMode === 'goldfarm'
      };
      const defaults = P.resolveDefaultDayNightChapters(ctx);
      const base = runtime.config.chapterSwitch.autoSelectMaps
        ? defaults
        : {
            dayCh: runtime.config.chapterSwitch.dayCh,
            nightCh: runtime.config.chapterSwitch.nightCh,
            unlockedCount: defaults.unlockedCount
          };
      // 赚钱打金 (goldfarm) 模式严格锁低血双图 (沙漠⇄草地)，绝不被高血主线任务图拽回戈壁/城池！
      if (effMode !== 'goldfarm' && questDir?.overrideDayCh != null && g.canTravel?.(questDir.overrideDayCh)) {
        return { ...base, dayCh: questDir.overrideDayCh };
      }
      return base;
    }

    // ---------------- 5. 主循环 Tick (120ms) ----------------
    let lastTickMs = Date.now();
    function tick() {
      const now = Date.now();
      const dtMs = Math.min(500, Math.max(20, now - lastTickMs));
      lastTickMs = now;

      const g = refs.game;
      const hud = refs.hud;
      const world = refs.world;
      const cfg = runtime.config;

      if (!g || !hud) return;

      if (world) {
        if (runtime.botEscapeWorldOpen && !world.isOpen && g.phase === 'night') {
          runtime.botEscapeWorldOpen = false;
          runtime.manualWorldClosedNight = g.day;
          addLog(`第 ${g.day} 夜用户手动关闭大地图，本夜不再自动弹开`);
        }
        if (runtime.botBossCampingOpen && !world.isOpen && g.phase === 'day') {
          runtime.botBossCampingOpen = false;
          runtime.bossCampManualPauseUntil = now + 5 * 60 * 1000;
          addLog('用户离开大地图，暂停自动蹲守大怪 5 分钟');
        }
      }

      if (runtime.prevPhase !== g.phase || runtime.prevDay !== g.day) {
        if (runtime.prevPhase === 'night' && g.phase === 'day') {
          const sh = g.shelter || {};
          if (
            runtime.repairsThisNight === 0 &&
            sh.max > 0 &&
            (sh.hp || 0) >= sh.max * 0.72 &&
            cfg.wall.usePctThreshold &&
            cfg.wall.repairThresholdPct > 0.60
          ) {
            cfg.wall.repairThresholdPct = Math.max(0.55, Number((cfg.wall.repairThresholdPct - 0.05).toFixed(2)));
            persistConfig();
            addLog(`安全渡夜 · 修墙比例自动回落至 ${Math.round(cfg.wall.repairThresholdPct * 100)}%（省木石冲级）`);
          }
        }
        if (g.phase === 'night') {
          runtime.duskSwitched = false;
          runtime.harvestCycleCh = null;
          runtime.repairsThisNight = 0;
          runtime.hiredThisNight = 0;
        }
        runtime.prevPhase = g.phase;
        runtime.prevDay = g.day;
      }

      // 追踪本局实打可交易钻石净增量（自动剔除撤单退回造成的假增量）
      const curTradable = P.computeTradableGems(g.inv?.gem || 0, g.gemBound || 0).tradable;
      const ps = runtime.profitStats;
      if (ps.lastTradable == null) {
        ps.lastTradable = curTradable;
      } else {
        const diff = curTradable - ps.lastTradable;
        // 单拍 (50ms) 实刷不可能超过 40 钻，过滤手动撤单/市场领箱退钻导致的 钻/时 虚高
        if (diff > 0 && diff <= 40 && now >= (ps.suppressGainUntil || 0)) {
          ps.farmedTradable += diff;
        }
        ps.lastTradable = curTradable;
      }

      // 追踪本图真实采收的高价值节点数（金宝箱/钻石矿），切图时清零，防止据点遮挡误判“清光”导致空切图
      if (runtime.prevMapCh !== g.ch) {
        runtime.prevMapCh = g.ch;
        runtime.mapHighValueHarvested = 0;
        runtime.prevAliveHighValueIds = new Set(
          (g.nodes || []).filter((n) => n && n.alive && (n.kind === 'chest' || n.kind === 'gem')).map((n) => n.id)
        );
      } else {
        const curAliveHv = new Set();
        for (const n of g.nodes || []) {
          if (n && n.alive && (n.kind === 'chest' || n.kind === 'gem')) curAliveHv.add(n.id);
        }
        for (const oldId of runtime.prevAliveHighValueIds || []) {
          if (!curAliveHv.has(oldId)) runtime.mapHighValueHarvested++;
        }
        runtime.prevAliveHighValueIds = curAliveHv;
      }

      // 破墙自适应 +10% 升阈值（支持百分比与固定阈值）
      const shelter = g.shelter || { lv: 0, hp: 0, max: 0 };
      const wallEval = P.evaluateWallState({
        shelterLv: shelter.lv,
        shelterHp: shelter.hp,
        shelterMax: shelter.max,
        prevWallHp: runtime.prevWallHp,
        repairThreshold: cfg.wall.repairThreshold,
        repairThresholdPct: cfg.wall.usePctThreshold ? cfg.wall.repairThresholdPct : null,
        inv: g.inv || {}
      });
      runtime.prevWallHp = shelter.hp;
      if (wallEval.thresholdBumped) {
        cfg.wall.repairThreshold = wallEval.nextThreshold;
        if (wallEval.nextPct != null) cfg.wall.repairThresholdPct = wallEval.nextPct;
        persistConfig();
        addLog(`检测到破墙！修墙阈值永久上调 +10% -> ${wallEval.nextThreshold}`);
      }

      if (!cfg.enabled) {
        releaseAllBotKeys();
        return;
      }

      if (now < runtime.manualYieldUntil) {
        releaseAllBotKeys();
        return;
      }
      if (cfg.gather.pauseOnPostCombat && !cfg.gather.autoClearPosts && g.garrison != null) {
        releaseAllBotKeys();
        return;
      }
      if (g.over) {
        releaseAllBotKeys();
        return;
      }

      // 1) 防大地图永久冻结自愈：游戏源码在 world.isOpen 时会暂停老家主循环 (Wd=0)，
      //    主角阵亡留在老家 3s 会原生自动复活并跳过黑夜回血，因此严禁再自动切大地图冻结复活！
      //    若当前正因旧版避险或主角倒下卡在大地图，立刻自动关闭大地图恢复运行。
      if (world && world.isOpen && !g.arena && (runtime.botEscapeWorldOpen || g.down)) {
        runtime.botEscapeWorldOpen = false;
        world.close?.();
        addLog('检测到老家时钟被大地图冻结 · 已自动返回老家复活/继续运行');
        return;
      }

      // 2) 大地图开启期间：白天查大怪/商队，不发地面键盘，但保持弹窗清理与防超时退出
      if (world && world.isOpen && !g.arena) {
        releaseAllBotKeys();
        dismissGamePopups(hud);
        tryWorldBossAndRaid(g);
        return;
      }

      if (g.down) {
        releaseAllBotKeys();
        dismissGamePopups(hud);
        return;
      }

      // 3) 攻城演武期间不接管；竞技场打大怪智能走A与防撞边界绕圈拉扯
      if (g.arena) {
        dismissGamePopups(hud);
        if (g.arena.kind === 'siege') {
          releaseAllBotKeys();
          return;
        }
        const hero = g.hero;
        const enemies = g.enemies || [];
        const arenaCenter = { x: Number(g.arena.x) || 0, z: Number(g.arena.z) || 0 };
        // v7.3.0 极限抢首杀：源码 updateArena 在 arenaBoss 倒下瞬间立刻结束战斗并清除全场小怪！
        // 100% 全程集火 arenaBoss，绝不分心清理小怪白送 3~5 秒给对手抢先手！
        const bossEnemy = enemies.find((e) => e && e.arenaBoss);
        const tgt = bossEnemy || enemies[0] || null;
        const act = P.decideCombatAction({
          hero: { ...hero, maxHp: g.maxHp || 100 },
          target: tgt ? { ...tgt, radius: g.cfg?.enemies?.[tgt.kind]?.radius || 0.8 } : null,
          enemies,
          shots: g.shots || [],
          atkCdLeft: hero.atkT || 0,
          weapon: g.weapon || {},
          wallsUp: false,
          inCamp: false,
          prevMode: runtime.lastCombatMode
        });
        runtime.lastCombatMode = act.mode;
        const arenaHpPct = (hero.hp || 0) / Math.max(1, g.maxHp || 100);
        const nearEdge = Math.abs(hero.x) > F.WORLD_BOUND - 9 || Math.abs(hero.z) > F.WORLD_BOUND - 9;

        if (act.mode === 'dodge') {
          runtime.actionText = '大怪竞技场 · 躲避弹幕';
          applyVectorToKeys(act.move, false);
        } else if ((arenaHpPct < 0.34 && tgt && act.mode === 'approach') || (act.mode === 'kite' && nearEdge)) {
          // 防卡墙角：始终沿朝向竞技场中心的切线绕圈拉扯，绝不再顶死在 (-58, +58) 地图边缘！
          const kiteVec = P.computeArenaKiteVector(hero, tgt, arenaCenter, F.WORLD_BOUND);
          runtime.actionText = `大怪竞技场 · 绕圈回血 (${Math.round(arenaHpPct * 100)}%)`;
          applyVectorToKeys(kiteVec, Boolean(act.attack));
        } else {
          runtime.actionText = tgt ? `大怪竞技场 · ${act.mode} (${tgt.kind})` : '大怪竞技场 · 搜寻目标';
          applyVectorToKeys(act.move, act.attack);
        }
        return;
      }

      // 4) 解析当前生效模式（升级 smart / 打金 goldfarm）
      const effectiveMode = resolveRuntimeEffectiveMode(g);

      // 一键手动回营
      if (runtime.forceReturnCamp) {
        if (g.inCamp) {
          runtime.forceReturnCamp = false;
          releaseAllBotKeys();
          addLog('已回到营地');
        } else {
          moveTowardsPoint(g, { x: 0, z: 2 }, { allowObstacleSteer: true });
        }
        return;
      }

      // 5) 全游戏主线任务智能时序与切图规划
      const heroHpPct = (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100);
      const nextPost = typeof g.nextPost === 'object' ? g.nextPost : (typeof g.nextPost === 'function' ? null : g.nextPost);
      const activeQuest = F.getActiveMainQuest(g.questMain || 0);
      const activeQuestGoal = activeQuest?.goal || null;
      const questDir = P.resolveQuestDirective({
        activeMainQuest: activeQuest,
        shelterLv: shelter.lv,
        ch: g.ch || 0,
        phase: g.phase,
        left: g.left || 0,
        power: g.power || 0,
        heroDmg: g.dmg || 0,
        heroAtkCd: g.atkCd || g.weapon?.cd || 0.85,
        heroMaxHp: g.maxHp || 100,
        heroHpPct,
        weapon: g.weapon || {},
        weaponIdx: g.hero?.w || 0,
        barracksLv: g.barracks || 0,
        squad: g.squad || [],
        cleared: g.cleared || [],
        leftVillage: Boolean(g.leftVillage),
        canTravelFn: (idx) => g.canTravel(idx),
        nextPost,
        outpostFailLog: runtime.outpostFailLog,
        nowMs: now
      });
      const stageInfo = P.resolveStageStrategy({
        shelterLv: shelter.lv,
        questMain: g.questMain || 0,
        currentCh: g.ch || 0,
        barracksLv: g.barracks || 0,
        squad: g.squad || [],
        squadCap: g.cap || 0
      });
      const chPlan = resolveChapterTargets(g, questDir);
      const allowNightGather = Boolean(stageInfo.shouldNightGather || cfg.chapterSwitch.forceNightGatherWithoutTowers);
      const effectiveDayCh =
        cfg.chapterSwitch.harvestCycle && runtime.harvestCycleCh != null && g.ch === runtime.harvestCycleCh
          ? runtime.harvestCycleCh
          : chPlan.dayCh;
      const trans = P.planChapterAndNightTransition({
        seamlessMode: (cfg.chapterSwitch.seamlessMode && chPlan.unlockedCount >= 2) || questDir.overrideDayCh != null,
        allowNightGather,
        phase: g.phase,
        left: g.left,
        ch: g.ch,
        inCamp: g.inCamp,
        wallsUp: g.wallsUp,
        hero: g.hero,
        speed: getEffectiveSpeed(g),
        dayCh: effectiveDayCh,
        nightCh: chPlan.nightCh,
        duskSwitched: runtime.duskSwitched,
        returnHomeBeforeSec: cfg.chapterSwitch.returnHomeBeforeSec,
        seamlessBufferSec: cfg.chapterSwitch.seamlessBufferSec,
        canTravelFn: (idx) => g.canTravel(idx)
      });

      if (trans.clearDuskLock) runtime.duskSwitched = false;

      // 紧急修墙（绝不在修墙后 releaseAllBotKeys 冻结战斗！异步发请求后继续全速砍怪/走A）
      if (cfg.wall.autoRepair && wallEval.emergencyRepair) {
        if (!g.inCamp) {
          // 边退边砍近身威胁怪，防止回营途中白挨刀
          const blockThreat = P.selectFieldEnemy({
            hero: g.hero,
            enemies: g.enemies || [],
            squad: g.squad || [],
            lockedEnemyId: runtime.lockedEnemyId,
            phase: g.phase
          });
          const reach = Number(g.weapon?.reach) || 2.1;
          const canSlashWhileRetreating =
            blockThreat && P.dist2D(g.hero.x, g.hero.z, blockThreat.x, blockThreat.z) <= reach + 0.5;
          moveTowardsPoint(g, { x: 0, z: 2 }, { attack: Boolean(canSlashWhileRetreating) });
          return;
        }
        if (g.inCamp) {
          if (tryEconCall('repair', 1800, () => g.repair())) {
            if (g.phase === 'night') runtime.repairsThisNight++;
            addLog(`紧急修墙 (第 ${runtime.repairsThisNight} 次 · 耐久 ${Math.round(shelter.hp)}/${shelter.max})`);
          }
        }
      }

      if (trans.travelTo != null && g.travelOk(trans.travelTo)) {
        if (canNetworkAction() && now - (runtime.lastTravelAt || 0) >= 5000 && hud.onTravel(trans.travelTo)) {
          runtime.lastTravelAt = now;
          if (trans.setDuskLock) runtime.duskSwitched = true;
          runtime.lockedNodeId = null;
          runtime.choppingNodeId = null;
          addLog(`无缝切图 -> 【${F.CHAPTERS[trans.travelTo]?.zh || trans.travelTo}】`);
          return;
        }
        // 防南门 8.3m 边界切图抽搐：已在营内等待网络同步切图时，往营地内侧多迈一步站稳等待，绝不穿透出门又被拉回！
        runtime.actionText = `营内等待切图 -> 【${F.CHAPTERS[trans.travelTo]?.zh || trans.travelTo}】`;
        if (Math.hypot(g.hero.x, g.hero.z) > 6.5) {
          moveTowardsPoint(g, { x: 0, z: 5.2 }, { attack: false, allowObstacleSteer: false });
        } else {
          releaseAllBotKeys();
        }
        return;
      }
      if (trans.needReturnCamp && (g.phase !== 'night' || trans.nightGatherAllowed)) {
        const rThreat = P.selectFieldEnemy({
          hero: g.hero,
          enemies: g.enemies || [],
          squad: g.squad || [],
          lockedEnemyId: runtime.lockedEnemyId,
          phase: g.phase
        });
        const reach = Number(g.weapon?.reach) || 2.1;
        const hitOnWay = rThreat && P.dist2D(g.hero.x, g.hero.z, rThreat.x, rThreat.z) <= reach + 0.5;
        runtime.actionText = '回营准备无缝切图';
        moveTowardsPoint(g, { x: 0, z: 2 }, { attack: Boolean(hitOnWay) });
        return;
      }

      // 6) 营地待办事务评估 + 一站式办理（统计外派行军/商队/绿洲驻守占编 + 连续招兵无增长自动退避，绝不因“小弟满了”死卡营地）
      let awayTroops = Number(hud.eliteAwayN) || 0;
      const wdNow = refs.world?.data;
      const myUid = refs.world?.myId || wdNow?.me?.userId || wdNow?.me?.city?.id;
      if (wdNow && Array.isArray(wdNow.marches)) {
        for (const m of wdNow.marches) {
          if (!m || m.state === 'done') continue;
          if (myUid && m.userId !== myUid) continue;
          if (Array.isArray(m.army)) {
            for (const item of m.army) awayTroops += Math.max(0, Number(item?.n) || 0);
          } else if (m.kind === 'caravan') {
            awayTroops += 1;
          }
        }
      }
      if (wdNow && Array.isArray(wdNow.oases) && myUid) {
        for (const o of wdNow.oases) {
          if (!o) continue;
          const ownerId = o.ownerId || o.userId || o.owner?.userId || o.owner;
          if (ownerId !== myUid) continue;
          if (Array.isArray(o.army)) {
            for (const item of o.army) awayTroops += Math.max(0, Number(item?.n) || 0);
          } else if (Number(o.troops) > 0) {
            awayTroops += Number(o.troops);
          }
        }
      }
      if (runtime.lastHireSquadLen != null && (g.squad?.length || 0) > runtime.lastHireSquadLen) {
        runtime.hireNoGrowthCount = 0;
        runtime.lastHireSquadLen = g.squad.length;
      }

      // 若因外派兵占编处于招兵退避期，一旦在营兵力实际减少（战损或遣散）立刻解除退避补兵
      if (runtime.hireBlockedUntil > now && runtime.hireBlockedSquadLen != null && (g.squad?.length || 0) < runtime.hireBlockedSquadLen) {
        runtime.hireBlockedUntil = 0;
        runtime.hireBlockedSquadLen = null;
      }

      const campErrands = P.evaluateCampErrands({
        shelterLv: shelter.lv,
        barracksLv: g.barracks || 0,
        weaponIdx: g.hero?.w || 0,
        storeLv: g.store || 0,
        mineLv: g.mine || 0,
        inv: g.inv || {},
        squad: g.squad || [],
        squadCap: g.cap || 0,
        awayTroops,
        hirePaused: now < (runtime.hireBlockedUntil || 0),
        recruitLv: g.recruitLv || 1,
        workers: g.workers || 0,
        minersOut: Boolean(g.minersOut),
        cards: g.cards || [],
        vipLv: g.vip || 0,
        eliteAway: hud.eliteAway || [],
        nftReady: Boolean(g.nft && (g.nftStored?.()?.gem || 0) >= 1),
        activeQuestGoal,
        campCfg: cfg.camp,
        caravanEnabled: Boolean(cfg.caravan.enabled),
        presetMode: effectiveMode,
        rawPresetMode: cfg.presetMode,
        hiredThisNight: runtime.hiredThisNight,
        phase: g.phase,
        gemBound: g.gemBound || 0,
        protectTradableGems: Boolean(cfg.market?.protectTradableGems),
        allowDismissExcessWorkers: cfg.presetMode === 'smart',
        bossMode: cfg.world?.bossMode || 'quest'
      });

      if (g.inCamp) {
        // 白天有游戏自带免费回血 (wallRegen)，严禁在 90%+ 血线浪费宝贵木/石修墙！仅在黑夜、白天低血 <=55% 或临近黄昏 <=14s 且 <=72% 时才修墙
        const allowRoutineRepair =
          g.phase === 'night'
            ? true
            : shelter.max > 0 && (shelter.hp <= shelter.max * 0.55 || (g.left <= 14 && shelter.hp <= shelter.max * 0.72));
        if (cfg.wall.autoRepair && wallEval.needsRepair && allowRoutineRepair) {
          if (tryEconCall('repair', 1200, () => g.repair())) {
            if (g.phase === 'night') runtime.repairsThisNight++;
            addLog(`修复围墙 (耐久 ${Math.round(shelter.hp)}/${shelter.max})`);
          }
        }

        // 游戏源码已证实：minersOut=true 时矿工无敌且白天黑夜全天候全图挖木/石/金/钻！必须校验 g.minersOut 真实翻转防假日志
        if (campErrands.needMiners) {
          tryEconCall(
            'miners',
            3200,
            () => {
              if (typeof hud.onMiners === 'function') hud.onMiners();
              return Boolean(g.minersOut);
            },
            `全天候派遣 ${g.workers} 名矿工全图挖矿`
          );
        }

        if (cfg.camp.autoNftCollect && g.nft && (g.nftStored?.()?.gem || 0) >= 1) {
          tryEconCall('nftCollect', 15000, () => g.nftCollect(), '自动收取 NFT 矿机');
        }

        // 升级模式自动精简打金遗留的多余矿工（如 17 -> 10），腾出宝贵人口招满高爆发兵！
        if (campErrands.dismissExcessWorker && typeof g.dismiss === 'function') {
          if (
            tryEconCall(
              'dismiss',
              1200,
              () => g.dismiss('worker'),
              `升级模式精简多余矿工 (${campErrands.workerCount}→${campErrands.targetWorkers})`
            )
          ) {
            runtime.campErrandWaitSince = now;
          }
        } else if (campErrands.upgradeTroopDismiss && typeof g.dismiss === 'function') {
          if (
            tryEconCall(
              'dismiss',
              1600,
              () => g.dismiss(campErrands.upgradeTroopDismiss),
              `大怪爆发队换装：退编普通弩手换招斧王/火法师`
            )
          ) {
            runtime.campErrandWaitSince = now;
          }
        }

        // 免费自动上阵闲置精英卡（3~5★战力远超普通兵，0 费用）
        if (campErrands.elitePlan) {
          if (campErrands.elitePlan.action === 'deploy' && typeof g.eliteOn === 'function') {
            const uName = F.UNITS[campErrands.elitePlan.card.t]?.zh || campErrands.elitePlan.card.t;
            tryEconCall('eliteOn', 1600, () => g.eliteOn(campErrands.elitePlan.card.i), `免费上阵精英 ${uName} ${campErrands.elitePlan.card.s || 1}★`);
          } else if (campErrands.elitePlan.action === 'make_room' && typeof g.dismiss === 'function') {
            const dName = F.UNITS[campErrands.elitePlan.dismissUnit]?.zh || campErrands.elitePlan.dismissUnit;
            tryEconCall('dismiss', 1800, () => g.dismiss(campErrands.elitePlan.dismissUnit), `腾出普通兵位 (${dName}) 换上高星精英`);
          }
        }

        const upg = campErrands.upgradePlan;
        if (upg.action === 'shelter') tryEconCall('build', 1200, () => g.build(), `升级老家 -> Lv.${shelter.lv + 1}`);
        else if (upg.action === 'barracks') tryEconCall('barracks', 1200, () => g.upgradeBarracks(), `升级兵营 -> Lv.${g.barracks + 1}`);
        else if (upg.action === 'weapon') {
          if (tryEconCall('forge', 1200, () => g.forge(), `锻造升级武器 -> #${(g.hero?.w || 0) + 1}`)) {
            runtime.campErrandWaitSince = now;
          }
        }
        else if (upg.action === 'store') tryEconCall('store', 1200, () => g.upgradeStore(), `升级仓库 -> Lv.${g.store + 1}`);
        else if (upg.action === 'mine') tryEconCall('mine', 1200, () => g.upgradeMine(), `升级金矿场 -> Lv.${g.mine + 1}`);

        // 分阶段智能招兵（优先补齐全部空位拉高战力；仅在真正发起下一次招兵仍见上次招兵未涨人口时，判定外派占编并退避 35s）
        if (campErrands.hirePlan) {
          const curSqLen = g.squad?.length || 0;
          const readyToHire = canNetworkAction() && !refs.hud?.claiming && now - runtime.lastEconAt >= 750 && now - runtime.lastClaimAt >= 1000 && now >= (runtime.econCooldowns.hire || 0);
          if (readyToHire) {
            if (runtime.lastHireSquadLen === curSqLen) {
              runtime.hireNoGrowthCount = (runtime.hireNoGrowthCount || 0) + 1;
            } else {
              runtime.hireNoGrowthCount = 0;
            }
            if (runtime.hireNoGrowthCount >= 2) {
              runtime.hireBlockedUntil = now + 300000;
              runtime.hireBlockedSquadLen = curSqLen;
              runtime.hireNoGrowthCount = 0;
              runtime.lastHireSquadLen = null;
              runtime.campErrandWaitSince = 0;
              addLog('检测到外派兵占编/服务端满员，暂停招兵 5 分钟继续外出发育（若减员立刻恢复）');
            } else {
              const uDef = F.UNITS[campErrands.hirePlan.unitKey];
              if (tryEconCall('hire', 1100, () => g.hire(campErrands.hirePlan.unitKey), `自动招募 ${uDef?.zh || campErrands.hirePlan.unitKey}`)) {
                runtime.lastHireSquadLen = curSqLen;
                if (g.phase === 'night') runtime.hiredThisNight++;
              }
            }
          }
        }
      }

      // 后台自动领奖 / 关教学提示「知道了」 / 每日 2 趟最远商队 / 大地图大怪与攻城开打 / 交易市场打金维护
      dismissGamePopups(hud);
      canRunClaims(g, now);
      if (cfg.caravan.enabled && g.phase === 'day' && g.left > 18) {
        dispatchFarthestCaravan(g, false);
      }
      const effectiveQuestDir =
        effectiveMode === 'goldfarm'
          ? { ...questDir, wantBoss: false, wantAttack: false, wantAlly: false, wantKing: false, overrideDayCh: null }
          : questDir;
      const hasPendingSiege =
        now - runtime.lastRaidAttemptAt < 180000 ||
        now - (runtime.lastKingAttemptAt || 0) < 180000 ||
        Boolean((refs.world?.data?.marches || []).some((m) => m && m.userId === refs.world?.myId && (m.kind === 'attack' || m.kind === 'king') && m.state !== 'done'));
      if (
        hasPendingSiege ||
        effectiveQuestDir.wantAlly ||
        (g.phase === 'day' &&
          (cfg.world.bossMode !== 'off' ||
            cfg.world.raidEnabled ||
            effectiveQuestDir.wantBoss ||
            effectiveQuestDir.wantAttack ||
            effectiveQuestDir.wantKing))
      ) {
        tryWorldBossAndRaid(g, effectiveQuestDir);
      }
      tryMarketMaintenance(g, now);
      tryWorldEconomyTasks(g, now);

      // 营地一站式办完再出门：切图后或刚回营时，只要还有待办（派矿工/升建筑/锻造/招满兵/上精英）且无破墙危机，原地等网络空闲全部办完再出南门！
      if (g.inCamp && campErrands.hasAny && !g.garrison && !(g.phase === 'night' && !trans.nightGatherAllowed)) {
        const campUnderDirectAttack = (g.enemies || []).some((e) => e && (e.hp == null || e.hp > 0) && Math.hypot(e.x, e.z) < F.CAMP_R + 1.2);
        if (!campUnderDirectAttack) {
          if (!runtime.campErrandWaitSince) runtime.campErrandWaitSince = now;
          if (now - runtime.campErrandWaitSince < 5500) {
            runtime.actionText = `营地办理：${campErrands.reasons.slice(0, 2).join(' · ')}`;
            releaseAllBotKeys();
            return;
          }
          // 网络持续繁忙超过 5.5s 未进展：暂缓 20s 防死等
          runtime.campErrandReturnCdUntil = now + 20000;
          runtime.campErrandWaitSince = 0;
        }
      } else if (!campErrands.hasAny) {
        runtime.campErrandWaitSince = 0;
      }

      // 7) 传统/低等级(无箭塔 Lv.0-10) 守夜智能战斗模式：根据武器类型(近战/远程)、血量迟滞、墙血与兵力动态决定出南门清场还是隔墙防守
      if (g.phase === 'night' && !trans.nightGatherAllowed) {
        const enemies = g.enemies || [];
        const stanceInfo = P.evaluateNightCombatStance({
          hero: g.hero,
          weapon: g.weapon || {},
          shelter,
          enemies,
          squad: g.squad || [],
          maxHp: g.maxHp || 100,
          wallsUp: Boolean(g.wallsUp),
          prevHoldWall: Boolean(runtime.lastNightHoldWall)
        });
        runtime.lastNightHoldWall = Boolean(stanceInfo.holdWall);
        const nightTarget = P.selectNightTarget(g.hero, enemies, runtime.lockedEnemyId, F.CAMP_R, g.dmg || 10);
        runtime.lockedEnemyId = nightTarget ? nightTarget.id : null;

        if (stanceInfo.holdWall && !g.inCamp) {
          const nearThreat = P.selectFieldEnemy({
            hero: g.hero,
            enemies,
            squad: g.squad || [],
            lockedEnemyId: runtime.lockedEnemyId,
            phase: g.phase
          });
          const reach = Number(g.weapon?.reach) || 2.1;
          const hitOnWay = nearThreat && P.dist2D(g.hero.x, g.hero.z, nearThreat.x, nearThreat.z) <= reach + 0.5;
          runtime.actionText = `黑夜回营护墙 (${stanceInfo.stance})`;
          moveTowardsPoint(g, { x: 0, z: 2 }, { attack: Boolean(hitOnWay) });
          return;
        }

        if (!nightTarget) {
          if (!g.inCamp) {
            runtime.actionText = '黑夜清场完毕 · 回营守城';
            moveTowardsPoint(g, { x: 0, z: 2 });
          } else {
            runtime.actionText = '营地戒备守夜';
            releaseAllBotKeys();
          }
          return;
        }

        const combat = P.decideCombatAction({
          hero: { ...g.hero, maxHp: g.maxHp || 100 },
          target: { ...nightTarget, radius: g.cfg?.enemies?.[nightTarget.kind]?.radius || 0.5 },
          enemies,
          shots: g.shots || [],
          atkCdLeft: g.hero.atkT || 0,
          weapon: g.weapon || {},
          campStay: stanceInfo.holdWall,
          wallsUp: Boolean(g.wallsUp),
          inCamp: Boolean(g.inCamp),
          prevMode: runtime.lastCombatMode
        });
        runtime.lastCombatMode = combat.mode;
        const modeTxt =
          stanceInfo.sallyOut && g.inCamp
            ? '出南门迎敌'
            : combat.mode === 'kite'
            ? '走A风筝'
            : combat.mode === 'dodge'
            ? '躲弹幕'
            : '迎战';
        runtime.actionText = `守夜${modeTxt} ${nightTarget.kind}`;
        routeAndApplyCombat(g, nightTarget, combat, { holdWall: stanceInfo.holdWall });
        return;
      }

      // 8) 采集、稳赢自动清据点与野外智能战斗
      const dodgeVec = P.computeProjectileDodge(g.hero, g.shots || []);
      if (dodgeVec) {
        runtime.stallState = P.updateGatherStall(runtime.stallState, g.hero, null, dtMs, true).state;
        applyVectorToKeys(dodgeVec, false);
        return;
      }

      // 评估低血回营休养与饱食度防饿死策略（白天残血 <38% 先回营回血到 72%，避免反复倒下）
      const heroFood = g.hero?.food ?? 100;
      if (heroFood <= cfg.gather.hungerThreshold) runtime.eatingEmergency = true;
      else if (heroFood >= Math.max(50, cfg.gather.hungerThreshold + 16)) runtime.eatingEmergency = false;

      if (g.phase === 'day' && heroHpPct <= 0.38 && heroFood >= 30) runtime.healingRetreat = true;
      else if (g.phase === 'day' && heroHpPct <= 0.22) runtime.healingRetreat = true;
      else if (heroHpPct >= 0.72 || g.phase !== 'day') runtime.healingRetreat = false;

      // 若正在据点止损拉脱：优先径直拉开距据点 > 42m 触发游戏原生脱战重置（绝不回头白给）
      if (runtime.disengagingOutpost) {
        if (!g.garrison) {
          runtime.disengagingOutpost = null;
          runtime.outpostProbe = null;
          addLog('已安全拉脱据点守军（零死亡重置）');
        } else {
          const dp = runtime.disengagingOutpost.post || nextPost;
          let fleeTarget = { x: 0, z: 2 };
          if (dp) {
            const campDistFromPost = Math.hypot(dp.x, dp.z);
            if (campDistFromPost < 43) {
              const ax = g.hero.x - dp.x;
              const az = g.hero.z - dp.z;
              const al = Math.hypot(ax, az) || 1;
              fleeTarget = {
                x: Math.max(-55, Math.min(55, dp.x + (ax / al) * 45)),
                z: Math.max(-55, Math.min(55, dp.z + (az / al) * 45))
              };
            }
          }
          runtime.actionText = '据点止损拉脱 >42m 重置中';
          moveTowardsPoint(g, fleeTarget, { attack: false, allowObstacleSteer: true, unclearedPosts: [] });
          return;
        }
      }

      if (runtime.healingRetreat && g.phase === 'day' && !g.garrison) {
        const healThreat = P.selectFieldEnemy({
          hero: g.hero,
          enemies: g.enemies || [],
          squad: g.squad || [],
          lockedEnemyId: runtime.lockedEnemyId,
          phase: g.phase
        });
        const reach = Number(g.weapon?.reach) || 2.1;
        const canHit = !g.inCamp && healThreat && P.dist2D(g.hero.x, g.hero.z, healThreat.x, healThreat.z) <= reach + 0.5;
        if (g.inCamp) {
          runtime.actionText = `营地回血休养中 (${Math.round(heroHpPct * 100)}% -> 72%)`;
          releaseAllBotKeys();
        } else {
          runtime.actionText = `残血 (${Math.round(heroHpPct * 100)}%) 撤回老家回血`;
          moveTowardsPoint(g, { x: 0, z: 2 }, { attack: Boolean(canHit) });
        }
        return;
      }

      // 评估是否自动拿下据点（真实 TTK 估算 + 自适应试探记忆，不再死卡虚高推荐战力）
      const curPostKey = `${g.ch || 0}:${g.cleared?.[g.ch] || 0}`;
      const postEval = P.evaluateOutpostClear({
        autoClearPosts: Boolean(cfg.gather.autoClearPosts),
        postsOpen: Boolean(g.postsOpen),
        nextPost,
        ch: g.ch || 0,
        clearedCount: g.cleared?.[g.ch] || 0,
        myPower: g.power || 0,
        heroDmg: g.dmg || 0,
        heroAtkCd: g.atkCd || g.weapon?.cd || 0.85,
        heroMaxHp: g.maxHp || 100,
        heroHpPct,
        phase: g.phase,
        left: g.left || 0,
        arena: g.arena,
        down: g.down,
        activeQuestGoal,
        weapon: g.weapon || {},
        weaponIdx: g.hero?.w || 0,
        squad: g.squad || [],
        barracksLv: g.barracks || 0,
        failRecord: runtime.outpostFailLog[curPostKey] || null,
        nowMs: now
      });

      if (g.garrison != null) {
        // 正在攻打据点守军：记录试探基准 + 实时止损监控（血 <32% 或伤亡过重立刻拉脱 >42m 重置）
        const gKey = `${g.ch || 0}:${g.garrison.k}`;
        const curCombatAllies = (g.squad || []).filter((u) => u && (u.hp == null || u.hp > 0) && u.t !== 'worker').length;
        const gIds = g.garrison.ids;
        const remGarrisonEnemies = (g.enemies || []).filter((e) => e && (e.hp == null || e.hp > 0) && (!gIds || gIds.has(e.id))).length;
        if (!runtime.outpostProbe || runtime.outpostProbe.key !== gKey) {
          runtime.outpostProbe = {
            key: gKey,
            startAllies: curCombatAllies,
            initialEnemies: Math.max(1, remGarrisonEnemies),
            post: nextPost
          };
        }
        const stopCheck = P.shouldDisengageOutpost({
          heroHpPct,
          startCombatAllies: runtime.outpostProbe.startAllies,
          currentCombatAllies: curCombatAllies,
          remainingEnemies: remGarrisonEnemies,
          initialEnemies: runtime.outpostProbe.initialEnemies,
          phase: g.phase,
          left: g.left || 0,
          allowNightGather
        });
        if (stopCheck.disengage) {
          runtime.outpostFailLog[gKey] = {
            power: g.power || 0,
            weaponIdx: g.hero?.w || 0,
            barracksLv: g.barracks || 0,
            at: now,
            reason: stopCheck.reason
          };
          runtime.disengagingOutpost = { key: gKey, post: runtime.outpostProbe.post || nextPost };
          addLog(`据点 #${(g.garrison.k || 0) + 1} 触发止损撤退 (${stopCheck.reason})，升武器/兵营或提战后自动再战`);
          return;
        }

        const gEnemy = P.selectFieldEnemy({
          hero: g.hero,
          enemies: g.enemies || [],
          squad: g.squad || [],
          lockedEnemyId: runtime.lockedEnemyId,
          phase: 'night' // 允许积极锁近身据点守军
        });
        runtime.lockedEnemyId = gEnemy ? gEnemy.id : null;
        if (gEnemy) {
          const combat = P.decideCombatAction({
            hero: { ...g.hero, maxHp: g.maxHp || 100 },
            target: { ...gEnemy, radius: g.cfg?.enemies?.[gEnemy.kind]?.radius || 0.5 },
            enemies: g.enemies || [],
            shots: g.shots || [],
            atkCdLeft: g.hero.atkT || 0,
            weapon: g.weapon || {},
            wallsUp: Boolean(g.wallsUp),
            inCamp: Boolean(g.inCamp),
            prevMode: runtime.lastCombatMode
          });
          runtime.lastCombatMode = combat.mode;
          runtime.actionText = `清剿据点守军 (剩${remGarrisonEnemies}只 · ${combat.mode})`;
          routeAndApplyCombat(g, gEnemy, combat, { holdWall: false });
          return;
        }
      } else {
        runtime.outpostProbe = null;
      }

      if (postEval.engage && nextPost) {
        const ttkTxt = postEval.metrics ? `~${Math.round(postEval.metrics.estTtkSec)}s` : '';
        runtime.actionText = `推进据点 #${(g.cleared?.[g.ch] || 0) + 1} (预估清场 ${ttkTxt})`;
        moveTowardsPoint(g, nextPost, { attack: true, allowObstacleSteer: true, unclearedPosts: [] });
        return;
      }

      const needWeights = P.computeUpgradeNeedWeights(
        {
          inv: g.inv,
          shelterLv: shelter.lv,
          barracksLv: g.barracks,
          weaponIdx: g.hero?.w || 0,
          storeLv: g.store,
          mineLv: g.mine
        },
        {
          shelter: cfg.camp.upgradeShelter,
          barracks: cfg.camp.upgradeBarracks,
          weapon: cfg.camp.upgradeWeapon,
          store: cfg.camp.upgradeStore,
          mine: cfg.camp.upgradeMine
        },
        { activeQuestGoal }
      );

      const nightBreached = (g.enemies || []).some((e) => e && Math.hypot(e.x, e.z) < F.CAMP_R);
      const nightSafeForSweep =
        stageInfo.hasArrowTowers &&
        !nightBreached &&
        (shelter.max <= 0 || shelter.hp >= shelter.max * 0.55);

      const unclearedPosts = P.getUnclearedPosts(g.posts || [], g.cleared?.[g.ch] || 0);

      // 野外主动回营办理紧急事务（FSM 承诺锁：一旦决定回营办理，直达营内 (0,4.5) 办完为止，绝不半路掉头！）
      // 若手头刚走到距矿点 <=8m 准备收尾，且并非缺矿工/空兵(<2)，先顺手采完脚边这棵再回营，拒绝半路折返！
      const nearGarrisonFight =
        g.garrison != null &&
        (g.enemies || []).some((e) => e && (e.hp == null || e.hp > 0) && P.dist2D(g.hero.x, g.hero.z, e.x, e.z) < 12.5);
      const curLockedObj = runtime.lockedNodeId != null ? (g.nodes || []).find((n) => n && n.alive && n.id === runtime.lockedNodeId) : null;
      const finishingUnderfootNode =
        curLockedObj && P.dist2D(g.hero.x, g.hero.z, curLockedObj.x, curLockedObj.z) <= 8.5;
      const combatCntNow = (g.squad || []).filter((u) => u && u.t !== 'worker').length;
      const mustReturnImmediately =
        runtime.mission.id === 'CAMP_ERRANDS' || campErrands.needMiners || combatCntNow < 2;

      if (
        !g.inCamp &&
        !nearGarrisonFight &&
        campErrands.shouldReturnFromField &&
        !runtime.eatingEmergency &&
        now >= (runtime.campErrandReturnCdUntil || 0) &&
        (mustReturnImmediately || !finishingUnderfootNode) &&
        (g.phase === 'night' || (g.left || 0) > 12)
      ) {
        runtime.mission = { id: 'CAMP_ERRANDS', until: now + 6000 };
        runtime.lockedNodeId = null;
        runtime.choppingNodeId = null;
        const retThreat = P.selectFieldEnemy({
          hero: g.hero,
          enemies: g.enemies || [],
          squad: g.squad || [],
          lockedEnemyId: runtime.lockedEnemyId,
          phase: g.phase
        });
        const reach = Number(g.weapon?.reach) || 2.1;
        const slashWay = retThreat && P.dist2D(g.hero.x, g.hero.z, retThreat.x, retThreat.z) <= reach + 0.5;
        runtime.actionText = `回营办理：${campErrands.reasons.slice(0, 2).join(' · ')}`;
        moveTowardsPoint(g, { x: 0, z: 4.5 }, { attack: Boolean(slashWay), allowObstacleSteer: true, unclearedPosts });
        return;
      }
      if (g.inCamp && runtime.mission.id === 'CAMP_ERRANDS' && !campErrands.hasAny) {
        runtime.mission = { id: 'IDLE', until: 0 };
      }

      // 双图高频刷钻/刷金宝箱重置循环 + 孤钻边际收益剪枝：
      // 打金模式：精确 TSP 串烧全部钻矿；若只剩 1~2 颗远角孤钻边际效率低于直接切图重刷 7 颗新钻，直接回营秒切！
      const isGoldFarmCycle = effectiveMode === 'goldfarm';
      const minHvHarvested = isGoldFarmCycle ? 2 : 2;
      const cycleCooldownMs = isGoldFarmCycle ? 9000 : 55000;
      const workerNodes = new Set();
      for (const u of g.squad || []) {
        if (u && u.t === 'worker' && u.node && u.node.id != null) {
          workerNodes.add(u.node.id);
        }
      }
      const bootsLv = Number(g.relics?.boots) || 0;
      const magnetLv = Number(g.relics?.magnet) || 0;
      const featherLv = Number(g.relics?.feather) || 0;
      const needCoreRelics = bootsLv < 5 || magnetLv < 5 || featherLv < 5;
      const liveHeroSpeed = F.HERO_BASE_SPEED * (1 + 0.08 * bootsLv) * (g.hero?.hasteT > 0 ? 1.4 : 1);
      const liveGatherPer = Math.max(1, Number(g.gatherPer) || (1 + Math.floor((g.hero?.w || 0) / 5) + magnetLv));
      const liveAtkCd = Math.max(0.18, Number(g.atkCd) || Number(g.weapon?.cd) || 0.45);
      const gemNodeHp = 10 * (1 + (g.ch || 0) * 0.5);
      const mineSecPerGem = Math.ceil(gemNodeHp / liveGatherPer) * liveAtkCd;
      const altCycleCh = g.ch === chPlan.dayCh ? chPlan.nightCh : chPlan.dayCh;
      const canCycleNow = Boolean(
        isGoldFarmCycle &&
          cfg.chapterSwitch.harvestCycle &&
          cfg.chapterSwitch.seamlessMode &&
          chPlan.unlockedCount >= 2 &&
          g.phase === 'day' &&
          (g.left || 0) >= 10 &&
          altCycleCh !== g.ch &&
          g.canTravel?.(altCycleCh) &&
          now - (runtime.lastHarvestCycleAt || 0) >= cycleCooldownMs - 4500
      );

      if (
        cfg.chapterSwitch.harvestCycle &&
        cfg.chapterSwitch.seamlessMode &&
        !g.garrison &&
        !runtime.eatingEmergency &&
        (runtime.mapHighValueHarvested || 0) >= minHvHarvested
      ) {
        const cyclePlan = P.planHarvestResetCycle({
          enabled: true,
          unlockedCount: chPlan.unlockedCount,
          phase: g.phase,
          left: g.left || 0,
          ch: g.ch || 0,
          dayCh: chPlan.dayCh,
          nightCh: chPlan.nightCh,
          inCamp: Boolean(g.inCamp),
          nodes: g.nodes || [],
          unclearedPosts,
          safePostRadius: cfg.gather.safePostRadius,
          blacklist: runtime.nodeBlacklist,
          nowMs: now,
          lastCycleAtMs: runtime.lastHarvestCycleAt || 0,
          cooldownMs: cycleCooldownMs,
          gemsOnly: isGoldFarmCycle,
          minLeftSec: isGoldFarmCycle ? 10 : 20,
          canTravelFn: (idx) => g.canTravel?.(idx)
        });
        let forcePruneCycle = false;
        if (!cyclePlan.shouldCycle && canCycleNow && cyclePlan.remainingHighValue > 0 && cyclePlan.remainingHighValue <= 2) {
          const safeAliveGems = (g.nodes || []).filter(
            (n) =>
              n &&
              n.alive &&
              n.kind === 'gem' &&
              !(runtime.nodeBlacklist[n.id] && runtime.nodeBlacklist[n.id] > now) &&
              (!unclearedPosts.length || !P.isNearUnclearedPost(n.x, n.z, unclearedPosts, cfg.gather.safePostRadius))
          );
          const tourCheck = P.planOptimalGemTour({
            hero: g.hero,
            gemNodes: safeAliveGems,
            workerNodes,
            heroSpeed: liveHeroSpeed,
            mineSecPerGem,
            canCycleNow: true
          });
          if (tourCheck.shouldAbortToCycle) {
            forcePruneCycle = true;
          }
        }
        const effectiveCycle = forcePruneCycle
          ? {
              shouldCycle: true,
              needReturnCamp: !g.inCamp,
              travelTo: g.inCamp && now - (runtime.lastHarvestCycleAt || 0) >= cycleCooldownMs ? altCycleCh : null,
              targetCh: altCycleCh
            }
          : cyclePlan;
        if (effectiveCycle.shouldCycle) {
          if (effectiveCycle.travelTo != null && g.travelOk?.(effectiveCycle.travelTo)) {
            if (canNetworkAction() && now - (runtime.lastTravelAt || 0) >= 5000 && hud.onTravel?.(effectiveCycle.travelTo)) {
              runtime.lastTravelAt = now;
              runtime.lastHarvestCycleAt = now;
              runtime.harvestCycleCh = effectiveCycle.travelTo;
              runtime.lockedNodeId = null;
              runtime.choppingNodeId = null;
              clearNavCache();
              addLog(
                `${forcePruneCycle ? '放弃远角孤钻 · 提前' : '钻箱已清光 · '}切图秒刷全图资源 -> 【${F.CHAPTERS[effectiveCycle.travelTo]?.zh || effectiveCycle.travelTo}】`
              );
              return;
            }
            // 同理：营内等待切图重刷时绝不穿透走出南门导致 8.3m 边界发抖
            runtime.actionText = `营内等待切图秒刷 -> 【${F.CHAPTERS[effectiveCycle.travelTo]?.zh || effectiveCycle.travelTo}】`;
            if (Math.hypot(g.hero.x, g.hero.z) > 6.5) {
              moveTowardsPoint(g, { x: 0, z: 5.2 }, { attack: false, allowObstacleSteer: false });
            } else {
              releaseAllBotKeys();
            }
            return;
          }
          if (effectiveCycle.needReturnCamp) {
            runtime.actionText = `${forcePruneCycle ? '跳过远角孤钻' : '本图钻箱已清'} · 回营切图重刷【${F.CHAPTERS[effectiveCycle.targetCh]?.zh || effectiveCycle.targetCh}】`;
            moveTowardsPoint(g, { x: 0, z: 2 }, { attack: false, allowObstacleSteer: true, unclearedPosts });
            return;
          }
        }
      }

      const gatherNode = P.selectGatherTarget({
        hero: g.hero,
        nodes: g.nodes || [],
        lockedNodeId: runtime.lockedNodeId,
        enabledKinds: cfg.gather,
        food: runtime.eatingEmergency ? Math.min(heroFood, cfg.gather.hungerThreshold) : heroFood,
        hungerThreshold: cfg.gather.hungerThreshold,
        unclearedPosts,
        safePostRadius: cfg.gather.safePostRadius,
        blacklist: runtime.nodeBlacklist,
        nowMs: now,
        phase: g.phase,
        nightCollectRadius: g.phase === 'night' ? cfg.chapterSwitch.nightCollectRadius : null,
        nightSweepHighValue: Boolean(cfg.chapterSwitch.nightSweepHighValue),
        nightSafeForSweep,
        needWeights,
        preferUpgradeMats: effectiveMode === 'smart',
        preferTradableGems: effectiveMode === 'goldfarm',
        workerNodes,
        heroSpeed: liveHeroSpeed,
        mineSecPerGem,
        canCycleNow,
        needCoreRelics,
        weaponGather: Number(g.weapon?.gather) || 1,
        weaponCd: Number(g.weapon?.cd) || 0.45
      });
      runtime.lockedNodeId = gatherNode ? gatherNode.id : null;

      // 饿急兜底：若当前饱食 <= 22 且全图暂无可采椰枣/木箱，优先回营休整（若已解锁 >= 2 张图则白天回营秒切图重刷满图椰枣）
      const isFoodGather = gatherNode && (gatherNode.kind === 'palm' || gatherNode.kind === 'crate');
      if (heroFood <= 22 && !isFoodGather) {
        runtime.lockedNodeId = null;
        const altFoodCh = chPlan.unlockedCount >= 2 ? (g.ch === chPlan.dayCh ? chPlan.nightCh : chPlan.dayCh) : null;
        if (altFoodCh != null && g.phase === 'day' && g.inCamp && g.travelOk(altFoodCh) && canNetworkAction() && hud.onTravel(altFoodCh)) {
          addLog(`严重缺粮 (${Math.round(heroFood)}) 切图重刷椰枣与宝箱 -> 【${F.CHAPTERS[altFoodCh]?.zh || altFoodCh}】`);
          return;
        }
        if (!g.inCamp) {
          runtime.actionText = `严重缺粮 (${Math.round(heroFood)}) 退回营地等待椰枣刷新`;
          moveTowardsPoint(g, { x: 0, z: 2 });
        } else {
          runtime.actionText = `营地节能休整 (${Math.round(heroFood)}) 等待椰枣刷新`;
          releaseAllBotKeys();
        }
        return;
      }

      let intendedDir = null;
      if (gatherNode) {
        const gx = gatherNode.x - g.hero.x;
        const gz = gatherNode.z - g.hero.z;
        const gd = Math.hypot(gx, gz) || 1;
        intendedDir = { x: gx / gd, z: gz / gd };
      }

      const fieldEnemy = P.selectFieldEnemy({
        hero: g.hero,
        enemies: g.enemies || [],
        squad: g.squad || [],
        lockedEnemyId: runtime.lockedEnemyId,
        moveDir: intendedDir,
        phase: g.phase
      });
      runtime.lockedEnemyId = fieldEnemy ? fieldEnemy.id : null;

      if (fieldEnemy) {
        const combat = P.decideCombatAction({
          hero: { ...g.hero, maxHp: g.maxHp || 100 },
          target: { ...fieldEnemy, radius: g.cfg?.enemies?.[fieldEnemy.kind]?.radius || 0.5 },
          enemies: g.enemies || [],
          shots: g.shots || [],
          atkCdLeft: g.hero.atkT || 0,
          weapon: g.weapon || {},
          wallsUp: Boolean(g.wallsUp),
          inCamp: Boolean(g.inCamp),
          prevMode: runtime.lastCombatMode
        });
        runtime.lastCombatMode = combat.mode;
        runtime.stallState = P.updateGatherStall(runtime.stallState, g.hero, gatherNode, dtMs, true).state;
        routeAndApplyCombat(g, fieldEnemy, combat, { holdWall: false });
        return;
      }

      if (!gatherNode) {
        if (!g.inCamp) {
          moveTowardsPoint(g, { x: 0, z: 2 });
        } else {
          releaseAllBotKeys();
        }
        return;
      }

      const dNode = P.dist2D(g.hero.x, g.hero.z, gatherNode.x, gatherNode.z) - (gatherNode.r || 0.8);
      const reach = Number(g.weapon?.reach) || 2.1;
      // 精准对齐游戏 Game.target() 有效命中圈 (d < reach)，按武器真实射程第一时间挥砍，绝不画蛇添足贴脸多走 1.2m
      const enterDist = Math.max(1.25, reach * 0.91);
      const exitDist = Math.max(1.45, reach * 0.96);
      const wasChopping = runtime.choppingNodeId === gatherNode.id;
      const inChopRange = wasChopping ? dNode <= exitDist : dNode <= enterDist;
      runtime.choppingNodeId = inChopRange ? gatherNode.id : null;

      // 已进入挥砍距离时，禁止卡死计时器误拉黑正在砍的高血矿/宝箱！
      const stallRes = P.updateGatherStall(runtime.stallState, g.hero, gatherNode, dtMs, inChopRange);
      runtime.stallState = stallRes.state;
      if (stallRes.stalled) {
        runtime.nodeBlacklist[gatherNode.id] = now + 15000;
        runtime.lockedNodeId = null;
        runtime.choppingNodeId = null;
        addLog(`目标 #${gatherNode.id} 连续 6.5s 无净推进，暂时换点`);
        return;
      }

      if (inChopRange) {
        runtime.actionText = `采集中 ${gatherNode.kind} #${gatherNode.id} (${dNode.toFixed(1)}m)`;
        applyVectorToKeys(null, true);
      } else {
        // 赶路顺手秒收：武器冷却就绪且脚边挥砍圈内正好路过脆皮 crate / 椰枣时，边走边挥一刀零绕路白嫖
        const driveBy =
          (g.hero?.atkT || 0) <= 0.02
            ? P.findDriveByNode({
                hero: g.hero,
                nodes: g.nodes || [],
                targetNodeId: gatherNode.id,
                reach,
                food: heroFood,
                blacklist: runtime.nodeBlacklist,
                nowMs: now
              })
            : null;
        const swingOnApproach = dNode < reach * 0.95 && (g.hero?.atkT || 0) <= 0.02;
        const mv = moveTowardsPoint(g, gatherNode, {
          attack: Boolean(driveBy || swingOnApproach),
          allowObstacleSteer: true,
          unclearedPosts,
          ignoreNodeId: gatherNode.id
        });
        // A* 判定目标完全不可达（被树石+据点彻底围死）：立即拉黑 25s 秒换下一个可达点，绝不撞墙 6.5 秒！
        if (mv && mv.reachable === false) {
          runtime.nodeBlacklist[gatherNode.id] = now + 25000;
          runtime.lockedNodeId = null;
          runtime.choppingNodeId = null;
          clearNavCache();
          addLog(`A* 跳过不可达目标 ${gatherNode.kind} #${gatherNode.id}`);
          return;
        }
        runtime.actionText = driveBy
          ? `顺手收 ${driveBy.kind} -> 前往 ${gatherNode.kind} (${dNode.toFixed(0)}m)`
          : `前往 ${gatherNode.kind} #${gatherNode.id} (${dNode.toFixed(1)}m)`;
        // 挡路的是小木箱/椰枣/树/石且正对贴脸时（>= 0.45s 零推进或挡路脆皮 crate/palm），直接顺手敲碎清障
        if (mv?.blockingNode) {
          const bDist = P.dist2D(g.hero.x, g.hero.z, mv.blockingNode.x, mv.blockingNode.z) - (mv.blockingNode.r || 0.8);
          const fragileBlocker = mv.blockingNode.kind === 'crate' || mv.blockingNode.kind === 'palm';
          if (bDist < reach * 0.88 && (fragileBlocker || (runtime.stallState?.zeroProgressMs || 0) >= 450)) {
            runtime.actionText = `顺手清除挡路 ${mv.blockingNode.kind} #${mv.blockingNode.id}`;
            applyVectorToKeys(null, true);
          }
        }
      }
    }

    // ---------------- 6. 零换行·可拖拽·暗金仪表盘 (Shadow DOM) ----------------
    document.getElementById('sc-autopilot-root')?.remove();
    const host = document.createElement('div');
    host.id = 'sc-autopilot-root';
    host.style.cssText = 'position:fixed;right:12px;top:64px;z-index:2147483645;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });

    function applyHostPosition() {
      const vw = Math.max(360, window.innerWidth || 1280);
      const vh = Math.max(360, window.innerHeight || 720);
      const r = Math.max(6, Math.min(vw - 80, Number(runtime.config.ui?.posRight ?? 12)));
      const t = Math.max(6, Math.min(vh - 60, Number(runtime.config.ui?.posTop ?? 64)));
      host.style.right = `${r}px`;
      host.style.top = `${t}px`;
    }
    applyHostPosition();

    function ensureMounted() {
      if (host.isConnected) return true;
      const rootEl = document.body || document.documentElement;
      if (rootEl) {
        rootEl.appendChild(host);
        return true;
      }
      return false;
    }

    if (!ensureMounted()) {
      document.addEventListener('DOMContentLoaded', () => ensureMounted(), { once: true });
    }

    const style = document.createElement('style');
    style.textContent = `
      *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif}
      .wrap{pointer-events:auto;color:#f8fafc;font-size:13px;line-height:1.45;user-select:none;-webkit-font-smoothing:antialiased}
      .mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
      .pill-btn{display:inline-flex;align-items:center;gap:8px;padding:9px 16px;border-radius:999px;background:rgba(13,16,24,.92);backdrop-filter:blur(16px);border:1px solid rgba(245,196,81,.6);color:#fef08a;font-size:13.5px;font-weight:700;cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.12);white-space:nowrap;transition:transform .12s,border-color .15s}
      .pill-btn:hover{border-color:#ffd978;transform:translateY(-1px)}
      .panel{width:380px;max-height:88vh;display:flex;flex-direction:column;background:linear-gradient(180deg,rgba(16,20,30,.95),rgba(11,14,22,.97));backdrop-filter:blur(22px) saturate(140%);border:1px solid rgba(255,255,255,.13);border-radius:18px;box-shadow:0 24px 56px rgba(0,0,0,.72),0 0 0 1px rgba(245,196,81,.15),inset 0 1px 0 rgba(255,255,255,.13);overflow:hidden}
      .hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:10px 12px;background:linear-gradient(135deg,rgba(245,196,81,.16),rgba(16,20,30,.5) 65%);border-bottom:1px solid rgba(255,255,255,.08);cursor:grab}
      .hdr:active{cursor:grabbing}
      .hdr-t{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;white-space:nowrap;font-weight:800;color:#fef3c7;font-size:13.5px}
      .crown{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,#f5c451,#d97706);color:#0f172a;font-size:12px;box-shadow:0 2px 10px rgba(245,196,81,.38);flex-shrink:0}
      .ver-pill{font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:99px;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.14);color:#cbd5e1;white-space:nowrap;flex-shrink:0}
      .upd-bar{display:none;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;background:linear-gradient(90deg,rgba(52,211,153,.18),rgba(245,196,81,.16));border-bottom:1px solid rgba(52,211,153,.3);font-size:12.5px;color:#a7f3d0}
      .upd-bar.show{display:flex}
      .upd-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;font-weight:600}
      .upd-txt:hover{text-decoration:underline;color:#fff}
      .st-tag{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:99px;background:rgba(255,255,255,.09);color:#e2e8f0;white-space:nowrap;flex-shrink:0}
      .st-tag::before{content:"";width:7px;height:7px;border-radius:50%;background:#94a3b8;flex-shrink:0}
      .st-tag.on{background:rgba(52,211,153,.16);color:#6ee7b7;border:1px solid rgba(52,211,153,.36)}
      .st-tag.on::before{background:#34d399;box-shadow:0 0 8px #34d399}
      .st-tag.warn{background:rgba(251,113,133,.16);color:#fda4af;border:1px solid rgba(251,113,133,.38)}
      .st-tag.warn::before{background:#fb7185}
      .btns{display:flex;align-items:center;gap:6px;flex-shrink:0}
      .b{display:inline-flex;align-items:center;justify-content:center;gap:4px;background:rgba(245,196,81,.18);border:1px solid rgba(245,196,81,.45);color:#fef08a;border-radius:9px;padding:6px 11px;font-size:12.5px;cursor:pointer;font-weight:700;white-space:nowrap;flex-shrink:0;transition:all .15s}
      .b:hover{background:rgba(245,196,81,.3);border-color:#ffd978;color:#fff}
      .b:active{transform:scale(.97)}
      .b.primary{background:linear-gradient(135deg,#34d399,#059669);border-color:rgba(110,231,183,.55);color:#022c22;font-weight:800;box-shadow:0 3px 12px rgba(52,211,153,.28)}
      .b.primary:hover{filter:brightness(1.08);color:#022c22}
      .b.running{background:rgba(251,113,133,.16);border-color:rgba(251,113,133,.4);color:#fda4af}
      .b.running:hover{background:rgba(251,113,133,.28);border-color:#fb7185;color:#fff}
      .b.sec{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.14);color:#e2e8f0}
      .b.sec:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.26);color:#fff}
      .b.active{background:linear-gradient(135deg,rgba(245,196,81,.34),rgba(217,119,6,.28));border-color:rgba(253,224,71,.7);color:#fef3c7}
      .b.icon{padding:6px 9px;min-width:30px}
      .body{padding:12px;overflow-y:auto;max-height:calc(88vh - 54px);display:flex;flex-direction:column;gap:10px}
      .body::-webkit-scrollbar,.adv-scroll::-webkit-scrollbar,.logs::-webkit-scrollbar{width:5px}
      .body::-webkit-scrollbar-thumb,.adv-scroll::-webkit-scrollbar-thumb,.logs::-webkit-scrollbar-thumb{background:rgba(255,255,255,.18);border-radius:99px}
      .card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:11px 12px}
      /* Segmented 2-mode hero switcher */
      .mode-card{padding:9px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.09);border-radius:14px}
      .presets{display:grid;grid-template-columns:1fr 1fr;gap:7px;padding:4px;background:rgba(0,0,0,.42);border-radius:11px;border:1px solid rgba(255,255,255,.07)}
      .mode-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:9px 8px;border-radius:9px;border:1px solid transparent;background:transparent;color:#94a3b8;cursor:pointer;transition:all .18s}
      .mode-btn:hover{color:#f1f5f9;background:rgba(255,255,255,.05)}
      .mode-btn .m-t{font-size:14.5px;font-weight:800;letter-spacing:.2px}
      .mode-btn .m-s{font-size:11.5px;opacity:.85;font-weight:500}
      .mode-btn.on-smart{background:linear-gradient(135deg,rgba(245,196,81,.3),rgba(234,88,12,.22));border-color:rgba(251,191,36,.65);color:#fef3c7;box-shadow:0 4px 16px rgba(245,158,11,.22),inset 0 1px 0 rgba(255,255,255,.16)}
      .mode-btn.on-gold{background:linear-gradient(135deg,rgba(52,211,153,.28),rgba(14,165,233,.2));border-color:rgba(52,211,153,.65);color:#d1fae5;box-shadow:0 4px 16px rgba(52,211,153,.2),inset 0 1px 0 rgba(255,255,255,.16)}
      .rec-box{margin-top:8px;padding:7px 10px;border-radius:9px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.07);font-size:12.5px;line-height:1.45}
      .rec-reason{color:#cbd5e1;font-size:12px;margin-top:3px}
      /* Hero telemetry */
      .row-sb{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .hero-top{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:9px;border-bottom:1px solid rgba(255,255,255,.08)}
      .hero-lv{font-size:16px;font-weight:800;color:#fef3c7;letter-spacing:-.2px}
      .map-chip{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:700;color:#fde68a;background:rgba(245,196,81,.15);border:1px solid rgba(245,196,81,.32);padding:2px 8px;border-radius:7px;white-space:nowrap}
      .stage-badge{font-size:11.5px;padding:2px 8px;border-radius:99px;white-space:nowrap;flex-shrink:0;font-weight:700}
      .stage-badge.ok{background:rgba(52,211,153,.16);color:#6ee7b7;border:1px solid rgba(52,211,153,.36)}
      .stage-badge.warn{background:rgba(251,191,36,.16);color:#fcd34d;border:1px solid rgba(251,191,36,.36)}
      .pwr-tag{color:#fde68a;font-weight:800;font-size:13px;white-space:nowrap;flex-shrink:0}
      .bars-2{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:9px}
      .bar-lbl{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#cbd5e1;margin-bottom:4px}
      .bar-lbl b{color:#fff;font-weight:700}
      .bar{height:7px;background:rgba(255,255,255,.1);border-radius:99px;overflow:hidden}
      .bar>i{display:block;height:100%;border-radius:99px;transition:width .25s ease}
      .hp-i{background:linear-gradient(90deg,#10b981,#34d399)}
      .hp-i.low{background:linear-gradient(90deg,#e11d48,#fb7185)}
      .wall-i{background:linear-gradient(90deg,#d97706,#fbbf24)}
      .wall-i.low{background:linear-gradient(90deg,#ea580c,#fb7185)}
      .chips{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:10px}
      .chip{display:flex;align-items:center;justify-content:space-between;gap:5px;background:rgba(0,0,0,.32);border:1px solid rgba(255,255,255,.08);border-radius:9px;padding:7px 10px;font-size:12.5px;color:#cbd5e1;white-space:nowrap;transition:all .15s}
      .chip.click{cursor:pointer;border-color:rgba(245,196,81,.28)}
      .chip.click:hover{background:rgba(245,196,81,.15);border-color:rgba(245,196,81,.55);color:#fef3c7}
      .chip b{color:#fff;font-weight:700;font-size:12.5px}
      .chip b.ok{color:#6ee7b7}
      .chip b.warn{color:#fda4af}
      .act-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding:8px 10px;background:rgba(0,0,0,.38);border:1px solid rgba(255,255,255,.09);border-radius:10px;font-size:12.5px;color:#f1f5f9}
      .act-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
      .kbd{display:inline-block;padding:1.5px 6px;border-radius:5px;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);color:#fef08a;font-family:ui-monospace,monospace;font-size:11px;font-weight:700;white-space:nowrap;flex-shrink:0}
      .sub-line{font-size:12px;color:#cbd5e1;margin-top:8px;display:flex;justify-content:space-between;gap:6px;align-items:center}
      .sub-line .ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .route-hint{font-size:12px;color:#cbd5e1;margin-top:5px;line-height:1.4}
      .route-hint.warn{color:#fda4af}
      /* Utility bar */
      .util-bar{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:6px}
      .util-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:7px 9px;border-radius:10px;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.1);color:#e2e8f0;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;transition:all .15s}
      .util-btn:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.24);color:#fff}
      .util-btn.on{background:rgba(245,196,81,.18);border-color:rgba(245,196,81,.5);color:#fef08a}
      /* Advanced drawer (2 clean tabs) */
      .chd{display:flex;justify-content:space-between;align-items:center;font-weight:700;color:#f1f5f9;margin-bottom:8px;font-size:13px;white-space:nowrap}
      .tabs{display:grid;grid-template-columns:1fr 1fr;gap:5px;padding:4px;background:rgba(0,0,0,.38);border-radius:10px;margin-bottom:10px;border:1px solid rgba(255,255,255,.07)}
      .tab{background:transparent;border:none;color:#94a3b8;border-radius:7px;padding:6px 4px;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap;transition:all .15s}
      .tab:hover{color:#f1f5f9}
      .tab.on{background:rgba(245,196,81,.24);color:#fef3c7;box-shadow:0 1px 6px rgba(0,0,0,.38)}
      .adv-scroll{max-height:300px;overflow-y:auto;padding-right:2px}
      .mk-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:9px}
      .mk-kpi{background:rgba(0,0,0,.34);border:1px solid rgba(255,255,255,.08);border-radius:9px;padding:7px 9px}
      .mk-kpi .k-l{font-size:11.5px;color:#94a3b8}
      .mk-kpi .k-v{font-size:13.5px;font-weight:800;color:#fff;margin-top:2px}
      .mk-btns{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-bottom:9px}
      .mk-btns .b{padding:6px 4px;font-size:12px}
      .mk-cards{margin-top:8px;border-top:1px dashed rgba(255,255,255,.12);padding-top:7px;display:flex;flex-direction:column;gap:5px}
      .mk-crow{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;background:rgba(255,255,255,.04);padding:5px 8px;border-radius:7px}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px}
      /* iOS-style switch for checkboxes */
      .chk{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;color:#e2e8f0;padding:5px 0;cursor:pointer}
      .chk:hover{color:#fff}
      .chk input[type="checkbox"]{appearance:none;-webkit-appearance:none;width:34px;height:20px;border-radius:99px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.16);position:relative;cursor:pointer;flex-shrink:0;transition:all .18s;margin:0}
      .chk input[type="checkbox"]::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#e2e8f0;transition:transform .18s;box-shadow:0 1px 3px rgba(0,0,0,.4)}
      .chk input[type="checkbox"]:checked{background:linear-gradient(135deg,#f5c451,#d97706);border-color:rgba(253,224,71,.65)}
      .chk input[type="checkbox"]:checked::after{transform:translateX(14px);background:#fff}
      .fld{display:flex;align-items:center;justify-content:space-between;font-size:12.5px;color:#cbd5e1;margin-top:7px;gap:8px}
      .fld input,.fld select{width:148px;background:rgba(0,0,0,.48);border:1px solid rgba(255,255,255,.16);border-radius:7px;color:#fff;padding:5px 8px;font-size:12.5px;outline:none;transition:border-color .15s}
      .fld input:focus,.fld select:focus{border-color:#f5c451}
      details.sub-fold{margin-top:9px;border-top:1px solid rgba(255,255,255,.09);padding-top:8px}
      details.sub-fold summary{cursor:pointer;font-size:12.5px;font-weight:700;color:#cbd5e1;list-style:none;display:flex;align-items:center;justify-content:space-between}
      details.sub-fold summary:hover{color:#fde68a}
      details.sub-fold summary::after{content:"▾";font-size:13px;transition:transform .15s}
      details.sub-fold[open] summary::after{transform:rotate(180deg)}
      .logs{max-height:112px;overflow-y:auto;font-family:ui-monospace,"SF Mono",monospace;font-size:11.5px;color:#cbd5e1;background:rgba(0,0,0,.4);border:1px solid rgba(255,255,255,.08);border-radius:9px;padding:7px 9px;line-height:1.52}
      .log-ok{color:#6ee7b7}
      .log-gold{color:#fde68a}
      .log-warn{color:#fda4af}
      .muted{color:#94a3b8;font-size:12px}
    `;
    shadow.appendChild(style);
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    shadow.appendChild(wrap);

    // 仅在输入控件内打字时阻止按键传给游戏，绝不吞掉用户的正常 WASD / Space！
    for (const evName of ['keydown', 'keyup', 'keypress']) {
      wrap.addEventListener(evName, (e) => {
        const path0 = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
        if (path0 && ['INPUT', 'SELECT', 'TEXTAREA'].includes(path0.tagName)) {
          e.stopPropagation();
        }
      });
    }

    function attachDrag(hdrEl) {
      if (!hdrEl) return;
      hdrEl.addEventListener('pointerdown', (e) => {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        e.preventDefault();
        const startX = e.clientX;
        const startY = e.clientY;
        const startRight = parseFloat(host.style.right) || 12;
        const startTop = parseFloat(host.style.top) || 64;

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          const vw = Math.max(360, window.innerWidth || 1280);
          const vh = Math.max(360, window.innerHeight || 720);
          const nextRight = Math.max(6, Math.min(vw - 80, startRight - dx));
          const nextTop = Math.max(6, Math.min(vh - 60, startTop + dy));
          host.style.right = `${Math.round(nextRight)}px`;
          host.style.top = `${Math.round(nextTop)}px`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          runtime.config.ui.posRight = parseFloat(host.style.right) || 12;
          runtime.config.ui.posTop = parseFloat(host.style.top) || 64;
          persistConfig();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    function renderShell() {
      ensureMounted();
      applyHostPosition();
      wrap.innerHTML = '';
      if (runtime.config.ui.collapsed) {
        const p = document.createElement('div');
        p.className = 'pill-btn';
        p.innerHTML = `<span>♛ 烈日王城</span><span class="ver-pill">v${EXT_VERSION}</span><span class="st-tag ${runtime.config.enabled ? 'on' : ''}">${runtime.config.enabled ? '运行中' : '已暂停'}</span>`;
        p.onclick = () => {
          runtime.config.ui.collapsed = false;
          persistConfig();
          renderShell();
        };
        wrap.appendChild(p);
        return;
      }

      const panel = document.createElement('div');
      panel.className = 'panel';
      panel.innerHTML = `
        <div class="hdr" id="sc-drag-hdr" title="按住顶栏可拖动面板位置">
          <div class="hdr-t">
            <span class="crown">♛</span>
            <span>烈日王城</span>
            <span class="ver-pill mono">v${EXT_VERSION}</span>
            <span class="st-tag" id="sc-st">就绪</span>
          </div>
          <div class="btns">
            <button class="b ${runtime.config.enabled ? 'running' : 'primary'}" id="sc-toggle" title="快捷键 F8 / Alt+P">${runtime.config.enabled ? '⏸ 暂停' : '▶ 启动'}</button>
            <button class="b sec icon" id="sc-home" title="一键回营">🏠</button>
            <button class="b sec icon" id="sc-min" title="收起面板">—</button>
          </div>
        </div>
        <div class="upd-bar" id="sc-upd-bar"></div>
        <div class="body" id="sc-body"></div>
      `;
      wrap.appendChild(panel);
      attachDrag(panel.querySelector('#sc-drag-hdr'));

      panel.querySelector('#sc-toggle').onclick = (e) => {
        e.currentTarget.blur();
        toggleEnabled('面板');
      };
      panel.querySelector('#sc-home').onclick = (e) => {
        e.currentTarget.blur();
        runtime.forceReturnCamp = true;
        runtime.config.enabled = true;
        persistConfig();
        addLog('触发一键回营');
        renderPanel();
      };
      panel.querySelector('#sc-min').onclick = (e) => {
        e.currentTarget.blur();
        runtime.config.ui.collapsed = true;
        persistConfig();
        renderShell();
      };

      buildControlsOnce(panel.querySelector('#sc-body'));
      renderUpdateBanner();
      renderTelemetry();
    }

    function renderUpdateBanner() {
      const bar = shadow.querySelector('#sc-upd-bar');
      if (!bar) return;
      const u = runtime.updateInfo;
      if (!u || !u.hasUpdate || runtime.updateDismissedVer === u.remoteVersion) {
        bar.className = 'upd-bar';
        bar.innerHTML = '';
        return;
      }
      const notesEsc = String(u.notes || '双击文件夹里的「一键更新」后点扩展刷新即可生效').replace(/"/g, '&quot;');
      bar.className = 'upd-bar show';
      bar.innerHTML = `
        <span class="upd-txt" id="sc-upd-go" title="${notesEsc}">🆕 发现新版 v${String(u.remoteVersion).replace(/</g, '&lt;')} · 点此下载 / 双击一键更新</span>
        <button class="b sec icon" id="sc-upd-x" title="暂不提示">×</button>
      `;
      bar.querySelector('#sc-upd-go').onclick = (e) => {
        e.currentTarget.blur();
        try {
          window.postMessage({ source: BRIDGE_RES, type: 'OPEN_URL', url: u.releasePage || u.downloadUrl }, window.location.origin);
        } catch {}
      };
      bar.querySelector('#sc-upd-x').onclick = (e) => {
        e.currentTarget.blur();
        runtime.updateDismissedVer = u.remoteVersion;
        renderUpdateBanner();
      };
    }

    function chOptionsHtml(selected) {
      return F.CHAPTERS.map((c) => `<option value="${c.idx}" ${Number(selected) === c.idx ? 'selected' : ''}>${c.zh} (Lv.${c.unlock})</option>`).join('');
    }

    function renderAdvTabBody(tab, c) {
      if (tab !== 'market') {
        return `
          <div class="grid">
            <label class="chk"><span>自动清据点</span><input type="checkbox" data-p="gather.autoClearPosts" ${c.gather.autoClearPosts ? 'checked' : ''}></label>
            <label class="chk"><span>双图无缝切</span><input type="checkbox" data-p="chapterSwitch.seamlessMode" ${c.chapterSwitch.seamlessMode ? 'checked' : ''}></label>
            <label class="chk"><span>自动修墙</span><input type="checkbox" data-p="wall.autoRepair" ${c.wall.autoRepair ? 'checked' : ''}></label>
            <label class="chk"><span>每日跑商队</span><input type="checkbox" data-p="caravan.enabled" ${c.caravan.enabled ? 'checked' : ''}></label>
            <label class="chk"><span>占极品绿洲</span><input type="checkbox" data-p="world.autoGemOasis" ${c.world.autoGemOasis !== false ? 'checked' : ''}></label>
            <label class="chk"><span>打世界首领</span><input type="checkbox" data-p="world.autoWorldBoss" ${c.world.autoWorldBoss === true ? 'checked' : ''}></label>
          </div>
          <label class="fld"><span>大地图大怪</span>
            <select data-p="world.bossMode">
              <option value="off" ${c.world.bossMode === 'off' ? 'selected' : ''}>关闭</option>
              <option value="quest" ${c.world.bossMode === 'quest' ? 'selected' : ''}>仅卡主线时</option>
              <option value="always" ${c.world.bossMode === 'always' ? 'selected' : ''}>常驻挑战</option>
              <option value="hunt" ${c.world.bossMode === 'hunt' ? 'selected' : ''}>全图抢高阶大怪 (刷钻流)</option>
            </select>
          </label>
          <details class="sub-fold">
            <summary>📊 集群监控看板上报</summary>
            <label class="fld"><span>上报地址</span><input type="text" style="width:175px;" placeholder="http://192.168.x.x:18888/api/report" data-p="ui.monitorUrl" value="${(c.ui?.monitorUrl || '').replace(/"/g, '&quot;')}"></label>
            <label class="fld"><span>看板昵称</span><input type="text" style="width:110px;" placeholder="Pe" data-p="ui.monitorLabel" value="${(c.ui?.monitorLabel || '').replace(/"/g, '&quot;')}"></label>
          </details>
        `;
      }
      if (tab === 'market') {
        const m = c.market || DEFAULT_CONFIG.market;
        const g = refs.game;
        const gems = P.computeTradableGems(g?.inv?.gem || 0, g?.gemBound || 0);
        const snap = runtime.marketSnapshot;
        const ob = snap?.orderBook;
        const tok = m.token === 'USDT' ? 'USDT' : 'BEM';
        const lowestUnitTxt = ob?.gemLowestUnit ? `${P.formatUnitPrice(ob.gemLowestUnit)} ${tok}/钻` : '未读取(点刷新)';
        const balBem = snap ? P.formatMarketPrice('BEM', snap.balance?.BEM || 0) : '--';
        const balUsdt = snap ? P.formatMarketPrice('USDT', snap.balance?.USDT || 0) : '--';
        const listCnt = snap ? `${snap.listings.length}/${m.maxListings}` : '--';
        const overflowRelics = F.RELICS.filter((r) => (g?.relics?.[r.key] || 0) >= 5).length;
        const sellCards = g
          ? P.evaluateSellableCards({
              cards: g.cards || [],
              squad: g.squad || [],
              awayCardIds: snap?.awayCardIds || [],
              marketRef: ob,
              token: tok
            })
          : [];
        const washHint =
          gems.bound >= 850
            ? `<div class="route-hint" style="color:#7cf2a6;">💡 绑定钻已满 ${gems.bound}（≥850）：可去军营 20 连抽洗成可卖极品卡！</div>`
            : '';
        const lvNow = g?.shelter?.lv || 0;
        const sellLvWarn =
          g && lvNow < F.MARKET_CFG.MIN_SELL_HOME_LV
            ? `<div class="route-hint warn">🔒 交易市场需老家 Lv.${F.MARKET_CFG.MIN_SELL_HOME_LV} 才能挂卖单（当前 Lv.${lvNow}，还差 ${F.MARKET_CFG.MIN_SELL_HOME_LV - lvNow} 级，先用「🚀 智能冲级」升满 18 级！）</div>`
            : '';
        const refWarn = !refs.market
          ? `<div class="route-hint warn">⚠ 当前为免刷新热更新态，自动挂单需刷新 1 次游戏页激活市场模块</div>`
          : '';
        const overFloorWarn =
          ob?.gemLowestUnit && Number(m.floorUnitPrice) > ob.gemLowestUnit * 1.15
            ? `<div class="route-hint warn">⚠ 保底价(${m.floorUnitPrice})高于全服市价(${P.formatUnitPrice(ob.gemLowestUnit)})，难成交！点下方「按市价填参」一键校准</div>`
            : '';
        const cardsHtml = sellCards.length
          ? `<div class="mk-cards"><div class="muted">闲置可卖极品卡 (${sellCards.length} 张 · 排除主力与VIP卡)：</div>${sellCards
              .slice(0, 4)
              .map(
                (card) => `
              <div class="mk-crow">
                <span>${card.zh} ${'★'.repeat(card.star)}</span>
                <span class="mono muted">${card.marketRefDec ? `市价 ${card.marketRefDec.toFixed(2)} ${tok}` : '无参考单'}</span>
                <button class="b sec" data-sell-card="${card.id}" ${card.marketRefDec ? '' : 'disabled'}>市价挂</button>
              </div>`
              )
              .join('')}</div>`
          : '';

        const psNow = runtime.profitStats || { startAt: Date.now(), farmedTradable: 0 };
        const elapsedHr = Math.max(1 / 60, (Date.now() - (psNow.startAt || Date.now())) / 3600000);
        const gemsPerHr = Math.round((psNow.farmedTradable || 0) / elapsedHr);
        const soldBemDec = snap ? P.rawToDecimalPrice('BEM', snap.soldBemRaw || 0) : 0;
        const soldUsdtDec = snap ? P.rawToDecimalPrice('USDT', snap.soldUsdtRaw || 0) : 0;
        const soldUsdEst = soldUsdtDec + soldBemDec * (ob?.bemUsd || 7);
        const soldSummary = snap
          ? `${soldBemDec.toFixed(2)} BEM + ${soldUsdtDec.toFixed(2)} USDT (≈$${soldUsdEst.toFixed(2)})`
          : '刷新行情查看';

        return `
          <div class="mk-grid mono" id="sc-mk-stat">
            <div class="mk-kpi">
              <div class="k-l">💎 可交易 / 绑定</div>
              <div class="k-v" id="sc-mk-gems"><span style="color:#6ee7b7">${gems.tradable}</span> <span class="muted">/ 绑${gems.bound}</span></div>
            </div>
            <div class="mk-kpi">
              <div class="k-l">📈 本局实刷 / 钻速</div>
              <div class="k-v" id="sc-mk-farmed" style="color:#fde68a">+${psNow.farmedTradable || 0} <span class="muted">(${gemsPerHr}/时)</span></div>
            </div>
            <div class="mk-kpi">
              <div class="k-l">📊 全服最低 · 在售 ${listCnt}</div>
              <div class="k-v" style="color:#38bdf8">${ob?.gemLowestUnit ? P.formatUnitPrice(ob.gemLowestUnit) : '待刷新'} <span class="muted">${tok}</span></div>
            </div>
            <div class="mk-kpi">
              <div class="k-l">👛 余额 · <span id="sc-mk-relics">满圣物 ${overflowRelics}</span></div>
              <div class="k-v">${balUsdt} <span class="muted">U · 成交$${soldUsdEst.toFixed(2)}</span></div>
            </div>
          </div>
          ${sellLvWarn}${washHint}${overFloorWarn}${refWarn}
          <div class="mk-btns">
            <button class="b sec" id="sc-mk-refresh">🔄 刷新</button>
            <button class="b active" id="sc-mk-autofill" title="按当前全服最低市价自动填入保底价与每单钻数">✨ 市价</button>
            <button class="b" id="sc-mk-sell-gem">💎 挂钻</button>
            <button class="b sec" id="sc-mk-sell-relic">🏺 圣物</button>
          </div>
          <div class="grid">
            <label class="chk"><span>全动态调参</span><input type="checkbox" data-p="market.dynamicAuto" ${m.dynamicAuto ? 'checked' : ''}></label>
            <label class="chk"><span>自动卖钻</span><input type="checkbox" data-p="market.autoSellGem" ${m.autoSellGem ? 'checked' : ''}></label>
            <label class="chk"><span>保护可交易钻</span><input type="checkbox" data-p="market.protectTradableGems" ${m.protectTradableGems ? 'checked' : ''}></label>
            <label class="chk"><span>自动卖圣物</span><input type="checkbox" data-p="market.autoSellRelic" ${m.autoSellRelic ? 'checked' : ''}></label>
          </div>
          ${cardsHtml}
          <details class="sub-fold">
            <summary>⚙ 价格与数量微调</summary>
            <label class="fld"><span>结算币种</span>
              <select data-p="market.token">
                <option value="USDT" ${m.token === 'USDT' ? 'selected' : ''}>USDT</option>
                <option value="BEM" ${m.token === 'BEM' ? 'selected' : ''}>BEM</option>
              </select>
            </label>
            <label class="fld"><span>每钻保底价 (${tok})</span><input type="number" step="0.0001" min="0.00001" data-p="market.floorUnitPrice" value="${m.floorUnitPrice}"></label>
            <label class="fld"><span>压低(%) · 0=平价</span><input type="number" step="0.5" min="0" max="20" data-p="market.undercutPct" value="${m.undercutPct}"></label>
            <label class="fld"><span>每单挂卖钻数</span><input type="number" min="10" max="100000" data-p="market.batchQty" value="${m.batchQty}"></label>
            <label class="fld"><span>留底不卖钻数</span><input type="number" min="0" max="100000" data-p="market.reserveGems" value="${m.reserveGems}"></label>
          </details>
        `;
      }
      return '';
    }

    function buildControlsOnce(body) {
      const c = runtime.config;
      const adv = Boolean(c.ui.showAdvanced);
      const tab = c.ui.advTab === 'market' ? 'market' : 'common';
      const logsCollapsed = Boolean(c.ui.logsCollapsed);

      const lp = c.ui.lowPower || 'off';
      const lpLabel = lp === 'zero' ? '🌑 0fps' : lp === 'ultra' ? '⚡ 3fps' : lp === 'eco' ? '⚡ 12fps' : '🖼 原画';

      body.innerHTML = `
        <div class="mode-card">
          <div class="presets">
            <button class="mode-btn ${c.presetMode === 'smart' ? 'on-smart' : ''}" data-preset="smart" title="全力冲级：不锁老家和武器，全速推主线开高阶新图，动态留底后溢余钻可自动卖 USDT（可在市场页随时关闭）">
              <span class="m-t">🚀 全力升级</span>
              <span class="m-s">冲级 · 推主线开图</span>
            </button>
            <button class="mode-btn ${c.presetMode !== 'smart' ? 'on-gold' : ''}" data-preset="goldfarm" title="全自动打金：Lv.0-17 护钻速冲，达 Lv.18 自动锁级刷钻并挂单变现 USDT">
              <span class="m-t">💰 自动打金</span>
              <span class="m-s">Lv.18 · 卖 USDT</span>
            </button>
          </div>
          <div class="rec-box" id="sc-rec-box">正在同步当前模式策略…</div>
        </div>

        <div class="card" id="sc-telem"></div>

        <div class="util-bar">
          <button class="util-btn ${lp !== 'off' ? 'on' : ''}" id="sc-lowpower-btn" title="切换渲染省电档位（不影响挂机逻辑）">${lpLabel}</button>
          <button class="util-btn ${adv ? 'on' : ''}" id="sc-adv-btn">${adv ? '⚙ 设置 ▲' : '⚙ 设置 ▼'}</button>
          <button class="util-btn ${!logsCollapsed ? 'on' : ''}" id="sc-log-toggle">${logsCollapsed ? '📜 日志' : '📜 收起'}</button>
          <button class="util-btn" id="sc-check-upd" title="在线检查 GitHub 最新版本">🔄</button>
        </div>

        <div class="card" id="sc-adv-box" style="display:${adv ? 'block' : 'none'};">
          <div class="tabs">
            <button class="tab ${tab !== 'market' ? 'on' : ''}" data-tab="common">⚙ 常用</button>
            <button class="tab ${tab === 'market' ? 'on' : ''}" data-tab="market">💰 市场</button>
          </div>
          <div class="adv-scroll" id="sc-adv-content">${renderAdvTabBody(tab, c)}</div>
        </div>

        <div class="card" id="sc-log-card" style="display:${logsCollapsed ? 'none' : 'block'};">
          <div class="chd">
            <span>📜 实时操作日志</span>
            <button class="b sec" id="sc-log-clear" style="padding:3px 9px;font-size:11.5px;">清空</button>
          </div>
          <div class="logs" id="sc-logs">等待进入游戏世界…</div>
        </div>
      `;

      body.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.onclick = (e) => {
          e.currentTarget.blur();
          applyPresetToConfig(runtime.config, btn.dataset.preset);
          persistConfig();
          addLog(`切换模式：${btn.textContent.trim()}`);
          renderShell();
        };
      });

      const recBoxEl = body.querySelector('#sc-rec-box');
      if (recBoxEl) {
        recBoxEl.onclick = (e) => {
          const applyBtn = e.target?.closest?.('[data-apply-rec]');
          if (applyBtn) {
            applyBtn.blur?.();
            const targetPreset = applyBtn.dataset.applyRec;
            if (targetPreset) {
              applyPresetToConfig(runtime.config, targetPreset);
              persistConfig();
              addLog(`一键采纳推荐模式：${targetPreset === 'goldfarm' ? '💰 赚钱打金' : '🚀 智能冲级'}`);
              renderShell();
            }
            return;
          }
          const mkBtn = e.target?.closest?.('[data-open-market]');
          if (mkBtn) {
            mkBtn.blur?.();
            runtime.config.ui.showAdvanced = true;
            runtime.config.ui.advTab = 'market';
            persistConfig();
            renderShell();
            refreshMarketSnapshot(false).then(() => renderShell());
          }
        };
      }

      body.querySelector('#sc-lowpower-btn').onclick = (e) => {
        e.currentTarget.blur();
        const cur = runtime.config.ui.lowPower || 'off';
        // 手动点击仅在「原画 → 12fps 省电 → 3fps 极省 → 原画」间循环，不进入后台单池专用的 0fps 无绘黑屏模式
        const next = cur === 'off' ? 'eco' : cur === 'eco' ? 'ultra' : 'off';
        runtime.config.ui.lowPower = next;
        persistConfig();
        applyLowPowerMode();
        const txt =
          next === 'ultra'
            ? '极省挂机 (3fps·0.45x·关阴影泛光)'
            : next === 'eco'
            ? '省电模式 (12fps·0.6x·关阴影泛光)'
            : '恢复原画质';
        addLog(`渲染模式切换：${txt}`);
        renderShell();
      };

      body.querySelector('#sc-check-upd').onclick = (e) => {
        e.currentTarget.blur();
        addLog('正在在线检查最新版本…');
        try {
          window.postMessage({ source: BRIDGE_RES, type: 'CHECK_UPDATE', manual: true }, window.location.origin);
        } catch {}
      };

      body.querySelector('#sc-adv-btn').onclick = (e) => {
        e.currentTarget.blur();
        runtime.config.ui.showAdvanced = !runtime.config.ui.showAdvanced;
        persistConfig();
        renderShell();
      };

      body.querySelectorAll('[data-tab]').forEach((btn) => {
        btn.onclick = (e) => {
          e.currentTarget.blur();
          runtime.config.ui.advTab = btn.dataset.tab;
          persistConfig();
          renderShell();
          if (btn.dataset.tab === 'market') {
            refreshMarketSnapshot(false).then(() => renderShell());
          }
        };
      });

      const mkRefBtn = body.querySelector('#sc-mk-refresh');
      if (mkRefBtn) {
        mkRefBtn.onclick = (e) => {
          e.currentTarget.blur();
          addLog('正在拉取全服交易市场实时行情…');
          refreshMarketSnapshot(true).then(() => {
            addLog('已刷新全服交易市场行情与我的挂单');
            renderShell();
          });
        };
      }
      const mkAutoBtn = body.querySelector('#sc-mk-autofill');
      if (mkAutoBtn) {
        mkAutoBtn.onclick = (e) => {
          e.currentTarget.blur();
          refreshMarketSnapshot(!runtime.marketSnapshot).then((snap) => {
            const tok = runtime.config.market?.token === 'USDT' ? 'USDT' : 'BEM';
            const smart = P.computeSmartMarketDefaults(snap?.orderBook, tok);
            runtime.config.market = {
              ...runtime.config.market,
              priceMode: smart.priceMode,
              undercutPct: smart.undercutPct,
              floorUnitPrice: smart.floorUnitPrice,
              fixedUnitPrice: smart.fixedUnitPrice,
              batchQty: smart.batchQty,
              floorRelicPrice: smart.floorRelicPrice
            };
            persistConfig();
            addLog(`✨ 已按实时市价校准：保底 ${smart.floorUnitPrice} / 备用 ${smart.fixedUnitPrice} ${tok} · 每单 ${smart.batchQty} 钻`);
            renderShell();
          });
        };
      }
      const mkGemBtn = body.querySelector('#sc-mk-sell-gem');
      if (mkGemBtn) {
        mkGemBtn.onclick = (e) => {
          e.currentTarget.blur();
          if (refs.game) triggerGemListing(refs.game, true);
        };
      }
      const mkRelicBtn = body.querySelector('#sc-mk-sell-relic');
      if (mkRelicBtn) {
        mkRelicBtn.onclick = (e) => {
          e.currentTarget.blur();
          if (refs.game) triggerRelicListing(refs.game, true);
        };
      }
      body.querySelectorAll('[data-sell-card]').forEach((btn) => {
        btn.onclick = (e) => {
          e.currentTarget.blur();
          if (refs.game && btn.dataset.sellCard) triggerCardListing(refs.game, btn.dataset.sellCard);
        };
      });

      body.querySelector('#sc-log-clear').onclick = (e) => {
        e.currentTarget.blur();
        runtime.logs = [];
        renderTelemetry();
      };

      body.querySelector('#sc-log-toggle').onclick = (e) => {
        e.currentTarget.blur();
        runtime.config.ui.logsCollapsed = !runtime.config.ui.logsCollapsed;
        persistConfig();
        renderShell();
      };

      // 遥测卡片内的快捷交互芯片（事件委托，防止 500ms 刷新丢失点击绑定）
      const telEl = body.querySelector('#sc-telem');
      telEl.onclick = (e) => {
        const chip = e.target?.closest?.('[data-chip]');
        if (!chip || !refs.game) return;
        const kind = chip.dataset.chip;
        if (kind === 'miners' && refs.hud?.onMiners) {
          refs.hud.onMiners();
          addLog(refs.game.minersOut ? `手动派遣 ${refs.game.workers} 名矿工` : '手动召回矿工');
          renderTelemetry();
        } else if (kind === 'caravan') {
          dispatchFarthestCaravan(refs.game, true);
        }
      };

      body.querySelectorAll('[data-p]').forEach((el) => {
        el.addEventListener('change', () => {
          const path = el.dataset.p.split('.');
          let obj = runtime.config;
          for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]];
          const last = path[path.length - 1];
          if (el.type === 'checkbox') {
            obj[last] = el.checked;
            if (el.dataset.p === 'claims.autoPass') {
              runtime.config.claims.autoVip = el.checked;
              runtime.config.claims.autoWeekly = el.checked;
            }
          } else if (el.type === 'number') {
            obj[last] = Number(el.value);
          } else {
            const strKeys = new Set(['unit', 'bossMode', 'alliancePolicy', 'token', 'priceMode', 'relicPolicy', 'monitorUrl', 'monitorLabel']);
            obj[last] = el.value === '' || Number.isNaN(Number(el.value)) || strKeys.has(last) ? el.value : Number(el.value);
          }
          persistConfig();
          if (path[0] === 'market' && last === 'token') {
            refreshMarketSnapshot(true).then(() => renderShell());
          } else {
            if (path[0] === 'ui' && (last === 'monitorUrl' || last === 'monitorLabel')) {
              pushMonitorReport();
            }
            renderTelemetry();
          }
        });
      });
    }

    function renderPanel() {
      const btn = shadow.querySelector('#sc-toggle');
      if (btn) {
        btn.textContent = runtime.config.enabled ? '⏸ 暂停' : '▶ 启动';
        btn.className = `b ${runtime.config.enabled ? 'running' : 'primary'}`;
      }
      renderTelemetry();
    }

    function computeHarvestRate(g, now) {
      const curG = Number(g.gathered) || 0;
      runtime.rateSamples.push({ t: now, g: curG });
      while (runtime.rateSamples.length > 2 && now - runtime.rateSamples[0].t > 60000) {
        runtime.rateSamples.shift();
      }
      if (runtime.rateSamples.length < 2) return null;
      const first = runtime.rateSamples[0];
      const dtMin = (now - first.t) / 60000;
      if (dtMin < 0.08) return null;
      return Math.max(0, Math.round((curG - first.g) / dtMin));
    }

    function formatLogLine(line) {
      const esc = String(line).replace(/</g, '&lt;');
      let cls = '';
      if (/热更新|升级|锻造|精英|切图|秒刷/.test(line)) cls = 'log-gold';
      else if (/领取|派遣|商队|矿机/.test(line)) cls = 'log-ok';
      else if (/破墙|退避|失败|无净推进|避险/.test(line)) cls = 'log-warn';
      return `<div class="${cls}">${esc}</div>`;
    }

    function renderTelemetry() {
      if (runtime.config.ui.collapsed || runtime.config.ui.lowPower === 'zero') return;
      const stEl = shadow.querySelector('#sc-st');
      const stageEl = shadow.querySelector('#sc-stage');
      const telEl = shadow.querySelector('#sc-telem');
      const recEl = shadow.querySelector('#sc-rec-box');
      const logsEl = shadow.querySelector('#sc-logs');
      const g = refs.game;
      const now = Date.now();

      if (stEl) {
        let text = g ? '已暂停' : '等待游戏';
        let cls = 'st-tag';
        if (now < runtime.globalBackoffUntil) {
          text = `退避 ${Math.ceil((runtime.globalBackoffUntil - now) / 1000)}s`;
          cls = 'st-tag warn';
        } else if (runtime.config.enabled) {
          if (!g) {
            text = '待接入';
            cls = 'st-tag warn';
          } else if (now < runtime.manualYieldUntil) {
            text = '让权中';
            cls = 'st-tag warn';
          } else if (runtime.config.gather.pauseOnPostCombat && !runtime.config.gather.autoClearPosts && g.garrison != null) {
            text = '据点手动';
            cls = 'st-tag warn';
          } else {
            text = '运行中';
            cls = 'st-tag on';
          }
        }
        stEl.textContent = text;
        stEl.className = cls;
      }

      if (stageEl) {
        if (!g) {
          stageEl.innerHTML = `
            <div class="row-sb"><span class="stage-title">等待进入游戏老家…</span><span class="stage-badge warn">未连接</span></div>
            <div class="stage-goal"><span class="stage-goal-txt">登录后自动识别老家等级、主线与最优效率策略</span></div>
          `;
        } else {
          const stInfo = P.resolveStageStrategy({
            shelterLv: g.shelter?.lv || 0,
            questMain: g.questMain || 0,
            currentCh: g.ch || 0,
            barracksLv: g.barracks || 0,
            squad: g.squad || [],
            squadCap: g.cap || 0
          });
          const activeQ = F.getActiveMainQuest(g.questMain || 0);
          const nextP = typeof g.nextPost === 'object' ? g.nextPost : null;
          const qDir = P.resolveQuestDirective({
            activeMainQuest: activeQ,
            shelterLv: g.shelter?.lv || 0,
            ch: g.ch || 0,
            phase: g.phase,
            left: g.left || 0,
            power: g.power || 0,
            heroDmg: g.dmg || 0,
            heroAtkCd: g.atkCd || g.weapon?.cd || 0.85,
            heroMaxHp: g.maxHp || 100,
            heroHpPct: (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100),
            weapon: g.weapon || {},
            weaponIdx: g.hero?.w || 0,
            barracksLv: g.barracks || 0,
            squad: g.squad || [],
            cleared: g.cleared || [],
            leftVillage: Boolean(g.leftVillage),
            canTravelFn: (idx) => g.canTravel?.(idx),
            nextPost: nextP,
            outpostFailLog: runtime.outpostFailLog,
            nowMs: now
          });
          const shortStage = {
            village: '阶段一 · 新手速升',
            transition: '阶段二 · 冲Lv.11箭塔',
            merchant: '阶段三 · 双图商队期',
            endgame: '阶段四 · 全自动霸业'
          }[stInfo.stage.id] || stInfo.stage.title;
          const towerBadge = stInfo.hasArrowTowers
            ? `<span class="stage-badge ok">🏹 ${stInfo.towers}塔·通宵</span>`
            : `<span class="stage-badge warn">🛡 无塔守夜</span>`;
          const powerStr = Math.round(g.power || 0).toLocaleString();
          stageEl.innerHTML = `
            <div class="row-sb">
              <span class="stage-title">Lv.${g.shelter?.lv || 0} · ${shortStage}</span>
              ${towerBadge}
            </div>
            <div class="stage-goal">
              <span class="stage-goal-txt">${activeQ ? `#${(g.questMain || 0) + 1} ` : ''}${qDir.reason}</span>
              <span class="pwr-tag mono">⚔ ${powerStr}</span>
            </div>
          `;
        }
      }

      if (telEl) {
        if (!g) {
          telEl.innerHTML = `<div class="muted">遥测待命：支持后续零刷新热更新，不掉线不丢战局</div>`;
        } else {
          const hp = Math.round(g.hero?.hp || 0);
          const maxHp = Math.round(g.maxHp || 100);
          const hpPct = maxHp > 0 ? Math.max(0, Math.min(100, (hp / maxHp) * 100)) : 0;
          const food = Math.round(g.hero?.food || 0);
          const wallHp = Math.round(g.shelter?.hp || 0);
          const wallMax = Math.round(g.shelter?.max || 0);
          const wallPct = wallMax > 0 ? Math.max(0, Math.min(100, (wallHp / wallMax) * 100)) : 0;
          const repairPctNum = Math.round(runtime.config.wall.repairThresholdPct * 100);
          const activeRepairLine = runtime.config.wall.usePctThreshold && wallMax > 0
            ? `${Math.round(wallMax * runtime.config.wall.repairThresholdPct)} (${repairPctNum}%)`
            : `${runtime.config.wall.repairThreshold}`;

          const isNight = g.phase === 'night';
          const leftSec = Math.max(0, Math.ceil(g.left || 0));
          const chDef = F.CHAPTERS[g.ch] || { zh: String(g.ch), mul: 1 };
          const chPlan = resolveChapterTargets(g);
          const dayName = F.CHAPTERS[chPlan.dayCh]?.zh || chPlan.dayCh;
          const nightName = F.CHAPTERS[chPlan.nightCh]?.zh || chPlan.nightCh;

          // 实时统计当前图剩余可采高价值节点 (金宝箱 + 钻石矿) 与采集速率
          const unclearedPosts = P.getUnclearedPosts(g.posts || [], g.cleared?.[g.ch] || 0);
          let chestAlive = 0;
          let gemAlive = 0;
          for (const n of g.nodes || []) {
            if (!n || !n.alive) continue;
            if (n.kind !== 'chest' && n.kind !== 'gem') continue;
            if (unclearedPosts.length && P.isNearUnclearedPost(n.x, n.z, unclearedPosts, runtime.config.gather.safePostRadius)) continue;
            if (n.kind === 'chest') chestAlive++;
            else gemAlive++;
          }
          const ratePerMin = computeHarvestRate(g, now);
          const rateTxt = ratePerMin != null ? `${ratePerMin}/分` : '统计中';

          // 矿工、商队、军团/精英芯片
          const workers = Number(g.workers) || 0;
          const minerCls = g.minersOut ? 'ok' : workers > 0 && (g.shelter?.lv || 0) >= 6 ? 'warn' : '';
          const minerTxt = (g.shelter?.lv || 0) < 6 ? `Lv.6开放` : g.minersOut ? `${workers} 出勤` : `${workers} 待派`;

          const wd = refs.world?.data;
          const caravanCount = wd?.day ? `${wd.day.caravan || 0}/${wd.day.caravanMax || 2}` : '--/2';
          const activeCaravan = wd?.marches?.find((m) => m.kind === 'caravan' && m.userId === refs.world?.myId && m.state !== 'done');
          const caravanSub = activeCaravan?.arriveAt
            ? `${Math.max(0, Math.ceil((activeCaravan.arriveAt - now) / 1000))}s`
            : (g.shelter?.lv || 0) < 12
            ? 'Lv.12'
            : caravanCount;

          const squadLen = g.squad?.length || 0;
          const squadCap = g.cap || 0;
          const eliteDeployed = (g.squad || []).filter((u) => u && F.UNITS[u.t]?.elite).length;
          const eliteMax = F.eliteCap(g.barracks || 0, g.vip || 0);

          // 精确解锁路线提示（彻底消除 Lv.10 仍提示 Lv.6 解锁草地的乌龙）
          let routeHintHtml = '';
          if (chPlan.unlockedCount < 2) {
            const nextUnlock = F.getNextChapterUnlockInfo({
              shelterLv: g.shelter?.lv || 0,
              questMain: g.questMain || 0,
              currentCh: g.ch || 0,
              cleared: g.cleared || []
            });
            routeHintHtml = nextUnlock
              ? `<div class="route-hint warn">🔒 ${nextUnlock.summary}</div>`
              : '';
          } else {
            const cycleTag = runtime.config.chapterSwitch.harvestCycle ? ' · 清钻箱秒切重刷' : '';
            routeHintHtml = `<div class="route-hint">🗺 双图：白天【${dayName}】⇄ 黑夜【${nightName}】${cycleTag}</div>`;
          }

          const stInfo = P.resolveStageStrategy({
            shelterLv: g.shelter?.lv || 0,
            questMain: g.questMain || 0,
            currentCh: g.ch || 0,
            barracksLv: g.barracks || 0,
            squad: g.squad || [],
            squadCap: g.cap || 0
          });
          const activeQ = F.getActiveMainQuest(g.questMain || 0);
          const nextP = typeof g.nextPost === 'object' ? g.nextPost : null;
          const qDir = P.resolveQuestDirective({
            activeMainQuest: activeQ,
            shelterLv: g.shelter?.lv || 0,
            ch: g.ch || 0,
            phase: g.phase,
            left: g.left || 0,
            power: g.power || 0,
            heroDmg: g.dmg || 0,
            heroAtkCd: g.atkCd || g.weapon?.cd || 0.85,
            heroMaxHp: g.maxHp || 100,
            heroHpPct: (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100),
            weapon: g.weapon || {},
            weaponIdx: g.hero?.w || 0,
            barracksLv: g.barracks || 0,
            squad: g.squad || [],
            cleared: g.cleared || [],
            leftVillage: Boolean(g.leftVillage),
            canTravelFn: (idx) => g.canTravel?.(idx),
            nextPost: nextP,
            outpostFailLog: runtime.outpostFailLog,
            nowMs: now
          });
          const powerStr = Math.round(g.power || 0).toLocaleString();
          const towerTag = stInfo.hasArrowTowers ? `🏹${stInfo.towers}塔` : '🛡无塔';

          const keysHtml = Array.from(runtime.botHeldKeys)
            .map((k) => `<span class="kbd">${k === ' ' ? '空格' : k.toUpperCase()}</span>`)
            .join(' ') || '<span class="kbd">待命</span>';

          telEl.innerHTML = `
            <div class="hero-top">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                <span class="hero-lv mono">Lv.${g.shelter?.lv || 0}</span>
                <span class="map-chip">${chDef.zh} ×${chDef.mul}</span>
                <span class="mono" style="font-weight:700;color:${isNight ? '#93c5fd' : '#fde68a'};font-size:10.5px;">D${g.day} ${isNight ? '🌙' : '☀'}${leftSec}s</span>
              </div>
              <span class="pwr-tag mono">⚔ ${powerStr}</span>
            </div>

            <div class="bars-2">
              <div>
                <div class="bar-lbl mono"><span>❤ <b>${hp}</b>/${maxHp}</span><span>🍖${food}</span></div>
                <div class="bar"><i class="hp-i ${hpPct < 45 ? 'low' : ''}" style="width:${hpPct}%"></i></div>
              </div>
              <div>
                <div class="bar-lbl mono"><span>🧱 <b>${Math.round(wallPct)}%</b></span><span>${towerTag}·修${runtime.repairsThisNight}</span></div>
                <div class="bar"><i class="wall-i ${wallPct < 45 ? 'low' : ''}" style="width:${wallPct}%"></i></div>
              </div>
            </div>

            <div class="chips mono">
              <div class="chip click" data-chip="miners" title="点击切换矿工出勤/召回"><span>⛏ 矿工</span><b class="${minerCls}">${minerTxt}</b></div>
              <div class="chip click" data-chip="caravan" title="点击立即派遣最远商队"><span>🐪 商队</span><b>${caravanSub}</b></div>
              <div class="chip" title="本图剩余安全金宝箱/钻石矿 · 采集速率"><span>💎 ${chestAlive}箱·${gemAlive}钻</span><b class="ok">${rateTxt}</b></div>
              <div class="chip" title="兵力编制 / 精英上阵"><span>⚔ ${squadLen}/${squadCap}</span><b>精${eliteDeployed}/${eliteMax}</b></div>
            </div>

            <div class="act-bar">
              <span class="act-txt">▶ ${runtime.actionText}</span>
              <span style="display:inline-flex;gap:2px;flex-shrink:0;">${keysHtml}</span>
            </div>

            <div class="sub-line">
              <span class="ell">${activeQ ? `📌 #${(g.questMain || 0) + 1} ${qDir.reason}` : qDir.reason}</span>
            </div>
            ${routeHintHtml}
          `;
        }
      }

      if (recEl) {
        if (!g) {
          recEl.className = 'rec-box';
          recEl.innerHTML = `<span class="muted">💡 进入游戏后将实时展示当前模式策略</span>`;
        } else {
          const isGf = runtime.config.presetMode === 'goldfarm';
          const isPrep = isGf && runtime.autoPhaseTag === 'goldfarm_prep';
          const title = !isGf
            ? '🚀 升级模式 · 全力冲级'
            : isPrep
            ? '💰 打金模式 · 起号冲刺 Lv.18'
            : '💰 打金模式 · 全速刷钻卖 USDT';
          const desc = !isGf
            ? '全图抢高阶大怪(40只/h) + 剩时间挖矿冲级 + 动态留足升级钻后溢余平价卖 USDT'
            : isPrep
            ? '未满 Lv.18 前全程保护可交易钻速冲，达标后自动锁级刷钻并挂单卖 USDT'
            : '已锁 Lv.18 与远程武器，双图秒切刷钻 + 0% 平价防互卷自动变现 USDT';
          recEl.className = 'rec-box';
          recEl.innerHTML = `
            <div class="row-sb">
              <span style="font-weight:700;color:#ffe296;">${title}</span>
              <span class="stage-badge ok">${isGf ? (isPrep ? '起号期' : '变现中') : '冲级中'}</span>
            </div>
            <div class="rec-reason">${desc}</div>
          `;
        }
      }

      // 若市场 Tab 当前展开，500ms 实时刷新顶部可交易钻 / 绑定钻 / 本局实刷，绝不滞后于右上角数字且不打断输入框焦点
      const mkGemsEl = shadow.getElementById('sc-mk-gems');
      if (mkGemsEl && g) {
        const liveGems = P.computeTradableGems(g.inv?.gem || 0, g.gemBound || 0);
        mkGemsEl.innerHTML = `💎 可交易 <b style="color:#7cf2a6">${liveGems.tradable}</b> · 绑定 ${liveGems.bound}`;
        const mkFarmedEl = shadow.getElementById('sc-mk-farmed');
        if (mkFarmedEl) {
          const psNow = runtime.profitStats || { startAt: Date.now(), farmedTradable: 0 };
          const elapsedHr = Math.max(1 / 60, (Date.now() - (psNow.startAt || Date.now())) / 3600000);
          const gph = Math.round((psNow.farmedTradable || 0) / elapsedHr);
          mkFarmedEl.innerHTML = `📈 本局实刷 <b style="color:#ffe08a">+${psNow.farmedTradable || 0} 钻</b> (${gph}/时)`;
        }
        const mkRelicsEl = shadow.getElementById('sc-mk-relics');
        if (mkRelicsEl) {
          const ov = F.RELICS.filter((r) => Math.floor(Number(g.relics?.[r.key]) || 0) >= 5).length;
          mkRelicsEl.textContent = `满层圣物 ${ov}`;
        }
      }

      if (logsEl && !runtime.config.ui.logsCollapsed) {
        logsEl.innerHTML = runtime.logs.length
          ? runtime.logs.map(formatLogLine).join('')
          : '<div class="muted">暂无操作记录</div>';
      }
    }

    function pushMonitorReport() {
      const url = String(runtime.config?.ui?.monitorUrl || '').trim();
      if (!url) return;
      const g = refs.game;
      if (!g) return;
      const formEl = document.querySelector('form.lg-form');
      if (formEl && formEl.offsetParent !== null) return;
      try {
        const lv = Number(g.shelter?.lv) || 0;
        const gemTotal = Math.floor(Number(g.inv?.gem) || 0);
        const gemBound = Math.floor(Number(g.gemBound) || 0);
        const gemTradable = Math.max(0, gemTotal - gemBound);
        const ps = runtime.profitStats || { startAt: Date.now(), farmedTradable: 0 };
        const elapsedHr = Math.max(1 / 60, (Date.now() - (ps.startAt || Date.now())) / 3600000);
        const snap = runtime.marketSnapshot || null;
        const bemUsd = snap?.orderBook?.bemUsd || snap?.bemUsd || 7;
        const soldUsdt = snap ? +P.rawToDecimalPrice('USDT', snap.soldUsdtRaw || 0).toFixed(4) : 0;
        const soldBem = snap ? +P.rawToDecimalPrice('BEM', snap.soldBemRaw || 0).toFixed(4) : 0;
        const payload = {
          id: 'main',
          window: 0,
          nickname: String(runtime.config.ui?.monitorLabel || '').trim() || 'Pe',
          sourceLabel: '本机大号',
          pageState: 'playing',
          zone: Number(refs.world?.user?.zone || refs.net?.zone || refs.world?.net?.zone || g.zone || 0) || null,
          extVersion: EXT_VERSION,
          enabled: Boolean(runtime.config.enabled),
          presetMode: runtime.config.presetMode || 'auto',
          autoPhaseTag: runtime.autoPhaseTag || null,
          lowPower: runtime.config.ui?.lowPower || 'off',
          undercutPct: runtime.config.market?.undercutPct ?? 0,
          lv,
          barracks: Number(g.barracks) || 0,
          towers: F.shelterTowerInfo ? F.shelterTowerInfo(lv)?.towers || 0 : 0,
          weaponIdx: g.weapon?.i ?? null,
          weaponReach: g.weapon?.reach ?? null,
          ch: Number(g.ch) || 0,
          day: Number(g.day) || 0,
          phase: g.phase || 'day',
          left: Math.max(0, Math.ceil(Number(g.left) || 0)),
          arena: Boolean(g.arena),
          worldOpen: Boolean(refs.world?.isOpen),
          power: Math.round(Number(g.power) || 0),
          questMain: Number(g.questMain) || 0,
          hp: Math.round(Number(g.hero?.hp) || 0),
          maxHp: Math.round(Number(g.maxHp) || 100),
          wallHp: Math.round(Number(g.shelter?.hp) || 0),
          wallMax: Math.round(Number(g.shelter?.max) || 0),
          workers: Number(g.workers) || 0,
          minersOut: Boolean(g.minersOut),
          squadLen: g.squad?.length || 0,
          squadCap: Number(g.cap) || 0,
          wood: Math.floor(Number(g.inv?.wood) || 0),
          stone: Math.floor(Number(g.inv?.stone) || 0),
          gold: Math.floor(Number(g.inv?.gold) || 0),
          gemTotal,
          gemBound,
          gemTradable,
          farmedTradable: Math.floor(Number(ps.farmedTradable) || 0),
          gemsPerHr: Math.round((ps.farmedTradable || 0) / elapsedHr),
          marketLoaded: Boolean(snap),
          usdtBal: snap ? +P.rawToDecimalPrice('USDT', snap.balance?.USDT || 0).toFixed(4) : null,
          bemBal: snap ? +P.rawToDecimalPrice('BEM', snap.balance?.BEM || 0).toFixed(4) : null,
          listingsCount: snap ? snap.listings?.length || 0 : null,
          soldCount: snap ? snap.soldCount || 0 : 0,
          soldUsdt,
          soldBem,
          soldUsdEst: snap ? +(soldUsdt + soldBem * bemUsd).toFixed(2) : 0,
          gemLowestUnit: snap?.orderBook?.gemLowestUnit || null,
          gemDepthRefUnit: snap?.orderBook?.gemDepthRefUnit || null,
          actionText: String(runtime.actionText || '').slice(0, 120),
          logs: Array.isArray(runtime.logs) ? runtime.logs.slice(0, 15) : []
        };
        window.postMessage({ source: BRIDGE_RES, type: 'MONITOR_REPORT', url, payload }, window.location.origin);
      } catch {}
    }

    installBackgroundKeepAliveGuard(window);
    const rafCtrl = installRafKeepAlive(window);

    renderShell();
    let lastTickRanAt = 0;
    let lastReportRanAt = 0;
    const runTickSafe = () => {
      lastTickRanAt = Date.now();
      tick();
    };
    const runReportSafe = () => {
      lastReportRanAt = Date.now();
      pushMonitorReport();
    };
    const onWorkerBeat = () => {
      const now = Date.now();
      // 切标签页或切 macOS 桌面后主线程 setInterval 会被 Chrome 限速至 1000ms，此处由 Web Worker 33ms 心跳无缝接管全速运行！
      if (now - lastTickRanAt >= 55) runTickSafe();
      if (now - lastReportRanAt >= 4200) runReportSafe();
    };
    rafCtrl?.addBeatListener?.(onWorkerBeat);

    const tickTimer = setInterval(runTickSafe, 50);
    const uiTimer = setInterval(renderTelemetry, 500);
    const reportTimer = setInterval(runReportSafe, 4000);

    // 注册零刷新热更新卸载钩子：未来任意版本注入时无损交接 refs/状态并彻底释放所有资源
    window.__SC_AP_DISPOSE__ = () => {
      clearInterval(tickTimer);
      clearInterval(uiTimer);
      clearInterval(reportTimer);
      rafCtrl?.removeBeatListener?.(onWorkerBeat);
      releaseAllBotKeys();
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('blur', onBlurKeepAlive);
      window.removeEventListener('focus', onBlurKeepAlive);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('message', onBridgeMessage);
      try {
        host.remove();
      } catch {}
      const snapshot = {
        config: JSON.parse(JSON.stringify(runtime.config)),
        logs: runtime.logs.slice(0, 30),
        repairsThisNight: runtime.repairsThisNight,
        duskSwitched: runtime.duskSwitched,
        prevPhase: runtime.prevPhase,
        prevDay: runtime.prevDay,
        prevWallHp: runtime.prevWallHp,
        lastHarvestCycleAt: runtime.lastHarvestCycleAt,
        outpostFailLog: { ...runtime.outpostFailLog },
        profitStats: { ...runtime.profitStats },
        bossHuntStats: { ...(runtime.bossHuntStats || { kills: 0, gems: 0, lastAt: 0 }) },
        hireBlockedUntil: runtime.hireBlockedUntil || 0,
        hireBlockedSquadLen: runtime.hireBlockedSquadLen ?? null
      };
      window.__SC_AP_HOT_STATE__ = snapshot;
      return snapshot;
    };

    const ctx = { refs, runtime, tick, dispose: window.__SC_AP_DISPOSE__ };
    window.__SC_AP_CTX__ = ctx;
    return ctx;
  }

  return {
    DEFAULT_CONFIG,
    mergeConfigPreserveUser,
    migrateSavedConfig,
    applyPresetToConfig,
    installRafKeepAlive,
    startBrowserAutopilot
  };
});
