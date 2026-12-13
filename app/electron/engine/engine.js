'use strict';

/**
 * FastDL 下载引擎（M1）
 * - 纯 Node 实现：HTTP/HTTPS 多连接分片、断点续传、暂停/恢复、限速占位
 * - 状态以内存为准，落盘到 tasks.json，进程重启后恢复为「已暂停」再自动续传
 * - 后续可替换为 aria2 sidecar：保持 add/pause/resume/remove/snapshot 接口不变
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Aria2Sidecar, DEFAULT_TRACKERS, getTrackerList } = require('./aria2');

// UA 分级尝试：Cloudflare 会校验 UA 与 TLS 指纹是否一致，
// 自称 Chrome 但指纹不是浏览器时直接回 404（JetBrains 的 CDN 就是这种），
// 所以默认用诚实短 UA，被站点拒绝时再回退到浏览器 UA。
const UA_LIST = [
  'FastDL/0.2 (+https://fastdl.app)',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];
const DEFAULT_UA = UA_LIST[0];
const MIN_SEG = 1 << 20; // 1MB
const TICK = 500;
const MAX_RETRY = 2;

/** 从磁力链接里取 btih（40 位 hex 或 32 位 base32），统一转大写 hex */
function parseInfoHash(link) {
  const m = /[?&]xt=urn:btih:([a-z0-9]+)/i.exec(link);
  if (!m) return '';
  const raw = m[1];
  if (/^[0-9a-f]{40}$/i.test(raw)) return raw.toUpperCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of raw.toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
    let hex = '';
    for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex.toUpperCase();
  }
  return '';
}

function sanitize(name) {
  let out = String(name)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\r\n\t]/g, ' ')
    .trim();
  if (!out) out = 'download.bin';
  if (out.length > 180) {
    const ext = path.extname(out).slice(0, 12);
    out = out.slice(0, 180 - ext.length) + ext;
  }
  return out;
}

function filenameFrom(headers, url) {
  const cd = headers['content-disposition'];
  if (cd) {
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    if (m && m[1]) {
      try {
        return sanitize(decodeURIComponent(m[1]));
      } catch {
        return sanitize(m[1]);
      }
    }
  }
  try {
    const u = new URL(url);
    const base = decodeURIComponent(path.posix.basename(u.pathname));
    if (base && base !== '/' && base !== '.') return sanitize(base);
  } catch {
    /* ignore */
  }
  return 'download.bin';
}

/**
 * 极简 Cookie 罐：按 host 保存 Set-Cookie，并在后续请求中回传。
 * 很多镜像站（如 mirror.nju.edu.cn）会 302 到自身并下发 bcheck=true，
 * 不回传 Cookie 就会无限重定向。
 */
class CookieJar {
  constructor() {
    this.map = new Map();
  }

  static hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  }

  header(url) {
    const m = this.map.get(CookieJar.hostOf(url));
    if (!m || !m.size) return '';
    return [...m.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorb(url, res) {
    const raw = res.headers['set-cookie'];
    if (!raw) return;
    const host = CookieJar.hostOf(url);
    if (!this.map.has(host)) this.map.set(host, new Map());
    const store = this.map.get(host);
    for (const line of Array.isArray(raw) ? raw : [raw]) {
      const pair = String(line).split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) store.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }
}

function rawRequest(url, { method = 'GET', headers = {}, timeout = 30000, jar = null, ua = DEFAULT_UA } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('链接格式不正确'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return reject(new Error('仅支持 HTTP / HTTPS 链接'));
    }
    const mod = u.protocol === 'https:' ? https : http;
    const cookie = jar ? jar.header(url) : '';
    const req = mod.request(
      u,
      {
        method,
        headers: {
          'user-agent': ua || DEFAULT_UA,
          accept: '*/*',
          'accept-encoding': 'identity',
          ...(cookie ? { cookie } : {}),
          ...headers,
        },
      },
      (res) => {
        if (jar) jar.absorb(url, res);
        resolve(res);
      },
    );
    req.setTimeout(timeout, () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
    req.end();
  });
}

async function openStream(url, headers = {}, jar = null, depth = 0, ua = DEFAULT_UA) {
  if (depth > 6) throw new Error('重定向次数过多');
  const res = await rawRequest(url, { headers, jar, ua });
  const code = res.statusCode || 0;
  if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
    res.resume();
    const next = new URL(res.headers.location, url).toString();
    return openStream(next, headers, jar, depth + 1, ua);
  }
  return { res, url };
}

async function probe(url, jar = null) {
  let lastErr = null;
  for (const ua of UA_LIST) {
    try {
      const info = await probeWith(url, jar, ua);
      return info;
    } catch (err) {
      lastErr = err;
      const msg = (err && err.message) || '';
      // 只有“被站点按 UA 拒绝”这一类才换 UA 重试，网络错误不重试
      if (!/HTTP (40[0134569]|41[0-9]|42[0-9])/.test(msg)) throw err;
    }
  }
  throw lastErr || new Error('服务器返回 HTTP 404');
}

