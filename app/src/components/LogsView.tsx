import { useMemo, useState } from 'react';
import { fmtClock, fmtDate, LOG_LABEL, type LogCounts, type LogEntry, type LogLevel } from '../lib';

export type LogFilter = 'all' | LogLevel;

interface Props {
  entries: LogEntry[];
  counts: LogCounts;
  level: LogFilter;
  onLevel: (l: LogFilter) => void;
  keyword: string;
  onKeyword: (k: string) => void;
  expandedId: string | null;
  onToggle: (id: string) => void;
  taskFilter: { id: string; name: string } | null;
  onClearTaskFilter: () => void;
  onExport: () => void;
  onClear: () => void;
  onRetryTask: (id: string) => void;
  onOpenSettings: () => void;
  onBack: () => void;
}

function copyText(text: string) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  const el = document.createElement('textarea');
  el.value = text;
  document.body.appendChild(el);
  el.select();
  document.execCommand('copy');
  el.remove();
  return Promise.resolve();
}

function diagnose(e: LogEntry) {
  return [
    `[${fmtDate(e.ts)}] ${LOG_LABEL[e.level]} ${e.title}`,
    `message: ${e.message}`,
    e.code ? `errorCode: ${e.code} (${e.codeText})` : '',
    e.taskName ? `task: ${e.taskName}` : '',
    e.url ? `url: ${e.url}` : '',
    e.progress ? `progress: ${e.progress}` : '',
    e.hint ? `hint: ${e.hint}` : '',
    e.detail ? `stack:\n${e.detail}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export default function LogsView({
  entries,
  counts,
  level,
  onLevel,
  keyword,
  onKeyword,
  expandedId,
  onToggle,
  taskFilter,
  onClearTaskFilter,
  onExport,
  onClear,
  onRetryTask,
  onOpenSettings,
  onBack,
}: Props) {
  const [copied, setCopied] = useState<string | null>(null);

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return entries
      .filter((e) => (level === 'all' ? true : e.level === level))
      .filter((e) => (taskFilter ? e.taskId === taskFilter.id : true))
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
      });
  }, [entries, level, keyword, taskFilter]);

  const handleCopy = (e: LogEntry) => {
    copyText(diagnose(e)).then(() => {
      setCopied(e.id);
      window.setTimeout(() => setCopied(null), 1600);
    });
  };

  return (
    <main id="main-content" tabIndex={-1}>
      <div className="toolbar">
        <h1 className="toolbar__title">日志与错误中心</h1>
        <span className="badge">
          近 {counts.retentionDays} 天 · {counts.total} 条
        </span>

        <div className="toolbar__spacer" />

        <div className="search">
          <span aria-hidden="true" className="faint">
            ⌕
          </span>
          <input
            type="search"
            value={keyword}
            onChange={(e) => onKeyword(e.target.value)}
            placeholder="搜索错误信息、文件名或错误码"
            aria-label="搜索日志"
          />
        </div>

        <div className="segmented" role="group" aria-label="日志级别筛选">
          <button type="button" aria-pressed={level === 'all'} onClick={() => onLevel('all')}>
            全部
          </button>
          <button type="button" aria-pressed={level === 'error'} onClick={() => onLevel('error')}>
            错误 {counts.error}
          </button>
          <button type="button" aria-pressed={level === 'warn'} onClick={() => onLevel('warn')}>
            警告 {counts.warn}
          </button>
          <button type="button" aria-pressed={level === 'info'} onClick={() => onLevel('info')}>
            信息 {counts.info}
          </button>
        </div>

        <button type="button" className="btn" onClick={onExport}>
          导出日志
        </button>
        <button type="button" className="btn btn--danger" onClick={onClear}>
          清空
        </button>
      </div>

      <div className="summary-strip">
        <div className="stat-card">
          <div className="stat-card__k">错误</div>
          <div className="stat-card__v stat-card__v--err">{counts.error}</div>
          <div className="stat-card__sub">下载失败、创建任务失败</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__k">警告</div>
          <div className="stat-card__v stat-card__v--warn">{counts.warn}</div>
          <div className="stat-card__sub">分片重试、源站不稳定</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__k">信息</div>
          <div className="stat-card__v">{counts.info}</div>
          <div className="stat-card__sub">任务创建、暂停、完成</div>
        </div>
        <div className="stat-card">
          <div className="stat-card__k">保留策略</div>
          <div className="stat-card__v stat-card__v--ok">{counts.retentionDays} 天</div>
          <div className="stat-card__sub">超期自动清理，导出不受限</div>
        </div>
      </div>

      {taskFilter && (
        <div className="notice notice--inline">
          <span>
            正在查看任务 <strong>{taskFilter.name}</strong> 的日志
          </span>
          <button type="button" className="btn btn--sm" onClick={onClearTaskFilter}>
            查看全部日志
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="empty">
          <div className="empty__icon" aria-hidden="true">
            ✓
          </div>
          <div className="empty__title">没有匹配的日志</div>
          <div className="empty__text">
            {entries.length === 0 ? '当前还没有任何日志记录，下载任务的动作会自动记录在这里。' : '试试换个关键词，或切换级别筛选。'}
          </div>
          <button type="button" className="btn btn--primary" onClick={onBack}>
            返回任务列表
          </button>
        </div>
      ) : (
        <ul className="log-feed">
          {visible.map((e) => {
            const open = expandedId === e.id;
            return (
              <li key={e.id} className={`log-entry${open ? ' is-open' : ''}`} data-log-level={e.level}>
                <button
                  type="button"
                  className="log-entry__head"
                  aria-expanded={open}
                  onClick={() => onToggle(e.id)}
                >
                  <span className="log-entry__time">{fmtClock(e.ts)}</span>
                  <span className={`lvl lvl--${e.level}`}>{LOG_LABEL[e.level]}</span>
                  <span className="log-entry__msg">
                    {e.message}
                    {e.code ? <code> errorCode={e.code}</code> : null}
                  </span>
                  <span className="log-entry__task">{e.taskName || '—'}</span>
                  <span className="log-entry__caret" aria-hidden="true">
                    ▸
                  </span>
                </button>

                {open && (
                  <div className="log-entry__detail">
                    <div className="log-detail-grid">
                      <span className="faint">错误码</span>
                      <span>{e.code ? `${e.code} · ${e.codeText}` : '—'}</span>
                      <span className="faint">发生时间</span>
                      <span>{fmtDate(e.ts)}</span>
                      <span className="faint">任务</span>
                      <span>{e.taskName || '—'}</span>
                      <span className="faint">请求地址</span>
                      <span className="mono">{e.url || '—'}</span>
                      <span className="faint">下载进度</span>
                      <span>{e.progress || '—'}</span>
                      <span className="faint">可能原因</span>
                      <span>{e.hint || '—'}</span>
                    </div>

                    {e.detail && <div className="stack">{e.detail}</div>}

                    <div className="log-actions">
                      <button type="button" className="btn btn--sm" onClick={() => handleCopy(e)}>
                        {copied === e.id ? '已复制' : '复制诊断信息'}
                      </button>
                      {e.taskId && (
                        <button type="button" className="btn btn--sm" onClick={() => onRetryTask(e.taskId)}>
                          回到任务重试
                        </button>
                      )}
                      <button type="button" className="btn btn--sm" onClick={onOpenSettings}>
                        打开设置
                      </button>
                      <span className="faint">{e.hint}</span>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

