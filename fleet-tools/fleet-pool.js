#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const fleet = require('./fleet-ctl.js');

const POOL_PORT = 19250;
const POOL_PROFILE_DIR = '/Users/agent/suncrown-profiles/pool-main';
const POOL_TARGETS_PATH = path.join(fleet.BASE_DIR, 'pool-targets.json');
const BUNDLE_PATH = path.join(fleet.BASE_DIR, 'main.bundle.js');
const STATIC_CACHE_DIR = path.join(fleet.BASE_DIR, 'static-cache');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const staticMemCache = new Map();
const staticInflight = new Map();

// 构建合规最小 glTF 2.0 二进制占位模型（1 个单位三角形 + 1 条 2 关键帧 Idle 动画，零贴图/零骨骼，~740B 替代 33MB 3D 模型）
function buildMinimalGlbBase64() {
  const verts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 1]); // 36 bytes (offset 0)
  const times = new Float32Array([0, 1]); // 8 bytes (offset 36)
  const trans = new Float32Array([0, 0, 0, 0, 0, 0]); // 24 bytes (offset 44)
  const binBuf = Buffer.concat([
    Buffer.from(verts.buffer),
    Buffer.from(times.buffer),
    Buffer.from(trans.buffer),
  ]); // total 68 bytes
  const gltf = {
    asset: { version: '2.0', generator: 'suncrown-lite' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'root', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    buffers: [{ byteLength: binBuf.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 8 },
      { buffer: 0, byteOffset: 44, byteLength: 24 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3', min: [0, 0, 0], max: [0, 0, 0] },
    ],
    animations: [{
      name: 'Idle',
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
      samplers: [{ input: 1, interpolation: 'LINEAR', output: 2 }],
    }],
  };
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  const binPadded = binPad ? Buffer.concat([binBuf, Buffer.alloc(binPad, 0)]) : binBuf;

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binPadded.length;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546C67, 0); // 'glTF'
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonBuf.length, 12);
  out.writeUInt32LE(0x4E4F534A, 16); // 'JSON'
  jsonBuf.copy(out, 20);
  const binOff = 20 + jsonBuf.length;
  out.writeUInt32LE(binPadded.length, binOff);
  out.writeUInt32LE(0x004E4942, binOff + 4); // 'BIN\0'
  binPadded.copy(out, binOff + 8);
  return out.toString('base64');
}

const MINIMAL_GLB_BASE64 = buildMinimalGlbBase64();

async function getCachedStaticAsset(url) {
  const u = new URL(url);
  const rel = u.pathname.replace(/^\/+/, '');
  if (!/^(models|audio|assets)\/[a-zA-Z0-9._\/-]+$/.test(rel) || rel.includes('..')) {
    return null;
  }
  if (staticMemCache.has(rel)) return staticMemCache.get(rel);
  if (staticInflight.has(rel)) return staticInflight.get(rel);

  const p = (async () => {
    const diskPath = path.join(STATIC_CACHE_DIR, rel);
    const metaPath = diskPath + '.meta.json';
    try {
      if (fs.existsSync(diskPath) && fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const body = fs.readFileSync(diskPath).toString('base64');
        const hit = { body, contentType: meta.contentType || 'application/octet-stream' };
        staticMemCache.set(rel, hit);
        return hit;
      }
    } catch {}

    const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    try {
      fs.mkdirSync(path.dirname(diskPath), { recursive: true });
      fs.writeFileSync(diskPath, buf);
      fs.writeFileSync(metaPath, JSON.stringify({ contentType, size: buf.length }));
    } catch {}
    const entry = { body: buf.toString('base64'), contentType };
    staticMemCache.set(rel, entry);
    return entry;
  })().finally(() => {
    staticInflight.delete(rel);
  });

  staticInflight.set(rel, p);
  return p;
}

// 默认分组策略：全舰队 #1~40 统一全力冲级 + 全图大怪流 (smart)
function defaultPresetForWindow(win) {
  return 'smart';
}

function proxyBatchForWindow(win) {
  const n = Number(win);
  if (n <= 10) return 1;
  if (n <= 20) return 2;
  return 3;
}

async function checkServerAvailable() {
  try {
    const res = await fetch('https://suncrown.tapegame.org/api/config', {
      signal: AbortSignal.timeout(6000),
      headers: { 'cache-control': 'no-cache' },
    });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, body: text.slice(0, 120) };
  } catch (err) {
    return { ok: false, status: 0, body: err.message };
  }
}

