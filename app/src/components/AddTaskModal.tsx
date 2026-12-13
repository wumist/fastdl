import { useRef, useState } from 'react';

interface Props {
  defaultDir: string;
  defaultConnections: number;
  onClose: () => void;
  onPickDir: () => Promise<string | null>;
  onPickTorrent: () => Promise<string[]>;
  onSubmit: (payload: { urls: string; dir: string; connections: number }) => Promise<{ added: number; errors: string[] }>;
}

export default function AddTaskModal({ defaultDir, defaultConnections, onClose, onPickDir, onPickTorrent, onSubmit }: Props) {
  const [urls, setUrls] = useState('');
  const [dir, setDir] = useState(defaultDir);
  const [connections, setConnections] = useState(defaultConnections);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const isBt = /^magnet:\?/i.test(urls.trim()) || /\.torrent(\?|$)/i.test(urls.trim());
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const submit = async () => {
    if (!urls.trim() || busy) return;
    setBusy(true);
    setErrors([]);
    try {
      const res = await onSubmit({ urls, dir, connections });
      if (res.errors.length) setErrors(res.errors);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : '添加失败']);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="新建下载任务">
        <div className="modal__head">
          <div className="modal__title">新建下载任务</div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal__body">
          <div className="field">
            <label className="field__label" htmlFor="urls">
              下载链接
            </label>
            <textarea
              id="urls"
              ref={inputRef}
              className="textarea input--mono"
              rows={5}
              autoFocus
              placeholder={'每行一个链接，例如：\nhttps://mirrors.tuna.tsinghua.edu.cn/ubuntu-releases/24.04/ubuntu-24.04.1-desktop-amd64.iso'}
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
              }}
            />
            <div className="field__hint">
              支持 HTTP / HTTPS / 磁力链接 / .torrent，多行批量添加；Ctrl + Enter 开始下载
              <button
                type="button"
                className="link-inline"
                style={{ marginLeft: 8 }}
                onClick={async () => {
                  const files = await onPickTorrent();
                  if (files.length) {
                    setUrls((prev) => [prev.trim(), ...files].filter(Boolean).join('\n'));
                  }
                }}
              >
                选择种子文件…
              </button>
            </div>
          </div>

          <div className="row">
            <div className="field">
              <label className="field__label" htmlFor="dir">
                保存目录
              </label>
              <input id="dir" className="input input--mono" value={dir} onChange={(e) => setDir(e.target.value)} />
            </div>
            <div className="field field--fixed" style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const picked = await onPickDir();
                  if (picked) setDir(picked);
                }}
              >
                浏览…
              </button>
            </div>
          </div>

          <div className="row">
            <div className="field field--fixed">
              <label className="field__label" htmlFor="conn">
                连接数
              </label>
              <select id="conn" className="select" value={connections} onChange={(e) => setConnections(Number(e.target.value))}>
                {[1, 2, 4, 8, 12, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} 连接
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <div className="field__hint" style={{ marginTop: 22 }}>
                {isBt
                  ? 'BT 任务由 aria2 内核处理，连接数取决于种子与做种数。磁力首次解析元数据依赖公共 tracker / DHT，60 秒仍无进展会自动刷新 tracker 重试；若一直「获取元数据中」，改用 .torrent 文件最稳。'
                  : '源站不支持 Range 时自动降为单连接，任务仍可暂停续传。'}
              </div>
            </div>
          </div>

          {errors.length > 0 && (
            <div className="notice notice--warn" style={{ marginTop: 12 }}>
              <div style={{ marginBottom: 4 }}>以下链接添加失败：</div>
              {errors.map((e, i) => (
                <div key={i} className="mono" style={{ fontSize: 11.5 }}>
                  {e}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal__foot">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn--primary" disabled={!urls.trim() || busy} onClick={submit}>
            {busy ? '正在解析链接…' : '开始下载'}
          </button>
        </div>
      </div>
    </div>
  );
}
