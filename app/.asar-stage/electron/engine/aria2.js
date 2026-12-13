'use strict';

/**
 * aria2c 旁挂内核（JSON-RPC）。
 * 只负责 BT / 磁力 / 种子，HTTP 下载仍走自研引擎。
 */

const { spawn } = require('child_process');

// 默认公共 tracker：磁力链接常因 DHT（UDP）被墙/被防火墙挡住拿不到元数据，
// 补一批 HTTP(S) tracker 能显著提高首次解析成功率；用户磁力里自带的 tracker 仍会一起用。
const DEFAULT_TRACKERS = [
  'http://tracker.openbittorrent.com:80/announce',
  'https://tracker.gbitt.info:443/announce',
  'https://tracker.tamersunion.org:443/announce',
  'http://tracker.bt4g.com:2095/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://explodie.org:6969/announce',
].join(',');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function findBin() {
  const exe = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c';
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', exe));
  candidates.push(path.join(__dirname, '..', '..', 'bin', exe));
  candidates.push(path.join(__dirname, '..', '..', 'bin', process.platform === 'win32' ? 'aria2c.exe' : 'aria2c-linux'));
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return exe; // 交给 PATH
}

class Aria2Sidecar {
  constructor({ dataDir, onLog } = {}) {
    this.bin = findBin();
    this.dataDir = dataDir;
    this.onLog = onLog || (() => {});
    this.secret = crypto.randomBytes(16).toString('hex');
    this.port = 0;
    this.proc = null;
    this.ready = false;
    this.starting = null;
    this.seq = 0;
    this.stderrTail = '';
  }

  get available() {
    try {
      if (this.bin.includes(path.sep) || this.bin.includes('/')) return fs.existsSync(this.bin);
      return true; // PATH 里的，交给 spawn 报错
    } catch {
      return false;
    }
  }

  async start() {
    if (this.ready) return true;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async _start() {
    if (!this.available) {
      throw new Error(`未找到 BT 内核 aria2c（期望路径 ${this.bin}）`);
    }
    this.port = 16800 + Math.floor(Math.random() * 400);
    const args = [
      '--enable-rpc=true',
      `--rpc-listen-port=${this.port}`,
      '--rpc-listen-all=false',
      `--rpc-secret=${this.secret}`,
      '--rpc-max-request-size=16M',
      '--continue=true',
      '--dir=' + this.dataDir,
      '--seed-time=0',
      '--bt-save-metadata=true',
      '--bt-remove-unselected-file=false',
      '--file-allocation=none',
      '--auto-file-renaming=false',
      '--allow-overwrite=false',
      '--max-concurrent-downloads=3',
      '--enable-dht=true',
      `--dht-listen-port=${10000 + Math.floor(Math.random() * 40000)}`,
      '--enable-dht6=false',
      '--bt-enable-lpd=true',
      '--follow-torrent=mem',
      '--summary-interval=0',
      '--console-log-level=warn',
      '--quiet=true',
      '--no-conf=true',
    ];

    this.proc = spawn(this.bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc.on('error', (err) => {
      this.onLog('error', { message: `BT 内核启动失败：${err.message}` });
    });
    this.proc.stderr.on('data', (buf) => {
      const text = buf.toString();
      this.stderrTail = (this.stderrTail + text).slice(-4000);
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        if (/error|failed|exception/i.test(t)) this.onLog('warn', { message: `BT 内核：${t}` });
      }
    });
    this.proc.on('exit', (code) => {
      this.ready = false;
      if (code !== 0 && code !== null) {
        this.onLog('warn', { message: `BT 内核退出，code=${code}` });
      }
    });

    // 等 RPC 起来
    const deadline = Date.now() + 15000;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const v = await this.call('aria2.getVersion', [], 1500);
        this.version = v && v.version;
        this.ready = true;
        return true;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    throw new Error(`BT 内核 RPC 未就绪：${lastErr ? lastErr.message : '超时'}`);
  }

  call(method, params = [], timeout = 15000) {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: `fastdl-${++this.seq}`,
      method,
      params: [`token:${this.secret}`, ...params],
    });
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: this.port,
          path: '/jsonrpc',
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
          timeout,
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            data += c;
          });
          res.on('end', () => {
            try {
              const json = JSON.parse(data);
              if (json.error) {
                const e = new Error(json.error.message || 'aria2 RPC 错误');
                e.code = json.error.code;
                reject(e);
              } else {
                resolve(json.result);
              }
            } catch (err) {
              reject(new Error(`BT 内核返回无法解析：${err.message}`));
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('BT 内核响应超时')));
      req.on('error', reject);
      req.end(body);
    });
  }

  async stop() {
    const proc = this.proc;
    this.proc = null;
    const wasReady = this.ready;
    this.ready = false;
    if (!proc) return;
    if (wasReady) {
      try {
        await this.call('aria2.shutdown', [], 2500);
      } catch {
        /* 内核可能已经退出 */
      }
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          /* ignore */
        }
        if (process.platform === 'win32' && proc.pid) {
          // Windows 上偶尔杀不掉子进程树，补一刀
          try {
            require('child_process').execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F']);
          } catch {
            /* ignore */
          }
        }
        resolve();
      }, 800);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

module.exports = { Aria2Sidecar, findBin, DEFAULT_TRACKERS };