function findChrome() {
  const candidates = [
    '/Users/agent/suncrown-profiles/.browser/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('找不到 Chrome for Testing / Chromium');
}

function readTargetsMap() {
  try {
    return JSON.parse(fs.readFileSync(POOL_TARGETS_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function writeTargetsMap(map) {
  fs.writeFileSync(POOL_TARGETS_PATH, JSON.stringify(map, null, 2), { mode: 0o600 });
}

function findPoolPid() {
  try {
    const out = execFileSync('/bin/ps', ['-axo', 'pid=,command='], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m) continue;
      const cmd = m[2];
      if (cmd.includes(`--user-data-dir=${POOL_PROFILE_DIR}`) && !/\s--type=/.test(cmd)) {
        return Number(m[1]);
      }
    }
  } catch {}
  return null;
}

async function ensurePoolBrowser({ useSwiftShader = false } = {}) {
  const existingPid = findPoolPid();
  if (existingPid) {
    try {
      const v = await fetch(`http://127.0.0.1:${POOL_PORT}/json/version`, { signal: AbortSignal.timeout(2000) });
      if (v.ok) return { pid: existingPid, port: POOL_PORT, alreadyRunning: true };
    } catch {}
  }

  fs.mkdirSync(POOL_PROFILE_DIR, { recursive: true });
  for (const f of ['SingletonSocket', 'SingletonLock', 'SingletonCookie']) {
    try { fs.rmSync(path.join(POOL_PROFILE_DIR, f), { force: true }); } catch {}
  }

  const chromeBin = findChrome();
  const args = [
    `--user-data-dir=${POOL_PROFILE_DIR}`,
    `--remote-debugging-port=${POOL_PORT}`,
    '--headless=new',
    '--window-size=320,240',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,Translate,MediaRouter,WebUIOmniboxPopup,TopChromeWebUI,InitialWebUI,WebUIReloadButton,WebUITabStrip',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-gpu-shader-disk-cache',
    '--disable-smooth-scrolling',
    '--disk-cache-size=1',
    '--media-cache-size=1',
    '--use-mock-keychain',
    '--disable-notifications',
    '--lang=zh-CN',
  ];
  if (useSwiftShader) {
    args.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }
  args.push('about:blank');

  const logFd = fs.openSync(path.join(POOL_PROFILE_DIR, 'pool.log'), 'w');
  const child = spawn(chromeBin, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);

  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${POOL_PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return { pid: child.pid, port: POOL_PORT, alreadyRunning: false };
    } catch {}
    await sleep(300);
  }
  throw new Error('单 Chrome 池 CDP 19250 启动超时');
}

async function stopPoolBrowser() {
  const pid = findPoolPid();
  if (pid) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      if (!findPoolPid()) break;
    }
    const still = findPoolPid();
    if (still) {
      try { process.kill(still, 'SIGKILL'); } catch {}
      await sleep(300);
    }
  }
  try { fs.rmSync(POOL_TARGETS_PATH, { force: true }); } catch {}
  return { ok: true, stoppedPid: pid };
}

class BrowserCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.eventListeners = new Set();
  }
  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.id && this.pending.has(m.id)) {
          const { res, rej, timer } = this.pending.get(m.id);
          clearTimeout(timer);
          this.pending.delete(m.id);
          if (m.error) rej(new Error(m.error.message));
          else res(m.result);
        } else if (m.method && this.eventListeners.size) {
          for (const fn of this.eventListeners) {
            try { fn(m); } catch {}
          }
        }
      } catch {}
    });
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', (e) => rej(new Error(e?.message || 'WS connect error')), { once: true });
    });
  }
  send(method, params = {}, sessionId = null, timeoutMs = 20000) {
    return new Promise((res, rej) => {
      const id = this.seq++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP ${method} timeout (${timeoutMs}ms)`));
        }
      }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function connectPoolCdp() {
  const ver = await (await fetch(`http://127.0.0.1:${POOL_PORT}/json/version`, { signal: AbortSignal.timeout(3000) })).json();
  const cdp = new BrowserCdpClient(ver.webSocketDebuggerUrl);
  await cdp.connect();
  return cdp;
}

// 单条常驻复用 Browser CDP 连接池：避免每次轮询对 40 个页签并发新建 40 条 WebSocket
const muxPool = {
  cdp: null,
  connecting: null,
  sessions: new Map(), // targetId -> sessionId
  attaching: new Map(), // targetId -> Promise<sessionId>
};

function resetMuxPool() {
  try { muxPool.cdp?.close(); } catch {}
  muxPool.cdp = null;
  muxPool.connecting = null;
  muxPool.sessions.clear();
  muxPool.attaching.clear();
}

async function getMuxCdp() {
  if (muxPool.cdp && muxPool.cdp.ws && muxPool.cdp.ws.readyState === 1) {
    return muxPool.cdp;
  }
  if (muxPool.connecting) return muxPool.connecting;
  muxPool.connecting = (async () => {
    const cdp = await connectPoolCdp();
    cdp.ws.addEventListener('close', () => {
      if (muxPool.cdp === cdp) resetMuxPool();
    });
    cdp.ws.addEventListener('error', () => {
      if (muxPool.cdp === cdp) resetMuxPool();
    });
    cdp.onEvent((ev) => {
      if (ev.method === 'Target.detachedFromTarget' && ev.params?.sessionId) {
        for (const [tid, sid] of muxPool.sessions.entries()) {
          if (sid === ev.params.sessionId) muxPool.sessions.delete(tid);
        }
      }
    });
    muxPool.cdp = cdp;
    muxPool.connecting = null;
    return cdp;
  })().catch((err) => {
    muxPool.connecting = null;
    throw err;
  });
  return muxPool.connecting;
}

async function getMuxSession(cdp, targetId) {
  const cached = muxPool.sessions.get(targetId);
  if (cached) return cached;
  if (muxPool.attaching.has(targetId)) return muxPool.attaching.get(targetId);
  const p = cdp.send('Target.attachToTarget', { targetId, flatten: true }, null, 5000)
    .then(({ sessionId }) => {
      muxPool.sessions.set(targetId, sessionId);
      return sessionId;
    })
    .finally(() => {
      muxPool.attaching.delete(targetId);
    });
  muxPool.attaching.set(targetId, p);
  return p;
}

async function evalOnTargetMux(targetId, expression, timeoutMs = 10000) {
  let cdp = await getMuxCdp();
  for (let attempt = 0; attempt < 2; attempt++) {
    let sessionId;
    try {
      sessionId = await getMuxSession(cdp, targetId);
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      }, sessionId, timeoutMs);
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS exception');
      }
      return res?.result?.value;
    } catch (err) {
      muxPool.sessions.delete(targetId);
      const msg = String(err?.message || '');
      if (attempt === 0 && /Session with given id not found|Target closed|not open|WebSocket/i.test(msg)) {
        if (/not open|WebSocket/i.test(msg)) resetMuxPool();
        cdp = await getMuxCdp();
        continue;
      }
      throw err;
    }
  }
}

