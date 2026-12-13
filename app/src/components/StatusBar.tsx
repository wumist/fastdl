import { fmtSpeed, type Stats } from '../lib';

export default function StatusBar({ stats, onOpenSettings }: { stats: Stats; onOpenSettings: () => void }) {
  return (
    <footer className="statusbar">
      <span>
        ↓ <strong>{fmtSpeed(stats.down)}</strong>
      </span>
      <span>
        ↑ <strong>{fmtSpeed(stats.up)}</strong>
      </span>
      <span>
        活动任务 <strong>{stats.active}</strong> · 连接 <strong>{stats.connections}</strong>
      </span>
      <div className="statusbar__right">
        <span>代理：直连</span>
        <span>BT：未启用</span>
        <button type="button" className="statusbar__link" onClick={onOpenSettings} style={{ background: 'none', border: 0, cursor: 'pointer' }}>
          设置
        </button>
      </div>
    </footer>
  );
}
