/**
 * 一键构建可直接在 chrome://extensions 加载的 Manifest V3 扩展目录 (dist/)
 * 同时生成 Mac (一键更新.command) 与 Windows (一键更新.bat) 原地在线一键更新脚本。
 */
const fs = require('fs');
const path = require('path');
const { buildBrowserBundle } = require('../src/bundle-browser');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

const REPO_SLUG = 'vectorisvector/suncrown-helper';
const CDN_ZIP_URL = `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@main/suncrown-helper-latest.zip`;
const FASTLY_ZIP_URL = `https://fastly.jsdelivr.net/gh/${REPO_SLUG}@main/suncrown-helper-latest.zip`;
const LATEST_ZIP_URL = `https://github.com/${REPO_SLUG}/releases/latest/download/suncrown-helper-latest.zip`;
const FEED_URL = `https://cdn.jsdelivr.net/gh/${REPO_SLUG}@main/version.json`;

function writeUpdaters(targetDir, extVersion) {
  const macUpdater = `#!/bin/bash
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
echo "=========================================="
echo "  烈日王城助手 (Suncrown Helper) 一键更新"
echo "=========================================="
echo "正在拉取最新版本（优先国内 CDN 直连）..."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
TS="$(date +%s)"
DOWNLOADED=0
for URL in \
  "${CDN_ZIP_URL}?t=\${TS}" \
  "${FASTLY_ZIP_URL}?t=\${TS}" \
  "${LATEST_ZIP_URL}"; do
  if curl -fsSL --connect-timeout 8 --max-time 25 "$URL" -o "$TMP/latest.zip"; then
    DOWNLOADED=1
    break
  fi
done
if [ "$DOWNLOADED" -ne 1 ]; then
  echo "❌ 所有下载源均超时，请稍后重试"
  read -n 1 -s -r -p "按任意键关闭窗口..."
  exit 1
fi
unzip -oq "$TMP/latest.zip" -d "$TMP/unpack"
SRC_DIR="$TMP/unpack/suncrown-helper"
if [ ! -f "$SRC_DIR/manifest.json" ]; then
  echo "❌ 下载包校验失败，未找到 manifest.json"
  exit 1
fi
cp -R "$SRC_DIR/"* "$DIR/"
chmod +x "$DIR/一键更新.command" 2>/dev/null || true
NEW_VER="$(grep -oE '"version"[[:space:]]*:[[:space:]]*"[^"]+"' "$DIR/manifest.json" | head -1 | cut -d'"' -f4)"
echo ""
echo "✅ 已成功原地更新至 v\${NEW_VER}！"
echo "👉 现在回到 Chrome 打开 chrome://extensions/ 点击刷新图标，"
echo "   游戏页面无需刷新，1 秒内自动免刷新热切换至新版！"
echo ""
read -n 1 -s -r -p "按任意键关闭窗口..."
`;

  const winUpdater = `@echo off
chcp 65001 >nul
setlocal
set "DIR=%~dp0"
echo ==========================================
echo   烈日王城助手 (Suncrown Helper) 一键更新
echo ==========================================
echo 正在拉取最新版本（优先国内 CDN 直连）...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$tmp = Join-Path $env:TEMP ('sc_upd_' + [guid]::NewGuid().ToString('N'));" ^
  "New-Item -ItemType Directory -Path $tmp | Out-Null;" ^
  "$zip = Join-Path $tmp 'latest.zip';" ^
  "$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds();" ^
  "$urls = @('${CDN_ZIP_URL}?t=' + $ts, '${FASTLY_ZIP_URL}?t=' + $ts, '${LATEST_ZIP_URL}');" ^
  "$ok = $false;" ^
  "foreach ($u in $urls) { try { Invoke-WebRequest -Uri $u -OutFile $zip -TimeoutSec 20 -UseBasicParsing; $ok = $true; break } catch {} }" ^
  "if (-not $ok) { throw 'All download mirrors failed'; }" ^
  "Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'unpack') -Force;" ^
  "$src = Join-Path $tmp 'unpack\\suncrown-helper';" ^
  "if (!(Test-Path (Join-Path $src 'manifest.json'))) { throw 'Missing manifest.json'; }" ^
  "Copy-Item -Path (Join-Path $src '*') -Destination '%DIR%' -Recurse -Force;" ^
  "$ver = (Get-Content (Join-Path '%DIR%' 'manifest.json') -Raw | ConvertFrom-Json).version;" ^
  "Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "Write-Host '';" ^
  "Write-Host ('[OK] 已成功原地更新至 v' + $ver + '！') -ForegroundColor Green;" ^
  "Write-Host '现在回到 Chrome 打开 chrome://extensions/ 点击刷新图标即可免刷新热生效！' -ForegroundColor Yellow"
if errorlevel 1 (
  echo.
  echo [失败] 下载失败，请检查网络或访问 https://github.com/${REPO_SLUG}/releases/latest 手动下载。
)
echo.
pause
`;

  const readmeTxt = `烈日王城智能助手 (Suncrown Helper) v${extVersion}

【首次安装方法】
1. 解压得到 suncrown-helper 文件夹（放到固定位置不要删）
2. 打开 Chrome 地址栏输入 chrome://extensions/ 回车
3. 打开右上角「开发者模式」
4. 点击左上角「加载未打包的扩展程序」，选择 suncrown-helper 文件夹
5. 打开游戏 https://suncrown.tapegame.org/，右侧出现暗金面板（显示 v${extVersion}），按 F8 或 Alt+P 启动

【在线一键更新（朋友无需再找人传压缩包！）】
- 扩展会自动在线检查新版本，有新版时面板顶部亮出「🆕 发现新版」提示条
- Mac 用户：双击文件夹里的「一键更新.command」（首次若提示权限，右键 -> 打开）
- Windows 用户：双击文件夹里的「一键更新.bat」
- 更新完成后，去 chrome://extensions/ 点一下扩展卡片的刷新图标，
  已打开的游戏页无需刷新、不掉线、不丢战局，1 秒内自动免刷新热切换至新版！

发布主页：https://github.com/${REPO_SLUG}/releases/latest
`;

  const macPath = path.join(targetDir, '一键更新.command');
  fs.writeFileSync(macPath, macUpdater, 'utf8');
  fs.chmodSync(macPath, 0o755);
  fs.writeFileSync(path.join(targetDir, '一键更新.bat'), winUpdater.replace(/\n/g, '\r\n'), 'utf8');
  fs.writeFileSync(path.join(targetDir, 'README.txt'), readmeTxt, 'utf8');
}