async function evalOnTarget(targetId, expression, timeoutMs = 10000) {
  const wsUrl = `ws://127.0.0.1:${POOL_PORT}/devtools/page/${targetId}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; try { ws.close(); } catch {} reject(new Error(`Pool target timeout (${timeoutMs}ms)`)); }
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
        const m = JSON.parse(String(ev.data));
        if (m.id === 1) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            try { ws.close(); } catch {}
            if (m.error) reject(new Error(m.error.message));
            else if (m.result?.exceptionDetails) {
              reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text || 'JS exception'));
            } else {
              resolve(m.result?.result?.value);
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

async function loginAndActivateTarget(acc, targetId, lowPower = 'zero', presetMode = null) {
  const targetPreset = presetMode || defaultPresetForWindow(acc.window);
  const deadline = Date.now() + 300000;
  let submitted = false;
  let registerMode = Boolean(acc.needRegister);

  while (Date.now() < deadline) {
    await sleep(1800);
    try {
      const r = await evalOnTarget(targetId, `(async () => {
        try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}
        const f = document.querySelector('form.lg-form');
        const authVis = Boolean(f && f.offsetParent !== null);

        if (window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && window.__SC_AP_CTX__ && !authVis) {
          const ctx = window.__SC_AP_CTX__;
          if (ctx.runtime && ctx.runtime.config) {
            ctx.runtime.config.enabled = true;
            if (ctx.runtime.config.market) ctx.runtime.config.market.undercutPct = 0;
          }
          if (typeof window.__SC_SET_PRESET__ === 'function') window.__SC_SET_PRESET__(${JSON.stringify(targetPreset)});
          if (typeof window.__SC_SET_LOW_POWER__ === 'function') window.__SC_SET_LOW_POWER__(${JSON.stringify(lowPower)});
          return {
            done: true,
            ver: window.__SC_EXT_VERSION__ || null,
            presetMode: ctx.runtime?.config?.presetMode || ${JSON.stringify(targetPreset)},
            lv: ctx.refs.game.shelter?.lv ?? 0,
            day: ctx.refs.game.day ?? 0,
            lowPower: ctx.runtime?.config?.ui?.lowPower || null,
          };
        }

        if (authVis && !${Boolean(submitted)}) {
          if (document.querySelector('.cf-turnstile, iframe[src*="turnstile"], [data-sitekey]')) {
            return { abort: 'CAPTCHA_DETECTED' };
          }
          const wantReg = ${Boolean(registerMode)};
          const nickEl = f.querySelector('input[autocomplete="nickname"]');
          const emailEl = f.querySelector('input[type="email"]');
          const passEl = f.querySelector('input[type="password"]');
          if (emailEl && passEl) {
            const isCurrentlyReg = Boolean(nickEl && !nickEl.hidden);
            if (wantReg !== isCurrentlyReg) {
              const sw = f.parentElement?.querySelector('button.lg-switch');
              if (sw) sw.click();
              await new Promise(r => setTimeout(r, 300));
            }
            const setVal = (el, val) => {
              const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              s.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            const nickNow = f.querySelector('input[autocomplete="nickname"]');
            if (wantReg && nickNow && !nickNow.hidden) {
              setVal(nickNow, ${JSON.stringify(acc.nickname)});
            }
            setVal(emailEl, ${JSON.stringify(acc.email)});
            setVal(passEl, ${JSON.stringify(acc.gamePassword)});
            const btn = f.querySelector('button[type="submit"]') || f.querySelector('button.lg-btn');
            if (btn) btn.click();
            return { submitted: true, mode: wantReg ? 'register' : 'login' };
          }
        }

        const errEl = document.querySelector('.lg-err, .error');
        const errTxt = (errEl && !errEl.hidden ? (errEl.textContent || '').trim() : '') || (f ? (f.innerText || '').trim() : '');
        return { done: false, authVis, errTxt };
      })()`, 7000);

      if (r?.abort) return { ok: false, window: acc.window, reason: r.abort };
      if (r?.done) return { ok: true, window: acc.window, ...r };
      if (r?.submitted) { submitted = true; continue; }
      if (r?.errTxt) {
        if (!registerMode && /not found|invalid|不存在|wrong/i.test(r.errTxt)) {
          registerMode = true;
          submitted = false;
        } else if (registerMode && /exist|taken|already registered|已存在|已注册/i.test(r.errTxt)) {
          registerMode = false;
          submitted = false;
        }
      }
    } catch {
      // 页面跳转加载中
    }
  }
  return { ok: false, window: acc.window, reason: 'LOGIN_TIMEOUT' };
}

async function openOneInPool(win, { lowPower = 'zero', useSwiftShader = false, presetMode = null } = {}) {
  const acc = fleet.getAccount(win);
  const targetPreset = presetMode || defaultPresetForWindow(acc.window);
  await fleet.ensureProxyBridge(proxyBatchForWindow(acc.window));
  await ensurePoolBrowser({ useSwiftShader });

  const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const cdp = await connectPoolCdp();
  try {
    const map = readTargetsMap();
    // 若旧 target 仍存在，先清理
    const prev = map[String(acc.window)];
    if (prev?.browserContextId) {
      await cdp.send('Target.disposeBrowserContext', { browserContextId: prev.browserContextId }).catch(() => {});
    }

    const { browserContextId } = await cdp.send('Target.createBrowserContext', {
      proxyServer: `http://127.0.0.1:${acc.proxyPort}`,
    });
    const { targetId } = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);

    // 极速零冗余资源层：
    // - 0fps 后台单池模式：/models/*.glb 返回 ~492B 合规占位模型（省 ~180MB/号）、/audio/* 返回 404（省 ~70MB/号 PCM）
    // - /assets/*.js|css 走本地磁盘高速缓存，所有 API / 登录 / WebSocket 仍 100% 走各自德国独立代理
    const useLiteAssets = lowPower === 'zero';
    let detachFetch = null;
    try {
      await cdp.send('Fetch.enable', {
        patterns: [
          { urlPattern: 'https://suncrown.tapegame.org/models/*' },
          { urlPattern: 'https://suncrown.tapegame.org/audio/*' },
          { urlPattern: 'https://suncrown.tapegame.org/assets/*.js' },
          { urlPattern: 'https://suncrown.tapegame.org/assets/*.css' },
        ],
      }, sessionId);
      detachFetch = cdp.onEvent(async (ev) => {
        if (ev.method !== 'Fetch.requestPaused' || ev.sessionId !== sessionId) return;
        const { requestId, request } = ev.params || {};
        if (!requestId || !request?.url) return;
        try {
          if (useLiteAssets && request.url.includes('/models/')) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'model/gltf-binary' },
                { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
              ],
              body: MINIMAL_GLB_BASE64,
            }, sessionId, 10000);
            return;
          }
          if (useLiteAssets && request.url.includes('/audio/')) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 404,
              responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
              body: '',
            }, sessionId, 8000);
            return;
          }
          const cached = await getCachedStaticAsset(request.url);
          if (cached) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: cached.contentType },
                { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
              ],
              body: cached.body,
            }, sessionId, 15000);
            return;
          }
        } catch {}
        await cdp.send('Fetch.continueRequest', { requestId }, sessionId, 10000).catch(() => {});
      });
    } catch {}

    const preBootStub = useLiteAssets
      ? `try { window.AudioContext = undefined; window.webkitAudioContext = undefined; } catch {}\n`
      : '';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__SC_POOL_WIN__ = ${acc.window};\n${preBootStub}try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}\n` + bundle,
    }, sessionId);
    const navUrl = useLiteAssets ? 'https://suncrown.tapegame.org/?music=0&sfx=0&vol=0' : 'https://suncrown.tapegame.org/';
    await cdp.send('Page.navigate', { url: navUrl }, sessionId);

    const updated = readTargetsMap();
    updated[String(acc.window)] = {
      window: acc.window,
      poolPort: POOL_PORT,
      targetId,
      browserContextId,
      proxyPort: acc.proxyPort,
      mode: 'pool-headless',
      lowPower,
      presetMode: targetPreset,
      createdAt: new Date().toISOString(),
    };
    writeTargetsMap(updated);

    try {
      return await loginAndActivateTarget(acc, targetId, lowPower, targetPreset);
    } finally {
      try { if (detachFetch) detachFetch(); } catch {}
      await cdp.send('Fetch.disable', {}, sessionId, 3000).catch(() => {});
      cdp.close();
    }
  } catch (err) {
    cdp.close();
    return { ok: false, window: acc.window, error: err.message };
  }
}

async function prefillLoginOnTarget(acc, targetId) {
  const pwd = acc.gamePassword || acc.password || acc.pass || '';
  return evalOnTargetMux(
    targetId,
    `(() => {
      const ap = document.getElementById('sc-autopilot-root');
      if (ap) ap.style.display = 'none';
      const f = document.querySelector('form.lg-form');
      const altBtn = document.querySelector('button.lg-switch.lg-alt');
      if (altBtn && altBtn.offsetParent !== null && (!f || getComputedStyle(f).display === 'none')) {
        altBtn.click();
      }
      const form = document.querySelector('form.lg-form');
      if (!form || getComputedStyle(form).display === 'none') {
        return { filled: false, reason: 'FORM_NOT_VISIBLE' };
      }
      const emailEl = form.querySelector('input[type="email"]');
      const passEl = form.querySelector('input[type="password"]');
      if (!emailEl || !passEl) return { filled: false, reason: 'NO_INPUTS' };
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal(emailEl, ${JSON.stringify(acc.email || '')});
      setVal(passEl, ${JSON.stringify(pwd)});
      return { filled: true, hasPwd: Boolean(${JSON.stringify(pwd)}) };
    })()`,
    6000
  );
}

async function prepareManualLoginInPool(win, { lowPower = 'zero', presetMode = null, reuseIfOpen = true } = {}) {
  const n = Number(win);
  const acc = fleet.loadAccounts().find((a) => Number(a.window) === n);
  if (!acc) return { ok: false, window: n, error: `账号 #${n} 不存在` };
  const targetPreset = presetMode || defaultPresetForWindow(acc.window);
  await fleet.ensureProxyBridge(proxyBatchForWindow(acc.window));
  await ensurePoolBrowser({ useSwiftShader: false });

  const map = readTargetsMap();
  const existing = map[String(acc.window)];
  if (reuseIfOpen && existing?.targetId) {
    try {
      const st = await evalOnTargetMux(
        existing.targetId,
        `(() => {
          const lg = document.querySelector('.lg-wrap, .lg-card, form.lg-form');
          const authVis = Boolean(lg && lg.offsetParent !== null);
          const playing = Boolean(window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && !authVis);
          return { ok: true, state: playing ? 'playing' : authVis ? 'auth' : 'loading' };
        })()`,
        3000
      );
      if (st?.ok) {
        if (st.state === 'auth') await prefillLoginOnTarget(acc, existing.targetId).catch(() => {});
        return { ok: true, window: acc.window, nickname: acc.nickname, targetId: existing.targetId, state: st.state, reused: true };
      }
    } catch {}
  }

  const bundle = fs.existsSync(BUNDLE_PATH) ? fs.readFileSync(BUNDLE_PATH, 'utf8') : '';
  const cdp = await connectPoolCdp();
  try {
    if (existing?.browserContextId) {
      await cdp.send('Target.disposeBrowserContext', { browserContextId: existing.browserContextId }).catch(() => {});
    }
    const { browserContextId } = await cdp.send('Target.createBrowserContext', {
      proxyServer: `http://127.0.0.1:${acc.proxyPort}`,
    });
    const { targetId } = await cdp.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
      width: 960,
      height: 760,
    });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 960,
      height: 760,
      deviceScaleFactor: 1,
      mobile: false,
    }, sessionId).catch(() => {});

    const useLiteAssets = lowPower === 'zero';
    let detachFetch = null;
    try {
      await cdp.send('Fetch.enable', {
        patterns: [
          { urlPattern: 'https://suncrown.tapegame.org/models/*' },
          { urlPattern: 'https://suncrown.tapegame.org/audio/*' },
          { urlPattern: 'https://suncrown.tapegame.org/assets/*.js' },
          { urlPattern: 'https://suncrown.tapegame.org/assets/*.css' },
        ],
      }, sessionId);
      detachFetch = cdp.onEvent(async (ev) => {
        if (ev.method !== 'Fetch.requestPaused' || ev.sessionId !== sessionId) return;
        const { requestId, request } = ev.params || {};
        if (!requestId || !request?.url) return;
        try {
          if (useLiteAssets && request.url.includes('/models/')) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'model/gltf-binary' },
                { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
              ],
              body: MINIMAL_GLB_BASE64,
            }, sessionId, 10000);
            return;
          }
          if (useLiteAssets && request.url.includes('/audio/')) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 404,
              responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
              body: '',
            }, sessionId, 8000);
            return;
          }
          const cached = await getCachedStaticAsset(request.url);
          if (cached) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: cached.contentType },
                { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
              ],
              body: cached.body,
            }, sessionId, 15000);
            return;
          }
        } catch {}
        await cdp.send('Fetch.continueRequest', { requestId }, sessionId, 10000).catch(() => {});
      });
    } catch {}

    const preBootStub = useLiteAssets
      ? `try { window.AudioContext = undefined; window.webkitAudioContext = undefined; } catch {}\n`
      : '';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__SC_POOL_WIN__ = ${acc.window};\n${preBootStub}try { localStorage.setItem('sc_low_power_default', ${JSON.stringify(lowPower)}); } catch {}\n` + bundle,
    }, sessionId);
    const navUrl = useLiteAssets ? 'https://suncrown.tapegame.org/?music=0&sfx=0&vol=0' : 'https://suncrown.tapegame.org/';
    await cdp.send('Page.navigate', { url: navUrl }, sessionId);

    const updated = readTargetsMap();
    updated[String(acc.window)] = {
      window: acc.window,
      poolPort: POOL_PORT,
      targetId,
      browserContextId,
      proxyPort: acc.proxyPort,
      mode: 'pool-headless',
      lowPower,
      presetMode: targetPreset,
      createdAt: new Date().toISOString(),
    };
    writeTargetsMap(updated);

    let state = 'loading';
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      await sleep(800);
      try {
        const st = await evalOnTargetMux(
          targetId,
          `(() => {
            const lg = document.querySelector('.lg-wrap, .lg-card, form.lg-form');
            const authVis = Boolean(lg && lg.offsetParent !== null);
            const playing = Boolean(window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && !authVis);
            return playing ? 'playing' : authVis ? 'auth' : 'loading';
          })()`,
          3000
        );
        state = st || 'loading';
        if (state === 'playing' || state === 'auth') break;
      } catch {}
    }

    if (state === 'auth') {
      await prefillLoginOnTarget(acc, targetId).catch(() => {});
      await sleep(300);
      await prefillLoginOnTarget(acc, targetId).catch(() => {});
    }

    try { if (detachFetch) detachFetch(); } catch {}
    await cdp.send('Fetch.disable', {}, sessionId, 3000).catch(() => {});
    cdp.close();
    return { ok: true, window: acc.window, nickname: acc.nickname, targetId, state };
  } catch (err) {
    cdp.close();
    return { ok: false, window: acc.window, error: err.message };
  }
}

async function captureFrameOnTarget(targetId) {
  const cdp = await getMuxCdp();
  const sessionId = await getMuxSession(cdp, targetId);
  const meta = await evalOnTargetMux(
    targetId,
    `(() => {
      const lg = document.querySelector('.lg-wrap, .lg-card, form.lg-form');
      const authVis = Boolean(lg && lg.offsetParent !== null);
      const playing = Boolean(window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && !authVis);
      const errEl = document.querySelector('.lg-err');
      return {
        vw: window.innerWidth || 960,
        vh: window.innerHeight || 760,
        state: playing ? 'playing' : authVis ? 'auth' : 'loading',
        errText: (errEl?.textContent || '').trim().slice(0, 120)
      };
    })()`,
    4000
  ).catch(() => ({ vw: 960, vh: 760, state: 'loading', errText: '' }));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, sessionId, 8000);
  return {
    buf: Buffer.from(shot.data, 'base64'),
    vw: meta?.vw || 960,
    vh: meta?.vh || 760,
    state: meta?.state || 'loading',
    errText: meta?.errText || '',
  };
}

async function clickOnTarget(targetId, x, y) {
  const cdp = await getMuxCdp();
  const sessionId = await getMuxSession(cdp, targetId);
  const cx = Math.max(0, Math.round(Number(x) || 0));
  const cy = Math.max(0, Math.round(Number(y) || 0));
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none', buttons: 0 }, sessionId, 4000);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 }, sessionId, 4000);
  await sleep(60);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 }, sessionId, 4000);
  return { ok: true, x: cx, y: cy };
}

async function activateLoggedInTarget(win, { lowPower = 'zero', presetMode = null } = {}) {
  const n = Number(win);
  const map = readTargetsMap();
  const entry = map[String(n)];
  if (!entry?.targetId) return { ok: false, error: 'NO_TARGET' };
  const targetPreset = presetMode || defaultPresetForWindow(n);
  return evalOnTargetMux(
    entry.targetId,
    `(() => {
      const ap = document.getElementById('sc-autopilot-root');
      if (ap) ap.style.display = '';
      const ctx = window.__SC_AP_CTX__;
      if (!ctx?.runtime?.config) return { ok: false, reason: 'NO_CTX' };
      ctx.runtime.config.enabled = true;
      if (ctx.runtime.config.market) ctx.runtime.config.market.undercutPct = 0;
      if (typeof window.__SC_SET_PRESET__ === 'function') window.__SC_SET_PRESET__(${JSON.stringify(targetPreset)});
      if (typeof window.__SC_SET_LOW_POWER__ === 'function') window.__SC_SET_LOW_POWER__(${JSON.stringify(lowPower)});
      return { ok: true, lv: ctx.refs?.game?.shelter?.lv ?? 0, presetMode: ctx.runtime.config.presetMode };
    })()`,
    6000
  );
}

async function closeOneInPool(win) {
  const n = Number(win);
  const map = readTargetsMap();
  const entry = map[String(n)];
  if (!entry) return { ok: true, window: n, wasRunning: false };
  try {
    const cdp = await connectPoolCdp();
    if (entry.browserContextId) {
      await cdp.send('Target.disposeBrowserContext', { browserContextId: entry.browserContextId }).catch(() => {});
    } else if (entry.targetId) {
      await cdp.send('Target.closeTarget', { targetId: entry.targetId }).catch(() => {});
    }
    cdp.close();
  } catch {}
  delete map[String(n)];
  writeTargetsMap(map);
  return { ok: true, window: n, wasRunning: true };
}

async function stopAllLegacyBrowsers() {
  const results = [];
  await Promise.all(Array.from({ length: 20 }, (_, i) => fleet.stopOne(i + 1).then((r) => results.push(r))));
  return results;
}

async function startPoolAll({ windows = null, lowPower = 'zero', useSwiftShader = false, concurrency = 8 } = {}) {
  const allWins = fleet.loadAccounts().map((a) => Number(a.window)).sort((a, b) => a - b);
  const list = (windows || allWins).slice();
  const batches = new Set(list.map(proxyBatchForWindow));
  for (const b of batches) await fleet.ensureProxyBridge(b);
  await ensurePoolBrowser({ useSwiftShader });

  const results = [];
  let cursor = 0;
  const worker = async (slot) => {
    await sleep(slot * 300);
    while (cursor < list.length) {
      const w = list[cursor++];
      const r = await openOneInPool(w, { lowPower, useSwiftShader });
      console.log(`Pool #${w}:`, JSON.stringify(r));
      results.push(r);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, (_, idx) => worker(idx)));
  return results;
}

