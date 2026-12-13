'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const { Engine } = require('./engine/engine');
const { Logger } = require('./engine/logger');

const isDev = process.env.FASTDL_DEV === '1';
const isShot = process.env.FASTDL_SHOT === '1';
const IS_MAC = process.platform === 'darwin';

let win = null;
let engine = null;
let logger = null;
let settings = null;
let settingsFile = null;

const DEFAULT_SETTINGS = {
  defaultDir: '',
  maxConcurrent: 3,
  connections: 8,
  globalDownLimit: 0,
  notifyOnComplete: true,
  autoResumeOnStart: true,
};

async function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  let saved = {};
  try {
    saved = JSON.parse(await fsp.readFile(settingsFile, 'utf8'));
  } catch {
    saved = {};
  }
  settings = { ...DEFAULT_SETTINGS, ...saved };
  if (!settings.defaultDir) settings.defaultDir = app.getPath('downloads');
  return settings;
}

async function saveSettings() {
  await fsp.writeFile(settingsFile, JSON.stringify(settings, null, 2), 'utf8').catch(() => {});
}

async function diskInfo(dir) {
  try {
    const st = await fsp.statfs(dir || app.getPath('home'));
    return { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  } catch {
    return { free: 0, total: 0 };
  }
}

function buildAppMenu() {
  if (!IS_MAC) {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: '关于 极速下载' },
        { type: 'separator' },
        {
          label: '设置…',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            if (win) win.webContents.send('app:open-settings');
          },
        },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 极速下载' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 极速下载' },
      ],
    },
    { role: 'editMenu', label: '编辑' },
    { role: 'viewMenu', label: '视图' },
    { role: 'windowMenu', label: '窗口' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 1000,
    minHeight: 620,
    show: false,
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } }
      : { frame: false }),
    backgroundColor: '#0e1116',
    title: '极速下载 FastDL',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  if (isDev) {
    win.loadURL('http://localhost:5173');
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.once('ready-to-show', () => {
    win.show();
    if (isShot) captureAndQuit();
  });

  win.on('maximize', () => win.webContents.send('win:state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('win:state', { maximized: false }));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

async function captureAndQuit() {
  const waitMs = process.env.FASTDL_SHOT_DELAY ? Number(process.env.FASTDL_SHOT_DELAY) : 1600;
  await new Promise((r) => setTimeout(r, waitMs));
  try {
    if (process.env.FASTDL_SHOT_JS) {
      await win.webContents.executeJavaScript(process.env.FASTDL_SHOT_JS).catch(() => {});
      await new Promise((r) => setTimeout(r, 1200));
    }
    const image = await win.capturePage();
    const outDir = app.isPackaged
      ? path.join(app.getPath('userData'), 'shots')
      : path.join(__dirname, '..', '_shots');
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.writeFile(path.join(outDir, `${process.env.FASTDL_SHOT_NAME || 'app-01'}.png`), image.toPNG());
  } catch (err) {
    console.error('capture failed', err);
  }
  app.quit();
}

function registerIpc() {
  ipcMain.handle('tasks:list', () => engine.snapshot());

  ipcMain.handle('tasks:add', async (_e, payload) => {
    const urls = String(payload.urls || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const added = [];
    const errors = [];
    for (const url of urls) {
      try {
        added.push(await engine.add({ url, dir: payload.dir, connections: payload.connections }));
      } catch (err) {
        errors.push(`${url} → ${err.message}`);
      }
    }
    return { added, errors };
  });

  ipcMain.handle('tasks:pause', (_e, id) => engine.pause(id));
  ipcMain.handle('tasks:resume', (_e, id) => engine.resume(id));
  ipcMain.handle('tasks:remove', (_e, id, deleteFile) => engine.remove(id, !!deleteFile));
  ipcMain.handle('tasks:detail', (_e, id) => engine.get(id));

  ipcMain.handle('tasks:openFolder', (_e, id) => {
    const t = engine.get(id);
    if (!t) return false;
    shell.showItemInFolder(t.savePath);
    return true;
  });

  ipcMain.handle('tasks:openFile', async (_e, id) => {
    const t = engine.get(id);
    if (!t) return false;
    const err = await shell.openPath(t.savePath);
    return !err;
  });

  ipcMain.handle('app:stats', async () => {
    const s = engine.stats();
    const disk = await diskInfo(settings.defaultDir);
    return { ...s, freeBytes: disk.free, diskTotal: disk.total, defaultDir: settings.defaultDir };
  });

  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:save', async (_e, patch) => {
    settings = { ...settings, ...patch };
    await saveSettings();
    engine.applySettings(settings);
    return settings;
  });

  ipcMain.handle('dialog:pickTorrent', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择种子文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'BitTorrent 种子', extensions: ['torrent'] }],
    });
    if (res.canceled) return [];
    return res.filePaths || [];
  });

  ipcMain.handle('dialog:pickDir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择下载目录',
      defaultPath: settings.defaultDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('app:version', () => app.getVersion());

  /* ---------- 日志中心 ---------- */
  ipcMain.handle('logs:list', (_e, filter) => logger.list(filter || {}));
  ipcMain.handle('logs:counts', () => logger.counts());
  ipcMain.handle('logs:ack', () => logger.ack());
  ipcMain.handle('logs:clear', () => logger.clear());
  ipcMain.handle('logs:export', async () => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const res = await dialog.showSaveDialog(win, {
      title: '导出日志',
      defaultPath: path.join(app.getPath('downloads'), `fastdl-logs-${stamp}.jsonl`),
      filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const count = await logger.export(res.filePath);
    return { path: res.filePath, count };
  });

  ipcMain.on('win:minimize', () => win && win.minimize());
  ipcMain.on('win:toggleMaximize', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('win:close', () => win && win.close());
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    await loadSettings();
    logger = new Logger({ dataDir: app.getPath('userData') });
    await logger.init();
    engine = new Engine({ dataDir: app.getPath('userData'), settings, logger });
    await engine.init();

    logger.on('log', (entry) => {
      if (win && !win.isDestroyed()) win.webContents.send('logs:append', entry);
    });
    logger.on('counts', (c) => {
      if (win && !win.isDestroyed()) win.webContents.send('logs:counts', c);
    });

    engine.on('tasks', (list) => {
      if (win && !win.isDestroyed()) win.webContents.send('tasks:update', list);
    });
    engine.on('stats', (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('stats:update', s);
    });
    engine.on('completed', (task) => {
      if (!settings.notifyOnComplete) return;
      if (!task) return;
      try {
        new Notification({
          title: '下载完成',
          body: `${task.name} 已保存到 ${task.dir}`,
          silent: false,
        }).show();
      } catch (err) {
        console.error('[notify]', err.message);
      }
    });

    registerIpc();
    buildAppMenu();
    createWindow();

    // 调试钩子：启动后自动添加任务，便于联调与冒烟测试
    if (process.env.FASTDL_ADD_ON_START) {
      for (const url of process.env.FASTDL_ADD_ON_START.split(',')) {
        try {
          await engine.add({ url: url.trim(), dir: settings.defaultDir });
        } catch (err) {
          console.error('[debug] add failed:', err.message);
        }
      }
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    const done = () => app.quit();
    if (engine) engine.shutdown().then(done).catch(done);
    else done();
  });

  app.on('window-all-closed', () => {
    if (IS_MAC) return; // macOS 习惯：关窗不退出，下载继续
    app.quit();
  });
}



