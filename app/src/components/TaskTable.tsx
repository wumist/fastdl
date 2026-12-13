import { fmtBytes, fmtEta, fmtSpeed, glyphOf, metaLine, pct, STATUS_CLASS, STATUS_TEXT, type Task } from '../lib';

interface Props {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onOpenFile: (id: string) => void;
  onAdd: () => void;
  onShowError: (id: string) => void;
}

function SegProgress({ task }: { task: Task }) {
  const value = pct(task);
  const total = 16;
  const done = Math.floor((value / 100) * total);
  const running = task.status === 'downloading';
  const cells = Array.from({ length: total }, (_, i) => {
    if (i < done) return 'seg is-done';
    if (running && i === done) return 'seg is-active';
    return 'seg';
  });
  return (
    <div className="seg-progress">
      <div className="seg-track" aria-hidden="true">
        {cells.map((cls, i) => (
          <span key={i} className={cls} />
        ))}
      </div>
      <span className="seg-num">{Math.floor(value)}%</span>
    </div>
  );
}

export default function TaskTable(props: Props) {
  const { tasks, selectedId, onSelect, onOpenDetail } = props;

  return (
    <>
      <div className="table-head" role="row">
        <span>任务</span>
        <span>大小</span>
        <span>进度</span>
        <span className="col-status">状态</span>
        <span>速度</span>
        <span className="col-actions" style={{ textAlign: 'right' }}>
          操作
        </span>
      </div>

      <ul className="task-list" id="task-list">
        {tasks.map((task) => {
          const glyph = glyphOf(task.name);
          const active = task.id === selectedId;
          return (
            <li
              key={task.id}
              className={`task-row${active ? ' is-selected' : ''}`}
              data-status={task.status}
              onClick={() => onSelect(task.id)}
            >
              <div className="task-row__main">
                <div className={`file-glyph ${glyph.cls}`} aria-hidden="true">
                  {glyph.text}
                </div>
                <div className="task-row__name">
                  <a
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenDetail(task.id);
                    }}
                    title={task.url}
                  >
                    {task.name}
                  </a>
                  {task.kind === 'bt' && <span className="tag-bt">BT</span>}
                  <div className="task-row__meta">{metaLine(task)}</div>
                  {task.status === 'error' && (
                    <button
                      type="button"
                      className="link-err"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onShowError(task.id);
                      }}
                    >
                      查看错误
                    </button>
                  )}
                </div>
              </div>

              <div className="task-row__size">{task.totalBytes ? fmtBytes(task.totalBytes) : '未知'}</div>

              <SegProgress task={task} />

              <div className="col-status">
                <span className={`status-pill ${STATUS_CLASS[task.status]}`}>{STATUS_TEXT[task.status]}</span>
              </div>

              <div className={task.status === 'downloading' ? 'speed-val' : 'muted'}>
                {task.status === 'downloading' ? fmtSpeed(task.speed) : task.status === 'complete' ? fmtEta(task) : '—'}
              </div>

              <div className="task-row__actions col-actions">
                {task.status === 'complete' ? (
                  <button type="button" className="icon-btn" aria-label="打开文件" onClick={(e) => { e.stopPropagation(); props.onOpenFile(task.id); }}>
                    ↗
                  </button>
                ) : task.status === 'downloading' || task.status === 'pending' ? (
                  <button type="button" className="icon-btn" aria-label="暂停任务" onClick={(e) => { e.stopPropagation(); props.onPause(task.id); }}>
                    ⏸
                  </button>
                ) : (
                  <button type="button" className="icon-btn" aria-label="继续任务" onClick={(e) => { e.stopPropagation(); props.onResume(task.id); }}>
                    ▶
                  </button>
                )}
                <button type="button" className="icon-btn" aria-label="打开所在目录" onClick={(e) => { e.stopPropagation(); props.onOpenFolder(task.id); }}>
                  ▸
                </button>
                <button type="button" className="icon-btn" aria-label="移除任务" onClick={(e) => { e.stopPropagation(); props.onRemove(task.id); }}>
                  ✕
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {tasks.length === 0 && (
        <div className="empty">
          <div className="empty__icon" aria-hidden="true">
            ⇣
          </div>
          <div>还没有下载任务</div>
          <div className="faint">粘贴一个 HTTP/HTTPS 链接，或点击右上角新建任务</div>
          <div style={{ marginTop: 14 }}>
            <button type="button" className="btn btn--primary" onClick={props.onAdd}>
              + 新建任务
            </button>
          </div>
        </div>
      )}
    </>
  );
}

