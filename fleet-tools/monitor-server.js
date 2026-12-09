#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync, execFile, spawn } = require('child_process');
const fleet = require('./fleet-ctl.js');
const pool = require('./fleet-pool.js');

const PORT = Number(process.env.PORT || 18888);
const HOST = process.env.HOST || '0.0.0.0';
const DASHBOARD_HTML_PATH = path.join(__dirname, 'dashboard.html');
const GEM_HISTORY_PATH = path.join(fleet.BASE_DIR, 'gem-history.json');
const NET_WINDOW_MS = 30 * 60 * 1000; // 30 分钟滑动净增窗口
const NET_MIN_SPAN_MS = 60 * 1000; // 至少采样 60 秒后才外推净时速

// 按窗口号记录近 30 分钟可交易钻历史点 [{ t, g }]，用于精确计算扣花销后的真实净增速率
const acctGemHistory = new Map();
let lastHistorySaveAt = 0;
try {
  if (fs.existsSync(GEM_HISTORY_PATH)) {
    const saved = JSON.parse(fs.readFileSync(GEM_HISTORY_PATH, 'utf8'));
    const cutoff = Date.now() - NET_WINDOW_MS;
    for (const [k, arr] of Object.entries(saved || {})) {
      if (Array.isArray(arr)) {
        const clean = arr.filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.g) && p.t >= cutoff);
        if (clean.length) acctGemHistory.set(Number(k), clean);
      }
    }
  }
} catch {}

function recordNetGemSample(win, heldGems, soldUsd, refPrice, nowTs) {
  let arr = acctGemHistory.get(win);
  if (!arr) {
    arr = [];
    acctGemHistory.set(win, arr);
  }
  const safeUsd = Number.isFinite(soldUsd) ? soldUsd : 0;
  const last = arr[arr.length - 1];
  if (!last || nowTs - last.t >= 15000) {
    arr.push({ t: nowTs, g: heldGems, u: safeUsd });
  }
  const cutoff = nowTs - NET_WINDOW_MS;
  while (arr.length > 2 && arr[0].t < cutoff) arr.shift();
  if (arr.length > 150) arr.splice(0, arr.length - 150);

  const first = arr[0];
  const spanMs = first ? nowTs - first.t : 0;
  if (!first || spanMs < NET_MIN_SPAN_MS) {
    return { netDelta: null, netGemsPerHr: null, netUsdPerHr: null, netWindowSec: Math.round(spanMs / 1000) };
  }
  const spanHr = spanMs / 3600000;
  const dGems = heldGems - first.g;
  const dUsd = Math.max(0, safeUsd - (Number(first.u) || 0));
  const netUnitUsd = refPrice > 0 ? refPrice * 0.88 : 0;
  const soldGemEq = netUnitUsd > 0 ? Math.round(dUsd / netUnitUsd) : 0;
  const netDelta = dGems + soldGemEq;
  return {
    netDelta,
    netGemsPerHr: Math.round(netDelta / spanHr),
    netUsdPerHr: netUnitUsd > 0 ? (dGems * netUnitUsd + dUsd) / spanHr : null,
    netWindowSec: Math.round(spanMs / 1000),
  };
}

function maybePersistGemHistory(nowTs) {
  if (nowTs - lastHistorySaveAt < 60000) return;
  lastHistorySaveAt = nowTs;
  try {
    const obj = {};
    for (const [k, arr] of acctGemHistory.entries()) obj[String(k)] = arr;
    fs.writeFileSync(GEM_HISTORY_PATH, JSON.stringify(obj));
  } catch {}
}

// 外部主动上报的账号（如用户本机 Mac 的大号 Pe -> window: 0）
const externalAccounts = new Map();
const externalCmdQueues = new Map();
const EXTERNAL_TTL_MS = 45000;

