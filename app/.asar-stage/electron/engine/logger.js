'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const RETENTION_DAYS = 3;
const MAX_MEMORY = 2000;
const DAY = 86400000;

const LEVEL_RANK = { error: 3, warn: 4, info: 5 };

/**
 * 日志中心：JSONL 落盘 + 内存环形缓冲 + 3 天保留策略。
 * 错误信息（以及警告/信息）超过 3 天在启动、每小时清理和写入时被淘汰。
 */
class Logger extends EventEmitter {
  constructor({ dataDir, retentionDays = RETENTION_DAYS }) {
    super();
    this.dir = dataDir;
    this.file = path.join(dataDir, 'logs.jsonl');
    this.retentionDays = retentionDays;
    this.entries = [];
    this.ackTs = 0;
    this.timer = null;
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    await this.load();
    await this.prune();
    this.timer = setInterval(() => {
      this.prune().catch(() => {});
    }, 60 * 60 * 1000);
  }

  get cutoff() {
    return Date.now() - this.retentionDays * DAY;
  }

  async load() {
    this.entries = [];
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      const cutoff = this.cutoff;
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e && typeof e.ts === 'number' && e.ts >= cutoff) this.entries.push(e);
        } catch {
          /* 跳过损坏行 */
        }
      }
      if (this.entries.length > MAX_MEMORY) this.entries = this.entries.slice(-MAX_MEMORY);
    } catch {
      /* 首次启动没有日志文件 */
    }
  }

  async prune() {
    const cutoff = this.cutoff;
    const before = this.entries.length;
    const keep = this.entries.filter((e) => e.ts >= cutoff);
    if (keep.length !== before) this.entries = keep;
    await this.rewrite();
    if (keep.length !== before) this.emitCounts();
  }

  async rewrite() {
    const body = this.entries.map((e) => JSON.stringify(e)).join('\n');
    const tmp = `${this.file}.tmp`;
    try {
      await fsp.writeFile(tmp, body ? `${body}\n` : '', 'utf8');
      await fsp.rename(tmp, this.file);
    } catch {
      /* 写盘失败不影响主流程 */
    }
  }

  appendLine(entry) {
    fs.appendFile(this.file, `${JSON.stringify(entry)}\n`, () => {});
  }

  /** 写一条日志。level: error | warn | info */
  log(input) {
    const level = LEVEL_RANK[input.level] ? input.level : 'info';
    const entry = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      level,
      code: Number(input.code) || 0,
      codeText: input.codeText || '',
      title: input.title || '',
      message: input.message || '',
      taskId: input.taskId || '',
      taskName: input.taskName || '',
      url: input.url || '',
      hint: input.hint || '',
      detail: input.detail || '',
      progress: input.progress || '',
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_MEMORY) this.entries.splice(0, this.entries.length - MAX_MEMORY);
    this.appendLine(entry);
    this.emit('log', entry);
    this.emitCounts();
    return entry;
  }

  list({ level = 'all', keyword = '', taskId = '' } = {}) {
    const kw = String(keyword || '').trim().toLowerCase();
    return this.entries
      .filter((e) => (level === 'all' ? true : e.level === level))
      .filter((e) => (taskId ? e.taskId === taskId : true))
      .filter((e) => {
        if (!kw) return true;
        return (
          e.message.toLowerCase().includes(kw) ||
          e.title.toLowerCase().includes(kw) ||
          e.taskName.toLowerCase().includes(kw) ||
          e.url.toLowerCase().includes(kw) ||
          String(e.code).includes(kw) ||
          e.codeText.toLowerCase().includes(kw)
        );
      })
      .slice()
      .reverse();
  }

  counts() {
    const cutoff = this.cutoff;
    const recent = this.entries.filter((e) => e.ts >= cutoff);
    const error = recent.filter((e) => e.level === 'error').length;
    const warn = recent.filter((e) => e.level === 'warn').length;
    const info = recent.filter((e) => e.level === 'info').length;
    const unread = recent.filter((e) => e.level === 'error' && e.ts > this.ackTs).length;
    return { error, warn, info, total: recent.length, unread, retentionDays: this.retentionDays };
  }

  ack() {
    this.ackTs = Date.now();
    this.emitCounts();
    return this.counts();
  }

  async clear() {
    this.entries = [];
    await this.rewrite();
    this.emit('cleared');
    this.emitCounts();
    return true;
  }

  async export(target) {
    const body = this.list({}).map((e) => JSON.stringify(e)).join('\n');
    await fsp.writeFile(target, body ? `${body}\n` : '', 'utf8');
    return this.entries.length;
  }

  emitCounts() {
    this.emit('counts', this.counts());
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
  }
}

module.exports = { Logger, RETENTION_DAYS, LEVEL_RANK };
