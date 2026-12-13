'use strict';

/**
 * 联调用的本地测试源：支持 Range，按连接限速，便于观察分片与进度。
 * 用法：node scripts/serve-test.js [port] [sizeMB]
 */

const http = require('node:http');

const port = Number(process.argv[2] || 18080);
const SIZE = Number(process.argv[3] || 300) * 1024 * 1024;
const RATE = 4 * 1024 * 1024; // 每连接 4MB/s

http
  .createServer((req, res) => {
    const range = req.headers.range;
    let start = 0;
    let end = SIZE - 1;
    let status = 200;
    const headers = {
      'content-type': 'application/octet-stream',
      'accept-ranges': 'bytes',
      'content-disposition': 'attachment; filename="demo-big-file.iso"',
    };

    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        start = Number(m[1]);
        if (m[2]) end = Number(m[2]);
        if (start >= SIZE) {
          res.writeHead(416, { 'content-range': `bytes */${SIZE}` });
          res.end();
          return;
        }
        status = 206;
        headers['content-range'] = `bytes ${start}-${end}/${SIZE}`;
      }
    }

    headers['content-length'] = end - start + 1;
    res.writeHead(status, headers);

    let pos = start;
    const step = 256 * 1024;
    const tick = () => {
      if (res.destroyed || pos > end) return res.end();
      const to = Math.min(end, pos + step - 1);
      res.write(Buffer.alloc(to - pos + 1, 0));
      pos = to + 1;
      setTimeout(tick, (step / RATE) * 1000);
    };
    tick();
  })
  .listen(port, '127.0.0.1', () => {
    console.log(`test source ready: http://127.0.0.1:${port}/demo-big-file.iso (${SIZE / 1024 / 1024}MB)`);
  });