// 冻帧检测追踪：若 playing 状态下 (day, left) 连续 >=18s 无变化则标红告警
const progressTrack = new Map();
function checkStalled(win, pageState, day, left, arena, worldOpen) {
  if (pageState !== 'playing' || day == null || left == null || arena) {
    progressTrack.delete(win);
    return { stalled: false, stalledSec: 0, inArena: Boolean(arena), worldOpen: Boolean(worldOpen) };
  }
  const key = `${day}:${left}`;
  const now = Date.now();
  const prev = progressTrack.get(win);
  if (!prev || prev.key !== key) {
    progressTrack.set(win, { key, since: now });
    return { stalled: false, stalledSec: 0, inArena: false, worldOpen: Boolean(worldOpen) };
  }
  const stalledSec = Math.round((now - prev.since) / 1000);
  return { stalled: stalledSec >= 18, stalledSec, inArena: false, worldOpen: Boolean(worldOpen) };
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

const WEAPON_NAMES = [
  '空手', '木棒', '弹弓', '匕首', '弯刀', '短弓', '狼牙棒', '长矛', '战斧', '长弓',
  '双弯刀', '火焰法杖', '战锤', '弩', '大戟', '寒冰法杖', '大马士革刀', '反曲弓',
  '雷霆法杖', '巨斧', '毒刃', '连弩', '烈焰弯刀', '霜之矛', '风暴弓', '熔岩锤',
  '沙暴法杖', '嗜血獠牙', '龙息弓', '阿努比斯之镰', '太阳神之矛', '法老权杖',
  '不死鸟弓', '沙王双刀', '星陨法杖', '永恒之刃', '霜牙刀', '余烬弓', '震地锤',
  '月刃戟', '毒蛇法杖', '雷鸣双刀', '黑曜巨斧', '天穹连弩', '冰川之矛', '撒哈拉之镰',
  '岩浆法杖', '鹰眼长弓', '泰坦狼牙棒', '暗影獠牙', '雷霆大戟', '日耀之刃', '巨蛇之弓',
  '巨像战斧', '星界法杖', '龙牙双刃', '风暴神弩', '死神之镰', '裂世之锤', '深渊法杖',
  '烈阳神枪', '虚空之刃', '天罚神弓', '王者战斧', '绿洲神杖', '灯神双刃', '陨星锤',
  '闪电神戟', '日蚀神弓', '混沌之镰', '沙神权杖', '王冠圣剑', '创世神枪', '永恒王刃',
];

const RANGED_WEAPON_INDICES = new Set([
  2, 5, 9, 11, 13, 15, 17, 18, 21, 24, 26, 28, 31, 32, 34, 37,
  40, 43, 46, 47, 52, 54, 56, 59, 62, 64, 68, 70,
]);

function weaponRarity(idx) {
  if (idx == null || idx <= 0) return 0;
  if (idx <= 35) return Math.min(4, Math.floor((idx - 1) / 7));
  if (idx <= 54) return 5;
  return 6;
}

const CHAPTER_NAMES = [
  '沙漠', '草地', '戈壁', '城池', '雪原', '盐湖', '火山', '峡谷',
  '沼泽', '海岸', '雨林', '月漠', '冰川', '遗迹', '神殿', '王座',
];

function isPortOpen(port) {
  try {
    execFileSync('/usr/bin/nc', ['-z', '-G', '1', '127.0.0.1', String(port)], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let hostCache = { at: 0, data: null };
function getHostMetrics(chromeSummary) {
  const now = Date.now();
  if (hostCache.data && now - hostCache.at < 3500) {
    return { ...hostCache.data, ...(chromeSummary || {}) };
  }

  const [load1, load5, load15] = os.loadavg();
  const totalMemGB = +(os.totalmem() / (1024 ** 3)).toFixed(1);
  const cpuCores = os.cpus().length;

  let freeMemPct = null;
  try {
    const out = execFileSync('/usr/bin/memory_pressure', [], { encoding: 'utf8', timeout: 2500 });
    const m = out.match(/System-wide memory free percentage:\s*(\d+)%/);
    if (m) freeMemPct = Number(m[1]);
  } catch {}

  let swapUsedMB = null;
  let swapTotalMB = null;
  try {
    const out = execFileSync('/usr/sbin/sysctl', ['vm.swapusage'], { encoding: 'utf8', timeout: 1500 });
    const tm = out.match(/total\s*=\s*([\d.]+)M/);
    const um = out.match(/used\s*=\s*([\d.]+)M/);
    if (tm) swapTotalMB = Math.round(Number(tm[1]));
    if (um) swapUsedMB = Math.round(Number(um[1]));
  } catch {}

  const data = {
    hostname: os.hostname(),
    cpuCores,
    load1: +load1.toFixed(2),
    load5: +load5.toFixed(2),
    load15: +load15.toFixed(2),
    totalMemGB,
    freeMemPct,
    swapUsedMB,
    swapTotalMB,
    proxyBridge1Up: isPortOpen(18001),
    proxyBridge2Up: isPortOpen(18011),
    proxyBridge3Up: isPortOpen(18021),
    ...(chromeSummary || {}),
  };
  hostCache = { at: now, data };
  return data;
}

const TELEMETRY_EXPR = `(() => {
  const ctx = window.__SC_AP_CTX__;
  const F = globalThis.__SC_FORMULAS__;
  const P = globalThis.__SC_PLANNER__;
  const formEl = document.querySelector('.lg-wrap, .lg-card, form.lg-form');
  const hasAuthForm = Boolean(formEl && formEl.offsetParent !== null);
  if (!ctx) {
    return { pageState: hasAuthForm ? 'auth' : 'loading', extVersion: window.__SC_EXT_VERSION__ || null };
  }
  const { refs, runtime } = ctx;
  const g = refs?.game;
  const cfg = runtime?.config || {};
  if (!g || !refs?.hud || !refs?.net || hasAuthForm) {
    return {
      pageState: hasAuthForm ? 'auth' : 'loading',
      extVersion: window.__SC_EXT_VERSION__ || null,
      enabled: Boolean(cfg.enabled),
      presetMode: cfg.presetMode || 'goldfarm',
      lowPower: cfg.ui?.lowPower || 'off',
    };
  }

  const lv = Number(g.shelter?.lv) || 0;
  const gemTotal = Math.floor(Number(g.inv?.gem) || 0);
  const gemBound = Math.floor(Number(g.gemBound) || 0);
  const gemTradable = Math.max(0, gemTotal - gemBound);

  const ps = runtime.profitStats || { startAt: Date.now(), farmedTradable: 0 };
  const elapsedHr = Math.max(1 / 60, (Date.now() - (ps.startAt || Date.now())) / 3600000);
  const gemsPerHr = Math.round((ps.farmedTradable || 0) / elapsedHr);

  const snap = runtime.marketSnapshot || null;
  const toDec = (tok, raw) => {
    if (P && typeof P.rawToDecimalPrice === 'function') return P.rawToDecimalPrice(tok, raw || 0);
    return (Number(raw) || 0) / 1e6;
  };
  const bemUsd = snap?.orderBook?.bemUsd || snap?.bemUsd || 7;
  const usdtBal = snap ? +toDec('USDT', snap.balance?.USDT || 0).toFixed(4) : null;
  const bemBal = snap ? +toDec('BEM', snap.balance?.BEM || 0).toFixed(4) : null;
  const soldUsdt = snap ? +toDec('USDT', snap.soldUsdtRaw || 0).toFixed(4) : 0;
  const soldBem = snap ? +toDec('BEM', snap.soldBemRaw || 0).toFixed(4) : 0;
  const soldUsdEst = snap ? +(soldUsdt + soldBem * bemUsd).toFixed(2) : 0;
  const listedGems = snap && Array.isArray(snap.listings)
    ? snap.listings.reduce((sum, l) => sum + (l && (!l.kind || l.kind === 'gem') ? Math.max(0, Number(l.qty || l.amount || 0)) : 0), 0)
    : 0;

  let towers = 0;
  try {
    if (F && typeof F.shelterTowerInfo === 'function') towers = F.shelterTowerInfo(lv)?.towers || 0;
  } catch {}

  const wIdx = g.weapon?.i ?? null;
  const wReach = g.weapon?.reach ?? null;
  const hudWep = (document.querySelector('.wep-name, [data-wep], .weapon-name')?.textContent || '').trim();
  const hudNick = (document.querySelector('.hud-name, .player-name')?.textContent || '').trim();

  const zone = Number(refs?.world?.user?.zone || refs?.net?.zone || refs?.world?.net?.zone || g.zone || 0) || null;
  return {
    pageState: 'playing',
    zone,
    extVersion: window.__SC_EXT_VERSION__ || null,
    enabled: Boolean(cfg.enabled),
    presetMode: cfg.presetMode || 'goldfarm',
    autoPhaseTag: runtime.autoPhaseTag || null,
    lowPower: cfg.ui?.lowPower || 'off',
    undercutPct: cfg.market?.undercutPct ?? 0,
    lv,
    barracks: Number(g.barracks) || 0,
    towers,
    weaponIdx: wIdx,
    weaponReach: wReach,
    hudWep: hudWep || null,
    hudNick: hudNick || null,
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
    food: Math.round(Number(g.hero?.food) || 0),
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
    gemsPerHr,
    marketLoaded: Boolean(snap),
    marketToken: snap?.token || cfg.market?.token || 'USDT',
    usdtBal,
    bemBal,
    listingsCount: snap ? (snap.listings?.length || 0) : null,
    listedGems,
    soldCount: snap ? (snap.soldCount || 0) : 0,
    soldUsdt,
    soldBem,
    soldUsdEst,
    gemLowestUnit: snap?.orderBook?.gemLowestUnit || null,
    gemDepthRefUnit: snap?.orderBook?.gemDepthRefUnit || null,
    actionText: String(runtime.actionText || '').slice(0, 120),
    logs: Array.isArray(runtime.logs) ? runtime.logs.slice(0, 15) : [],
  };
})()`;

async function getLivePoolTargetIds() {
  try {
    const res = await fetch(`http://127.0.0.1:${pool.POOL_PORT}/json/list`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return new Set();
    const list = await res.json();
    return new Set(list.filter((t) => t.type === 'page').map((t) => t.id));
  } catch {
    return new Set();
  }
}

// 单号最近一次有效遥测缓存（防止偶发单次 CDP 抖动造成面板假掉线闪烁）
const lastGoodTelemetry = new Map(); // window -> { at, row }
const STALE_GRACE_MS = 25000;
const badSinceMap = new Map(); // window -> timestamp
const lastHealAtMap = new Map(); // window -> timestamp
const manuallyStopped = new Set(); // 手动关闭的窗口不自动拉起
let healingWindow = null;

async function mapWithConcurrency(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function pollOneAccount(acc, procMap, poolMap, livePoolTargets, poolPid) {
  const n = Number(acc.window);
  const poolEntry = poolMap[String(n)];
  const inPool = Boolean(poolEntry && livePoolTargets.has(poolEntry.targetId));
  const proc = inPool ? null : procMap.get(n);
  const running = inPool || Boolean(proc);

  const base = {
    window: n,
    batch: acc.batch || (n <= 10 ? 1 : 2),
    profile: acc.profile,
    proxyPort: acc.proxyPort,
    cdpPort: inPool ? pool.POOL_PORT : 19220 + n,
    exitIp: acc.exitIp,
    nickname: acc.nickname,
    email: acc.email,
    running,
    mode: inPool ? 'pool' : proc ? (proc.headless ? 'headless' : 'headed') : 'stopped',
    pid: inPool ? poolPid : proc?.pid || null,
    pageState: running ? 'connecting' : 'offline',
  };

  if (!running) {
    lastGoodTelemetry.delete(n);
    return base;
  }

  try {
    const data = inPool
      ? await pool.evalOnTargetMux(poolEntry.targetId, TELEMETRY_EXPR, 9000)
      : await fleet.cdpEval(19220 + n, TELEMETRY_EXPR, 5000);
    const wIdx = data?.weaponIdx;
    const weaponName = data?.hudWep || (wIdx != null && WEAPON_NAMES[wIdx] ? WEAPON_NAMES[wIdx] : (wIdx != null ? `#${wIdx}` : '-'));
    const mapName = data?.ch != null && CHAPTER_NAMES[data.ch] ? CHAPTER_NAMES[data.ch] : '-';
    const stall = checkStalled(n, data?.pageState, data?.day, data?.left, data?.arena, data?.worldOpen);
    const row = {
      ...base,
      ...data,
      ...stall,
      weaponName,
      weaponRarity: weaponRarity(wIdx),
      mapName,
      isRanged: Boolean(data?.weaponReach >= 8 || RANGED_WEAPON_INDICES.has(wIdx)),
    };
    if (data?.pageState === 'playing') {
      lastGoodTelemetry.set(n, { at: Date.now(), row });
    }
    return row;
  } catch (err) {
    const prev = lastGoodTelemetry.get(n);
    if (prev && Date.now() - prev.at <= STALE_GRACE_MS) {
      return {
        ...prev.row,
        ...base,
        pageState: prev.row.pageState,
        staleSec: Math.round((Date.now() - prev.at) / 1000),
      };
    }
    return {
      ...base,
      pageState: 'unreachable',
      error: err.message,
    };
  }
}

let gameServerCache = { at: 0, data: { ok: true, status: 200 } };
async function getGameServerStatus(force = false) {
  const now = Date.now();
  if (!force && now - gameServerCache.at < 15000) return gameServerCache.data;
  const r = await pool.checkServerAvailable();
  gameServerCache = { at: now, data: r };
  return r;
}

let statusCache = { at: 0, promise: null, data: null };
async function collectFleetStatus(force = false) {
  const now = Date.now();
  if (!force && statusCache.data && now - statusCache.at < 2000) {
    return statusCache.data;
  }
  if (statusCache.promise) return statusCache.promise;

  statusCache.promise = (async () => {
    const accounts = fleet.loadAccounts();
    const procMap = fleet.scanRunningBrowsers();
    const poolMap = pool.readTargetsMap();
    const poolPid = pool.findPoolPid();
    const livePoolTargets = poolPid ? await getLivePoolTargetIds() : new Set();
    const [host, gameServer] = await Promise.all([
      Promise.resolve(getHostMetrics(procMap._summary)),
      getGameServerStatus(force),
    ]);
    const results = await mapWithConcurrency(
      accounts,
      10,
      (acc) => pollOneAccount(acc, procMap, poolMap, livePoolTargets, poolPid)
    );

    // 合并外部上报账号（大号 #0 置顶显示）
    const nowTs = Date.now();
    for (const [extId, ext] of externalAccounts.entries()) {
      const ageMs = nowTs - ext.lastSeenAt;
      const alive = ageMs <= EXTERNAL_TTL_MS;
      const d = ext.data || {};
      const wIdx = d.weaponIdx ?? null;
      const weaponName = d.hudWep || d.weaponName || (wIdx != null && WEAPON_NAMES[wIdx] ? WEAPON_NAMES[wIdx] : (wIdx != null ? `#${wIdx}` : '-'));
      const mapName = d.mapName || (d.ch != null && CHAPTER_NAMES[d.ch] ? CHAPTER_NAMES[d.ch] : '-');
      results.push({
        window: ext.window,
        externalId: extId,
        batch: 0,
        profile: 'main-mac',
        proxyPort: null,
        cdpPort: null,
        exitIp: ext.sourceLabel || '本机直连',
        nickname: d.hudNick || ext.nickname || 'Pe (大号)',
        email: '',
        running: alive,
        mode: 'main',
        pid: null,
        lastSeenSec: Math.round(ageMs / 1000),
        ...d,
        pageState: alive ? (d.pageState || 'playing') : 'offline',
        weaponName,
        weaponRarity: weaponRarity(wIdx),
        mapName,
        isRanged: Boolean(d.weaponReach >= 8 || RANGED_WEAPON_INDICES.has(wIdx)),
      });
    }

    results.sort((a, b) => a.window - b.window);

    let online = 0;
    let playing = 0;
    let enabled = 0;
    let headed = 0;
    let headless = 0;
    let totalTradable = 0;
    let totalListedGems = 0;
    let totalBound = 0;
    let totalFarmed = 0;
    let totalGemsPerHr = 0;
    let totalNetGemsPerHr = 0;
    let totalNetUsdPerHr = 0;
    let totalNetDelta = 0;
    let netSampledCount = 0;
    let netSpanSumSec = 0;
    let totalUsdtBal = 0;
    let totalBemBal = 0;
    let totalListings = 0;
    let totalSoldCount = 0;
    let totalSoldUsd = 0;
    let latestGemUnit = null;
    let latestDepthUnit = null;

    // 先扫描最新盘口参考价，供净增统计将已成交 USDT/BEM 精确折算回等价钻
    for (const a of results) {
      if (a.pageState !== 'playing') continue;
      if (a.gemLowestUnit && !latestGemUnit) latestGemUnit = a.gemLowestUnit;
      if (a.gemDepthRefUnit && !latestDepthUnit) latestDepthUnit = a.gemDepthRefUnit;
    }
    const refGemPrice = Number(latestDepthUnit || latestGemUnit) || 0;

    for (const a of results) {
      if (a.running) {
        online++;
        if (a.mode === 'headless' || a.mode === 'pool') headless++;
        else if (a.mode === 'headed') headed++;
      }
      if (a.pageState === 'playing') {
        playing++;
        if (a.enabled) enabled++;
        const curTrad = a.gemTradable || 0;
        const curListed = a.listedGems || 0;
        const curSoldUsd = Number(a.soldUsdEst) || 0;
        const net = recordNetGemSample(a.window, curTrad + curListed, curSoldUsd, refGemPrice, nowTs);
        a.netDelta = net.netDelta;
        a.netGemsPerHr = net.netGemsPerHr;
        a.netWindowSec = net.netWindowSec;
        if (net.netGemsPerHr != null) {
          totalNetGemsPerHr += net.netGemsPerHr;
          totalNetDelta += net.netDelta;
          if (net.netUsdPerHr != null) totalNetUsdPerHr += net.netUsdPerHr;
          netSampledCount++;
          netSpanSumSec += net.netWindowSec;
        }
        totalTradable += curTrad;
        totalListedGems += curListed;
        totalBound += a.gemBound || 0;
        totalFarmed += a.farmedTradable || 0;
        totalGemsPerHr += a.gemsPerHr || 0;
        if (a.usdtBal != null) totalUsdtBal += a.usdtBal;
        if (a.bemBal != null) totalBemBal += a.bemBal;
        if (a.listingsCount != null) totalListings += a.listingsCount;
        totalSoldCount += a.soldCount || 0;
        totalSoldUsd += curSoldUsd;
      }
    }
    maybePersistGemHistory(nowTs);
    const netReady = playing > 0 && netSampledCount >= Math.max(1, Math.floor(playing * 0.7));
    const netWindowMin = netSampledCount ? Math.max(1, Math.round(netSpanSumSec / netSampledCount / 60)) : 0;

    const payload = {
      updatedAt: new Date().toISOString(),
      gameServer,
      host,
      summary: {
        totalAccounts: results.length,
        online,
        playing,
        enabled,
        headed,
        headless,
        totalTradable,
        totalListedGems,
        totalBound,
        totalFarmed,
        totalGemsPerHr,
        netReady,
        totalNetGemsPerHr: netReady ? totalNetGemsPerHr : null,
        totalNetUsdPerHr: netReady && refGemPrice > 0 ? +totalNetUsdPerHr.toFixed(2) : null,
        totalNetDelta: netReady ? totalNetDelta : null,
        netWindowMin,
        totalUsdtBal: +totalUsdtBal.toFixed(4),
        totalBemBal: +totalBemBal.toFixed(4),
        totalListings,
        totalSoldCount,
        totalSoldUsd: +totalSoldUsd.toFixed(2),
        latestGemUnit,
        latestDepthUnit,
      },
      accounts: results,
    };
    statusCache = { at: Date.now(), promise: null, data: payload };
    return payload;
  })().catch((err) => {
    statusCache.promise = null;
    throw err;
  });

  return statusCache.promise;
}

async function captureScreenshot(win) {
  const n = Number(win);
  const poolMap = pool.readTargetsMap();
  const poolEntry = poolMap[String(n)];
  let wsUrl = null;
  if (poolEntry?.targetId && pool.findPoolPid()) {
    wsUrl = `ws://127.0.0.1:${pool.POOL_PORT}/devtools/page/${poolEntry.targetId}`;
  } else {
    const port = 19220 + n;
    const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!listRes.ok) throw new Error(`CDP HTTP ${listRes.status}`);
    const list = await listRes.json();
    const page = list.find((t) => t.type === 'page' && t.url && t.url.includes('suncrown.tapegame.org'));
    if (!page || !page.webSocketDebuggerUrl) throw new Error('未找到游戏页面');
    wsUrl = page.webSocketDebuggerUrl;
  }

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { ws.close(); } catch {} reject(new Error('截图超时')); }
    }, 8000);
    ws.addEventListener('open', () => {
      // 若处于 0fps 零绘制模式，先按需补画 1 帧再截图
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: 'window.__SC_RENDER_ONE_FRAME__ && window.__SC_RENDER_ONE_FRAME__()', returnByValue: true },
      }));
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          setTimeout(() => {
            try {
              ws.send(JSON.stringify({
                id: 2,
                method: 'Page.captureScreenshot',
                params: { format: 'jpeg', quality: 68 },
              }));
            } catch {}
          }, 120);
        } else if (msg.id === 2) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            try { ws.close(); } catch {}
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(Buffer.from(msg.result.data, 'base64'));
          }
        }
      } catch (e) {
        clearTimeout(timer);
        if (!settled) { settled = true; reject(e); }
      }
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      if (!settled) { settled = true; reject(new Error(err?.message || 'WS error')); }
    });
  });
}