async function probeWith(url, jar, ua) {
  const { res, url: finalUrl } = await openStream(url, { Range: 'bytes=0-0' }, jar, 0, ua);
  const code = res.statusCode || 0;
  let total = 0;
  let ranges = false;

  if (code === 206) {
    const cr = res.headers['content-range'] || '';
    const m = /\/(\d+)\s*$/.exec(cr);
    if (m) total = Number(m[1]);
    ranges = total > 0;
  } else if (code === 200) {
    total = Number(res.headers['content-length'] || 0);
    ranges = /bytes/i.test(res.headers['accept-ranges'] || '') && total > 0;
  } else if (code === 416) {
    // 空文件或 range 不被接受
    total = 0;
    ranges = false;
  } else if (code >= 400) {
    res.destroy();
    throw new Error(`服务器返回 HTTP ${code}`);
  }

  const name = filenameFrom(res.headers, finalUrl);
  res.destroy();
  return { total, ranges, name, url: finalUrl, ua };
}

function buildSegments(task) {
  const total = task.totalBytes || 0;
  if (!total || !task.ranges) return [{ start: 0, end: Math.max(0, total - 1), done: 0 }];
  const n = Math.min(task.connections || 8, Math.max(1, Math.floor(total / MIN_SEG)));
  const size = Math.floor(total / n);
  const segs = [];
  for (let i = 0; i < n; i++) {
    const start = i * size;
    const end = i === n - 1 ? total - 1 : start + size - 1;
    segs.push({ start, end, done: 0 });
  }
  return segs;
}

function segTotal(seg) {
  return seg.end - seg.start + 1;
}

