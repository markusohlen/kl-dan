const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = new Set(['pty:data', 'pty:exit', 'hook', 'focus-pane', 'open-folder', 'win:focus', 'update', 'usage']);

contextBridge.exposeInMainWorld('ct', {
  init: () => ipcRenderer.invoke('app:init'),
  spawn: opts => ipcRenderer.invoke('pty:spawn', opts),
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: id => ipcRenderer.send('pty:kill', id),
  ack: (id, n) => ipcRenderer.send('pty:ack', id, n),
  saveState: state => ipcRenderer.send('state:save', state),
  setBusy: n => ipcRenderer.send('state:busy', n),
  listProjects: () => ipcRenderer.invoke('projects:list'),
  setProjectRoots: roots => ipcRenderer.invoke('settings:setProjectRoots', roots),
  listTools: () => ipcRenderer.invoke('tools:list'),
  createTool: name => ipcRenderer.invoke('tools:create', name),
  pickFolder: start => ipcRenderer.invoke('dialog:pickFolder', start),
  stat: p => ipcRenderer.invoke('fs:stat', p),
  openFile: target => ipcRenderer.send('open:file', target),
  openUrl: url => ipcRenderer.send('open:url', url),
  openSettings: () => ipcRenderer.send('open:settings'),
  clipRead: () => ipcRenderer.invoke('clip:read'),
  clipWrite: text => ipcRenderer.send('clip:write', text),
  clipSaveImage: () => ipcRenderer.invoke('clip:saveImage'),
  notify: n => ipcRenderer.send('notify', n),
  attention: on => ipcRenderer.send('win:attention', on),
  setTitle: t => ipcRenderer.send('win:title', t),
  pathForFile: file => webUtils.getPathForFile(file),
  refreshUsage: force => ipcRenderer.send('usage:refresh', !!force),
  restartForUpdate: () => ipcRenderer.send('update:restart'),
  capture: (id, screen) => ipcRenderer.invoke('pty:capture', id, screen),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) return;
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});