async function handleControl(body) {
  const { action, value } = body || {};
  const windows = Array.isArray(body?.windows)
    ? body.windows.map(Number).filter((n) => n >= 0 && n <= 60)
    : [];

  if (action === 'tile') {
    return new Promise((resolve) => {
      execFile('/bin/bash', [path.join(fleet.BASE_DIR, '一键并排.command')], { timeout: 15000 }, (err, stdout, stderr) => {
        statusCache.at = 0;
        if (err) resolve({ ok: false, error: stderr || err.message });
        else resolve({ ok: true, output: stdout.trim() });
      });
    });
  }

  if (action === 'reconnectPool') {
    const srv = await getGameServerStatus(true);
    if (!srv.ok) {
      return { ok: false, error: `游戏服务器仍在维护中 (HTTP ${srv.status})，请开服后再点重试` };
    }
    // 队列下发大号 #0 设为全力升级 + 挂机开启
    const q = externalCmdQueues.get('main') || [];
    q.push({ action: 'preset', value: 'smart', at: Date.now() });
    q.push({ action: 'enable', value: true, at: Date.now() });
    externalCmdQueues.set('main', q.slice(-10));

    const logFd = fs.openSync('/tmp/sc-reconnect.log', 'w');
    const child = spawn(process.execPath, [path.join(__dirname, 'fleet-pool.js'), 'reconnect-all', 'zero'], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
    fs.closeSync(logFd);
    statusCache.at = 0;
    return {
      ok: true,
      started: true,
      pid: child.pid,
      message: '已检测到开服！正在后台重连全部小号（#1~20 升级 / #21~40 打金），主号已下发升级指令',
    };
  }

  if (!windows.length) return { ok: false, error: '未指定目标账号编号 (1~20)' };

  const results = [];
  const poolMap = pool.readTargetsMap();
  const poolAlive = Boolean(pool.findPoolPid());

  if (['enable', 'disable', 'preset', 'lowPower', 'reloadExtension'].includes(action)) {
    await Promise.all(windows.map(async (w) => {
      if (w === 0) {
        const q = externalCmdQueues.get('main') || [];
        q.push({ action, value, at: Date.now() });
        externalCmdQueues.set('main', q.slice(-10));
        results.push({ window: 0, ok: true, queued: true });
        return;
      }
      if (action === 'reloadExtension') {
        results.push({ window: w, ok: false, reason: 'POOL_USE_HOT_INJECT' });
        return;
      }
      try {
        let expr = '';
        if (action === 'enable' || action === 'disable') {
          const en = action === 'enable';
          expr = `(() => {
            const ctx = window.__SC_AP_CTX__;
            if (!ctx?.runtime?.config) return { ok: false, reason: 'NO_CTX' };
            ctx.runtime.config.enabled = ${en};
            const lp = ctx.runtime.config.ui?.lowPower || 'off';
            if (typeof window.__SC_SET_LOW_POWER__ === 'function') window.__SC_SET_LOW_POWER__(lp);
            return { ok: true, enabled: ctx.runtime.config.enabled };
          })()`;
        } else if (action === 'preset') {
          expr = `(() => {
            if (typeof window.__SC_SET_PRESET__ !== 'function') return { ok: false, reason: 'NO_API' };
            return { ok: window.__SC_SET_PRESET__(${JSON.stringify(value)}) };
          })()`;
        } else if (action === 'lowPower') {
          expr = `(() => {
            if (typeof window.__SC_SET_LOW_POWER__ !== 'function') return { ok: false, reason: 'NO_API' };
            try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(value)}); } catch {}
            return { ok: window.__SC_SET_LOW_POWER__(${JSON.stringify(value)}) };
          })()`;
        }
        const pe = poolAlive ? poolMap[String(w)] : null;
        const r = pe?.targetId
          ? await pool.evalOnTargetMux(pe.targetId, expr, 8000)
          : await fleet.cdpEval(19220 + w, expr, 5000);
        results.push({ window: w, ...r });
      } catch (e) {
        results.push({ window: w, ok: false, error: e.message });
      }
    }));
  } else if (action === 'start') {
    for (const w of windows) {
      manuallyStopped.delete(Number(w));
      try {
        if (value === 'pool' || (poolAlive && value !== 'headed')) {
          results.push(await pool.openOneInPool(w, { lowPower: 'zero' }));
        } else {
          results.push(await fleet.startOne(w, value));
        }
      } catch (e) {
        results.push({ window: w, ok: false, error: e.message });
      }
    }
  } else if (action === 'stop') {
    for (const w of windows) {
      manuallyStopped.add(Number(w));
      try {
        if (poolMap[String(w)]) results.push(await pool.closeOneInPool(w));
        else results.push(await fleet.stopOne(w));
      } catch (e) {
        results.push({ window: w, ok: false, error: e.message });
      }
    }
  } else if (action === 'switchMode') {
    const lp = body?.lowPower || null;
    for (const w of windows) {
      try {
        if (value === 'pool' || value === 'headless') {
          await fleet.stopOne(w);
          results.push(await pool.openOneInPool(w, { lowPower: lp || 'zero' }));
        } else {
          if (poolMap[String(w)]) await pool.closeOneInPool(w);
          results.push(await fleet.switchOne(w, value, lp));
        }
      } catch (e) {
        results.push({ window: w, ok: false, error: e.message });
      }
    }
  } else {
    return { ok: false, error: `未知操作: ${action}` };
  }

  statusCache.at = 0;
  return { ok: true, results };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 256 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// 集群大怪共享雷达 + 原子互斥抢怪锁 + CDP 中心排他派单（每只大怪严格仅派 1 个我方高战号独占开打，零代理零 CORS 彻底杜绝自己人内斗！）
const bossRadar = new Map(); // id -> { id, lv, hp, max, x, y, region, seenAt }
const bossClaims = new Map(); // id -> { owner, claimedAt, until }
const bossDeadUntil = new Map(); // id -> timestamp (墓碑防陈旧扫描复活已死大怪)

function pruneBossBroker(now) {
  for (const [id, b] of bossRadar.entries()) {
    if (!b || now - (b.seenAt || 0) > 40000 || (bossDeadUntil.get(id) || 0) > now) bossRadar.delete(id);
  }
  for (const [id, c] of bossClaims.entries()) {
    if (!c || (c.until || 0) <= now) bossClaims.delete(id);
  }
  for (const [id, until] of bossDeadUntil.entries()) {
    if (until <= now) bossDeadUntil.delete(id);
  }
}

let bossCoordBusy = false;
async function bossCoordTick() {
  if (bossCoordBusy) return;
  if (!pool.findPoolPid()) return;
  bossCoordBusy = true;
  try {
    const poolMap = pool.readTargetsMap();
    const snap = statusCache.data;
    const smartWindows = (snap?.accounts || [])
      .filter((a) => a && a.window > 0 && a.presetMode !== 'goldfarm' && a.pageState === 'playing' && a.enabled)
      .map((a) => a.window);
    if (!smartWindows.length) return;

    const now = Date.now();
    pruneBossBroker(now);
    const min = new Date(now).getMinutes();

    // 1) 并行拉取所有高战池内号的本地大怪缓存 + 空闲状态，并开启中心协同标记
    const states = await Promise.all(
      smartWindows.map(async (w) => {
        const pe = poolMap[String(w)];
        if (!pe?.targetId) return null;
        try {
          const r = await pool.evalOnTargetMux(
            pe.targetId,
            `(() => {
              const ctx = window.__SC_AP_CTX__;
              const rt = ctx?.runtime;
              const g = window.__SC_REFS__?.game;
              if (!rt || !g) return null;
              window.__SC_FLEET_BOSS_COORD__ = Date.now();
              const cache = rt.worldBossCache || {};
              const fresh = Object.values(cache).filter(b => b && b.hp > 0 && Date.now() - (b._seenAt || 0) <= 35000)
                .map(b => ({ id: b.id, lv: b.lv, hp: b.hp, max: b.max, x: b.x, y: b.y, region: b.region }));
              const dead = Array.isArray(rt.bossDeadReport) ? rt.bossDeadReport.splice(0, 20) : [];
              const combatAllies = (g.squad || []).filter(u => u && (u.hp == null || u.hp > 0) && u.t !== 'worker').length;
              const heroHpOk = (g.hero?.hp ?? 100) / Math.max(1, g.maxHp || 100) >= 0.72;
              const squadOk = (g.squad?.length || 0) >= Math.max(4, Math.floor((g.cap || 0) * 0.65));
              const ready = rt.config?.enabled && rt.config?.world?.bossMode === 'hunt' &&
                g.phase === 'day' && (g.left || 0) >= 18 && !g.arena && !g.down && g.leftVillage &&
                Date.now() >= (rt.bossHourUntil || 0) &&
                Date.now() - (rt.lastBossFightAt || 0) >= 4200 &&
                !window.__SC_ASSIGNED_BOSS__ &&
                heroHpOk && squadOk && combatAllies >= 6;
              return {
                w: ${w},
                lv: g.shelter?.lv || 1,
                power: Number(g.power) || 0,
                kills: Number(rt.bossHuntStats?.kills) || 0,
                lastBossAt: Number(rt.lastBossFightAt) || 0,
                ready,
                failedIds: Object.entries(rt.failedBossUntil || {}).filter(([,t]) => t > Date.now()).map(([k]) => String(k)),
                fresh,
                dead
              };
            })()`,
            1800
          );
          return r ? { ...r, targetId: pe.targetId } : null;
        } catch {
          return null;
        }
      })
    );

    const valid = states.filter(Boolean);
    // 2) 汇总全队 20 个号的墓碑与新鲜大怪到共享雷达
    for (const s of valid) {
      for (const did of s.dead || []) {
        const k = String(did);
        bossRadar.delete(k);
        bossClaims.delete(k);
        bossDeadUntil.set(k, now + 18000);
      }
    }
    for (const s of valid) {
      for (const b of s.fresh || []) {
        const k = String(b.id);
        if ((bossDeadUntil.get(k) || 0) > now) continue;
        const prev = bossRadar.get(k);
        bossRadar.set(k, {
          ...b,
          hp: prev ? Math.min(prev.hp, Number(b.hp) || 0) : Number(b.hp) || 0,
          seenAt: now,
        });
      }
    }
    pruneBossBroker(now);

    // 3) 按「大怪优先」反向公平派单：
    //    - 全图所有未锁定的达标大怪按 Lv.10→9→8→7→6→5→4 排序；
    //    - Lv.8~10 强怪派给「当前空闲的最高战力号」抢首杀，Lv.4~7 中高阶怪按「最久未打/斩杀最少」公平轮转，让全部 20 号一起吃满每小时 40 次配额！
    const readyAccs = valid.filter((s) => s.ready);
    if (!readyAccs.length || !bossRadar.size) return;

    const allBosses = Array.from(bossRadar.values()).sort((a, b) => (b.lv - a.lv) || (a.hp - b.hp));
    const usedAccs = new Set();
    const dispatches = [];
    for (const b of allBosses) {
      const k = String(b.id);
      if ((bossDeadUntil.get(k) || 0) > now) continue;
      const curClaim = bossClaims.get(k);
      if (curClaim && curClaim.until > now) continue;
      const bLv = Number(b.lv) || 1;
      const bHp = Number(b.hp) || 0;
      const candidates = readyAccs.filter((acc) => {
        if (usedAccs.has(acc.w)) return false;
        const estKillableHp = Math.max(25000, (acc.power || 0) * 3.8);
        if (bHp > estKillableHp) return false;
        // 40 号池按真实战力动态分级（始终按 Lv.10→9→8→7→6→5→4→3→2→1 降序优先派单）：
        //   - 成熟高战 (>=80k)：Lv.4+（高星优先，无高星时 1 秒捡漏无主 Lv.4 +8钻）
        //   - 爬坡中战 (30k–80k)：Lv.3+（收割 Lv.3 +6钻 与 Lv.4 +8钻）
        //   - 刚转冲级号 (<30k)：Lv.1+（捡漏高战不要的 Lv.1–Lv.3，零撞车立刻赚服务端直发活钻！）
        const effectiveMinLv = acc.power >= 80000 ? 4 : acc.power >= 30000 ? 3 : 1;
        if (bLv < effectiveMinLv) return false;
        if ((acc.failedIds || []).includes(k)) return false;
        return true;
      });
      if (!candidates.length) continue;
      if (bLv >= 8) {
        candidates.sort((a, b2) => (b2.power || 0) - (a.power || 0));
      } else {
        candidates.sort((a, b2) => (a.kills || 0) - (b2.kills || 0) || (a.lastBossAt || 0) - (b2.lastBossAt || 0) || (b2.power || 0) - (a.power || 0));
      }
      const acc = candidates[0];
      const effectiveMinLv = acc.power >= 80000 ? 4 : acc.power >= 30000 ? 3 : 1;
      usedAccs.add(acc.w);
      bossClaims.set(k, { owner: `pool_${acc.w}`, claimedAt: now, until: now + 22000 });
      dispatches.push({ acc, boss: b, effectiveMinLv });
    }

    if (dispatches.length) {
      await Promise.all(
        dispatches.map(({ acc, boss, effectiveMinLv }) =>
          pool
            .evalOnTargetMux(
              acc.targetId,
              `window.__SC_ASSIGNED_BOSS__ = ${JSON.stringify({ ...boss, effectiveMinLv, assignedAt: now })}; true;`,
              1200
            )
            .catch(() => {})
        )
      );
    }
  } catch {} finally {
    bossCoordBusy = false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'OPTIONS') {
      setCorsHeaders(req, res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/boss/sync') {
      setCorsHeaders(req, res);
      const body = await readJsonBody(req);
      const now = Date.now();
      const owner = String(body.owner || '');
      pruneBossBroker(now);
      for (const did of Array.isArray(body.deadIds) ? body.deadIds : []) {
        const k = String(did);
        bossRadar.delete(k);
        bossClaims.delete(k);
        bossDeadUntil.set(k, now + 18000);
      }
      for (const b of Array.isArray(body.bosses) ? body.bosses : []) {
        if (!b || b.id == null) continue;
        const k = String(b.id);
        if ((bossDeadUntil.get(k) || 0) > now) continue;
        const hp = Number(b.hp) || 0;
        if (hp <= 0) {
          bossRadar.delete(k);
          bossClaims.delete(k);
          bossDeadUntil.set(k, now + 18000);
          continue;
        }
        const prev = bossRadar.get(k);
        bossRadar.set(k, {
          id: b.id,
          lv: Number(b.lv) || 1,
          hp: prev ? Math.min(prev.hp, hp) : hp,
          max: Number(b.max) || hp,
          x: Number(b.x) || 0,
          y: Number(b.y) || 0,
          region: b.region,
          seenAt: now,
        });
      }
      const claimedIds = [];
      for (const [id, c] of bossClaims.entries()) {
        if (c && c.until > now && c.owner !== owner) claimedIds.push(id);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, bosses: Array.from(bossRadar.values()), claimedIds }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/boss/claim') {
      setCorsHeaders(req, res);
      const body = await readJsonBody(req);
      const now = Date.now();
      pruneBossBroker(now);
      const owner = String(body.owner || '');
      const k = String(body.bossId ?? '');
      const ttlMs = Math.max(5000, Math.min(35000, Number(body.ttlMs) || 22000));
      if (!k || !owner) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, reason: 'bad_args' }));
        return;
      }
      if ((bossDeadUntil.get(k) || 0) > now) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, reason: 'dead' }));
        return;
      }
      const cur = bossClaims.get(k);
      if (cur && cur.until > now && cur.owner !== owner) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, reason: 'claimed', claimedBy: cur.owner }));
        return;
      }
      bossClaims.set(k, { owner, claimedAt: now, until: now + ttlMs });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, bossId: body.bossId }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/boss/release') {
      setCorsHeaders(req, res);
      const body = await readJsonBody(req);
      const now = Date.now();
      const owner = String(body.owner || '');
      const k = String(body.bossId ?? '');
      if (k) {
        const cur = bossClaims.get(k);
        if (!cur || cur.owner === owner || body.killed) bossClaims.delete(k);
        if (body.killed) {
          bossRadar.delete(k);
          bossDeadUntil.set(k, now + 18000);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/report') {
      setCorsHeaders(req, res);
      const body = await readJsonBody(req);
      const extId = String(body.id || 'main');
      const win = Number.isFinite(Number(body.window)) ? Number(body.window) : 0;
      externalAccounts.set(extId, {
        window: win,
        nickname: body.nickname || body.hudNick || 'Pe (大号)',
        sourceLabel: body.sourceLabel || '本机 Mac',
        lastSeenAt: Date.now(),
        data: body,
      });
      statusCache.at = 0;
      const commands = externalCmdQueues.get(extId) || [];
      if (commands.length) externalCmdQueues.set(extId, []);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, commands }));
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(DASHBOARD_HTML_PATH, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const force = url.searchParams.get('force') === '1';
      const data = (!force && statusCache.data) ? statusCache.data : await collectFleetStatus(force);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
      return;
    }

    const shotMatch = req.method === 'GET' && url.pathname.match(/^\/api\/screenshot\/(\d+)$/);
    if (shotMatch) {
      const win = Number(shotMatch[1]);
      if (win < 1 || win > 60) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid window');
        return;
      }
      const jpg = await captureScreenshot(win);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      res.end(jpg);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/control') {
      const body = await readJsonBody(req);
      const out = await handleControl(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
      return;
    }

    // 人工登录台 API：逐号在池内准备登录页并预填账密，仅转发用户本人的点击，绝不自动过人机验证
    if (req.method === 'POST' && url.pathname === '/api/login-desk/open') {
      const body = await readJsonBody(req);
      const win = Number(body?.window);
      if (!Number.isFinite(win) || win < 1 || win > 60) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid window' }));
        return;
      }
      loginDeskActiveUntil = Date.now() + 600000;
      manuallyStopped.delete(win);
      const out = await pool.prepareManualLoginInPool(win, {
        lowPower: 'zero',
        reuseIfOpen: !body?.forceReload,
      });
      statusCache.at = 0;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/login-desk/prefill') {
      const body = await readJsonBody(req);
      const win = Number(body?.window);
      const acc = fleet.loadAccounts().find((a) => Number(a.window) === win);
      const entry = pool.readTargetsMap()[String(win)];
      if (!acc || !entry?.targetId) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Target not open' }));
        return;
      }
      loginDeskActiveUntil = Date.now() + 600000;
      const r = await pool.prefillLoginOnTarget(acc, entry.targetId);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, ...r }));
      return;
    }

    const deskFrameMatch = req.method === 'GET' && url.pathname.match(/^\/api\/login-desk\/frame\/(\d+)$/);
    if (deskFrameMatch) {
      const win = Number(deskFrameMatch[1]);
      const entry = pool.readTargetsMap()[String(win)];
      if (!entry?.targetId) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Target not open' }));
        return;
      }
      loginDeskActiveUntil = Date.now() + 600000;
      const frame = await pool.captureFrameOnTarget(entry.targetId);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'X-Viewport-W': String(frame.vw),
        'X-Viewport-H': String(frame.vh),
        'X-Page-State': String(frame.state),
        'X-Err-Text': encodeURIComponent(frame.errText || ''),
      });
      res.end(frame.buf);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/login-desk/click') {
      const body = await readJsonBody(req);
      const win = Number(body?.window);
      const entry = pool.readTargetsMap()[String(win)];
      if (!entry?.targetId) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Target not open' }));
        return;
      }
      loginDeskActiveUntil = Date.now() + 600000;
      const r = await pool.clickOnTarget(entry.targetId, body?.x, body?.y);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(r));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/login-desk/activate') {
      const body = await readJsonBody(req);
      const win = Number(body?.window);
      const r = await pool.activateLoggedInTarget(win, { lowPower: 'zero' });
      statusCache.at = 0;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(r));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
});

