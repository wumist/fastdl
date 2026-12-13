import { fmtSpeed, type Stats } from '../lib';

export default function TitleBar({ stats, version }: { stats: Stats; version: string }) {
  const api = typeof window !== 'undefined' ? window.fastdl : undefined;
  const isMac = api?.platform === 'darwin';
  return (
    <header className={isMac ? 'titlebar titlebar--mac' : 'titlebar'}>
      <div className="brand">
        <span className="brand__mark" aria-hidden="true">
          ↓
        </span>
        <span>极速下载</span>
        <span className="brand__sub">FastDL {version}</span>
      </div>
      <div className="titlebar__spacer" />
      <div className="titlebar__meter">
        <span>
          ↓ <strong>{fmtSpeed(stats.down)}</strong>
        </span>
        <span>
          ↑ <strong>{fmtSpeed(stats.up)}</strong>
        </span>
        <span>
          活动 <strong>{stats.active}</strong>
        </span>
      </div>
      {!isMac && (
      <div className="win-controls">
        <button type="button" aria-label="最小化" onClick={() => api?.win.minimize()}>
          ─
        </button>
        <button type="button" aria-label="最大化" onClick={() => api?.win.toggleMaximize()}>
          ▢
        </button>
        <button type="button" className="is-close" aria-label="关闭" onClick={() => api?.win.close()}>
          ✕
        </button>
      </div>
      )}
    </header>
  );
}