function buildExtension() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const extVersion = String(pkg.version || '4.2.0');

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  // 1. 生成 MAIN 世界同步包（注入 package.json 统一版本号）
  buildBrowserBundle(SRC, path.join(DIST, 'main.bundle.js'), extVersion);

  // 2. 复制 ISOLATED 桥接与 Background 脚本
  fs.copyFileSync(path.join(SRC, 'content-bridge.js'), path.join(DIST, 'content-bridge.js'));
  fs.copyFileSync(path.join(SRC, 'background.js'), path.join(DIST, 'background.js'));

  // 3. 复制图标
  const iconsSrc = path.join(ROOT, 'icons');
  const iconsDist = path.join(DIST, 'icons');
  if (fs.existsSync(iconsSrc)) {
    fs.mkdirSync(iconsDist, { recursive: true });
    for (const file of fs.readdirSync(iconsSrc)) {
      if (file.endsWith('.png')) {
        fs.copyFileSync(path.join(iconsSrc, file), path.join(iconsDist, file));
      }
    }
  }

  // 4. 生成 MV3 manifest.json（含 scripting 零刷新热更 + alarms 在线更新检查）
  const manifest = {
    manifest_version: 3,
    name: '烈日王城助手 (Suncrown Helper)',
    version: extVersion,
    description:
      '烈日王城 (Suncrown) 本地合规自动化辅助：全局 A* 寻路、无缝切图、营地一站式办理、智能高战配兵、每日最远商队与在线更新提醒。',
    permissions: ['storage', 'scripting', 'alarms'],
    host_permissions: [
      'https://suncrown.tapegame.org/*',
      `https://cdn.jsdelivr.net/gh/${REPO_SLUG}*`,
      `https://fastly.jsdelivr.net/gh/${REPO_SLUG}*`,
      `https://raw.githubusercontent.com/${REPO_SLUG}/*`
    ],
    icons: {
      16: 'icons/icon16.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png'
    },
    action: {
      default_title: '展开/收起 烈日王城助手',
      default_icon: {
        16: 'icons/icon16.png',
        48: 'icons/icon48.png',
        128: 'icons/icon128.png'
      }
    },
    background: {
      service_worker: 'background.js'
    },
    content_scripts: [
      {
        matches: ['https://suncrown.tapegame.org/*'],
        js: ['main.bundle.js'],
        run_at: 'document_start',
        world: 'MAIN'
      },
      {
        matches: ['https://suncrown.tapegame.org/*'],
        js: ['content-bridge.js'],
        run_at: 'document_idle',
        world: 'ISOLATED'
      }
    ]
  };

  fs.writeFileSync(path.join(DIST, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  // 5. 生成 Mac / Windows 一键更新脚本与说明文件
  writeUpdaters(DIST, extVersion);

  console.log('Extension built successfully at:', DIST);
}

if (require.main === module) {
  buildExtension();
}

module.exports = { buildExtension, writeUpdaters, REPO_SLUG, CDN_ZIP_URL, FASTLY_ZIP_URL, LATEST_ZIP_URL, FEED_URL };
