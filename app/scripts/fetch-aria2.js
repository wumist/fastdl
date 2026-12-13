#!/usr/bin/env node
'use strict';

/**
 * 下载 aria2c 内核到 app/bin/（构建/打包前执行，二进制不入库）
 * 用法：node scripts/fetch-aria2.js [win|linux|mac]
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const VER = '1.37.0';
const TARGETS = {
  win: {
    url: `https://github.com/aria2/aria2/releases/download/release-${VER}/aria2-${VER}-win-64bit-build1.zip`,
    out: 'aria2c.exe',
    pick: (p) => /aria2c\.exe$/i.test(p),
    kind: 'zip',
  },
  linux: {
    url: `https://github.com/aria2/aria2/releases/download/release-${VER}/aria2-${VER}.tar.gz`,
    out: 'aria2c-linux',
    pick: () => false,
    kind: 'src', // Linux 无官方二进制，需自行编译或装包管理器版本
  },
};

const which = (process.argv[2] || (process.platform === 'win32' ? 'win' : 'linux')).toLowerCase();
const t = TARGETS[which];
if (!t) {
  console.error(`不支持的平台：${which}`);
  process.exit(1);
}

const binDir = path.join(__dirname, '..', 'bin');
fs.mkdirSync(binDir, { recursive: true });
const outPath = path.join(binDir, t.out);
if (fs.existsSync(outPath)) {
  console.log(`已存在：${outPath}`);
  process.exit(0);
}

if (t.kind === 'src') {
  console.log('Linux/macOS 请用包管理器安装 aria2（apt install aria2 / brew install aria2），');
  console.log('应用会自动从 PATH 找 aria2c；或自行编译后放到 app/bin/aria2c-linux。');
  process.exit(0);
}

const tmp = path.join(binDir, `aria2-${VER}.zip`);
console.log(`下载 ${t.url}`);

function download(url, dest, redirect = 0) {
  return new Promise((resolve, reject) => {
    if (redirect > 6) return reject(new Error('重定向次数过多'));
    https
      .get(url, { headers: { 'user-agent': 'FastDL-build' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(download(res.headers.location, dest, redirect + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const ws = fs.createWriteStream(dest);
        res.pipe(ws);
        ws.on('finish', () => ws.close(() => resolve(dest)));
        ws.on('error', reject);
      })
      .on('error', reject);
  });
}

(async () => {
  await download(t.url, tmp);
  const dir = path.join(binDir, '_unzip');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // 优先 unzip，其次 bsdtar（Windows 10+ 的 tar 支持 zip）
  try {
    execFileSync('unzip', ['-oq', tmp, '-d', dir], { stdio: 'inherit' });
  } catch {
    execFileSync('tar', ['-xf', tmp, '-C', dir], { stdio: 'inherit' });
  }
  const found = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (t.pick(p)) found.push(p);
    }
  })(dir);
  if (!found.length) throw new Error('压缩包里没找到 aria2c.exe');
  fs.copyFileSync(found[0], outPath);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(tmp, { force: true });
  console.log(`已就绪：${outPath}`);
})().catch((err) => {
  console.error('失败：', err.message);
  process.exit(1);
});
