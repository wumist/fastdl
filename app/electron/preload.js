'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fastdl', {
  listTasks: () => ipcRenderer.invoke('tasks:list'),
  addTasks: (payload) => ipcRenderer.invoke('tasks:add', payload),
  pauseTask: (id) => ipcRenderer.invoke('tasks:pause', id),
  resumeTask: (id) => ipcRenderer.invoke('tasks:resume', id),
  removeTask: (id, deleteFile) => ipcRenderer.invoke('tasks:remove', id, deleteFile),
  taskDetail: (id) => ipcRenderer.invoke('tasks:detail', id),
  openFolder: (id) => ipcRenderer.invoke('tasks:openFolder', id),
  openFile: (id) => ipcRenderer.invoke('tasks:openFile', id),

  getStats: () => ipcRenderer.invoke('app:stats'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDir'),
  pickTorrentFiles: () => ipcRenderer.invoke('dialog:pickTorrent'),
  getVersion: () => ipcRenderer.invoke('app:version'),

  logs: {
    list: (filter) => ipcRenderer.invoke('logs:list', filter),
    counts: () => ipcRenderer.invoke('logs:counts'),
    ack: () => ipcRenderer.invoke('logs:ack'),
    clear: () => ipcRenderer.invoke('logs:clear'),
    exportFile: () => ipcRenderer.invoke('logs:export'),
    onAppend: (cb) => {
      const handler = (_e, entry) => cb(entry);
      ipcRenderer.on('logs:append', handler);
      return () => ipcRenderer.removeListener('logs:append', handler);
    },
    onCounts: (cb) => {
      const handler = (_e, c) => cb(c);
      ipcRenderer.on('logs:counts', handler);
      return () => ipcRenderer.removeListener('logs:counts', handler);
    },
  },

  onTasks: (cb) => {
    const handler = (_e, list) => cb(list);
    ipcRenderer.on('tasks:update', handler);
    return () => ipcRenderer.removeListener('tasks:update', handler);
  },
  onStats: (cb) => {
    const handler = (_e, stats) => cb(stats);
    ipcRenderer.on('stats:update', handler);
    return () => ipcRenderer.removeListener('stats:update', handler);
  },

  platform: process.platform,
  onOpenSettings: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('app:open-settings', handler);
    return () => ipcRenderer.removeListener('app:open-settings', handler);
  },

  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => ipcRenderer.send('win:close'),
  },
});
