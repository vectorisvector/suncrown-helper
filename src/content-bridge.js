/**
 * Suncrown (烈日王城) 隔离环境桥接脚本 (world: "ISOLATED")
 * 负责 chrome.storage.local 配置持久化、在线更新通知转发、插件图标点击转发，以及零刷新热更新重连。
 */
(() => {
  'use strict';

  // 若先前已有旧版桥接监听，热重载时先卸载旧监听，防止重复响应
  if (typeof window.__SC_BRIDGE_DISPOSE__ === 'function') {
    try {
      window.__SC_BRIDGE_DISPOSE__();
    } catch {}
  }

  const STORAGE_KEY = 'sc_helper_cfg_v2';
  const UPDATE_STORAGE_KEY = 'sc_update_info_v1';
  const BRIDGE_REQ = 'SC_BRIDGE_TO_MAIN';
  const BRIDGE_RES = 'SC_MAIN_TO_BRIDGE';
  const MIN_SAVE_VER = 30;

  function sendToMain(payload) {
    try {
      window.postMessage({ source: BRIDGE_REQ, ...payload }, window.location.origin);
    } catch {}
  }

  function loadAndPushConfig() {
    try {
      chrome.storage.local.get([STORAGE_KEY, UPDATE_STORAGE_KEY], (data) => {
        if (chrome.runtime.lastError) return;
        if (data && data[STORAGE_KEY]) {
          sendToMain({ type: 'LOAD_CFG', config: data[STORAGE_KEY] });
        }
        if (data && data[UPDATE_STORAGE_KEY]) {
          sendToMain({ type: 'UPDATE_INFO', info: data[UPDATE_STORAGE_KEY] });
        }
      });
    } catch {}
  }

  const onWindowMessage = (ev) => {
    if (ev.origin !== window.location.origin) return;
    const msg = ev.data;
    if (!msg || msg.source !== BRIDGE_RES) return;

    if (msg.type === 'REQUEST_CFG') {
      loadAndPushConfig();
    } else if (msg.type === 'SAVE_CFG' && msg.config) {
      // 忽略从更早无卸载钩子的旧上下文发出的过期配置写回
      if ((Number(msg.config.version) || 0) < MIN_SAVE_VER) return;
      try {
        chrome.storage.local.set({ [STORAGE_KEY]: msg.config });
      } catch {}
    } else if (msg.type === 'CHECK_UPDATE') {
      try {
        chrome.runtime.sendMessage({ type: 'SC_CHECK_UPDATE', manual: Boolean(msg.manual) }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
    } else if (msg.type === 'OPEN_URL' && typeof msg.url === 'string') {
      try {
        chrome.runtime.sendMessage({ type: 'SC_OPEN_URL', url: msg.url }, () => {
          void chrome.runtime.lastError;
        });
      } catch {}
    } else if (msg.type === 'MONITOR_REPORT' && typeof msg.url === 'string' && msg.payload) {
      try {
        chrome.runtime.sendMessage({ type: 'SC_MONITOR_REPORT', url: msg.url, payload: msg.payload }, (res) => {
          if (chrome.runtime.lastError) return;
          if (res && Array.isArray(res.commands) && res.commands.length) {
            sendToMain({ type: 'MONITOR_COMMANDS', commands: res.commands });
          }
        });
      } catch {}
    } else if (msg.type === 'BOSS_BROKER' && typeof msg.url === 'string' && msg.reqId != null) {
      try {
        chrome.runtime.sendMessage({ type: 'SC_BOSS_BROKER', url: msg.url, payload: msg.payload || {} }, (res) => {
          if (chrome.runtime.lastError) {
            sendToMain({ type: 'BOSS_BROKER_RES', reqId: msg.reqId, ok: false });
            return;
          }
          sendToMain({ type: 'BOSS_BROKER_RES', reqId: msg.reqId, ok: Boolean(res?.ok), data: res?.data || null });
        });
      } catch {
        sendToMain({ type: 'BOSS_BROKER_RES', reqId: msg.reqId, ok: false });
      }
    }
  };

  const onRuntimeMessage = (msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'SC_TOGGLE_SIDEBAR') {
      sendToMain({ type: 'TOGGLE_UI' });
      sendResponse({ ok: true });
    } else if (msg.type === 'SC_UPDATE_INFO' && msg.info) {
      sendToMain({ type: 'UPDATE_INFO', info: msg.info });
      sendResponse({ ok: true });
    }
  };

  window.addEventListener('message', onWindowMessage);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  window.__SC_BRIDGE_DISPOSE__ = () => {
    window.removeEventListener('message', onWindowMessage);
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {}
  };

  // 初始/热更新后主动同步一次配置与版本信息
  loadAndPushConfig();
})();
