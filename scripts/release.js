/**
 * 一键构建、全量测试、打包并发布至 GitHub (vectorisvector/suncrown-helper)
 * 用法：node scripts/release.js "本次更新说明"
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execSync } = require('child_process');
const { buildExtension, REPO_SLUG, CDN_ZIP_URL, LATEST_ZIP_URL } = require('./build-extension');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const REPO_URL = `https://github.com/${REPO_SLUG}.git`;

function run(cmd, opts = {}) {
  console.log('$', cmd);
  return execSync(cmd, { stdio: 'inherit', cwd: ROOT, ...opts });
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ver = String(pkg.version);
  const tag = `v${ver}`;
  const notes = process.argv.slice(2).join(' ').trim() || `烈日王城助手 ${tag} 更新`;

  // 1. 构建并运行全量测试与语法检查
  buildExtension();
  run('npm test');
  run('for f in src/*.js scripts/*.js test/*.js dist/*.js; do node -c "$f"; done');

  // 2. 清理旧 zip 并生成版本包 + 固定名 latest 包
  for (const f of fs.readdirSync(ROOT)) {
    if (/^suncrown-helper-.*\.zip$/.test(f)) {
      fs.rmSync(path.join(ROOT, f), { force: true });
    }
  }
  const tmpPack = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-pack-'));
  const stageDir = path.join(tmpPack, 'suncrown-helper');
  fs.cpSync(DIST, stageDir, { recursive: true });
  const verZip = path.join(ROOT, `suncrown-helper-${tag}.zip`);
  const latestZip = path.join(ROOT, 'suncrown-helper-latest.zip');
  execFileSync('zip', ['-rq', verZip, 'suncrown-helper'], { cwd: tmpPack });
  fs.copyFileSync(verZip, latestZip);
  fs.rmSync(tmpPack, { recursive: true, force: true });

  // 3. 推送 version.json + suncrown-helper-latest.zip + README.md 到 GitHub 发布仓库 main 分支（同时供 jsDelivr 国内高速直连）
  const versionObj = {
    version: ver,
    tag,
    releasedAt: new Date().toISOString(),
    notes,
    cdnDownloadUrl: CDN_ZIP_URL,
    downloadUrl: LATEST_ZIP_URL,
    releasePage: `https://github.com/${REPO_SLUG}/releases/latest`
  };
  fs.writeFileSync(path.join(ROOT, 'version.json'), JSON.stringify(versionObj, null, 2) + '\n', 'utf8');

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-repo-'));
  try {
    try {
      execSync(`git clone --depth 1 "${REPO_URL}" "${tmpRepo}"`, { stdio: 'pipe' });
    } catch {
      execSync('git init -b main', { cwd: tmpRepo, stdio: 'pipe' });
      execSync(`git remote add origin "${REPO_URL}"`, { cwd: tmpRepo, stdio: 'pipe' });
    }
    try {
      execSync('git checkout -B main', { cwd: tmpRepo, stdio: 'pipe' });
    } catch {}

    fs.writeFileSync(path.join(tmpRepo, 'version.json'), JSON.stringify(versionObj, null, 2) + '\n', 'utf8');
    fs.copyFileSync(latestZip, path.join(tmpRepo, 'suncrown-helper-latest.zip'));
    fs.writeFileSync(
      path.join(tmpRepo, 'README.md'),
      `# 烈日王城助手 (Suncrown Helper)\n\n当前最新版本：**${tag}**\n\n## 快速安装\n1. 下载最新版（国内 CDN 高速直连）：[suncrown-helper-latest.zip](${CDN_ZIP_URL})\n   （备用 GitHub 直链：[releases/latest](${LATEST_ZIP_URL})）\n2. 解压得到 \`suncrown-helper\` 文件夹并放到固定位置\n3. 打开 Chrome 进入 \`chrome://extensions/\`，开启「开发者模式」，点击「加载未打包的扩展程序」选择该文件夹\n\n## 一键在线更新（免传压缩包 & 免刷新游戏页）\n- 面板顶部出现 \`🆕 发现新版\` 提示后：\n  - **Mac**：双击文件夹里的 \`一键更新.command\`\n  - **Windows**：双击文件夹里的 \`一键更新.bat\`\n- 去 \`chrome://extensions/\` 点一下刷新图标，已打开的游戏页 1 秒内自动免刷新热切换至新版！\n\n## 最近更新 (${tag})\n${notes}\n`,
      'utf8'
    );

    execSync('git add version.json suncrown-helper-latest.zip README.md', { cwd: tmpRepo, stdio: 'pipe' });
    try {
      execSync(`git commit -m "release: ${tag}"`, { cwd: tmpRepo, stdio: 'pipe' });
    } catch {}
    execSync('git push -u origin main --force', { cwd: tmpRepo, stdio: 'inherit' });
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }

  // 立即刷新 jsDelivr 全球 CDN 缓存（CF + Fastly），1 秒生效
  for (const p of ['version.json', 'suncrown-helper-latest.zip']) {
    try {
      execSync(`curl -fsSL --max-time 6 "https://purge.jsdelivr.net/gh/${REPO_SLUG}@main/${p}"`, { stdio: 'pipe' });
    } catch {}
  }

  // 4. 创建或更新 GitHub Release 并上传最新 zip 资产
  let releaseExists = false;
  try {
    execSync(`gh release view "${tag}" -R "${REPO_SLUG}"`, { stdio: 'pipe' });
    releaseExists = true;
  } catch {}

  if (releaseExists) {
    execFileSync('gh', ['release', 'upload', tag, verZip, latestZip, '--clobber', '-R', REPO_SLUG], { stdio: 'inherit' });
    execFileSync('gh', ['release', 'edit', tag, '--notes', notes, '-R', REPO_SLUG], { stdio: 'inherit' });
  } else {
    execFileSync(
      'gh',
      ['release', 'create', tag, verZip, latestZip, '--title', `烈日王城助手 ${tag}`, '--notes', notes, '-R', REPO_SLUG],
      { stdio: 'inherit' }
    );
  }

  console.log(`\n✅ Released ${tag} -> https://github.com/${REPO_SLUG}/releases/tag/${tag}`);
}

main();
