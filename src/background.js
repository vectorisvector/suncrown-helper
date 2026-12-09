/**
 * Suncrown (烈日王城) MV3 Background Service Worker
 * 1) 扩展更新/刷新时自动向已打开的游戏标签页热注入最新脚本（免刷新游戏页面，不掉线不丢战局）；
 * 2) 多源并行竞速（jsDelivr CF / Fastly / GitHub Raw）检查 version.json，国内免梯子秒检更新；
 * 3) 点击插件图标时展开/收起当前游戏标签页的控制面板；若未打开游戏则自动打开。
 */
const TARGET_URL = 'https://suncrown.tapegame.org/';
const TARGET_PATTERN = 'https://suncrown.tapegame.org/*';
const REPO_SLUG = 'vectorisvector/suncrown-helper';
const UPDATE_FEEDS = [
  `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@main/version.json`,
  `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@main/version.json`,
  `https://raw.githubusercontent.com/${REPO_SLUG}/main/version.json`
];
const RELEASE_PAGE_FALLBACK = `https://github.com/${REPO_SLUG}/releases/latest`;
const ALLOWED_URL_PREFIXES = [
  `https://github.com/${REPO_SLUG}/`,
  `https://cdn.jsdelivr.net/gh/${REPO_SLUG}`,
  `https://fastly.jsdelivr.net/gh/${REPO_SLUG}`
];
const UPDATE_STORAGE_KEY = 'sc_update_info_v1';
const UPDATE_ALARM_NAME = 'sc_check_update';

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !data.version) throw new Error('invalid payload');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function broadcastToGameTabs(message) {
  try {
    const tabs = await chrome.tabs.query({ url: TARGET_PATTERN });
    for (const tab of tabs) {
      if (tab && tab.id != null) {
        chrome.tabs.sendMessage(tab.id, message, () => {
          void chrome.runtime.lastError;
        });
      }
    }
  } catch {}
}

async function checkForUpdates(manual = false) {
  const localVersion = chrome.runtime.getManifest().version || '0.0.0';
  try {
    // 三源并行竞速，哪个通道先返回有效 version.json 立刻采用（国内 0.3s 秒开）
    const data = await Promise.any(UPDATE_FEEDS.map((u) => fetchJsonWithTimeout(u, 6000)));
    const remoteVersion = String(data.version || localVersion);
    const hasUpdate = compareSemver(remoteVersion, localVersion) > 0;
    const info = {
      ok: true,
      manual,
      localVersion,
      remoteVersion,
      hasUpdate,
      notes: String(data.notes || ''),
      releasedAt: String(data.releasedAt || ''),
      downloadUrl: String(data.cdnDownloadUrl || data.downloadUrl || RELEASE_PAGE_FALLBACK),
      releasePage: String(data.releasePage || RELEASE_PAGE_FALLBACK),
      checkedAt: Date.now()
    };
    await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: info });
    await broadcastToGameTabs({ type: 'SC_UPDATE_INFO', info });
    return info;
  } catch (err) {
    const errMsg = err?.errors?.[0]?.message || err?.message || 'network';
    const info = {
      ok: false,
      manual,
      localVersion,
      remoteVersion: localVersion,
      hasUpdate: false,
      error: errMsg,
      checkedAt: Date.now()
    };
    if (manual) {
      await broadcastToGameTabs({ type: 'SC_UPDATE_INFO', info });
    }
    return info;
  }
}

async function hotReloadTab(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-bridge.js'],
      world: 'ISOLATED'
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['main.bundle.js'],
      world: 'MAIN'
    });
    return true;
  } catch {
    return false;
  }
}

async function hotReloadAllGameTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: TARGET_PATTERN });
    for (const tab of tabs) {
      if (tab && tab.id != null) {
        await hotReloadTab(tab.id);
      }
    }
  } catch {}
}

function ensureUpdateAlarm() {
  try {
    chrome.alarms?.create(UPDATE_ALARM_NAME, { periodInMinutes: 15 });
  } catch {}
}

chrome.runtime.onInstalled.addListener(async () => {
  ensureUpdateAlarm();
  await hotReloadAllGameTabs();
  checkForUpdates(false);
});

chrome.runtime.onStartup.addListener(() => {
  ensureUpdateAlarm();
  checkForUpdates(false);
});

// 支持由本地监控台触发 chrome.runtime.reload() 后自动免刷新热注入最新脚本到大号标签页
chrome.storage.local.get('sc_pending_hot_reload', async (res) => {
  if (chrome.runtime.lastError || !res?.sc_pending_hot_reload) return;
  try {
    await chrome.storage.local.remove('sc_pending_hot_reload');
    await hotReloadAllGameTabs();
  } catch {}
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm?.name === UPDATE_ALARM_NAME) {
    checkForUpdates(false);
  }
});

const LAN_REPORT_RE = /^https?:\/\/(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?\/api\/(report|boss\/(sync|claim|release))$/i;

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === 'SC_CHECK_UPDATE') {
    checkForUpdates(Boolean(msg.manual)).then((info) => sendResponse(info));
    return true;
  }
  if (msg.type === 'SC_OPEN_URL' && typeof msg.url === 'string' && ALLOWED_URL_PREFIXES.some((p) => msg.url.startsWith(p))) {
    chrome.tabs.create({ url: msg.url });
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'SC_BOSS_BROKER' && typeof msg.url === 'string' && LAN_REPORT_RE.test(msg.url.trim())) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    fetch(msg.url.trim(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(msg.payload || {}),
      signal: ctrl.signal
    })
      .then((r) => r.json())
      .then((data) => {
        clearTimeout(timer);
        sendResponse({ ok: true, data });
      })
      .catch((err) => {
        clearTimeout(timer);
        sendResponse({ ok: false, error: err?.message || 'net_err' });
      });
    return true;
  }
  if (msg.type === 'SC_MONITOR_REPORT' && typeof msg.url === 'string' && LAN_REPORT_RE.test(msg.url.trim())) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    fetch(msg.url.trim(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(msg.payload || {}),
      signal: ctrl.signal
    })
      .then((r) => r.json())
      .then((data) => {
        clearTimeout(timer);
        const cmds = Array.isArray(data?.commands) ? data.commands : [];
        const wantsReload = cmds.some((c) => c && c.action === 'reloadExtension');
        const passCmds = cmds.filter((c) => c && c.action !== 'reloadExtension');
        sendResponse({ ok: true, commands: passCmds });
        if (wantsReload) {
          chrome.storage.local.set({ sc_pending_hot_reload: true }, () => {
            setTimeout(() => {
              try {
                chrome.runtime.reload();
              } catch {}
            }, 150);
          });
        }
      })
      .catch((err) => {
        clearTimeout(timer);
        sendResponse({ ok: false, error: err?.message || 'net_err' });
      });
    return true;
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  const sendToggleOrHotReload = async (tabId) => {
    chrome.tabs.sendMessage(tabId, { type: 'SC_TOGGLE_SIDEBAR' }, async () => {
      if (chrome.runtime.lastError) {
        await hotReloadTab(tabId);
      }
    });
  };

  if (tab && tab.id && tab.url && tab.url.startsWith(TARGET_URL)) {
    await sendToggleOrHotReload(tab.id);
    return;
  }

  const tabs = await chrome.tabs.query({ url: TARGET_PATTERN });
  if (tabs.length > 0) {
    const t = tabs[0];
    await chrome.tabs.update(t.id, { active: true });
    if (t.windowId != null) await chrome.windows.update(t.windowId, { focused: true });
    await sendToggleOrHotReload(t.id);
  } else {
    await chrome.tabs.create({ url: TARGET_URL });
  }
});