function formatSize(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x >= 100 ? x.toFixed(0) : x.toFixed(x >= 10 ? 1 : 2)} ${units[i]}`;
}

/**
 * 把底层异常翻译成「错误码 + 人话 + 建议」，错误码沿用 aria2 语义便于后续替换内核。
 */
function describeError(err) {
  const msg = (err && err.message) || String(err || '未知错误');
  const sysCode = err && err.code ? String(err.code) : '';

  if (sysCode === 'ENOSPC' || /no space left/i.test(msg)) {
    return { code: 9, codeText: '磁盘空间不足', hint: '清理下载目录或换一个盘符后继续任务。' };
  }
  if (sysCode === 'ENOTFOUND' || /getaddrinfo/i.test(msg)) {
    return { code: 19, codeText: '域名解析失败', hint: '检查网络与 DNS，或确认链接域名拼写正确。' };
  }
  if (sysCode === 'ECONNREFUSED') {
    return { code: 6, codeText: '连接被拒绝', hint: '目标端口未开放，可能是源站限流或本地代理拦截。' };
  }
  if (sysCode === 'ECONNRESET' || sysCode === 'EPIPE') {
    return { code: 6, codeText: '网络连接中断', hint: '源站主动断开，可降低连接数或稍后重试。' };
  }
  if (sysCode === 'ETIMEDOUT' || /超时/.test(msg)) {
    return { code: 2, codeText: '连接超时', hint: '源站响应慢或链路不稳定，稍后重试或更换镜像。' };
  }
  if (/HTTP 404/.test(msg)) {
    return { code: 3, codeText: '资源未找到（404）', hint: '链接已失效，确认地址后重新创建任务。' };
  }
  if (/HTTP 40[13]/.test(msg)) {
    return { code: 24, codeText: 'HTTP 授权失败', hint: '需要 Referer / Cookie 或登录态，当前版本未透传。' };
  }
  if (/HTTP 5\d\d/.test(msg)) {
    return { code: 29, codeText: '服务端错误', hint: '源站临时故障，稍后重试通常可恢复。' };
  }
  if (/HTTP 416/.test(msg)) {
    return { code: 8, codeText: '服务器不支持断点续传', hint: '关闭分片，用单连接重新下载该文件。' };
  }
  if (/不支持分片续传/.test(msg)) {
    return { code: 8, codeText: '服务器不支持 Range', hint: '该源站忽略 Range 头，只能单连接从头下载。' };
  }
  if (/重定向/.test(msg)) {
    return { code: 23, codeText: '重定向次数过多', hint: '链接可能被反复跳转，确认最终地址后重试。' };
  }
  if (/磁盘空间不足/.test(msg)) {
    return { code: 9, codeText: '磁盘空间不足', hint: '清理下载目录或换一个盘符后继续任务。' };
  }
  if (/BT|磁力|torrent/i.test(msg)) {
    return { code: 1, codeText: '暂不支持的任务类型', hint: 'BT 内核将在下一版本接入，当前仅支持 HTTP/HTTPS。' };
  }
  return { code: 1, codeText: '未知错误', hint: '可复制诊断信息排查，或重试一次。' };
}

class Engine extends EventEmitter {
  constructor({ dataDir, settings, logger }) {
    super();
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, 'tasks.json');
    this.settings = settings;
    this.logger = logger || null;
    this.jar = new CookieJar();
    this.tasks = new Map();
    this.lastBytes = new Map();
    this.timer = null;
    this.saveTimer = null;
    this.aria2 = null;
    this.aria2Starting = null;
    this.btSyncing = false;
  }

  /** BT 内核按需启动：只有出现磁力/种子任务时才会拉起 aria2c */
  async ensureAria2() {
    if (this.aria2 && this.aria2.ready) return this.aria2;
    if (this.aria2Starting) return this.aria2Starting;
    const sidecar = new Aria2Sidecar({
      dataDir: this.dataDir,
      onLog: (level, fields) => this.log(level, fields),
    });
    this.aria2Starting = sidecar
      .start()
      .then(() => {
        this.aria2 = sidecar;
        this.log('info', {
          title: 'BT 内核已就绪',
          message: `aria2 ${sidecar.version || ''} 已启动，端口 ${sidecar.port}`,
        });
        return sidecar;
      })
      .catch((err) => {
        this.aria2 = null;
        this.log('error', {
          title: 'BT 内核启动失败',
          message: err.message,
          hint: '确认 resources/bin/aria2c.exe 存在，或把 aria2 装进 PATH 后重启应用。',
          code: 1,
          codeText: '内核缺失',
          detail: (err && err.stack) || '',
        });
        throw err;
      })
      .finally(() => {
        this.aria2Starting = null;
      });
    return this.aria2Starting;
  }

  /** 元数据长时间不到：刷新 tracker 列表后重新挂一次磁力（此时还没有数据，重挂不丢进度） */
  async retryMetadata(t) {
    const aria2 = await this.ensureAria2().catch(() => null);
    if (!aria2) return;
    const trackers = await this.trackerList(true);
    const oldGid = t.gid;
    const opts = {
      dir: t.dir,
      'bt-save-metadata': 'true',
      'follow-torrent': 'mem',
      'bt-tracker': trackers,
    };

    // 先彻底摘掉旧任务：remove 是异步的，不等到消失就重新 add 会撞 already registered
    try {
      await aria2.call('aria2.remove', [oldGid]);
    } catch {
      /* 已结束 */
    }
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      let gone = false;
      try {
        const st = await aria2.call('aria2.tellStatus', [oldGid, ['status']]);
        gone = !st || st.status === 'removed';
      } catch {
        gone = true;
      }
      if (gone) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      await aria2.call('aria2.removeDownloadResult', [oldGid]);
    } catch {
      /* ignore */
    }

    let gid = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 3 && !gid; attempt++) {
      try {
        gid = await aria2.call('aria2.addUri', [[t.url], opts], 20000);
      } catch (err) {
        lastErr = err;
        if (!/already registered/i.test(err.message || '')) break;
        // 内核里还残留同 infoHash 的任务：直接复用它
        const existing = await this.findGidByInfoHash(t.infoHash);
        if (existing) {
          gid = existing;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    if (!gid) {
      t.status = 'pending';
      this.logTask('warn', t, {
        title: '重新解析磁力元数据失败',
        message: (lastErr && lastErr.message) || '未知原因',
      });
      return;
    }

    t.gid = gid;
    t._stateLock = 0;
    t.status = 'pending';
    this.logTask('warn', t, {
      title: '重新解析磁力元数据',
      message: `未取到元数据，已刷新 ${trackers.split(',').length} 个 tracker 重新挂载。`,
      hint: '若仍无进展，说明这个种子在公共 BT 网络里几乎没有可连的 peer（迅雷快是因为它有自己的缓存网络），建议改用 .torrent 文件或换源。',
    });
    this.persist();
  }

  /** 取当前可用的 tracker 列表（在线列表优先，失败回退内置） */
  async trackerList(force = false) {
    const maxAge = 12 * 3600 * 1000;
    if (!force && this._trackers && Date.now() - this._trackersAt < maxAge) return this._trackers;
    try {
      this._trackers = await getTrackerList({
        cacheFile: path.join(this.dataDir, 'trackers.txt'),
        maxAge,
      });
    } catch {
      this._trackers = DEFAULT_TRACKERS;
    }
    this._trackersAt = Date.now();
    return this._trackers;
  }

  /** 把 aria2 的状态合并进任务列表 */
  async syncBt() {
    if (this.btSyncing) return;
    const list = [...this.tasks.values()].filter((t) => t.kind === 'bt' && t.gid);
    if (!list.length || !this.aria2 || !this.aria2.ready) return;
    this.btSyncing = true;
    try {
      for (const t of list) {
        let st;
        try {
          st = await this.aria2.call('aria2.tellStatus', [
            t.gid,
            [
              'status',
              'totalLength',
              'completedLength',
              'downloadSpeed',
              'bittorrent',
              'files',
              'errorCode',
              'errorMessage',
              'connections',
              'numSeeders',
              'followedBy',
              'infoHash',
              'dir',
            ],
          ]);
        } catch (err) {
          if (err.code === 1) {
            t.gid = null;
            if (t.status === 'downloading') t.status = 'paused';
          }
          continue;
        }
        if (!st) continue;

        // 磁力任务：元数据下完后 aria2 会派生新 GID 继续下真正的文件
        if (Array.isArray(st.followedBy) && st.followedBy.length) {
          t.gid = st.followedBy[0];
          continue;
        }

        const bt = st.bittorrent || {};
        const files = Array.isArray(st.files) ? st.files : [];
        // 元数据阶段只有一个虚拟的 [METADATA] 文件，别拿它当文件名
        const realFile = files.find((f) => f.path && !/\[METADATA\]/.test(f.path));
        const first = realFile || files[0];
        const total = Number(st.totalLength) || 0;
        const done = Number(st.completedLength) || 0;
        const infoName = bt.info && bt.info.name;
        if (infoName) t.name = infoName;
        else if (realFile && realFile.path) t.name = path.basename(realFile.path);

        t.totalBytes = total || t.totalBytes || 0;
        t.downloadedBytes = done;
        t.speed = Number(st.downloadSpeed) || 0;
        t.connections = Number(st.connections) || 0;
        t.seeders = Number(st.numSeeders) || 0;
        if (!t.infoHash && st.infoHash) t.infoHash = String(st.infoHash).toUpperCase();
        if (realFile && realFile.path) t.savePath = realFile.path;
        if (st.dir) t.dir = st.dir;

        const locked = t._stateLock && Date.now() - t._stateLock < 2500;
        // 磁力元数据迟迟不来：先记一条带连接数的诊断，再自动刷新 tracker 重挂一次
        if (t.isMagnet && !total && st.status === 'active' && !locked) {
          const waited = Date.now() - (t.createdAt || Date.now());
          const marks = t._metaMarks || (t._metaMarks = []);
          if (waited > 25000 && !marks.includes(25)) {
            marks.push(25);
            this.logTask('warn', t, {
              title: '等待磁力元数据',
              message: `25 秒内未取到元数据，当前连接 ${t.connections} 个 peer。公共 DHT 被拦截、tracker 失效或资源冷门时，元数据可能一直下不来。`,
              hint: '可以试试：① 换用 .torrent 种子文件；② 用能连通 tracker 的网络；③ 详情里看连接数是否为 0。',
            });
          }
          const retries = t._metaRetries || 0;
          const nextAt = retries === 0 ? 45000 : 120000;
          if (retries < 2 && waited > nextAt) {
            t._metaRetries = retries + 1;
            t._metaRetried = true;
            this.retryMetadata(t).catch(() => {});
          }
        }


        if (st.status === 'active') {
          if (locked && t.status === 'paused') continue;
          t.status = 'downloading';
          t.error = null;
        } else if (st.status === 'waiting') {
          if (t.status !== 'paused') t.status = 'pending';
        } else if (st.status === 'paused') {
          if (locked && (t.status === 'pending' || t.status === 'downloading')) continue;
          t.status = 'paused';
          t.speed = 0;
        } else if (st.status === 'complete') {
          if (t.status !== 'complete') {
            t.status = 'complete';
            t.speed = 0;
            t.finishedAt = Date.now();
            if (t.totalBytes) t.downloadedBytes = t.totalBytes;
            this.logTask('info', t, { title: '任务已完成', message: `已完成：${t.name}` });
            this.emit('completed', this.publicTask(t));
          }
        } else if (st.status === 'error') {
          // 内核内部状态冲突（同一 infoHash 重复注册），不是真的下载失败，摘掉重挂即可
          if (/already registered/i.test(st.errorMessage || '')) {
            t.gid = null;
            t.status = 'pending';
            continue;
          }
          if (t.status !== 'error') {
            t.status = 'error';
            t.speed = 0;
            const msg = st.errorMessage || `BT 下载失败（errorCode=${st.errorCode}）`;
            t.error = msg;
            this.logTask('error', t, {
              title: 'BT 下载失败',
              message: msg,
              code: 6,
              codeText: 'BT 内核报错',
              hint: '磁力任务最常见的原因是长时间找不到 peer：确认网络放通 UDP（DHT）、换更活跃的种子。',
            });
            this.emit('completed', this.publicTask(t));
          }
        }
      }
      this.persist();
    } finally {
      this.btSyncing = false;
    }
  }

  /** 统一日志出口，没有 logger 时静默降级 */
  log(level, fields) {
    if (this.logger) this.logger.log({ level, ...fields });
  }

  logTask(level, task, fields) {
    this.log(level, {
      taskId: task.id,
      taskName: task.name,
      url: task.url,
      progress: task.totalBytes
        ? `${Math.floor(((task.downloadedBytes || 0) / task.totalBytes) * 100)}%（${formatSize(
            task.downloadedBytes || 0,
          )} / ${formatSize(task.totalBytes)}）`
        : '',
      ...fields,
    });
  }

  async init() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fsp.readFile(this.stateFile, 'utf8');
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const t of arr) {
          if (!t || !t.id) continue;
          if (t.status === 'downloading' || t.status === 'pending') {
            t.status = this.settings.autoResumeOnStart === false ? 'paused' : 'pending';
          }
          t.speed = 0;
          if (!t.finalUrl) t.finalUrl = t.url;
          if (t.kind === 'bt') {
            t.gid = null; // 内核重启后 GID 失效
            if (t.status === 'downloading' || t.status === 'pending') t.status = 'paused';
          }
          this.tasks.set(t.id, t);
        }
      }
    } catch {
      /* 首次启动没有状态文件 */
    }
    this.timer = setInterval(() => this.tick(), TICK);
    this.tick();
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.tasks.values()) {
      for (const res of t._aborts || []) {
        try {
          res.destroy();
        } catch {
          /* ignore */
        }
      }
      if (t._fh) t._fh.close().catch(() => {});
    }
    this.flush();
  }

  /** 退出前调用：先把 BT 内核优雅关掉，避免留下孤儿进程 */
  async shutdown() {
    const sidecar = this.aria2;
    this.aria2 = null;
    this.dispose();
    if (sidecar) {
      try {
        await sidecar.stop();
      } catch {
        /* ignore */
      }
    }
  }

  /** 在内核里按 infoHash 找已有任务（避免重复注册） */
  async findGidByInfoHash(infoHash) {
    if (!infoHash || !this.aria2 || !this.aria2.ready) return null;
    const keys = ['gid', 'infoHash', 'status'];
    const methods = [
      ['aria2.tellActive', [keys]],
      ['aria2.tellWaiting', [0, 1000, keys]],
      ['aria2.tellStopped', [0, 1000, keys]],
    ];
    for (const [m, params] of methods) {
      try {
        const list = await this.aria2.call(m, params);
        if (!Array.isArray(list)) continue;
        const hit = list.find((x) => x.infoHash && x.infoHash.toUpperCase() === infoHash.toUpperCase());
        if (hit) return hit.gid;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  /** BT 任务重新挂到内核（续传）：用原始链接重新 add，aria2 会读 .aria2 控制文件续传 */
  async reattachBt(t) {
    try {
      const aria2 = await this.ensureAria2();
      const gid = await aria2.call(
        'aria2.addUri',
        [
          [t.url],
          {
            dir: t.dir,
            'bt-save-metadata': 'true',
            'follow-torrent': 'mem',
            'bt-tracker': await this.trackerList(),
          },
        ],
        20000,
      );
      t.gid = gid;
      t.status = 'pending';
      t.error = null;
      this.persist();
      this.emitNow();
      this.logTask('info', t, { title: 'BT 任务续传', message: `已重新挂到 BT 内核：${t.name}` });
      return true;
    } catch (err) {
      if (/already registered/i.test(err.message || '')) {
        const existing = await this.findGidByInfoHash(t.infoHash);
        if (existing) {
          t.gid = existing;
          t.status = 'pending';
          t.error = null;
          this.persist();
          this.emitNow();
          return true;
        }
      }
      const d = describeError(err);
      t.status = 'error';
      t.error = err.message;
      this.logTask('error', t, {
        title: 'BT 续传失败',
        message: `${d.codeText}：${err.message}`,
        code: d.code,
        codeText: d.codeText,
        hint: d.hint,
        detail: (err && err.stack) || '',
      });
      this.persist();
      this.emitNow();
      return false;
    }
  }

  /* ---------------- 对外接口 ---------------- */

  async add({ url, dir, connections }) {
    const link = String(url || '').trim();
    if (!link) throw new Error('链接为空');
    const isMagnet = /^magnet:\?/i.test(link);
    const isTorrent = /^https?:\/\/.*\.torrent(\?|$)/i.test(link);
    if (isMagnet || isTorrent) {
      return this.addBt({ link, dir, isMagnet });
    }
    // 本地种子文件（路径或 file://）：磁力拿不到元数据时的可靠替代
    const localPath = link.replace(/^file:\/\//i, '');
    if (/\.torrent$/i.test(localPath) && fs.existsSync(localPath)) {
      const buf = fs.readFileSync(localPath);
      return this.addBt({ link: localPath, dir, isMagnet: false, torrentBase64: buf.toString('base64') });
    }

    try {
      const info = await probe(link, this.jar);
      const saveDir = dir || this.settings.defaultDir;
      await fsp.mkdir(saveDir, { recursive: true });
      const name = await uniqueName(saveDir, info.name);

      const task = {
        id: crypto.randomUUID(),
        name,
        url: link,
        finalUrl: info.url,
        dir: saveDir,
        savePath: path.join(saveDir, name),
        totalBytes: info.total,
        downloadedBytes: 0,
        status: 'pending',
        speed: 0,
        connections: Math.max(1, Math.min(16, Number(connections) || this.settings.connections || 8)),
        ranges: info.ranges,
        ua: info.ua || DEFAULT_UA,
        segments: [],
        error: null,
        createdAt: Date.now(),
        finishedAt: null,
      };
      this.tasks.set(task.id, task);
      this.lastBytes.set(task.id, 0);
      this.logTask('info', task, {
        title: '任务已创建',
        message: `已加入队列：${task.name}，${task.connections} 连接，${formatSize(task.totalBytes) || '未知大小'}`,
      });
      this.persist();
      this.tick();
      return this.publicTask(task);
    } catch (err) {
      const d = describeError(err);
      this.log('error', {
        title: '创建任务失败',
        message: `${d.codeText}：${err.message}`,
        code: d.code,
        codeText: d.codeText,
        url: link,
        hint: d.hint,
        detail: (err && err.stack) || '',
      });
      throw err;
    }
  }

  /** 磁力 / 种子任务：交给 aria2 内核 */
  async addBt({ link, dir, isMagnet, torrentBase64 = '' }) {
    const saveDir = dir || this.settings.defaultDir;
    await fsp.mkdir(saveDir, { recursive: true });
    let aria2;
    try {
      aria2 = await this.ensureAria2();
    } catch (err) {
      const d = describeError(err);
      this.log('error', {
        title: '创建任务失败',
        message: `${d.codeText}：${err.message}`,
        code: d.code,
        codeText: d.codeText,
        url: link,
        hint: 'BT 任务需要 aria2c 内核，请确认安装包完整（resources/bin/aria2c.exe）。',
        detail: (err && err.stack) || '',
      });
      throw err;
    }

    const infoHash = isMagnet ? parseInfoHash(link) : '';
    const trackers = await this.trackerList();
    let gid;
    try {
      const btOpts = {
        dir: saveDir,
        'bt-save-metadata': 'true',
        'follow-torrent': 'mem',
        'bt-tracker': trackers,
      };
      gid = torrentBase64
        ? await aria2.call('aria2.addTorrent', [torrentBase64, [], btOpts], 20000)
        : await aria2.call('aria2.addUri', [[link], btOpts], 20000);
    } catch (err) {
      const d = describeError(err);
      this.log('error', {
        title: '创建任务失败',
        message: `${d.codeText}：${err.message}`,
        code: d.code,
        codeText: d.codeText,
        url: link,
        hint: d.hint,
        detail: (err && err.stack) || '',
      });
      throw err;
    }

    const task = {
      id: crypto.randomUUID(),
      kind: 'bt',
      gid,
      infoHash,
      isMagnet: !!isMagnet,
      name: isMagnet
        ? `磁力任务 ${infoHash.slice(0, 8) || ''}`.trim()
        : path.basename(link.split('?')[0]),
      url: link,
      finalUrl: link,
      dir: saveDir,
      savePath: '',
      totalBytes: 0,
      downloadedBytes: 0,
      status: 'pending',
      speed: 0,
      connections: 0,
      ranges: true,
      ua: DEFAULT_UA,
      segments: [],
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
    };
    this.tasks.set(task.id, task);
    this.lastBytes.set(task.id, 0);
    this.logTask('info', task, {
      title: 'BT 任务已创建',
      message: `已交给 BT 内核：${isMagnet ? '磁力链接' : '种子文件'}，元数据获取中…`,
    });
    this.persist();
    this.emitNow();
    this.syncBt();
    return this.publicTask(task);
  }

  pause(id) {
    const t = this.tasks.get(id);
    if (!t || (t.status !== 'downloading' && t.status !== 'pending')) return false;
    if (t.kind === 'bt') {
      t.status = 'paused';
      t.speed = 0;
      t._stateLock = Date.now();
      // BT 用 forcePause：普通 pause 只停新连接，状态还会飘回 active
      if (t.gid && this.aria2 && this.aria2.ready) {
        this.aria2.call('aria2.forcePause', [t.gid]).catch(() => {});
      }
      this.persist();
      this.emitNow();
      this.logTask('info', t, { title: '任务已暂停', message: `已暂停：${t.name}` });
      return true;
    }
    t.status = 'paused';
    t.speed = 0;
    for (const res of t._aborts || []) {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
    t._aborts = new Set();
    if (t._fh) {
      t._fh.close().catch(() => {});
      t._fh = null;
    }
    this.persist();
    this.emitNow();
    this.logTask('info', t, { title: '任务已暂停', message: `已暂停：${t.name}，分片进度已保留，可随时继续` });
    return true;
  }

  resume(id) {
    const t = this.tasks.get(id);
    if (!t || t.status === 'complete') return false;
    if (t.kind === 'bt') {
      t.status = 'pending';
      t.error = null;
      t._stateLock = Date.now();
      const gid = t.gid;
      const sidecar = this.aria2;
      if (gid && sidecar && sidecar.ready) {
        sidecar
          .call('aria2.unpause', [gid])
          .then(() => {
            t.status = 'downloading';
            this.emitNow();
          })
          .catch(async () => {
            const existing = await this.findGidByInfoHash(t.infoHash);
            if (existing) {
              t.gid = existing;
              try {
                await sidecar.call('aria2.unpause', [existing]);
                t.status = 'downloading';
                this.emitNow();
                return;
              } catch {
                /* 落到重新挂载 */
              }
            }
            this.reattachBt(t);
          });
      } else {
        this.reattachBt(t);
      }
      this.persist();
      this.emitNow();
      this.logTask('info', t, { title: '任务已继续', message: `已继续：${t.name}` });
      return true;
    }
    t.status = 'pending';
    t.error = null;
    this.persist();
    this.tick();
    this.logTask('info', t, { title: '任务已继续', message: `已继续：${t.name}` });
    return true;
  }

  async remove(id, deleteFile = false) {
    const t = this.tasks.get(id);
    if (!t) return false;
    if (t.kind === 'bt' && t.gid && this.aria2 && this.aria2.ready) {
      try {
        await this.aria2.call('aria2.remove', [t.gid]);
        await this.aria2.call('aria2.removeDownloadResult', [t.gid]).catch(() => {});
      } catch {
        /* 内核里可能已经不在了 */
      }
    }
    this.pause(id);
    this.tasks.delete(id);
    this.lastBytes.delete(id);
    if (deleteFile) {
      await fsp.unlink(t.savePath).catch(() => {});
    }
    this.persist();
    this.emitNow();
    this.logTask('info', t, {
      title: '任务已删除',
      message: `已删除任务：${t.name}${deleteFile ? '（同时删除本地文件）' : '（保留本地文件）'}`,
    });
    return true;
  }

  get(id) {
    const t = this.tasks.get(id);
    return t ? this.publicTask(t) : null;
  }

  snapshot() {
    return [...this.tasks.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => this.publicTask(t));
  }

  stats() {
    const list = [...this.tasks.values()];
    const down = list.reduce((s, t) => s + (t.status === 'downloading' ? t.speed || 0 : 0), 0);
    const active = list.filter((t) => t.status === 'downloading').length;
    const connections = list
      .filter((t) => t.status === 'downloading')
      .reduce(
        (s, t) =>
          s +
          (t.kind === 'bt'
            ? t.connections || 0
            : (t.segments || []).filter((g) => g.done < segTotal(g)).length),
        0,
      );
    return {
      down,
      up: 0,
      active,
      connections,
      total: list.length,
      waiting: list.filter((t) => t.status === 'pending').length,
      complete: list.filter((t) => t.status === 'complete').length,
      error: list.filter((t) => t.status === 'error').length,
    };
  }

  applySettings(next) {
    this.settings = { ...this.settings, ...next };
    this.tick();
  }

  /* ---------------- 内部实现 ---------------- */

  publicTask(t) {
    return {
      id: t.id,
      kind: t.kind || 'http',
      name: t.name,
      url: t.url,
      dir: t.dir,
      savePath: t.savePath,
      totalBytes: t.totalBytes || 0,
      downloadedBytes: t.downloadedBytes || 0,
      status: t.status,
      speed: t.speed || 0,
      connections: t.connections,
      seeders: t.seeders || 0,
      ranges: !!t.ranges,
      segments: (t.segments || []).map((s) => ({ start: s.start, end: s.end, done: s.done })),
      error: t.error || null,
      createdAt: t.createdAt,
      finishedAt: t.finishedAt || null,
    };
  }

  emitNow() {
    this.emit('tasks', this.snapshot());
    this.emit('stats', this.stats());
  }

  tick() {
    for (const t of this.tasks.values()) {
      if (t.kind === 'bt') continue; // BT 的速度由 aria2 上报
      const last = this.lastBytes.get(t.id) || 0;
      const delta = (t.downloadedBytes || 0) - last;
      this.lastBytes.set(t.id, t.downloadedBytes || 0);
      t.speed = t.status === 'downloading' ? Math.max(0, Math.round(delta / (TICK / 1000))) : 0;
    }

    const active = [...this.tasks.values()].filter((t) => t.status === 'downloading').length;
    let slots = Math.max(1, Number(this.settings.maxConcurrent) || 3) - active;
    for (const t of this.tasks.values()) {
      if (slots <= 0) break;
      if (t.kind === 'bt') continue;
      if (t.status === 'pending') {
        slots -= 1;
        this.start(t);
      }
    }
    if ([...this.tasks.values()].some((t) => t.kind === 'bt' && t.gid)) this.syncBt();
    this.emitNow();
  }

  async start(t) {
    if (t.status === 'downloading') return;
    t.status = 'downloading';
    t.error = null;
    t._aborts = new Set();
    this.logTask('info', t, {
      title: '开始下载',
      message: `开始下载：${t.name}，${t.connections} 连接，${formatSize(t.totalBytes) || '大小未知'}`,
    });
    try {
      // 磁盘空间预检：避免下到一半才报 ENOSPC
      if (t.totalBytes && !t.segments.length) {
        try {
          const st = await fsp.statfs(t.dir);
          const free = Number(st.bavail) * Number(st.bsize);
          if (free > 0 && free < t.totalBytes) {
            const err = new Error(
              `磁盘空间不足：需要 ${formatSize(t.totalBytes)}，当前可用 ${formatSize(free)}`,
            );
            err.code = 'ENOSPC';
            throw err;
          }
        } catch (err) {
          if (err && err.code === 'ENOSPC') throw err;
          /* statfs 不可用时跳过预检 */
        }
      }
      const fh = await fsp.open(t.savePath, t.segments.length ? 'r+' : 'w');
      t._fh = fh;
      if (!t.segments.length) {
        if (t.totalBytes) await fh.truncate(t.totalBytes);
        t.segments = buildSegments(t);
        t.downloadedBytes = 0;
      }
      const jobs = t.segments.filter((s) => s.done < segTotal(s)).map((s) => this.pull(t, s));
      await Promise.all(jobs);
      if (t.status !== 'downloading') return;
      if (t.segments.every((s) => s.done >= segTotal(s))) {
        t.status = 'complete';
        t.finishedAt = Date.now();
        if (t.totalBytes) t.downloadedBytes = t.totalBytes;
        if (t._fh) {
          await t._fh.close().catch(() => {});
          t._fh = null;
        }
        this.persist();
        this.logTask('info', t, {
          title: '下载完成',
          message: `已完成：${t.name}，${formatSize(t.totalBytes)}，保存到 ${t.dir}`,
        });
        this.emit('completed', this.publicTask(t));
        this.emitNow();
      }
    } catch (err) {
      if (t.status === 'paused') return;
      const d = describeError(err);
      t.status = 'error';
      t.error = err && err.message ? err.message : '下载失败';
      if (t._fh) {
        t._fh.close().catch(() => {});
        t._fh = null;
      }
      this.persist();
      this.logTask('error', t, {
        title: '下载失败',
        message: `${d.codeText}：${t.error}`,
        code: d.code,
        codeText: d.codeText,
        hint: d.hint,
        detail: (err && err.stack) || '',
      });
      this.emitNow();
    }
  }

  /** 单个分片：带 2 次退避重试，重试过程写警告日志 */
  async pull(t, seg, attempt = 1, refreshed = 0) {
    try {
      await this.pullOnce(t, seg);
    } catch (err) {
      if (t.status !== 'downloading') throw err;
      const emsg = String((err && err.message) || '');
      if (/HTTP (403|404|406)/.test(emsg)) {
        const idx = UA_LIST.indexOf(t.ua || DEFAULT_UA);
        const nextUa = UA_LIST[idx + 1];
        if (nextUa) {
          t.ua = nextUa;
          this.logTask('warn', t, {
            title: '切换请求标识',
            message: `源站拒绝当前 UA（${emsg}），改用浏览器标识重试`,
            code: 24,
            codeText: 'HTTP 授权失败',
            detail: '',
          });
          this.persist();
          return this.pull(t, seg, attempt, refreshed);
        }
      }
      // 签名直链过期（403）或跳转失效：用原始链接重新解析一次
      if (refreshed < 1 && /HTTP (403|404)/.test(emsg)) {
        try {
          const info = await probe(t.url, this.jar);
          t.finalUrl = info.url;
          t.ua = info.ua || DEFAULT_UA;
          this.persist();
          this.logTask('warn', t, {
            title: '刷新下载地址',
            message: '签名直链已失效，已用原始链接重新解析',
            code: 24,
            codeText: 'HTTP 授权失败',
            detail: '',
          });
          return this.pull(t, seg, attempt, refreshed + 1);
        } catch {
          /* 刷新失败就走原有重试/报错逻辑 */
        }
      }
      if (attempt <= MAX_RETRY) {
        const d = describeError(err);
        this.logTask('warn', t, {
          title: '分片重试',
          message: `分片 ${formatSize(seg.start)} 起第 ${attempt} 次失败（${d.codeText}），${
            2 ** attempt
          }s 后重试`,
          code: d.code,
          codeText: d.codeText,
          detail: (err && err.stack) || '',
        });
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        if (t.status !== 'downloading') throw err;
        return this.pull(t, seg, attempt + 1);
      }
      throw err;
    }
  }

  async pullOnce(t, seg) {
    const remaining = segTotal(seg) - seg.done;
    if (remaining <= 0) return;
    const from = seg.start + seg.done;
    const { res } = await openStream(
      t.finalUrl || t.url,
      { Range: `bytes=${from}-${seg.end}` },
      this.jar,
      0,
      t.ua || DEFAULT_UA,
    );
    const code = res.statusCode || 0;

    if (code === 200 && from > 0) {
      res.destroy();
      throw new Error('服务器不支持分片续传');
    }
    if (code !== 206 && code !== 200) {
      res.destroy();
      throw new Error(`HTTP ${code}`);
    }

    t._aborts.add(res);
    try {
      for await (const chunk of res) {
        if (t.status !== 'downloading') {
          res.destroy();
          break;
        }
        const pos = seg.start + seg.done;
        const cap = seg.end - pos + 1;
        if (cap <= 0) break;
        const buf = chunk.length > cap ? chunk.subarray(0, cap) : chunk;
        if (t._fh) await t._fh.write(buf, 0, buf.length, pos);
        seg.done += buf.length;
        t.downloadedBytes = (t.downloadedBytes || 0) + buf.length;
        if (seg.done >= segTotal(seg)) break;
      }
    } finally {
      t._aborts.delete(res);
    }
  }

  serialize() {
    return JSON.stringify(
      [...this.tasks.values()].map((t) => ({
        id: t.id,
        kind: t.kind || 'http',
        gid: t.gid || null,
        infoHash: t.infoHash || '',
        isMagnet: !!t.isMagnet,
        name: t.name,
        url: t.url,
        finalUrl: t.finalUrl,
        dir: t.dir,
        savePath: t.savePath,
        totalBytes: t.totalBytes,
        downloadedBytes: t.downloadedBytes,
        status: t.status,
        connections: t.connections,
        seeders: t.seeders || 0,
        ranges: t.ranges,
        ua: t.ua,
        segments: t.segments,
        error: t.error,
        createdAt: t.createdAt,
        finishedAt: t.finishedAt,
      })),
      null,
      2,
    );
  }

  persist() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      fsp.writeFile(this.stateFile, this.serialize(), 'utf8').catch(() => {});
    }, 800);
  }

  /** 退出前同步落盘，避免 debounce 未触发导致进度丢失 */
  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      fs.writeFileSync(this.stateFile, this.serialize(), 'utf8');
    } catch {
      /* 磁盘不可写时忽略，下次启动以已有文件为准 */
    }
  }
}

async function uniqueName(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = name;
  let i = 1;
  while (true) {
    const exists = await fsp
      .access(path.join(dir, candidate))
      .then(() => true)
      .catch(() => false);
    if (!exists) return candidate;
    candidate = `${base} (${i})${ext}`;
    i += 1;
    if (i > 999) return `${base}-${Date.now()}${ext}`;
  }
}

module.exports = { Engine, probe, CookieJar, describeError };


