// Preload: the only bridge between the sandboxed renderer and Electron.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('tote', {
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  // workspaces (spaces)
  listWorkspaces: (...device) => ipcRenderer.invoke('workspaces:list', ...device),
  addWorkspace: (name) => ipcRenderer.invoke('workspaces:add', name),
  setActiveWorkspace: (id) => ipcRenderer.invoke('workspaces:setActive', id),
  removeWorkspace: (id, runs) => ipcRenderer.invoke('workspaces:remove', id, runs),
  renameWorkspace: (id, name) => ipcRenderer.invoke('workspaces:rename', id, name),
  reorderWorkspaces: (ids) => ipcRenderer.invoke('workspaces:reorder', ids),
  // temp (scratch) spaces
  wsTempName: () => ipcRenderer.invoke('workspaces:tempName'),
  wsAddTemp: (name) => ipcRenderer.invoke('workspaces:addTemp', name),
  wsDiscard: (id) => ipcRenderer.invoke('workspaces:discard', id),
  wsPromote: (id) => ipcRenderer.invoke('workspaces:promote', id),
  setWorkspacePath: (id) => ipcRenderer.invoke('workspaces:setPath', id),
  // the same three with a typed path, for another machine's disk
  addWorkspaceAt: (name, path) => ipcRenderer.invoke('workspaces:addLocal', name, path),
  setWorkspacePathTo: (id, path) => ipcRenderer.invoke('workspaces:setPathTo', id, path),
  wsPromoteTo: (id, path) => ipcRenderer.invoke('workspaces:promoteTo', id, path),

  // remote spaces (ssh, e.g. over Tailscale)
  addRemoteWorkspace: (name, host, path) =>
    ipcRenderer.invoke('workspaces:addRemote', { name, host, path }),
  remoteConnect: (id, cols, rows, mkdir, sid) =>
    ipcRenderer.invoke('remote:connect', { id, cols, rows, mkdir, sid }),
  remoteState: (id) => ipcRenderer.invoke('remote:state', id),
  remoteDisconnect: (id) => ipcRenderer.invoke('remote:disconnect', id),

  // files (this window's space)
  transferFile: (request, device) => ipcRenderer.invoke('workspace:transfer', request, device),
  pdfZoom: (guestId, action) => ipcRenderer.invoke('document:pdfZoom', guestId, action),
  previewDocument: (request,key) => ipcRenderer.invoke('document:preview',request,key),
  saveDocCopy: (name, text) => ipcRenderer.invoke('document:copy', name, text),
  saveTransfer: request => ipcRenderer.invoke('files:save', request),
  getRoot: () => ipcRenderer.invoke('workspace:getRoot'),
  tree: () => ipcRenderer.invoke('workspace:tree'),
  readFile: (rel) => ipcRenderer.invoke('workspace:read', rel),
  findFiles: (request,key) => ipcRenderer.invoke('workspace:find',request,key),
  changes: (request,key) => ipcRenderer.invoke('workspace:changes',request,key),
  readDoc: (rel, ...device) => ipcRenderer.invoke('workspace:readDoc', rel, ...device),
  saveDoc: (request, device) => ipcRenderer.invoke('workspace:saveDoc', request, device),
  writeFile: (rel, content) => ipcRenderer.invoke('workspace:write', rel, content),
  createFile: (rel) => ipcRenderer.invoke('workspace:createFile', rel),
  createFolder: (rel) => ipcRenderer.invoke('workspace:createFolder', rel),
  rename: (from, to) => ipcRenderer.invoke('workspace:rename', from, to),
  trash: (rel) => ipcRenderer.invoke('workspace:trash', rel),
  openPath: (rel) => ipcRenderer.invoke('workspace:openPath', rel),
  revealPath: (rel) => ipcRenderer.invoke('workspace:revealPath', rel),
  revealMention: (name, wsId) => ipcRenderer.invoke('workspace:revealMention', name, wsId),
  onPathMention: cb => ipcRenderer.on('workspace:pathMention', (_e,name,wsId) => cb(name,wsId)),
  // Electron 32 removed File.path; webUtils is the supported way to turn a
  // dropped File back into an absolute path, and it must run in the renderer.
  filePath: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },

  // config
  getProviders: () => ipcRenderer.invoke('config:getProviders'),
  saveProviders: (list) => ipcRenderer.invoke('config:saveProviders', list),
  getCliProfiles: () => ipcRenderer.invoke('config:getCliProfiles'),
  saveCliProfiles: (list) => ipcRenderer.invoke('config:saveCliProfiles', list),
  openConfigDir: () => ipcRenderer.invoke('config:openDir'),
  documentDrafts: request => ipcRenderer.invoke('document:drafts',request),
  onDocumentDrafts: cb => ipcRenderer.on('document:draftsChanged',()=>cb()),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getViews: () => ipcRenderer.invoke('views:get'),
  saveViews: (v) => ipcRenderer.invoke('views:save', v),
  getViewsSnapshot: (device) => ipcRenderer.invoke('views:snapshot', device),
  patchViews: (patch, device) => ipcRenderer.invoke('views:patch', patch, device),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),

  // native apps
  listApps: () => ipcRenderer.invoke('apps:list'),
  addApp: (name) => ipcRenderer.invoke('apps:add', name),
  removeApp: (id) => ipcRenderer.invoke('apps:remove', id),
  launchApp: (id) => ipcRenderer.invoke('apps:launch', id),

  // setup wizard / connections
  systemCheck: () => ipcRenderer.invoke('setup:systemCheck'),
  fixNpmPrefix: () => ipcRenderer.invoke('setup:fixNpmPrefix'),
  claudeStatus: () => ipcRenderer.invoke('conn:claudeStatus'),
  bindClaude: () => ipcRenderer.invoke('conn:bindClaude'),
  mcpSnippet: () => ipcRenderer.invoke('conn:mcpSnippet'),
  ptyRun: (command) => ipcRenderer.invoke('pty:run', { command, args: [] }),

  // providers / tabs
  registerWebPane: (pane) => ipcRenderer.invoke('provider:registerPane', pane),
  webProviders: (device) => ipcRenderer.invoke('web:providers', device),
  webPane: (request, device) => ipcRenderer.invoke('web:pane', request, device),
  ensureLocal: (providerId) => ipcRenderer.invoke('provider:ensureLocal', providerId),
  sendFileToTab: (wcId, relPath) => ipcRenderer.invoke('tab:sendFile', { wcId, relPath }),
  openLink: (url, destination) => ipcRenderer.invoke('app:openLink', url, destination),
  openExternal: (url) => ipcRenderer.send('app:openExternal', url),
  diagnosticsGet: (metrics) => ipcRenderer.invoke('diagnostics:get', metrics),
  diagnosticsExport: (report) => ipcRenderer.invoke('diagnostics:export', report),
  hostDiagnostics: () => ipcRenderer.invoke('device:diagnostics'),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  openUpdate: () => ipcRenderer.invoke('updates:open'),
  setUpdateInterval: hours => ipcRenderer.invoke('updates:setInterval', hours),
  updateStatus: () => ipcRenderer.invoke('updates:status'),
  downloadUpdate: () => ipcRenderer.invoke('updates:download'),
  cancelUpdate: () => ipcRenderer.invoke('updates:cancel'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onPrepareClose: cb => ipcRenderer.on('viewer:prepareClose', (_e, request) => cb(request)),
  closeReply: (token, answer) => ipcRenderer.send('viewer:closeReply', token, answer),
  onUpdateGuard: cb => ipcRenderer.on('updates:guard', (_e, request) => cb(request)),
  updateGuardReply: (token, clean) => ipcRenderer.send('updates:guardReply', token, clean),
  appVersion: () => ipcRenderer.invoke('app:version'),
  newWindow: () => ipcRenderer.invoke('app:newWindow'),

  // devices: other machines' Tote, over the tailnet
  deviceAccess: () => ipcRenderer.invoke('devices:access'),
  setDeviceAccess: request => ipcRenderer.invoke('devices:setAccess',request),
  devicesList: () => ipcRenderer.invoke('devices:list'),
  deviceCurrent: () => ipcRenderer.invoke('devices:current'),
  deviceView: (target) => ipcRenderer.invoke('devices:view', target),
  devicesOpen: () => ipcRenderer.invoke('devices:open'),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  hostStart: () => ipcRenderer.invoke('host:start'),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  hostUpgrade: () => ipcRenderer.invoke('host:upgrade'),
  hostStartup: on => ipcRenderer.invoke('host:startup', on),
  devicePeers: () => ipcRenderer.invoke('device:peers'),
  deviceSettings: () => ipcRenderer.invoke('device:settings'),
  setKeepAwake: (on) => ipcRenderer.invoke('device:setKeepAwake', on),

  // terminals -- host sessions, keyed by an id the renderer picks (see sessions.js)
  opsSnapshot: key => ipcRenderer.invoke('ops:snapshot',key),
  opsNotify: (target, reason, runId) => ipcRenderer.invoke('inbox:notify',target,reason,runId),
  onInboxOpen: cb => ipcRenderer.on('inbox:open', (_e,target) => cb(target)),
  desktopSession: request => ipcRenderer.invoke('desktop:session',request),
  opsContinuity: (request,key) => ipcRenderer.invoke('ops:continuity',request,key),
  templateLibrary: request => ipcRenderer.invoke('desktop:templates',request),
  opsTemplates: (request,key) => ipcRenderer.invoke('ops:templates',request,key),
  opsTasks: (request,key) => ipcRenderer.invoke('ops:tasks',request,key),
  opsAction: (request,key) => ipcRenderer.invoke('ops:action',request,key),
  ptySubmit: (request,key) => ipcRenderer.invoke('pty:submit',request,key),
  ptyChoice: (request,key) => ipcRenderer.invoke('pty:choice',request,key),
  ptyAvailable: () => ipcRenderer.invoke('pty:available'),
  ptySpawn: (sid, profileId, cols, rows) =>
    ipcRenderer.invoke('pty:spawn', { sid, profileId, cols, rows }),
  ptyList: (key) => key === undefined ? ipcRenderer.invoke('pty:list') : ipcRenderer.invoke('pty:list', key),
  ptyAttach: (id, readOnly = false, key, runId) => key === undefined
    ? ipcRenderer.invoke('pty:attach', id, { readOnly, runId })
    : ipcRenderer.invoke('pty:attach', id, { readOnly, runId }, key),
  ptyAccess: (id, mode, key) => ipcRenderer.invoke('pty:access', { id, mode }, key),
  ptyDetach: (id) => ipcRenderer.send('pty:detach', { id }),
  ackDeviceOutput: (key, id) => ipcRenderer.send('devices:outputAck', key, id),
  ptyWrite: (id, data, key, runId) => key === undefined ? ipcRenderer.send('pty:write', { id, data, runId })
    : ipcRenderer.send('pty:write', { id, data, runId }, key),
  ptyResize: (id, cols, rows, claim = true, ...device) => ipcRenderer.send('pty:resize', { id, cols, rows, claim }, ...device),
  ptyStop: (items, key) => ipcRenderer.invoke('pty:stop', items, key),
  ptyKill: (id) => ipcRenderer.send('pty:kill', { id }),
  checkCommand: (cmd) => ipcRenderer.invoke('cli:check', cmd),

  // events. Another machine's events carry its device key as a trailing
  // argument (undefined for this machine), so the renderer can file each one
  // under the right device even while that device's panes are hidden.
  onPtyData: (cb) => ipcRenderer.on('pty:data', (e, m, dev) => cb(m.id, m.data, dev, !!m.replay, m)),
  onPtyExit: (cb) => ipcRenderer.on('pty:exit', (e, m, dev) => cb(m.id, m.exitCode, dev)),
  onWorkspaceChanged: (cb) => ipcRenderer.on('workspace:changed', (e, wsId, dev) => cb(dev)),
  onWorkspacesChanged: (cb) => ipcRenderer.on('workspaces:changed', (e, x, dev) => cb(dev)),
  onViewsChanged: (cb) => ipcRenderer.on('views:changed', (e, views, dev) => cb(views, dev)),
  onRemoteState: (cb) => ipcRenderer.on('remote:state', (e, info, dev) => cb(info, dev)),
  onRemoteAuth: (cb) => ipcRenderer.on('remote:auth', (e, m, dev) => cb(m, dev)),
  onWorkspacesSwept: (cb) => ipcRenderer.on('workspace:swept', (e, list) => cb(list)),
  onDownloadDone: (cb) => ipcRenderer.on('download:done', (e, m) => cb(m)),
  onChatLinks: cb => ipcRenderer.on('desktop:chatLinks', (e, links) => cb(links)),
  onWindowFocus: (cb) => ipcRenderer.on('win:focus', () => cb()),
  onWindowKey: (cb) => ipcRenderer.on('win:key', (e, k) => cb(k)),
  onDeviceLost: (cb) => ipcRenderer.on('devices:lost', (e, m) => cb(m)),
  onDeviceBack: (cb) => ipcRenderer.on('devices:back', (e, m) => cb(m)),
});
