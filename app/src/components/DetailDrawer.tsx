import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtBytes, fmtClock, fmtEta, fmtSpeed, pct, STATUS_TEXT, type LogEntry, type Task } from '../lib';

interface Props {
  task: Task;
  taskLogs: LogEntry[];
  onOpenLogs: (id: string) => void;
  onClose: () => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onOpenFile: (id: string) => void;
}

const SAMPLES = 72;

export default function DetailDrawer({
  task,
  taskLogs,
  onOpenLogs,
  onClose,
  onPause,
  onResume,
  onRemove,
  onOpenFolder,
  onOpenFile,
}: Props) {
  const [history, setHistory] = useState<number[]>(() => new Array(SAMPLES).fill(0));
  const lastId = useRef<string>('');

  useEffect(() => {
    if (lastId.current !== task.id) {
      lastId.current = task.id;
      setHistory(new Array(SAMPLES).fill(0));
    }
  }, [task.id]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setHistory((prev) => {
        const next = prev.length ? prev.slice(1) : new Array(SAMPLES).fill(0);
        next.push(task.status === 'downloading' ? task.speed : 0);
        return next;
      });
    }, 700);
    return () => window.clearInterval(timer);
  }, [task.id, task.status, task.speed]);

  const maxSpeed = Math.max(1, ...history);
  const points = useMemo(() => {
    const w = 100;
    const h = 36;
    const step = w / Math.max(1, history.length - 1);
    return history.map((v, i) => `${(i * step).toFixed(2)},${(h - (v / maxSpeed) * h).toFixed(2)}`).join(' ');
  }, [history, maxSpeed]);

  const value = pct(task);
  const cells = 96;
  const doneCells = Math.floor((value / 100) * cells);
  const activeSeg = task.segments.find((s) => s.done < s.end - s.start + 1);

  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="任务详情">
        <div className="drawer__head">
          <div style={{ minWidth: 0 }}>
            <div className="drawer__title" title={task.name}>
              {task.name}
            </div>
            <div className="drawer__sub" title={task.url}>
              {task.url}
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭详情" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="drawer__body">
          <div className="panel">
            <div className="panel__title">传输</div>
            <div className="kv-grid">
              <div className="kv">
                <div className="kv__k">进度</div>
                <div className="kv__v kv__v--accent">{value.toFixed(1)}%</div>
              </div>
              <div className="kv">
                <div className="kv__k">已下载 / 总量</div>
                <div className="kv__v">
                  {fmtBytes(task.downloadedBytes)} / {task.totalBytes ? fmtBytes(task.totalBytes) : '未知'}
                </div>
              </div>
              <div className="kv">
                <div className="kv__k">当前速度</div>
                <div className="kv__v">{fmtSpeed(task.speed)}</div>
              </div>
              <div className="kv">
                <div className="kv__k">预计剩余</div>
                <div className="kv__v">{fmtEta(task)}</div>
              </div>
              <div className="kv">
                <div className="kv__k">连接数</div>
                <div className="kv__v">
                  {task.ranges ? `${task.segments.filter((s) => s.done < s.end - s.start + 1).length} / ${task.segments.length}` : '1'}
                </div>
              </div>
              <div className="kv">
                <div className="kv__k">状态</div>
                <div className="kv__v">{STATUS_TEXT[task.status]}</div>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel__title">速度曲线（最近 50 秒）</div>
            <svg className="chart" viewBox="0 0 100 36" preserveAspectRatio="none" style={{ width: '100%', height: 96 }}>
              <polygon points={`0,36 ${points} 100,36`} fill="rgba(45, 212, 191, 0.12)" stroke="none" />
              <polyline points={points} fill="none" stroke="var(--color-primary)" strokeWidth="0.7" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="faint">峰值 {maxSpeed > 1 ? fmtSpeed(maxSpeed) : '—'}</div>
          </div>

          <div className="panel">
            <div className="panel__title">分片进度</div>
            <div className="piece-grid" aria-hidden="true">
              {Array.from({ length: cells }, (_, i) => {
                const cls = i < doneCells ? 'piece is-done' : i === doneCells && task.status === 'downloading' ? 'piece is-hot' : 'piece';
                return <span key={i} className={cls} />;
              })}
            </div>
            <div className="legend">
              <span className="l-done">已下载</span>
              <span className="l-hot">进行中</span>
              <span className="l-miss">未开始</span>
            </div>
            {activeSeg && (
              <div className="faint mono" style={{ marginTop: 8 }}>
                分片 {task.segments.indexOf(activeSeg) + 1}/{task.segments.length} · 区间 {fmtBytes(activeSeg.start)} –{' '}
                {fmtBytes(activeSeg.end)} · 已完成 {fmtBytes(activeSeg.done)}
              </div>
            )}
          </div>

          <div className="panel">
            <div className="panel__title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>日志</span>
              <button type="button" className="btn btn--sm" onClick={() => onOpenLogs(task.id)}>
                查看全部 →
              </button>
            </div>
            <div className="log">
              {taskLogs.length === 0 && (
                <div className="faint">暂无日志记录，下载动作会自动记录在这里。</div>
              )}
              {taskLogs.map((e) => (
                <div key={e.id}>
                  <b>{fmtClock(e.ts)}</b> [{e.level.toUpperCase()}] {e.message}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="drawer__foot">
          {task.status === 'downloading' || task.status === 'pending' ? (
            <button type="button" className="btn" onClick={() => onPause(task.id)}>
              暂停
            </button>
          ) : task.status !== 'complete' ? (
            <button type="button" className="btn btn--primary" onClick={() => onResume(task.id)}>
              继续
            </button>
          ) : (
            <button type="button" className="btn btn--primary" onClick={() => onOpenFile(task.id)}>
              打开文件
            </button>
          )}
          <button type="button" className="btn" onClick={() => onOpenFolder(task.id)}>
            打开目录
          </button>
          <div className="toolbar__spacer" />
          <button type="button" className="btn btn--danger" onClick={() => onRemove(task.id)}>
            移除任务
          </button>
        </div>
      </aside>
    </>
  );
}
