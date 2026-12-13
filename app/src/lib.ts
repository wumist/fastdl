export type TaskStatus = 'pending' | 'downloading' | 'paused' | 'complete' | 'error';

export interface Segment {
  start: number;
  end: number;
  done: number;
}

export interface Task {
  id: string;
  kind?: 'http' | 'bt';
  seeders?: number;
  name: string;
  url: string;
  dir: string;
  savePath: string;
  totalBytes: number;
  downloadedBytes: number;
  status: TaskStatus;
  speed: number;
  connections: number;
  ranges: boolean;
  segments: Segment[];
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface Stats {
  down: number;
  up: number;
  active: number;
  connections: number;
  total: number;
  waiting: number;
  complete: number;
  error: number;
  freeBytes: number;
  diskTotal: number;
  defaultDir: string;
}

export interface Settings {
  defaultDir: string;
  maxConcurrent: number;
  connections: number;
  globalDownLimit: number;
  notifyOnComplete: boolean;
  autoResumeOnStart: boolean;
}

export interface AddResult {
  added: Task[];
  errors: string[];
}

export function fmtBytes(n: number): string {
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function fmtSpeed(n: number): string {
  if (!n || n <= 0) return '—';
  return `${fmtBytes(n)}/s`;
}

export function pct(task: Task): number {
  if (task.status === 'complete') return 100;
  if (!task.totalBytes) return 0;
  return Math.max(0, Math.min(100, (task.downloadedBytes / task.totalBytes) * 100));
}

export function fmtEta(task: Task): string {
  if (task.status === 'complete') return '已完成';
  if (task.status === 'error') return '已中断';
  if (!task.speed || !task.totalBytes) return '计算中';
  const rest = task.totalBytes - task.downloadedBytes;
  const sec = Math.max(1, Math.round(rest / task.speed));
  if (sec < 60) return `剩余 ${sec} 秒`;
  if (sec < 3600) return `剩余 ${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
  return `剩余 ${Math.floor(sec / 3600)} 小时 ${Math.floor((sec % 3600) / 60)} 分`;
}

export function glyphOf(name: string): { text: string; cls: string } {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['iso', 'img', 'dmg'].includes(ext)) return { text: 'ISO', cls: 'file-glyph--iso' };
  if (['zip', 'rar', '7z', 'tar', 'gz', 'xz'].includes(ext)) return { text: 'ZIP', cls: 'file-glyph--zip' };
  if (['exe', 'msi', 'msix', 'appx'].includes(ext)) return { text: 'EXE', cls: 'file-glyph--exe' };
  if (['whl', 'apk', 'deb', 'rpm', 'pkg'].includes(ext)) return { text: ext.slice(0, 3).toUpperCase(), cls: 'file-glyph--zip' };
  if (['mp4', 'mkv', 'avi', 'mov', 'ts'].includes(ext)) return { text: 'VID', cls: 'file-glyph--bt' };
  return { text: (ext || 'FILE').slice(0, 3).toUpperCase(), cls: '' };
}

export const STATUS_TEXT: Record<TaskStatus, string> = {
  pending: '等待中',
  downloading: '下载中',
  paused: '已暂停',
  complete: '已完成',
  error: '失败',
};

export const STATUS_CLASS: Record<TaskStatus, string> = {
  pending: 'status-pill--wait',
  downloading: 'status-pill--down',
  paused: 'status-pill--wait',
  complete: 'status-pill--done',
  error: 'status-pill--err',
};

export function metaLine(task: Task): string {
  const proto = task.kind === 'bt' ? 'BT' : /^https:/i.test(task.url) ? 'HTTPS' : 'HTTP';
  if (task.kind === 'bt' && task.status !== 'complete' && task.status !== 'error') {
    const conns = task.connections ? `${task.connections} 个连接` : '等待 peer';
    const seeds = task.seeders ? ` / ${task.seeders} 做种` : '';
    return `${proto} · ${conns}${seeds} · ${task.totalBytes ? fmtEta(task) : '获取元数据中…'}`;
  }
  if (task.status === 'complete') {
    const cost = task.finishedAt && task.createdAt ? Math.max(1, Math.round((task.finishedAt - task.createdAt) / 1000)) : 0;
    return `已完成 · ${cost ? `用时 ${cost} 秒` : '校验通过'} · ${task.dir}`;
  }
  if (task.status === 'error') return `${task.error || '下载失败'} · ${task.dir}`;
  if (task.status === 'paused') return `已暂停 · 已下载 ${fmtBytes(task.downloadedBytes)} · ${task.dir}`;
  const conns = task.ranges ? `${task.connections} 连接` : '单连接（源不支持分片）';
  return `${proto} · ${conns} · ${fmtEta(task)}`;
}


/* ---------------- 日志 ---------------- */

export type LogLevel = 'error' | 'warn' | 'info';

export interface LogEntry {
  id: string;
  ts: number;
  level: LogLevel;
  code: number;
  codeText: string;
  title: string;
  message: string;
  taskId: string;
  taskName: string;
  url: string;
  hint: string;
  detail: string;
  progress: string;
}

export interface LogCounts {
  error: number;
  warn: number;
  info: number;
  total: number;
  unread: number;
  retentionDays: number;
}

export const LOG_LABEL: Record<LogLevel, string> = { error: 'ERROR', warn: 'WARN', info: 'INFO' };

function pad(n: number) {
  return n < 10 ? `0${n}` : String(n);
}

export function fmtClock(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function fmtDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${fmtClock(ts)}`;
}
