import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TitleBar from './components/TitleBar';
import Sidebar, { type FilterKey } from './components/Sidebar';
import TaskTable from './components/TaskTable';
import StatusBar from './components/StatusBar';
import DetailDrawer from './components/DetailDrawer';
import AddTaskModal from './components/AddTaskModal';
import SettingsModal from './components/SettingsModal';
import LogsView, { type LogFilter } from './components/LogsView';
import type { LogCounts, LogEntry, Settings, Stats, Task } from './lib';

const EMPTY_STATS: Stats = {
  down: 0,
  up: 0,
  active: 0,
  connections: 0,
  total: 0,
  waiting: 0,
  complete: 0,
  error: 0,
  freeBytes: 0,
  diskTotal: 0,
  defaultDir: '',
};

const EMPTY_COUNTS: LogCounts = { error: 0, warn: 0, info: 0, total: 0, unread: 0, retentionDays: 3 };

export default function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [version, setVersion] = useState('0.1');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [keyword, setKeyword] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [modal, setModal] = useState<'add' | 'settings' | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [view, setView] = useState<'tasks' | 'logs'>('tasks');
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [logCounts, setLogCounts] = useState<LogCounts>(EMPTY_COUNTS);
  const [logLevel, setLogLevel] = useState<LogFilter>('all');
  const [logKeyword, setLogKeyword] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [logTaskFilter, setLogTaskFilter] = useState<{ id: string; name: string } | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // macOS 菜单“设置…”入口
  useEffect(() => {
    if (!window.fastdl?.onOpenSettings) return;
    return window.fastdl.onOpenSettings(() => setModal('settings'));
  }, []);

  useEffect(() => {
    if (!window.fastdl) return;
    let alive = true;
    window.fastdl.listTasks().then((list) => alive && setTasks(list));
    window.fastdl.getStats().then((s) => alive && setStats(s));
    window.fastdl.getSettings().then((s) => alive && setSettings(s));
    window.fastdl.getVersion().then((v) => alive && setVersion(v));

    const offTasks = window.fastdl.onTasks((list) => setTasks(list));
    const timer = window.setInterval(() => {
      window.fastdl.getStats().then((s) => alive && setStats(s));
    }, 1500);

    return () => {
      alive = false;
      offTasks();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!window.fastdl || !window.fastdl.logs) return;
    let alive = true;
    window.fastdl.logs.list().then((list) => alive && setLogEntries(list));
    window.fastdl.logs.counts().then((c) => alive && setLogCounts(c));
    const offAppend = window.fastdl.logs.onAppend((entry) => {
      setLogEntries((prev) => [entry, ...prev].slice(0, 2000));
    });
    const offCounts = window.fastdl.logs.onCounts((c) => setLogCounts(c));
    return () => {
      alive = false;
      offAppend();
      offCounts();
    };
  }, []);

  const counts = useMemo(() => {
    const c = { all: tasks.length, downloading: 0, pending: 0, complete: 0, error: 0, paused: 0 };
    for (const t of tasks) {
      if (t.status === 'downloading') c.downloading += 1;
      else if (t.status === 'pending') c.pending += 1;
      else if (t.status === 'complete') c.complete += 1;
      else if (t.status === 'error') c.error += 1;
      else if (t.status === 'paused') c.paused += 1;
    }
    return c;
  }, [tasks]);

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return tasks.filter((t) => {
      const matchFilter =
        filter === 'all'
          ? true
          : filter === 'downloading'
            ? t.status === 'downloading' || t.status === 'pending'
            : t.status === filter;
      const matchKw = !kw || t.name.toLowerCase().includes(kw) || t.url.toLowerCase().includes(kw);
      return matchFilter && matchKw;
    });
  }, [tasks, filter, keyword]);

  const drawerTask = useMemo(() => tasks.find((t) => t.id === drawerId) || null, [tasks, drawerId]);

  const drawerLogs = useMemo(() => {
    if (!drawerTask) return [];
    return logEntries
      .filter((e) => e.taskId === drawerTask.id)
      .slice(0, 8)
      .reverse();
  }, [logEntries, drawerTask]);

  const act = useCallback(
    async (fn: () => Promise<unknown>, okMsg?: string) => {
      try {
        await fn();
        if (okMsg) notify(okMsg);
      } catch (err) {
        notify(err instanceof Error ? err.message : '操作失败');
      }
    },
    [notify],
  );

  const handleAdd = useCallback(
    async (payload: { urls: string; dir: string; connections: number }) => {
      if (!window.fastdl) return { added: 0, errors: ['桌面端接口未就绪'] };
      const res = await window.fastdl.addTasks(payload);
      if (res.added.length) notify(`已添加 ${res.added.length} 个任务`);
      return { added: res.added.length, errors: res.errors };
    },
    [notify],
  );

  const openLogs = useCallback(
    (taskId?: string) => {
      setView('logs');
      setDrawerId(null);
      if (taskId) {
        const t = tasks.find((x) => x.id === taskId);
        setLogTaskFilter({ id: taskId, name: t ? t.name : '该任务' });
        setLogLevel('all');
        const first = logEntries.find((e) => e.taskId === taskId);
        setExpandedLogId(first ? first.id : null);
      }
      if (window.fastdl?.logs) window.fastdl.logs.ack().then((c) => setLogCounts(c)).catch(() => {});
    },
    [tasks, logEntries],
  );

  const openTaskList = useCallback(() => {
    setView('tasks');
    setLogTaskFilter(null);
    setExpandedLogId(null);
  }, []);

  const retryFromLog = useCallback(
    async (taskId: string) => {
      await act(() => window.fastdl.resumeTask(taskId));
      setView('tasks');
      setFilter('all');
      notify('已回到任务列表并重新排队');
    },
    [act, notify],
  );

  const clearLogs = useCallback(async () => {
    if (!window.confirm('确定清空全部日志？清空后不可恢复，导出功能不受影响。')) return;
    await window.fastdl.logs.clear();
    setLogEntries([]);
    setExpandedLogId(null);
    notify('日志已清空');
  }, [notify]);

  const exportLogs = useCallback(async () => {
    const res = await window.fastdl.logs.exportFile();
    if (res) notify(`已导出 ${res.count} 条日志到 ${res.path}`);
  }, [notify]);

  return (
    <div className="app">
      <TitleBar stats={stats} version={version} />

      <Sidebar
        filter={filter}
        onFilter={(f) => {
          setFilter(f);
          setView('tasks');
        }}
        counts={counts}
        stats={stats}
        onOpenSettings={() => setModal('settings')}
        view={view}
        onOpenLogs={() => openLogs()}
        logBadge={logCounts.error}
      />

      {view === 'logs' ? (
        <LogsView
          entries={logEntries}
          counts={logCounts}
          level={logLevel}
          onLevel={setLogLevel}
          keyword={logKeyword}
          onKeyword={setLogKeyword}
          expandedId={expandedLogId}
          onToggle={(id) => setExpandedLogId((prev) => (prev === id ? null : id))}
          taskFilter={logTaskFilter}
          onClearTaskFilter={() => setLogTaskFilter(null)}
          onExport={exportLogs}
          onClear={clearLogs}
          onRetryTask={retryFromTaskLog(retryFromLog)}
          onOpenSettings={() => setModal('settings')}
          onBack={openTaskList}
        />
      ) : (
        <main id="main-content" tabIndex={-1}>
          <div className="toolbar">
            <h1 className="toolbar__title">
              {filter === 'all' ? '全部任务' : filter === 'downloading' ? '下载中' : filter === 'pending' ? '等待中' : filter === 'complete' ? '已完成' : filter === 'error' ? '失败' : '已暂停'}
            </h1>
            <span className="badge">
              {visible.length} 个任务 · {stats.active} 个进行中
            </span>

            <div className="toolbar__spacer" />

            <div className="search">
              <span aria-hidden="true" className="faint">
                ⌕
              </span>
              <input
                type="search"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索文件名或链接"
                aria-label="搜索任务"
              />
            </div>

            <button type="button" className="btn" onClick={() => setModal('settings')}>
              设置
            </button>
            <button type="button" className="btn btn--primary" onClick={() => setModal('add')}>
              + 新建任务
            </button>
          </div>

          <TaskTable
            tasks={visible}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenDetail={setDrawerId}
            onPause={(id) => act(() => window.fastdl.pauseTask(id))}
            onResume={(id) => act(() => window.fastdl.resumeTask(id))}
            onRemove={(id) => act(() => window.fastdl.removeTask(id, false), '任务已移除（文件保留）')}
            onOpenFolder={(id) => act(() => window.fastdl.openFolder(id))}
            onOpenFile={(id) => act(() => window.fastdl.openFile(id))}
            onAdd={() => setModal('add')}
            onShowError={(id) => openLogs(id)}
          />

          <div className="drop-hint">
            <span aria-hidden="true">⇣</span> 拖入链接即可开始下载 · 支持多行批量添加 · BT 内核接入中
          </div>
        </main>
      )}

      <StatusBar stats={stats} onOpenSettings={() => setModal('settings')} />

      {drawerTask && (
        <DetailDrawer
          task={drawerTask}
          taskLogs={drawerLogs}
          onOpenLogs={(id) => openLogs(id)}
          onClose={() => setDrawerId(null)}
          onPause={(id) => act(() => window.fastdl.pauseTask(id))}
          onResume={(id) => act(() => window.fastdl.resumeTask(id))}
          onRemove={(id) => {
            act(() => window.fastdl.removeTask(id, false), '任务已移除（文件保留）');
            setDrawerId(null);
          }}
          onOpenFolder={(id) => act(() => window.fastdl.openFolder(id))}
          onOpenFile={(id) => act(() => window.fastdl.openFile(id))}
        />
      )}

      {modal === 'add' && settings && (
        <AddTaskModal
          defaultDir={settings.defaultDir}
          defaultConnections={settings.connections}
          onPickDir={() => window.fastdl.pickDirectory()}
          onPickTorrent={() => window.fastdl.pickTorrentFiles()}
          onClose={() => setModal(null)}
          onSubmit={async (payload) => {
            const res = await handleAdd(payload);
            if (!res.errors.length) setModal(null);
            return res;
          }}
        />
      )}

      {modal === 'settings' && settings && (
        <SettingsModal
          settings={settings}
          version={version}
          onPickDir={() => window.fastdl.pickDirectory()}
          onClose={() => setModal(null)}
          onSave={async (patch) => {
            const next = await window.fastdl.saveSettings(patch);
            setSettings(next);
            notify('设置已保存');
            setModal(null);
          }}
        />
      )}

      {toast && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            bottom: 48,
            transform: 'translateX(-50%)',
            background: 'var(--color-surface-raised)',
            border: '1px solid var(--color-border-strong)',
            color: 'var(--color-text)',
            padding: '8px 14px',
            borderRadius: 8,
            zIndex: 60,
            boxShadow: 'var(--shadow-modal)',
            maxWidth: 520,
          }}
          role="status"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

function retryFromTaskLog(fn: (taskId: string) => void) {
  return (taskId: string) => fn(taskId);
}