async function reconnectAll({ windows = null, lowPower = 'zero', useSwiftShader = false, concurrency = 8, force = false } = {}) {
  if (!force) {
    const srv = await checkServerAvailable();
    if (!srv.ok) {
      console.log(`[reconnect-all] 游戏服务器暂未恢复 (HTTP ${srv.status}): ${srv.body}`);
      return { ok: false, maintenance: true, ...srv };
    }
  }
  const allWins = fleet.loadAccounts().map((a) => Number(a.window)).sort((a, b) => a - b);
  const list = (windows || allWins).slice();
  const batches = new Set(list.map(proxyBatchForWindow));
  for (const b of batches) await fleet.ensureProxyBridge(b);
  await ensurePoolBrowser({ useSwiftShader });

  // 获取最新 bundle 版本，若某号已经在线且版本一致则只切换分组模式，否则重建隔离上下文热更新到最新版
  let targetVer = null;
  try {
    const m = fs.readFileSync(BUNDLE_PATH, 'utf8').match(/__SC_EXT_VERSION__\s*=\s*['"]([^'"]+)['"]/);
    if (m) targetVer = m[1];
  } catch {}

  let liveIds = new Set();
  try {
    const listRes = await fetch(`http://127.0.0.1:${POOL_PORT}/json/list`, { signal: AbortSignal.timeout(2500) });
    if (listRes.ok) {
      const arr = await listRes.json();
      liveIds = new Set(arr.filter((t) => t.type === 'page').map((t) => t.id));
    }
  } catch {}
  const map = readTargetsMap();

  const results = [];
  let cursor = 0;
  const worker = async (slot) => {
    await sleep(slot * 250);
    while (cursor < list.length) {
      const w = list[cursor++];
      const preset = defaultPresetForWindow(w);
      const entry = map[String(w)];
      let reused = false;
      if (entry?.targetId && liveIds.has(entry.targetId)) {
        try {
          const chk = await evalOnTarget(entry.targetId, `(() => {
            const f = document.querySelector('form.lg-form');
            const authVis = Boolean(f && f.offsetParent !== null);
            const ctx = window.__SC_AP_CTX__;
            const ok = Boolean(window.__SC_REFS__?.game && window.__SC_REFS__?.hud && window.__SC_REFS__?.net && ctx && !authVis);
            if (!ok) return { ok: false };
            const ver = window.__SC_EXT_VERSION__ || null;
            if (${JSON.stringify(targetVer)} && ver !== ${JSON.stringify(targetVer)}) return { ok: false, needUpgrade: true, ver };
            ctx.runtime.config.enabled = true;
            if (ctx.runtime.config.market) ctx.runtime.config.market.undercutPct = 0;
            if (typeof window.__SC_SET_PRESET__ === 'function') window.__SC_SET_PRESET__(${JSON.stringify(preset)});
            if (typeof window.__SC_SET_LOW_POWER__ === 'function') window.__SC_SET_LOW_POWER__(${JSON.stringify(lowPower)});
            return {
              ok: true,
              reused: true,
              ver,
              presetMode: ctx.runtime.config.presetMode,
              lv: ctx.refs.game.shelter?.lv ?? 0,
              day: ctx.refs.game.day ?? 0,
            };
          })()`, 4500);
          if (chk?.ok) {
            console.log(`Pool #${w} (reused):`, JSON.stringify({ window: w, ...chk }));
            results.push({ window: w, ...chk });
            reused = true;
          }
        } catch {}
      }
      if (!reused) {
        const r = await openOneInPool(w, { lowPower, useSwiftShader, presetMode: preset });
        console.log(`Pool #${w} (reconnected):`, JSON.stringify(r));
        results.push(r);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, (_, idx) => worker(idx)));
  return { ok: true, results };
}

module.exports = {
  POOL_PORT,
  POOL_TARGETS_PATH,
  defaultPresetForWindow,
  checkServerAvailable,
  findPoolPid,
  readTargetsMap,
  ensurePoolBrowser,
  stopPoolBrowser,
  evalOnTarget,
  evalOnTargetMux,
  resetMuxPool,
  openOneInPool,
  prefillLoginOnTarget,
  prepareManualLoginInPool,
  captureFrameOnTarget,
  clickOnTarget,
  activateLoggedInTarget,
  closeOneInPool,
  stopAllLegacyBrowsers,
  startPoolAll,
  reconnectAll,
};

if (require.main === module) {
  (async () => {
    const [, , cmd, arg1, arg2] = process.argv;
    try {
      if (cmd === 'migrate-all') {
        const lowPower = arg1 || 'zero';
        const useSwiftShader = arg2 === 'swiftshader';
        console.log(`Stopping 20 legacy standalone Chromes...`);
        await stopAllLegacyBrowsers();
        await stopPoolBrowser();
        await sleep(1500);
        console.log(`Starting 1 unified Chrome pool (lowPower=${lowPower}, metal=${!useSwiftShader})...`);
        await startPoolAll({ lowPower, useSwiftShader });
      } else if (cmd === 'start-all') {
        const lowPower = arg1 || 'zero';
        const useSwiftShader = arg2 === 'swiftshader';
        await startPoolAll({ lowPower, useSwiftShader });
      } else if (cmd === 'reconnect-all') {
        const lowPower = arg1 || 'zero';
        const force = arg2 === '--force';
        const out = await reconnectAll({ lowPower, force });
        if (!out.ok) process.exit(3);
      } else if (cmd === 'open') {
        console.log(JSON.stringify(await openOneInPool(Number(arg1), { lowPower: arg2 || 'zero' })));
      } else if (cmd === 'close') {
        console.log(JSON.stringify(await closeOneInPool(Number(arg1))));
      } else if (cmd === 'stop-pool') {
        console.log(JSON.stringify(await stopPoolBrowser()));
      } else if (cmd === 'status') {
        console.log(JSON.stringify({ poolPid: findPoolPid(), targets: Object.keys(readTargetsMap()).map(Number).sort((a, b) => a - b) }));
      } else {
        console.error('用法: node fleet-pool.js <migrate-all|start-all|reconnect-all|open <n>|close <n>|stop-pool|status>');
        process.exit(2);
      }
    } catch (err) {
      console.error('ERROR:', err.message);
      process.exit(1);
    }
  })();
}
