#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const BASE_DIR = '/Users/agent/suncrown-helper';
const PROFILES_DIR = '/Users/agent/suncrown-profiles';
const ACCOUNTS_40_PATH = path.join(BASE_DIR, 'accounts-40.json');
const ACCOUNTS_PATH = path.join(BASE_DIR, 'accounts-20.json');
const CHROME_CANDIDATES = [
  path.join(PROFILES_DIR, '.browser/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('找不到支持 --load-extension 的 Chromium/Chrome for Testing 浏览器');
}

function loadAccounts() {
  const p = fs.existsSync(ACCOUNTS_40_PATH) ? ACCOUNTS_40_PATH : ACCOUNTS_PATH;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function getAccount(win) {
  const n = Number(win);
  const acc = loadAccounts().find((a) => Number(a.window) === n);
  if (!acc) throw new Error(`找不到窗口 #${win} 的账号配置`);
  return acc;
}

/**
 * 扫描当前运行的 Chrome 主进程（严格按 --user-data-dir=.../acc-<n> 边界匹配，
 * 避免 acc-1 误匹配 acc-10..acc-19，并排除 --type= 子进程）。
 */
function scanRunningBrowsers() {
  const map = new Map();
  let out = '';
  try {
    out = execFileSync('/bin/ps', ['-axo', 'pid=,rss=,pcpu=,command='], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return map;
  }

  let totalChromeRssKB = 0;
  let totalChromeProcs = 0;
  const dirRe = /--user-data-dir=\/Users\/agent\/suncrown-profiles\/acc-(\d+)(?:\s|$)/;

  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const rssKB = Number(m[2]);
    const pcpu = Number(m[3]);
    const cmd = m[4];

    if (cmd.includes('suncrown-profiles/acc-') || cmd.includes('Google Chrome for Testing')) {
      totalChromeRssKB += rssKB;
      totalChromeProcs += 1;
    }

    const dm = cmd.match(dirRe);
    if (!dm) continue;
    const win = Number(dm[1]);
    const isChild = /\s--type=/.test(cmd);
    if (!isChild) {
      map.set(win, {
        win,
        pid,
        rssMB: Math.round(rssKB / 1024),
        pcpu,
        headless: /--headless(=new)?(\s|$)/.test(cmd),
        cmd,
      });
    }
  }
  map._summary = {
    totalChromeRssMB: Math.round(totalChromeRssKB / 1024),
    totalChromeProcs,
  };
  return map;
}

async function ensureProxyBridge(batch) {
  const b = Number(batch) || 1;
  const bridgeFile = b >= 3 ? 'proxy-bridge-34.js' : b === 2 ? 'proxy-bridge-2.js' : 'proxy-bridge.js';
  const logFile = b >= 3 ? 'proxy-bridge-34.log' : b === 2 ? 'proxy-bridge-2.log' : 'proxy-bridge.log';
  const testPort = b >= 3 ? 18021 : b === 2 ? 18011 : 18001;
  const bridgePath = path.join(BASE_DIR, bridgeFile);
  const logPath = path.join(BASE_DIR, logFile);

  const isPortOpen = (port) => {
    try {
      execFileSync('/usr/bin/nc', ['-z', '-G', '1', '127.0.0.1', String(port)], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };

  if (isPortOpen(testPort)) return true;

  const logFd = fs.openSync(logPath, 'a', 0o600);
  const child = spawn(process.execPath, [bridgePath], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);

  for (let i = 0; i < 30; i++) {
    if (isPortOpen(testPort)) return true;
    await sleep(200);
  }
  throw new Error(`代理桥接端口 ${testPort} 未就绪，请检查 ${logPath}`);
}

function sanitizePreferences(profileDir) {
  const defDir = path.join(profileDir, 'Default');
  fs.mkdirSync(defDir, { recursive: true });
  const prefPath = path.join(defDir, 'Preferences');
  let d = {};
  try {
    d = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
  } catch {}
  d.translate = Object.assign({}, d.translate, { enabled: false });
  d.intl = Object.assign({}, d.intl, { accept_languages: 'zh-CN,zh,en' });
  if (d.browser && d.browser.window_placement) delete d.browser.window_placement;
  fs.writeFileSync(prefPath, JSON.stringify(d));
}

async function cdpEval(port, expression, timeoutMs = 15000) {
  const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(Math.min(4000, timeoutMs)),
  });
  if (!listRes.ok) throw new Error(`CDP HTTP ${listRes.status}`);
  const list = await listRes.json();
  const page = list.find((t) => t.type === 'page' && t.url && t.url.includes('suncrown.tapegame.org'));
  if (!page || !page.webSocketDebuggerUrl) throw new Error(`Port ${port} 未找到 Suncrown 页面`);

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error(`CDP timeout (${timeoutMs}ms)`));
      }
    }, timeoutMs);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      }));
    });
    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            try { ws.close(); } catch {}
            if (msg.error) reject(new Error(msg.error.message));
            else if (msg.result?.exceptionDetails) {
              reject(new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text || 'JS exception'));
            } else {
              resolve(msg.result?.result?.value);
            }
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

