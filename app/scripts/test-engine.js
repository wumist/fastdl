'use strict';

/**
 * 引擎自测：本地起一个支持 Range 的 HTTP 服务，验证
 * 1) 多连接分片下载完整性（SHA-256 对比）
 * 2) 暂停 / 恢复后断点续传不丢数据
 * 3) 队列并发上限
 * 运行：node scripts/test-engine.js
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Engine } = require('../electron/engine/engine');

const SIZE = 12 * 1024 * 1024; // 12MB
const BUF = crypto.randomBytes(SIZE);
const SHA = crypto.createHash('sha256').update(BUF).digest('hex');

function startServer() {
  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : SIZE - 1;
      if (start >= SIZE) {
        res.writeHead(416, { 'content-range': `bytes */${SIZE}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': end - start + 1,
        'content-range': `bytes ${start}-${end}/${SIZE}`,
        'accept-ranges': 'bytes',
        'content-disposition': 'attachment; filename="test-payload.bin"',
      });
      // 分块慢速写出，便于观察进度与暂停
      let pos = start;
      const chunk = 256 * 1024;
      const tick = () => {
        if (pos > end || res.destroyed) return res.end();
        const to = Math.min(end, pos + chunk - 1);
        res.write(BUF.subarray(pos, to + 1));
        pos = to + 1;
        setTimeout(tick, 12);
      };
      tick();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': SIZE,
      'accept-ranges': 'bytes',
      'content-disposition': 'attachment; filename="test-payload.bin"',
    });
    res.end(BUF);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function waitFor(predicate, timeout = 60000, interval = 100) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const v = predicate();
      if (v) {
        clearInterval(timer);
        resolve(v);
      } else if (Date.now() - start > timeout) {
        clearInterval(timer);
        reject(new Error('等待超时'));
      }
    }, interval);
  });
}

async function sha256(file) {
  return crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
}

(async () => {
  const server = await startServer();
  const port = server.address().port;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fastdl-test-'));
  const engine = new Engine({ dataDir: path.join(dir, 'state'), settings: { defaultDir: dir, maxConcurrent: 1, connections: 4 } });
  await engine.init();

  const url = `http://127.0.0.1:${port}/payload.bin`;
  const results = [];

  // --- 用例 1：完整下载 + 校验 ---
  const t1 = await engine.add({ url, dir, connections: 4 });
  await waitFor(() => engine.get(t1.id)?.status === 'complete' || engine.get(t1.id)?.status === 'error');
  const r1 = engine.get(t1.id);
  const h1 = await sha256(r1.savePath);
  results.push(['完整下载', r1.status === 'complete' && h1 === SHA, `status=${r1.status} bytes=${r1.downloadedBytes} hash=${h1 === SHA ? 'ok' : 'mismatch'}`]);

  // --- 用例 2：暂停后续传 ---
  const t2 = await engine.add({ url, dir, connections: 4 });
  await waitFor(() => (engine.get(t2.id)?.downloadedBytes || 0) > SIZE * 0.25);
  engine.pause(t2.id);
  await new Promise((r) => setTimeout(r, 600));
  const paused = engine.get(t2.id);
  const bytesAtPause = paused.downloadedBytes;
  engine.resume(t2.id);
  await waitFor(() => engine.get(t2.id)?.status === 'complete' || engine.get(t2.id)?.status === 'error', 90000);
  const r2 = engine.get(t2.id);
  const h2 = await sha256(r2.savePath);
  results.push([
    '暂停续传',
    r2.status === 'complete' && h2 === SHA && bytesAtPause > 0 && bytesAtPause < SIZE,
    `pauseAt=${(bytesAtPause / 1024 / 1024).toFixed(2)}MB status=${r2.status} hash=${h2 === SHA ? 'ok' : 'mismatch'}`,
  ]);

  // --- 用例 3：并发上限 ---
  engine.applySettings({ maxConcurrent: 2 });
  const t3 = await engine.add({ url, dir, connections: 2 });
  const t4 = await engine.add({ url, dir, connections: 2 });
  await waitFor(() => engine.get(t3.id)?.status === 'downloading' || engine.get(t4.id)?.status === 'downloading');
  const s = engine.stats();
  results.push(['并发上限', s.active <= 2, `active=${s.active} waiting=${s.waiting}`]);

  // --- 用例 4：重启后恢复为暂停 ---
  engine.dispose();
  const engine2 = new Engine({ dataDir: path.join(dir, 'state'), settings: { defaultDir: dir, maxConcurrent: 1, connections: 4 } });
  await engine2.init();
  const restored = engine2.snapshot().filter((t) => t.status === 'paused').length;
  results.push(['重启恢复', engine2.snapshot().length >= 3, `任务数=${engine2.snapshot().length} 已暂停=${restored}`]);
  engine2.dispose();

  server.close();

  let failed = 0;
  for (const [name, ok, detail] of results) {
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  }
  console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => {
  console.error('测试异常', err);
  process.exit(1);
});