// 后台平滑轮询（每 4.5s 更新内存快照，使 /api/status 毫秒级响应且不再被浏览器刷屏打爆 CDP）
let bgPollBusy = false;
async function backgroundPollTick() {
  if (bgPollBusy) return;
  bgPollBusy = true;
  try {
    const data = await collectFleetStatus(true);
    const now = Date.now();
    for (const a of data.accounts || []) {
      if (a.window <= 0) continue;
      const healthy = a.running && a.pageState === 'playing' && !a.staleSec;
      if (healthy || manuallyStopped.has(a.window)) {
        badSinceMap.delete(a.window);
      } else if (!badSinceMap.has(a.window)) {
        badSinceMap.set(a.window, now);
      }
    }
  } catch {} finally {
    bgPollBusy = false;
  }
}

// 断线自动自愈守护：仅当游戏服在线且单号持续异常 >= 75s 时，逐个单号自动拉起（每号 180s 冷却；登录页 auth 状态或人工登录台打开期间暂停，绝不反复冲击验证页）
let loginDeskActiveUntil = 0;
async function autoHealTick() {
  if (healingWindow != null) return;
  if (Date.now() < loginDeskActiveUntil) return;
  const snap = statusCache.data;
  if (!snap || (snap.gameServer && !snap.gameServer.ok)) return;
  if (!pool.findPoolPid()) return;
  const now = Date.now();
  for (const a of snap.accounts || []) {
    if (a.window <= 0 || manuallyStopped.has(a.window)) continue;
    if (a.pageState === 'auth') continue;
    const since = badSinceMap.get(a.window);
    if (!since || now - since < 75000) continue;
    const lastHeal = lastHealAtMap.get(a.window) || 0;
    if (now - lastHeal < 180000) continue;
    healingWindow = a.window;
    lastHealAtMap.set(a.window, now);
    console.log(`[watchdog] 自动自愈异常小号 #${a.window} (${a.nickname}, state=${a.pageState}, down=${Math.round((now - since) / 1000)}s)`);
    try {
      const r = await pool.openOneInPool(a.window, { lowPower: 'zero' });
      console.log(`[watchdog] #${a.window} 自愈结果:`, JSON.stringify(r));
      if (r?.ok) badSinceMap.delete(a.window);
    } catch (err) {
      console.log(`[watchdog] #${a.window} 自愈失败:`, err.message);
    } finally {
      healingWindow = null;
    }
    break; // 每次仅自愈 1 个，避免并发拉起造成尖峰
  }
}

server.listen(PORT, HOST, () => {
  console.log(`[monitor] Suncrown Fleet Dashboard listening on http://${HOST}:${PORT}/`);
  backgroundPollTick();
  setInterval(backgroundPollTick, 4500);
  setInterval(bossCoordTick, 1200);
  setInterval(autoHealTick, 25000);
});
