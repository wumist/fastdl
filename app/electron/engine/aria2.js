'use strict';

/**
 * aria2c 旁挂内核（JSON-RPC）。
 * 只负责 BT / 磁力 / 种子，HTTP 下载仍走自研引擎。
 */

const { spawn } = require('child_process');

// 内置公共 tracker 兜底列表：磁力链接常因 DHT（UDP）被墙/被防火墙挡住拿不到元数据，
// 补一批 HTTP(S)/UDP tracker 能显著提高首次解析成功率；用户磁力里自带的 tracker 仍会一起用。
const FALLBACK_TRACKERS = [
  'https://tracker.gbitt.info:443/announce',
  'https://tracker.tamersunion.org:443/announce',
  'https://tr.burnbit.eu/announce',
  'https://tracker.zhuqiy.com/announce',
  'https://tracker.qu.ax:443/announce',
  'https://tracker.fnix.net:443/announce',
  'https://tracker.7476.top:443/announce',
  'https://open.acgtracker.com:1096/announce',
  'https://tracker.yemekyedim.com/announce',
  'https://tracker.moeking.me/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'http://tracker.bt4g.com:2095/announce',
  'http://tracker.renfei.net:8080/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://open.stealth.si:80/announce',
];

/** 兼容旧导出：内置列表拼成 aria2 的 bt-tracker 参数格式 */
const DEFAULT_TRACKERS = FALLBACK_TRACKERS.join(',');

// 在线 tracker 列表（ngosang/trackerslist 每日更新），多源回退；取不到就用内置兜底
const TRACKER_SOURCES = [
  'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt',
  'https://cdn.jsdelivr.net/gh/ngosang/trackerslist@master/trackers_best.txt',
  'https://raw.gitmirror.com/ngosang/trackerslist/master/trackers_best.txt',
  'https://gh-proxy.com/https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt',
];

let trackerCache = null;
let trackerCacheAt = 0;

function httpGetText(url, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? require('https') : http;
    const req = mod.get(
      url,
      {
        timeout,
        headers: {
          'user-agent': 'FastDL/0.3 (+https://fastdl.app)',
          accept: 'text/plain,*/*',
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          if (buf.length > 256 * 1024) req.destroy();
        });
        res.on('end', () => resolve(buf));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

/**
 * 取一份可用的 tracker 列表（逗号分隔字符串）。
 * 顺序：内存缓存 → 磁盘缓存（12h 内）→ 在线列表 → 内置兜底。
 */
async function getTrackerList({ cacheFile = null, maxAge = 12 * 3600 * 1000 } = {}) {
  const now = Date.now();
  if (trackerCache && now - trackerCacheAt < maxAge) return trackerCache;

  if (cacheFile) {
    try {
      const stat = fs.statSync(cacheFile);
      if (now - stat.mtimeMs < maxAge) {
        const text = fs.readFileSync(cacheFile, 'utf8').trim();
        if (text.length > 20) {
          trackerCache = text;
          trackerCacheAt = now;
          return trackerCache;
        }
      }
    } catch {
      /* 无缓存 */
    }
  }

  for (const src of TRACKER_SOURCES) {
    try {
      const text = await httpGetText(src, 7000);
      const lines = text
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter((x) => /^(https?|udp):\/\//.test(x));
      if (lines.length < 5) continue;
      const merged = [...new Set([...lines, ...FALLBACK_TRACKERS])].slice(0, 80).join(',');
      trackerCache = merged;
      trackerCacheAt = now;
      if (cacheFile) {
        try {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          fs.writeFileSync(cacheFile, merged, 'utf8');
        } catch {
          /* ignore */
        }
      }
      return merged;
    } catch {
      /* 换下一个源 */
    }
  }

  trackerCache = DEFAULT_TRACKERS;
  trackerCacheAt = now;
  return trackerCache;
}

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
      '--bt-load-saved-metadata=true',
      '--bt-remove-unselected-file=false',
      '--file-allocation=none',
      '--auto-file-renaming=false',
      '--allow-overwrite=false',
      '--max-concurrent-downloads=3',
      '--enable-dht=true',
      `--dht-listen-port=${10000 + Math.floor(Math.random() * 40000)}`,
      // DHT 引导节点写死 IP 域名会被污染，这里同时给多个入口，能通一个就能进 DHT 网络
      '--dht-entry-point=router.bittorrent.com:6881',
      '--dht-entry-point=dht.transmissionbt.com:6881',
      '--dht-entry-point=router.utorrent.com:6881',
      '--dht-entry-point=dht.libtorrent.org:25401',
      '--dht-entry-point=dht.aelitis.com:6881',
      '--dht-message-timeout=10',
      '--enable-dht6=false',
      '--enable-peer-exchange=true',
      '--bt-max-peers=200',
      // 低于这个速度就自动尝试更多 peer（默认 50K，太小，慢速时不会去找新 peer）
      '--bt-request-peer-speed-limit=5M',
      '--bt-max-open-files=256',
      // 默认磁盘缓存只有 16MiB，BT 随机写放大会拖慢速度
      '--disk-cache=64M',
      '--bt-tracker-connect-timeout=10',
      '--bt-tracker-timeout=10',
      '--bt-tracker-interval=60',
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

module.exports = { Aria2Sidecar, findBin, DEFAULT_TRACKERS, FALLBACK_TRACKERS, getTrackerList, TRACKER_SOURCES };
