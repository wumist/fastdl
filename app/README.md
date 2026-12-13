# 极速下载 FastDL（桌面端）

Windows 桌面下载器，本地单机、无账号、无上报。本目录是**可运行的桌面应用工程**，`prototype/` 下的 HTML 只是设计原型，不再作为产物。

## 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 桌面壳 | Electron 45 | 无 Rust 工具链也能直接构建；后续可平滑迁移 Tauri 2 |
| 界面 | React 18 + TypeScript + Vite 5 | 原型 5 个页面已转为组件，样式复用 `prototype/theme.css` |
| 下载内核 | Node 原生 `http/https`（M1） | 多连接分片、Range 断点续传、暂停/恢复、队列并发 |
| 持久化 | JSON（`%APPDATA%/fastdl/tasks.json`、`settings.json`） | M2 换 SQLite |
| 打包 | electron-builder → NSIS | `npm run pack` |

## 目录

```
app/
├── electron/
│   ├── main.js              # 主进程：窗口、单实例、IPC、设置、磁盘信息
│   ├── preload.js           # contextBridge 暴露 window.fastdl
│   └── engine/engine.js     # 下载引擎：探测 / 分片 / 续传 / 队列 / 事件
├── src/
│   ├── App.tsx              # 布局与状态编排
│   ├── lib.ts               # 类型、格式化、状态文案
│   ├── components/          # TitleBar / Sidebar / TaskTable / DetailDrawer / 弹窗
│   ├── theme.css            # 来自原型的视觉体系（暗色 + teal）
│   └── extra.css            # 桌面适配：拖拽区、滚动条、选中策略
└── dist/                    # 构建产物（vite build）
```

## 开发与运行

```bash
cd app
npm install

npm run dev:app   # 开发模式：Vite HMR + Electron
npm run build     # 类型检查 + 构建渲染层
npm start         # 直接运行已构建版本
npm run pack      # 打 Windows 安装包（NSIS）
```

## 已实现（M1）

- 无边框窗口 + 自定义标题栏（拖拽、最小化/最大化/关闭）
- 新建任务：多行链接批量添加、目录选择、连接数、Ctrl+Enter 提交
- 真实下载：先探测 Content-Length / Accept-Ranges，支持则切 1–16 个分片并发
- 断点续传：分片偏移落盘，暂停/退出/重启后从断点继续
- 队列：最大同时下载数可配，超出排队，完成后自动补位
- 任务操作：暂停、继续、移除（保留文件）、打开文件、打开目录
- 任务详情抽屉：进度、连接数、速度曲线（SVG）、96 格分片图、日志
- 侧边栏筛选 + 搜索；底部状态栏实时速度/连接数；磁盘剩余空间
- 设置：默认目录、并发数、连接数、启动恢复、完成通知（通知待接入）

## 待办（按里程碑）

- **M1 收尾**：剪贴板监听自动填充、拖拽链接入窗、失败重试按钮
- **M2**：BT（aria2c sidecar + magnet/.torrent 文件选择弹窗）、SQLite 持久化、全局/单任务限速、完成动作（归类/解压/关机）、托盘与开机自启
- **M3**：浏览器扩展接管、局域网 Web 远程页、默认下载器注册、安装包签名
- **迁移项**：若安装包体积（当前 Electron ≈ 90MB）不可接受，迁 Tauri 2 时渲染层代码 100% 复用，只需重写 `electron/main.js` 与 `engine.js` 为 Rust 侧 IPC。

## 引擎接口（便于替换内核）

主进程对外只暴露这组语义，换 aria2 或自研 Rust 引擎时界面不用改：

```
add({url, dir, connections}) | pause(id) | resume(id) | remove(id, deleteFile)
snapshot() | get(id) | stats() | applySettings(patch)
events: 'tasks' | 'stats' | 'completed'
```

## 与原型的关系

原型页面 → 桌面应用映射：

| 原型 | 实现 |
|---|---|
| `index.html` | 主窗口：Sidebar + TaskTable + StatusBar |
| `task-detail.html` | `DetailDrawer`（右侧抽屉，随行点击打开） |
| `new-task.html` | `AddTaskModal` |
| `settings.html` | `SettingsModal` |
| `bt-files.html` | 待 M2（BT 内核接入后实现） |