async function waitForCdp(port, maxMs = 20000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.url && t.url.includes('suncrown.tapegame.org'));
        if (page && page.webSocketDebuggerUrl) return true;
      }
    } catch {}
    await sleep(350);
  }
  return false;
}

async function startOne(win, modeArg) {
  const acc = getAccount(win);
  const n = Number(acc.window);
  const mode = modeArg || (n <= 10 ? 'headed' : 'headless');
  const running = scanRunningBrowsers();
  if (running.has(n)) {
    const info = running.get(n);
    return {
      ok: true,
      window: n,
      alreadyRunning: true,
      mode: info.headless ? 'headless' : 'headed',
      pid: info.pid,
    };
  }

  await ensureProxyBridge(n <= 10 ? 1 : 2);
  const chromeBin = findChrome();
  const profileDir = path.join(PROFILES_DIR, `acc-${n}`);
  sanitizePreferences(profileDir);

  for (const f of ['SingletonSocket', 'SingletonLock', 'SingletonCookie']) {
    try { fs.rmSync(path.join(profileDir, f), { force: true }); } catch {}
  }

  const cdpPort = 19220 + n;
  const proxyUrl = `http://127.0.0.1:${acc.proxyPort}`;
  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${cdpPort}`,
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,Translate',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--use-mock-keychain',
    '--disable-notifications',
    '--lang=zh-CN',
    '--no-first-run',
    '--no-default-browser-check',
    `--proxy-server=${proxyUrl}`,
    `--load-extension=${BASE_DIR}`,
  ];

  if (mode === 'headless') {
    args.push('--headless=new', '--window-size=480,360', '--mute-audio');
  } else {
    const slot = (n - 1) % 10;
    const col = slot % 5;
    const row = Math.floor(slot / 5);
    const x = col * 355 + (n > 10 ? 30 : 0);
    const y = (row === 0 ? 28 : 540) + (n > 10 ? 30 : 0);
    args.push('--new-window', '--window-size=500,510', `--window-position=${x},${y}`);
  }
  args.push('https://suncrown.tapegame.org/');

  const logFile = path.join(profileDir, 'browser.log');
  const logFd = fs.openSync(logFile, 'w');
  const child = spawn(chromeBin, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);

  return { ok: true, window: n, pid: child.pid, mode, cdpPort, proxyPort: acc.proxyPort };
}

async function stopOne(win) {
  const n = Number(win);
  const running = scanRunningBrowsers();
  const info = running.get(n);
  if (!info) {
    return { ok: true, window: n, wasRunning: false };
  }
  try {
    process.kill(info.pid, 'SIGTERM');
  } catch {}

  for (let i = 0; i < 25; i++) {
    await sleep(200);
    if (!scanRunningBrowsers().has(n)) break;
  }
  const still = scanRunningBrowsers().get(n);
  if (still) {
    try { process.kill(still.pid, 'SIGKILL'); } catch {}
    await sleep(300);
  }
  const profileDir = path.join(PROFILES_DIR, `acc-${n}`);
  for (const f of ['SingletonSocket', 'SingletonLock', 'SingletonCookie']) {
    try { fs.rmSync(path.join(profileDir, f), { force: true }); } catch {}
  }
  return { ok: true, window: n, wasRunning: true, stoppedPid: info.pid };
}

async function configureAutopilot(win, { preset = 'auto', lowPower = null, enabled = true } = {}) {
  const port = 19220 + Number(win);
  const ready = await waitForCdp(port, 25000);
  if (!ready) return { ok: false, window: win, reason: 'CDP_NOT_READY' };

  const expr = `(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 40; i++) {
      if (window.__SC_AP_CTX__ && typeof window.__SC_SET_PRESET__ === 'function') break;
      await sleep(300);
    }
    if (!window.__SC_AP_CTX__) return { ok: false, reason: 'EXT_NOT_LOADED' };
    const ctx = window.__SC_AP_CTX__;
    if (ctx.runtime && ctx.runtime.config) {
      ctx.runtime.config.enabled = ${Boolean(enabled)};
      if (ctx.runtime.config.market) ctx.runtime.config.market.undercutPct = 0;
    }
    if (${JSON.stringify(preset)}) {
      window.__SC_SET_PRESET__(${JSON.stringify(preset)});
    }
    if (${JSON.stringify(lowPower)}) {
      try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}
      if (typeof window.__SC_SET_LOW_POWER__ === 'function') {
        window.__SC_SET_LOW_POWER__(${JSON.stringify(lowPower)});
      }
    }
    return {
      ok: true,
      ver: window.__SC_EXT_VERSION__,
      hasGame: Boolean(ctx.refs?.game),
      preset: ctx.runtime?.config?.presetMode,
      enabled: ctx.runtime?.config?.enabled,
      lowPower: ctx.runtime?.config?.ui?.lowPower,
      lv: ctx.refs?.game?.shelter?.lv ?? null,
    };
  })()`;
  return await cdpEval(port, expr, 20000);
}

async function switchOne(win, targetMode, lowPowerArg = null) {
  if (!['headless', 'headed'].includes(targetMode)) {
    throw new Error('targetMode 必须是 headless 或 headed');
  }
  await stopOne(win);
  await sleep(400);
  const startRes = await startOne(win, targetMode);
  const lp = lowPowerArg || (targetMode === 'headless' ? 'ultra' : 'ultra');
  const cfgRes = await configureAutopilot(win, { preset: null, lowPower: lp, enabled: true }).catch((e) => ({
    ok: false,
    reason: e.message,
  }));
  return { ...startRes, lowPower: lp, configResult: cfgRes };
}

async function registerOne(win, { autoSubmit = true, lowPower = 'ultra' } = {}) {
  const acc = getAccount(win);
  const port = 19220 + Number(acc.window);
  const ready = await waitForCdp(port, 30000);
  if (!ready) return { ok: false, window: acc.window, reason: 'CDP_NOT_READY' };

  // 阶段 1：检查是否已登录或提交注册表单（提交后页面可能立刻跳转重载，避免在页面上下文里长期 await）
  const submitExpr = `(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}

    // 1. 核验服务端配置，若启用了人机验证则立刻停止，绝不绕过
    try {
      const cfg = await (await fetch('/api/config', { credentials: 'same-origin' })).json();
      if (cfg && cfg.turnstileSiteKey) {
        return { ok: false, reason: 'CAPTCHA_ENABLED_ON_SERVER' };
      }
    } catch {}

    const isAuthVisible = () => {
      const f = document.querySelector('form.lg-form');
      return Boolean(f && f.offsetParent !== null);
    };
    const isLoggedIn = () => Boolean(window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && !isAuthVisible());

    for (let i = 0; i < 180; i++) {
      if (isLoggedIn()) {
        return { ok: true, state: 'already_playing' };
      }
      const form = document.querySelector('form.lg-form');
      if (form && form.offsetParent !== null) {
        if (document.querySelector('.cf-turnstile, iframe[src*="turnstile"], iframe[src*="captcha"], [data-sitekey]')) {
          return { ok: false, reason: 'CAPTCHA_WIDGET_DETECTED' };
        }
        const nickEl = form.querySelector('input[autocomplete="nickname"]');
        const emailEl = form.querySelector('input[type="email"]');
        const passEl = form.querySelector('input[type="password"]');
        if (!nickEl || !emailEl || !passEl) { await sleep(300); continue; }

        if (nickEl.hidden) {
          const sw = form.parentElement && form.parentElement.querySelector('button.lg-switch');
          if (sw) sw.click();
          await sleep(300);
        }

        const setVal = (el, val) => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setVal(nickEl, ${JSON.stringify(acc.nickname)});
        setVal(emailEl, ${JSON.stringify(acc.email)});
        setVal(passEl, ${JSON.stringify(acc.gamePassword)});

        if (!${Boolean(autoSubmit)}) {
          return { ok: true, state: 'prefilled' };
        }
        const submitBtn = form.querySelector('button[type="submit"]') || form.querySelector('button.lg-btn');
        if (!submitBtn) return { ok: false, reason: 'SUBMIT_BUTTON_NOT_FOUND' };
        submitBtn.click();
        return { ok: true, state: 'submitted' };
      }
      await sleep(500);
    }
    return { ok: false, reason: 'AUTH_FORM_NOT_FOUND' };
  })()`;

  let step1;
  try {
    step1 = await cdpEval(port, submitExpr, 110000);
  } catch (e) {
    if (/Execution context was destroyed/i.test(e.message)) {
      step1 = { ok: true, state: 'navigated' };
    } else {
      throw e;
    }
  }
  if (!step1 || !step1.ok) return { window: acc.window, ...(step1 || { ok: false }) };
  if (step1.state === 'prefilled') return { window: acc.window, ...step1 };

  // 阶段 2：在 Node 侧轮询等待首次下载 62 个资源并进入游戏，然后启用 一条龙 + lowPower
  const deadline = Date.now() + 140000;
  let switchedToLogin = false;
  while (Date.now() < deadline) {
    await sleep(2000);
    try {
      const probe = await cdpEval(port, `(() => {
        const f = document.querySelector('form.lg-form');
        const authVis = Boolean(f && f.offsetParent !== null);
        if (window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && window.__SC_AP_CTX__ && !authVis) {
          const ctx = window.__SC_AP_CTX__;
          if (ctx.runtime && ctx.runtime.config) {
            ctx.runtime.config.enabled = true;
            if (ctx.runtime.config.market) ctx.runtime.config.market.undercutPct = 0;
          }
          try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}
          if (typeof window.__SC_SET_PRESET__ === 'function') window.__SC_SET_PRESET__('auto');
          if (typeof window.__SC_SET_LOW_POWER__ === 'function') window.__SC_SET_LOW_POWER__(${JSON.stringify(lowPower)});
          return {
            done: true,
            ver: window.__SC_EXT_VERSION__ || null,
            lv: ctx.refs.game.shelter?.lv ?? 0,
            enabled: ctx.runtime?.config?.enabled,
            preset: ctx.runtime?.config?.presetMode,
            lowPower: ctx.runtime?.config?.ui?.lowPower,
          };
        }
        const errEl = document.querySelector('.lg-err, .error');
        const errTxt = errEl && !errEl.hidden ? (errEl.textContent || '').trim() : '';
        return { done: false, errTxt };
      })()`, 5000);

      if (probe?.done) {
        return { ok: true, window: acc.window, ...probe };
      }
      if (probe?.errTxt) {
        if (!switchedToLogin && /exist|taken|already|已存在|已注册/i.test(probe.errTxt)) {
          switchedToLogin = true;
          await cdpEval(port, `(() => {
            const form = document.querySelector('form.lg-form');
            const sw = form?.parentElement?.querySelector('button.lg-switch');
            const nickEl = form?.querySelector('input[autocomplete="nickname"]');
            if (sw && nickEl && !nickEl.hidden) sw.click();
            setTimeout(() => {
              const setVal = (el, val) => {
                const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                s.call(el, val); el.dispatchEvent(new Event('input', { bubbles: true }));
              };
              const e = form?.querySelector('input[type="email"]');
              const p = form?.querySelector('input[type="password"]');
              if (e) setVal(e, ${JSON.stringify(acc.email)});
              if (p) setVal(p, ${JSON.stringify(acc.gamePassword)});
              (form?.querySelector('button[type="submit"]') || form?.querySelector('button.lg-btn'))?.click();
            }, 350);
          })()`, 5000).catch(() => {});
          continue;
        }
        return { ok: false, window: acc.window, reason: 'AUTH_ERROR', error: probe.errTxt };
      }
    } catch {
      // 页面跳转中，继续下一轮轮询
    }
  }
  return { ok: false, window: acc.window, reason: 'GAME_LOAD_TIMEOUT' };
}

module.exports = {
  BASE_DIR,
  PROFILES_DIR,
  ACCOUNTS_PATH,
  loadAccounts,
  getAccount,
  scanRunningBrowsers,
  ensureProxyBridge,
  cdpEval,
  startOne,
  stopOne,
  switchOne,
  configureAutopilot,
  registerOne,
};

if (require.main === module) {
  (async () => {
    const [, , cmd, arg1, arg2] = process.argv;
    try {
      if (cmd === 'status') {
        const running = scanRunningBrowsers();
        const rows = [];
        for (let i = 1; i <= 20; i++) {
          const r = running.get(i);
          rows.push({ win: i, running: Boolean(r), mode: r ? (r.headless ? 'headless' : 'headed') : 'stopped', pid: r?.pid || null });
        }
        console.log(JSON.stringify({ summary: running._summary, rows }, null, 2));
      } else if (cmd === 'start') {
        console.log(JSON.stringify(await startOne(Number(arg1), arg2)));
      } else if (cmd === 'stop') {
        console.log(JSON.stringify(await stopOne(Number(arg1))));
      } else if (cmd === 'switch') {
        console.log(JSON.stringify(await switchOne(Number(arg1), arg2, process.argv[5] || null)));
      } else if (cmd === 'register') {
        console.log(JSON.stringify(await registerOne(Number(arg1), { autoSubmit: true, lowPower: arg2 || 'ultra' })));
      } else if (cmd === 'start-batch2') {
        const mode = arg1 || 'headless';
        await ensureProxyBridge(2);
        const results = [];
        for (let i = 11; i <= 20; i++) {
          results.push(await startOne(i, mode));
          await sleep(700);
        }
        console.log(JSON.stringify(results, null, 2));
      } else if (cmd === 'stop-batch2') {
        const results = [];
        for (let i = 11; i <= 20; i++) {
          results.push(await stopOne(i));
        }
        console.log(JSON.stringify(results, null, 2));
      } else if (cmd === 'register-batch2') {
        const lowPower = arg1 || 'ultra';
        const wins = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
        await Promise.all(wins.map(async (i, idx) => {
          await sleep(idx * 350);
          try {
            const r = await registerOne(i, { autoSubmit: true, lowPower });
            console.log(`Window ${i}: ${JSON.stringify(r)}`);
          } catch (e) {
            console.log(`Window ${i}: ERROR ${e.message}`);
          }
        }));
      } else {
        console.error('用法: node fleet-ctl.js <status|start|stop|switch|register|start-batch2|stop-batch2|register-batch2> [args]');
        process.exit(2);
      }
    } catch (err) {
      console.error('ERROR:', err.message);
      process.exit(1);
    }
  })();
}
