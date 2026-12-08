/**
 * 浏览器 MAIN 世界单文件打包器
 * 将 formulas.js + planner.js + autopilot.js 合并为在 document_start 同步执行的 main.bundle.js，
 * 确保在游戏本体模块执行前完成只读 Object.assign 钩子挂载。
 */
const fs = require('fs');
const path = require('path');

function buildBrowserBundle(srcDir = path.join(__dirname), outFile, extVersion) {
  let ver = extVersion;
  if (!ver) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(srcDir, '../package.json'), 'utf8'));
      ver = pkg.version;
    } catch {}
  }
  ver = ver || '4.0.0';

  const parts = ['formulas.js', 'nav.js', 'planner.js', 'autopilot.js'].map((name) => {
    const full = path.join(srcDir, name);
    return `// === ${name} ===\n` + fs.readFileSync(full, 'utf8');
  });

  const header = `'use strict';\nglobalThis.__SC_EXT_VERSION__ = ${JSON.stringify(ver)};\n`;
  const footer = `\n// === Boot Autopilot ===\n;(function () {\n  if (typeof globalThis !== 'undefined' && globalThis.__SC_AUTOPILOT__) {\n    globalThis.__SC_AUTOPILOT__.startBrowserAutopilot();\n  }\n})();\n`;
  const bundle = header + parts.join('\n\n') + footer;

  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, bundle, 'utf8');
  }
  return bundle;
}

module.exports = { buildBrowserBundle };

if (require.main === module) {
  const out = path.resolve(__dirname, '../dist/main.bundle.js');
  buildBrowserBundle(__dirname, out);
  console.log('Built browser bundle:', out);
}
