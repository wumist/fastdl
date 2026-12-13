import { fmtBytes, type Stats } from '../lib';

export type FilterKey = 'all' | 'downloading' | 'pending' | 'complete' | 'error' | 'paused';

interface Props {
  filter: FilterKey;
  onFilter: (f: FilterKey) => void;
  counts: Record<FilterKey, number>;
  stats: Stats;
  onOpenSettings: () => void;
  view: 'tasks' | 'logs';
  onOpenLogs: () => void;
  logBadge: number;
}

const ITEMS: { key: FilterKey; label: string; icon: string; iconCls?: string }[] = [
  { key: 'all', label: '全部任务', icon: '≡' },
  { key: 'downloading', label: '下载中', icon: '', iconCls: 'nav-item__dot nav-item__dot--down' },
  { key: 'pending', label: '等待中', icon: '', iconCls: 'nav-item__dot' },
  { key: 'paused', label: '已暂停', icon: '⏸' },
  { key: 'complete', label: '已完成', icon: '', iconCls: 'nav-item__dot nav-item__dot--done' },
  { key: 'error', label: '失败', icon: '', iconCls: 'nav-item__dot nav-item__dot--err' },
];

export default function Sidebar({
  filter,
  onFilter,
  counts,
  stats,
  onOpenSettings,
  view,
  onOpenLogs,
  logBadge,
}: Props) {
  const usedPct = stats.diskTotal ? Math.max(2, Math.min(100, ((stats.diskTotal - stats.freeBytes) / stats.diskTotal) * 100)) : 0;
  return (
    <nav className="sidebar" aria-label="任务筛选与分组">
      <div className="sidebar__label">状态</div>
      {ITEMS.map((item) => (
        <button
          key={item.key}
          type="button"
          className={`nav-item${view === 'tasks' && filter === item.key ? ' is-active' : ''}`}
          aria-pressed={view === 'tasks' && filter === item.key}
          onClick={() => {
            if (view !== 'tasks') onOpenLogs();
            onFilter(item.key);
          }}
        >
          {item.iconCls ? (
            <span className={`nav-item__icon ${item.iconCls}`} aria-hidden="true" />
          ) : (
            <span className="nav-item__icon" aria-hidden="true">
              {item.icon}
            </span>
          )}
          <span>{item.label}</span>
          <span className="nav-item__count">{counts[item.key]}</span>
        </button>
      ))}

      <div className="sidebar__label">诊断</div>
      <button
        type="button"
        className={`nav-item${view === 'logs' ? ' is-active' : ''}`}
        aria-pressed={view === 'logs'}
        onClick={onOpenLogs}
      >
        <span className="nav-item__icon" aria-hidden="true">
          ≡
        </span>
        <span>日志</span>
        {logBadge > 0 ? (
          <span className="nav-item__count nav-item__count--alert">{logBadge}</span>
        ) : (
          <span className="nav-item__count">0</span>
        )}
      </button>

      <div className="sidebar__label">分组</div>
      <button type="button" className="nav-item" disabled title="自定义分组将在下一版开放">
        <span className="nav-item__icon" aria-hidden="true">
          ▸
        </span>
        <span className="faint">未分组</span>
        <span className="nav-item__count">{counts.all}</span>
      </button>

      <div className="sidebar__spacer" />

      <div className="sidebar__disk">
        <div>剩余 {fmtBytes(stats.freeBytes)}</div>
        <div className="disk-bar">
          <span style={{ width: `${usedPct}%` }} />
        </div>
        <div title={stats.defaultDir}>默认目录 {stats.defaultDir || '—'}</div>
      </div>

      <button type="button" className="nav-item" onClick={onOpenSettings}>
        <span className="nav-item__icon" aria-hidden="true">
          ⚙
        </span>
        <span>设置</span>
      </button>
    </nav>
  );
}
