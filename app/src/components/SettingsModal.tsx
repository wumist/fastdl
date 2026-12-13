import { useState } from 'react';
import type { Settings } from '../lib';

interface Props {
  settings: Settings;
  version: string;
  onClose: () => void;
  onPickDir: () => Promise<string | null>;
  onSave: (patch: Partial<Settings>) => Promise<void>;
}

export default function SettingsModal({ settings, version, onClose, onPickDir, onSave }: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [busy, setBusy] = useState(false);

  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));

  const save = async () => {
    setBusy(true);
    try {
      await onSave({
        defaultDir: draft.defaultDir,
        maxConcurrent: Number(draft.maxConcurrent) || 3,
        connections: Number(draft.connections) || 8,
        notifyOnComplete: draft.notifyOnComplete,
        autoResumeOnStart: draft.autoResumeOnStart,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal modal--wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="设置">
        <div className="modal__head">
          <div className="modal__title">设置</div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal__body">
          <div className="set-section">
            <h2>下载</h2>
            <p className="faint">默认值会带入「新建任务」弹窗，减少每次填写。</p>
            <div className="set-card">
              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">默认下载目录</div>
                  <div className="set-row__desc">任务未指定目录时保存到这里</div>
                </div>
                <div className="set-row__control" style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input input--mono"
                    value={draft.defaultDir}
                    onChange={(e) => patch({ defaultDir: e.target.value })}
                    style={{ minWidth: 280 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const picked = await onPickDir();
                      if (picked) patch({ defaultDir: picked });
                    }}
                  >
                    浏览…
                  </button>
                </div>
              </div>

              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">最大同时下载数</div>
                  <div className="set-row__desc">超出数量的任务进入等待队列，完成后自动补位</div>
                </div>
                <div className="set-row__control">
                  <select
                    className="select"
                    value={draft.maxConcurrent}
                    onChange={(e) => patch({ maxConcurrent: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4, 5, 6, 8].map((n) => (
                      <option key={n} value={n}>
                        {n} 个
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">单任务默认连接数</div>
                  <div className="set-row__desc">分片下载并发数，源站支持 Range 时生效</div>
                </div>
                <div className="set-row__control">
                  <select className="select" value={draft.connections} onChange={(e) => patch({ connections: Number(e.target.value) })}>
                    {[1, 2, 4, 8, 12, 16].map((n) => (
                      <option key={n} value={n}>
                        {n} 连接
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div className="set-section">
            <h2>行为</h2>
            <div className="set-card">
              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">启动时恢复未完成任务</div>
                  <div className="set-row__desc">上次退出时正在下载的任务，启动后自动续传</div>
                </div>
                <div className="set-row__control">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={draft.autoResumeOnStart}
                      onChange={(e) => patch({ autoResumeOnStart: e.target.checked })}
                    />
                    <span className="switch__track" />
                  </label>
                </div>
              </div>

              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">完成后发送系统通知</div>
                  <div className="set-row__desc">后台完成时用系统通知提醒，不抢焦点</div>
                </div>
                <div className="set-row__control">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={draft.notifyOnComplete}
                      onChange={(e) => patch({ notifyOnComplete: e.target.checked })}
                    />
                    <span className="switch__track" />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="set-section">
            <h2>关于</h2>
            <div className="set-card">
              <div className="set-row">
                <div className="set-row__text">
                  <div className="set-row__title">极速下载 FastDL</div>
                  <div className="set-row__desc">
                    版本 {version} · 本地单机 · 无账号、无上报。当前为 HTTP/HTTPS 引擎，BT 内核在下一里程碑接入。
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="modal__foot">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={save}>
            {busy ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
}
