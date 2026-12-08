#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const net = require('net');

const FILE = '/Users/agent/suncrown-helper/upstream-proxies-batch34.txt';
const BASE_PORT = 18020; // index 1..20 -> 18021..18040
const PID_FILE = '/Users/agent/suncrown-helper/proxy-bridge-34.pid';

function loadProxies() {
  if (!fs.existsSync(FILE)) return [];
  return fs
    .readFileSync(FILE, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      if (l.startsWith('http://')) {
        const u = new URL(l);
        const user = decodeURIComponent(u.username || '');
        const pass = decodeURIComponent(u.password || '');
        return {
          host: u.hostname,
          port: Number(u.port || 80),
          auth: user ? Buffer.from(`${user}:${pass}`).toString('base64') : '',
        };
      }
      const [host, port, user, ...rest] = l.split(':');
      const pass = rest.join(':');
      return {
        host,
        port: Number(port),
        auth: user ? Buffer.from(`${user}:${pass}`).toString('base64') : '',
      };
    });
}

if (process.argv.includes('--status')) {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    process.kill(pid, 0);
    process.exit(0);
  } catch {
    process.exit(1);
  }
}

const proxies = loadProxies();
if (!proxies.length) {
  console.error('No batch34 proxies found');
  process.exit(1);
}
fs.writeFileSync(PID_FILE, String(process.pid), { mode: 0o600 });

function startForwarder(listenPort, up) {
  const srv = http.createServer((req, res) => {
    const headers = { ...req.headers };
    if (up.auth) headers['proxy-authorization'] = `Basic ${up.auth}`;
    const uReq = http.request(
      { host: up.host, port: up.port, method: req.method, path: req.url, headers, timeout: 120000 },
      (uRes) => {
        res.writeHead(uRes.statusCode || 502, uRes.headers);
        uRes.pipe(res);
      }
    );
    uReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end('Bad Gateway');
    });
    req.pipe(uReq);
  });

  srv.on('connect', (req, clientSock, head) => {
    const upSock = net.connect(up.port, up.host, () => {
      let connectReq = `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\nProxy-Connection: Keep-Alive\r\n`;
      if (up.auth) connectReq += `Proxy-Authorization: Basic ${up.auth}\r\n`;
      connectReq += '\r\n';
      upSock.write(connectReq);
    });

    let headerBuf = Buffer.alloc(0);
    let established = false;
    upSock.on('data', (chunk) => {
      if (established) return;
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const idx = headerBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const headStr = headerBuf.slice(0, idx).toString('utf8');
      const rest = headerBuf.slice(idx + 4);
      if (/^HTTP\/\d\.\d\s+200\b/.test(headStr)) {
        established = true;
        clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upSock.write(head);
        if (rest.length) clientSock.write(rest);
        upSock.pipe(clientSock);
        clientSock.pipe(upSock);
      } else {
        clientSock.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        clientSock.destroy();
        upSock.destroy();
      }
    });

    const cleanup = () => {
      try { clientSock.destroy(); } catch {}
      try { upSock.destroy(); } catch {}
    };
    upSock.setTimeout(120000, cleanup);
    clientSock.setTimeout(120000, cleanup);
    upSock.on('error', cleanup);
    clientSock.on('error', cleanup);
  });

  srv.listen(listenPort, '127.0.0.1');
}

proxies.forEach((up, idx) => startForwarder(BASE_PORT + idx + 1, up));
console.log(`[proxy-bridge-34] listening on 127.0.0.1:${BASE_PORT + 1}..${BASE_PORT + proxies.length} (${proxies.length} ports)`);
