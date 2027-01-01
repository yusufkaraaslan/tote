/* Tote renderer. Globals from preload: window.tote; from vendor: Terminal, FitAddon. */
const $ = (sel) => document.querySelector(sel);
const IS_MAC = navigator.platform.startsWith('Mac');
// Plain Cmd (macOS) / Ctrl (elsewhere): the pane keys -- ⌘1-9, ⌘⏎.
const CMD = (e) => (IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey;
const PANE_KEY = IS_MAC ? '⌘' : 'ctrl+';

const state = {
  providers: [],
  profiles: [],
  apps: [],
  settings: { bridgeDownloads: true },
  workspaces: { active: null, list: [] },
  treeData: [],
  views: {}, // wsId -> { tabs: [{id, providerId}], tiling: {tree, focus, zoom} }  (persisted)
  tabs: new Map(), // tabId -> { wv: <webview>|null, providerId, wsId }  (webviews created lazily)
  activeTab: null, // tabId shown in the center (belongs to the active workspace)
  terms: new Map(), // session id -> { term, fit, sid, pane, name, wsId, alive }
  sessions: new Map(), // session id -> host metadata, from pty:list -- what a term leaf may mount
  activeTerm: null,
  activeTermByWs: {}, // wsId -> termId last active there
  cliAvail: new Map(), // profileId -> boolean
  expanded: new Set(['inbox']),
  docs: new Map(), // docId -> { path, kind, text, savedText, dataUrl, fileUrl, mtimeMs, size, error, stale }
  docOrder: [], // doc leaf ids, least recently focused first -- which pane a click retargets
  wsDrag: null, // id of the workspace tab being dragged along the sidebar
  remote: {}, // spaceId -> { state, host, root, message, url } pushed from main
  treeWs: null, // which space state.treeData belongs to -- see refreshTree
};

/* ---------------- toasts ---------------- */
function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 7000);
}

/* ---------------- input modal (Electron lacks window.prompt) ---------------- */
function askInput(title, initial = '', { allowEmpty = false } = {}) {
  return new Promise((resolve) => {
    const modal = $('#input-modal');
    $('#input-title').textContent = title;
    const field = $('#input-field');
    field.value = initial;
    modal.classList.remove('hidden');
    field.focus();
    field.select();
    const done = (val) => {
      modal.classList.add('hidden');
      $('#input-ok').onclick = $('#input-cancel').onclick = field.onkeydown = null;
      resolve(val);
    };
    const read = () => field.value.trim() || (allowEmpty ? '' : null);
    $('#input-ok').onclick = () => done(read());
    $('#input-cancel').onclick = () => done(null);
    field.onkeydown = (e) => {
      if (e.key === 'Enter') done(read());
      if (e.key === 'Escape') done(null);
    };
  });
}

/* ---------------- workspaces (spaces) ---------------- */
function activeWorkspace() {
  return state.workspaces.list.find((w) => w.id === state.workspaces.active);
}

// Sidebar workspace list. Only navigation is reparented; panes stay in #tiles.
function renderWorkspaceSwitcher() {
  const bar = $('#ws-tabs');
  const groupBar = $('#group-bar');
  groupBar.remove();
  bar.replaceChildren();
  let active = null;
  for (const w of state.workspaces.list) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.setAttribute('aria-current', w.id === state.workspaces.active ? 'page' : 'false');
    tab.setAttribute('aria-label', w.name);
    tab.className = 'ws-tab' + (w.id === state.workspaces.active ? ' active' : '')
      + (w.temp ? ' temp' : '') + (isRemote(w) ? ' remote' : '');
    // Plain names: a temp space reads faint (styles.css), a remote one carries
    // its connection dot. The tooltip says the rest.
    const icon = document.createElement('span');
    icon.className = 'ws-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.dataset.mark = w.temp ? '◌' : isRemote(w) ? '⇄' : w.id === 'global' ? '◎' : w.name.slice(0, 1).toUpperCase();
    const name = document.createElement('span');
    name.className = 'ws-name';
    name.textContent = w.name;
    tab.append(icon, name);
    // The dot badges from every space, so a connection that needs you is
    // visible while you are working somewhere else.
    if (isRemote(w)) {
      const dot = document.createElement('span');
      const info = remoteInfo(w.id);
      dot.className = 'conn ' + remoteTone(info);
      dot.title = info ? info.message : 'not connected';
      tab.appendChild(dot);
    }
    tab.title = state.device?.readOnly ? w.name : (w.temp ? 'temp space — discarding deletes its files\n' : '')
      + (isRemote(w) ? w.host + ':' + w.path + '\n' + (remoteInfo(w.id) || {}).message : w.path);
    tab.onclick = () => switchWorkspace(w.id);
    tab.oncontextmenu = (e) => {
      e.preventDefault();
      if (state.device?.readOnly) return;
      hideContextMenu();
      const menu = $('#context-menu');
      menu.innerHTML = '';
      if (isRemote(w)) {
        menu.appendChild(ctxItem('connect / re-authenticate…', () => {
          switchWorkspace(w.id).then(() => connectRemote());
        }));
        menu.appendChild(ctxItem('disconnect', async () => {
          state.remote[w.id] = await tote.remoteDisconnect(w.id);
          renderRemote();
        }));
      } else {
        menu.appendChild(ctxItem('open folder', () => tote.openPath('.')));
      }
      menu.appendChild(ctxItem('copy path', () => tote.writeClipboardText(
        isRemote(w) ? w.host + ':' + w.path : w.path)));
      menu.appendChild(ctxItem('workspace templates…', () => TeamTemplates.open(w.id)));
      menu.appendChild(ctxItem('rename…', () => renameWorkspace(w)));
      menu.appendChild(ctxItem('change folder…', () => changeWorkspaceFolder(w)));
      if (w.temp) {
        menu.appendChild(ctxItem('keep… (make permanent)', () => promoteWorkspace(w)));
        if (state.workspaces.list.length > 1) menu.appendChild(ctxItem('discard… (deletes its files)', () => discardWorkspace(w), true));
      } else {
        if (state.workspaces.list.length > 1) menu.appendChild(ctxItem('remove workspace (keeps files on disk)', () => removeWorkspace(w), true));
      }
      menuNavigation.show(e);
    };
    tab.draggable = !state.device?.readOnly;
    tab.ondragstart = (e) => {
      state.wsDrag = w.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', w.id); // Chromium refuses a payload-less drag
      tab.classList.add('dragging-tab');
      document.body.classList.add('dragging'); // else a webview swallows the drag
    };
    tab.ondragend = () => {
      tab.classList.remove('dragging-tab');
      document.body.classList.remove('dragging');
      clearWsDropMark();
      state.wsDrag = null;
    };
    tab.ondragover = (e) => {
      if (!state.wsDrag || state.wsDrag === w.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = tab.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      clearWsDropMark();
      tab.classList.add(after ? 'drop-after' : 'drop-before');
    };
    tab.ondragleave = () => tab.classList.remove('drop-before', 'drop-after');
    tab.ondrop = (e) => {
      if (!state.wsDrag) return;
      e.preventDefault();
      const after = tab.classList.contains('drop-after');
      const src = state.wsDrag;
      clearWsDropMark();
      if (src !== w.id) moveWorkspace(src, w.id, after);
    };
    if (w.id === state.workspaces.active) active = tab;
    bar.appendChild(tab);
    if (w.id === state.workspaces.active) bar.appendChild(groupBar);
  }
  if (!groupBar.isConnected) bar.appendChild(groupBar);
  // Empty sidebar space past the last tab: drop there means "move to the end".
  bar.ondragover = (e) => {
    if (!state.wsDrag) return;
    wsDragScroll(bar, e.clientY);
    if (e.target !== bar) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearWsDropMark();
  };
  bar.ondrop = (e) => {
    if (!state.wsDrag || e.target !== bar) return;
    e.preventDefault();
    moveWorkspace(state.wsDrag, null, true);
  };
  if (active) revealWsTab(bar, active); // switching to an off-screen space must show it
  updateWsOverflow();
  const ws = activeWorkspace();
  const label = ws ? (isRemote(ws) ? ws.host + ':' + ws.path : ws.path) : '';
  $('#workspace-root').textContent = label;
  $('#workspace-root').title = label;
  $('#context-space').textContent = ws ? ws.name : '';
}

/* Native vertical scrolling keeps long workspace lists reachable. */
function updateWsOverflow() {
  const bar = $('#ws-tabs');
  const max = bar.scrollHeight - bar.clientHeight;
  bar.classList.toggle('ovf-top', max > 1 && bar.scrollTop > 1);
  bar.classList.toggle('ovf-bottom', max > 1 && bar.scrollTop < max - 1);
}

function revealWsTab(bar, el) {
  const r = el.getBoundingClientRect();
  const b = bar.getBoundingClientRect();
  if (r.top < b.top) bar.scrollTop -= b.top - r.top + 8;
  else if (r.bottom > b.bottom) bar.scrollTop += r.bottom - b.bottom + 8;
}

function wsDragScroll(bar, clientY) {
  const b = bar.getBoundingClientRect();
  if (clientY < b.top + 36) bar.scrollTop -= 14;
  else if (clientY > b.bottom - 36) bar.scrollTop += 14;
}

$('#ws-tabs').addEventListener('scroll', updateWsOverflow);
new ResizeObserver(updateWsOverflow).observe($('#ws-tabs'));

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const button = $('#btn-sidebar');
  button.textContent = collapsed ? '⇥' : '⇤';
  button.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', String(!collapsed));
  // Viewer preference, not part of any device's workspace registry.
  try { localStorage.setItem('tote.sidebarCollapsed', String(collapsed)); } catch {}
  requestAnimationFrame(() => {
    const active = $('#ws-tabs .ws-tab.active');
    if (active) revealWsTab($('#ws-tabs'), active);
    updateWsOverflow();
  });
}
let sidebarCollapsed = false;
try { sidebarCollapsed = localStorage.getItem('tote.sidebarCollapsed') === 'true'; } catch {}
setSidebarCollapsed(sidebarCollapsed);
$('#btn-sidebar').onclick = () => setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));

function clearWsDropMark() {
  for (const el of document.querySelectorAll('.ws-tab.drop-before, .ws-tab.drop-after')) {
    el.classList.remove('drop-before', 'drop-after');
  }
}

// Reorder the sidebar. targetId null means "to the end"; `after` picks the side
// of the target the dragged tab lands on. The order is persisted in
// workspaces.json, so it survives a restart; nothing else about a space moves.
async function moveWorkspace(srcId, targetId, after) {
  const current = state.workspaces.list.map((w) => w.id);
  const ids = current.filter((id) => id !== srcId);
  const at = targetId == null ? ids.length : ids.indexOf(targetId) + (after ? 1 : 0);
  ids.splice(at < 0 ? ids.length : at, 0, srcId);
  if (ids.join('\u0000') === current.join('\u0000')) return;
  try {
    state.workspaces = await tote.reorderWorkspaces(ids);
    renderWorkspaceSwitcher();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function switchWorkspace(id) {
  if (id === state.workspaces.active) return;
  try {
    await tote.setActiveWorkspace(id);
    state.workspaces = await tote.listWorkspaces();
    if (isRemote(activeWorkspace())) state.remote[id] = await tote.remoteState(id);
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    await refreshTree();
    toast('Workspace → ' + activeWorkspace().name + '. New terminals and downloads land here.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function removeWorkspace(ws) {
  if (state.workspaces.list.length < 2) { toast('Keep at least one workspace.', 'error'); return; }
  if (!guardFolderChange(ws)) return;
  const key = state.deviceKey;
  try {
    const live = (await tote.ptyList(key)).filter(s => s.wsId === ws.id && s.alive);
    if (key !== state.deviceKey) return;
    const action = await decide({title:'Remove “' + ws.name + '” from Tote?',
      message:'Files stay on disk. ' + describeStops(live),
      choices:[['remove',live.length ? 'Stop and remove' : 'Remove workspace','danger']]});
    if (action !== 'remove' || key !== state.deviceKey || !guardFolderChange(ws)) return;
    const result = await tote.removeWorkspace(ws.id, live.map(s => s.runId));
    if (key !== state.deviceKey) return;
    state.workspaces = result;
    forgetSpacePanes(ws.id);
    saveViews();
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    await refreshTree();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function renameWorkspace(ws) {
  const name = await askInput('Rename workspace', ws.name);
  if (!name || name === ws.name) return false;
  try {
    state.workspaces = await tote.renameWorkspace(ws.id, name);
    renderWorkspaceSwitcher();
    toast('Workspace renamed to "' + name + '".', 'success');
    return true;
  } catch (e) {
    toast(e.message, 'error');
    return false;
  }
}

// Re-point a space at another folder (main opens a picker). Nothing on disk
// moves; already-open terminals keep their old cwd.
// On another machine a native picker would browse THIS machine's disk, so the
// folder is typed instead; `~` means that machine's home.
function askRemoteFolder(title, initial = '~/', machine = state.device?.name) {
  return askInput(title + ' — a folder on ' + machine + ' (~ is its home)', initial);
}

async function changeWorkspaceFolder(ws) {
  if (!guardFolderChange(ws)) return false;
  const key = state.deviceKey;
  try {
    let res;
    if (state.device || isRemote(ws)) {
      const p = await askRemoteFolder('New folder for "' + ws.name + '"', ws.path, ws.host || state.device.name);
      if (!p || key !== state.deviceKey || !guardFolderChange(ws)) return false;
      res = await tote.setWorkspacePathTo(ws.id, p);
    } else {
      res = await tote.setWorkspacePath(ws.id);
    }
    if (!res || key !== state.deviceKey) return false;
    state.workspaces = res;
    if (ws.id === state.workspaces.active) recheckDocs();
    renderWorkspaceSwitcher();
    if (ws.id === state.workspaces.active) await refreshTree();
    toast('Workspace "' + ws.name + '" now points at ' + activeWorkspaceById(ws.id).path + '. Existing terminals keep their original working directory.', 'success');
    return true;
  } catch (e) {
    toast(e.message, 'error');
    return false;
  }
}
const activeWorkspaceById = (id) => state.workspaces.list.find((w) => w.id === id) || {};

async function addWorkspace() {
  const name = await askInput('New workspace name (e.g. nexus-core)');
  if (!name) return false;
  let res;
  try {
    if (state.device) {
      const p = await askRemoteFolder('Folder for "' + name + '"');
      if (!p) return false;
      res = await tote.addWorkspaceAt(name, p);
    } else {
      res = await tote.addWorkspace(name); // main opens a folder picker
    }
  } catch (e) {
    toast(e.message, 'error');
    return false;
  }
  if (!res) return false; // canceled
  state.workspaces = res;
  renderWorkspaceSwitcher();
  showWorkspaceViews();
  await refreshTree();
  toast('Workspace "' + name + '" added and activated.', 'success');
  return true;
}

$('#btn-add-ws').onclick = addWorkspace;

// A temp space asks for a name only -- never a folder -- and starts from a
// generated one, so Enter is the whole interaction.
async function addTempWorkspace() {
  const suggested = await tote.wsTempName();
  const name = await askInput('New temp space (its files go when you discard it)', suggested);
  if (!name) return false;
  try {
    state.workspaces = await tote.wsAddTemp(name);
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    await refreshTree();
    toast('Temp space "' + name + '" is active. Discard it when you are done.', 'success');
    return true;
  } catch (e) {
    toast(e.message, 'error');
    return false;
  }
}

$('#btn-add-temp').onclick = addTempWorkspace;
$('#btn-add-remote').onclick = addRemoteWorkspace;

// The host measures the folder and names the terminals it will kill; main confirms.
// Panes come down only after the delete succeeded, so a cancel leaves nothing
// half-closed.
async function discardWorkspace(ws) {
  if (state.workspaces.list.length < 2) { toast('Keep at least one workspace.', 'error'); return; }
  if (!guardFolderChange(ws)) return;
  const key = state.deviceKey;
  try {
    const res = await tote.wsDiscard(ws.id);
    if (!res || res.canceled || key !== state.deviceKey) return;
    state.workspaces = res;
    forgetSpacePanes(ws.id);
    saveViews();
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    await refreshTree();
    toast('Discarded "' + ws.name + '" and deleted its files.', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

// Keep the work: main moves the folder and the space keeps its id, so tabs,
// groups and layout come along. Running terminals keep their old cwd.
async function promoteWorkspace(ws) {
  if (!guardFolderChange(ws)) return;
  try {
    let res;
    if (state.device) {
      const p = await askRemoteFolder('Keep "' + ws.name + '" in');
      if (!p) return;
      res = await tote.wsPromoteTo(ws.id, p);
    } else {
      res = await tote.wsPromote(ws.id);
    }
    if (!res) return; // canceled
    state.workspaces = res;
    renderWorkspaceSwitcher();
    await refreshTree();
    const kept = activeWorkspaceById(ws.id);
    toast('Kept "' + ws.name + '" at ' + kept.path + '. Open terminals still sit in the old folder.', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

// Only 'error' and 'success' are styled, so an unknown toast kind would render
// as a bare box with a stray class.
tote.onWorkspacesSwept((list) => {
  toast('Swept ' + list.length + ' stale temp space(s): ' + list.map((w) => w.name).join(', '), 'success');
});

/* ---------------- remote spaces ----------------
 *
 * A space is remote iff it carries a host; everything else about it -- groups,
 * panes, downloads, terminals -- is unchanged.
 *
 * Connecting is not a setup step. Tailscale SSH's check expires on a timer, so
 * a space that worked an hour ago can need a browser round trip now, mid-session
 * and while other spaces are busy. That is why the connect session is an
 * ordinary pane and the prompt to open it is an ambient banner: nothing here is
 * ever modal, and re-authenticating and first-connecting are the same code. */

function isRemote(w) {
  return !!(w && w.host);
}

function remoteInfo(id = state.workspaces.active) {
  return state.remote[id] || null;
}

// Amber for "you can fix this", red for "something is wrong", green for up.
// Amber = you can fix this from here, red = something is wrong with the host or
// the config, grey = simply not connected yet. Every kind classify() can return
// needs an entry: a missing one falls through to grey, which would show a real
// failure as if nothing had happened.
const REMOTE_TONE = {
  up: 'ok', connecting: 'busy',
  auth: 'warn', hostKey: 'warn', socketDead: 'warn',
  hostKeyChanged: 'bad', denied: 'bad', unreachable: 'bad',
  unknownHost: 'bad', noSuchUser: 'bad', error: 'bad',
  idle: 'off', down: 'off',
};

function remoteTone(info) {
  return (info && REMOTE_TONE[info.state]) || 'off';
}

async function addRemoteWorkspace() {
  // user@host, spelled out: Tailscale SSH maps the tailnet identity onto a LOCAL
  // account on the remote, so the bare hostname only works when your local
  // username happens to exist over there -- which is usually does not.
  const host = await askInput('Remote host — user@host, e.g. me@devbox (a tailnet name works)');
  if (!host) return null;
  const remotePath = await askInput('Path on ' + host, '~/');
  if (!remotePath) return null;
  const name = await askInput('Name this space', host);
  if (!name) return null;
  try {
    state.workspaces = await tote.addRemoteWorkspace(name, host, remotePath);
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    await refreshTree();
    connectRemote({ mkdir: true });        // a new space may name a folder that does not exist yet
    return true;
  } catch (e) {
    toast(e.message, 'error');
    return null;
  }
}

// Opens the one ssh session that is allowed to authenticate, as a pane. Every
// way it can stall wants a human at a terminal: an unknown host key, a key
// passphrase, and Tailscale's "visit this URL", which blocks the session until
// the browser round trip finishes and then continues on its own.
async function connectRemote({ mkdir = false } = {}) {
  const w = activeWorkspace();
  if (!isRemote(w)) return;
  // A connect already in flight owns a pane and a pty; a second one would put
  // two xterms on the same session, both echoing and both writing.
  const open = remoteInfo(w.id);
  if (open && open.state === 'connecting' && open.ptyId) {
    const live = state.terms.get(open.ptyId);
    if (live && live.pane.el.dataset.leaf) { focusPane(live.pane.el.dataset.leaf); live.term.focus(); return; }
  }
  const ctx = createTermPane('connect ' + w.host);
  const { term } = ctx;
  term.writeln('\x1b[90m[Tote] connecting to ' + w.host + ' — answer anything it asks here\x1b[0m');
  try {
    const info = await tote.remoteConnect(w.id, term.cols || 80, term.rows || 24, mkdir, ctx.sid);
    state.remote[w.id] = info;
    renderRemote();
    if (info.ptyId) bindTerm(ctx);
  } catch (e) {
    term.writeln('\x1b[31mCould not connect:\x1b[0m ' + e.message);
    ctx.pane.el.classList.add('dead');
  } finally { ctx.entry.starting = false; }
}

// Everything the connection state drives: the space chip, the files banner, and
// the tree once it comes up.
function renderRemote() {
  renderWorkspaceSwitcher();
  renderRemoteBanner();
}

function renderRemoteBanner() {
  const bar = $('#remote-bar');
  const w = activeWorkspace();
  const info = remoteInfo();
  bar.innerHTML = '';
  // Up, or not remote at all: nothing to say.
  if (!isRemote(w) || (info && info.state === 'up')) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.className = 'remote-bar ' + remoteTone(info);

  const line = document.createElement('div');
  line.className = 'remote-msg';
  line.textContent = info ? info.message : 'Not connected to ' + w.host;
  bar.appendChild(line);

  const acts = document.createElement('div');
  acts.className = 'remote-actions';
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = fn;
    acts.appendChild(b);
  };
  // The login page is offered as well as opened: the automatic open happens once
  // per attempt, and the user may have closed the tab or been on another screen.
  if (info && info.url) button('open login page', () => tote.openExternal(info.url));
  if (!info || info.state !== 'connecting') {
    button(info && info.state === 'auth' ? 'retry' : 'connect', () => connectRemote());
  }
  bar.appendChild(acts);
}

// Pushed from main whenever a connection changes state -- including while the
// user is in a different space, which is why the chip badges too.
function onRemoteState(info) {
  const was = state.remote[info.id];
  state.remote[info.id] = info;
  renderRemote();
  // Came up: the tree was empty or stale, and the poller has just been armed.
  if (info.state === 'up' && (!was || was.state !== 'up') && info.id === state.workspaces.active) {
    refreshTree();
    recheckDocs();
  }
}

/* Shared centered pickers from the approved sidebar concept. Existing menu
 * handlers still own provider, PTY and app actions. Only menu DOM moves. */
const pickerMenus = ['tab-add-menu', 'term-menu', 'apps-menu'].map(id => document.getElementById(id));
for (const menu of pickerMenus) {
  $('#picker-options').appendChild(menu);
  new MutationObserver(() => {
    if (pickerMenus.every(node => node.classList.contains('hidden'))) $('#pane-picker').classList.add('hidden');
  }).observe(menu, { attributes: true, attributeFilter: ['class'] });
}
function closePanePicker() {
  for (const menu of pickerMenus) menu.classList.add('hidden');
  $('#pane-picker').classList.add('hidden');
  pickerTrigger?.focus();
}
let pickerTrigger = null;
function showPanePicker(menu, title, trigger) {
  pickerTrigger = trigger;
  for (const other of pickerMenus) if (other !== menu) other.classList.add('hidden');
  $('#picker-title').textContent = title;
  menu.classList.remove('hidden');
  $('#pane-picker').classList.remove('hidden');
  $('#picker-cancel').focus();
}
$('#picker-cancel').onclick = closePanePicker;
$('#pane-picker').onclick = e => { if (e.target === $('#pane-picker')) closePanePicker(); e.stopPropagation(); };
// Keep keyboard navigation within the visible dialog, including shift-tab.
document.addEventListener('keydown', e => {
  const scope = !$('#pane-picker').classList.contains('hidden') ? $('#pane-picker')
    : !$('#settings-modal').classList.contains('hidden') && !document.querySelector('.modal:not(.hidden)') ? $('#settings-modal') : null;
  if (!scope || e.key !== 'Tab') return;
  const targets = [...scope.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter(node => !node.disabled && node.getClientRects().length);
  if (!targets.length) return;
  const first = targets[0], last = targets[targets.length - 1];
  if (e.shiftKey && (document.activeElement === first || !scope.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (document.activeElement === last || !scope.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
});

/* ---------------- web tabs (per workspace) ----------------
 * A workspace owns a list of tab instances (several of the same provider are
 * fine — they share the provider's login partition). The list + active tab is
 * persisted in views.json; webviews are created lazily on first activation and
 * kept alive (hidden) when you switch workspaces so coming back is instant. */
function wsViews(wsId = state.workspaces.active) {
  if (!state.views[wsId]) state.views[wsId] = { tabs: [], active: null };
  return state.views[wsId];
}
const layoutSyncs = new Map();
const layoutRenders = new Map();
const renderedViews = new Map();
const sessionDiscoveries = new Map();
function discoverSessions(key = state.deviceKey) {
  if (!sessionDiscoveries.has(key)) sessionDiscoveries.set(key, SessionDiscovery.create({
    read: () => tote.getViewsSnapshot(key),
    list: () => tote.ptyList(key),
    write: patch => tote.patchViews(patch, key),
    refresh: () => layoutSync(key).refresh(),
    workspaceIds: () => sliceFor(key)?.workspaces.list.map(w => w.id) || [],
    available: () => {
      const S = sliceFor(key), status = layoutSyncs.get(key)?.status();
      return S?.sliceLoaded && !S.deviceDown && status?.supported &&
        !status.pending && !status.busy && !status.error && !document.body.inert;
    },
  }));
  return sessionDiscoveries.get(key).poll();
}
setInterval(() => discoverSessions().catch(() => {}), 2500);
function protectsDrafts(key, wsId, next) {
  const S = sliceFor(key);
  if (!S) return false;
  const wanted = new Map((next?.docs || []).map(d => [d.id, d]));
  return (S.views[wsId]?.docs || []).some(doc => {
    const buffer = S.docs.get(doc.id), replacement = wanted.get(doc.id);
    return buffer && (buffer.saving || (buffer.savedText != null && buffer.text !== buffer.savedText)) &&
      (!replacement || replacement.path !== doc.path);
  });
}
function layoutSync(key = state.deviceKey) {
  if (!layoutSyncs.has(key)) layoutSyncs.set(key, ViewSync.create({
    read: () => tote.getViewsSnapshot(key),
    write: patch => tote.patchViews(patch, key),
    protect: (id, next) => protectsDrafts(key, id, next),
    onChange: views => {
      const S = sliceFor(key);
      if (!S) return;
      window.SessionContinuity?.keepSelection(S,views);
      S.views = views;
      if (S === state && S.sliceLoaded) reconcileViews(key);
    },
    onStatus: () => { if (key === state.deviceKey) renderLayoutStatus(); },
  }));
  return layoutSyncs.get(key);
}
function saveViews() {
  window.SessionContinuity?.remember();
  if (state.device?.readOnly) return;
  // Capture edits and their device NOW, never from the state selected when a
  // timer fires. Each device's controller serializes its own saves and reads.
  layoutSync().edit(state.views);
}
function renderLayoutStatus() {
  const bar = $('#layout-status'), sync = layoutSyncs.get(state.deviceKey);
  const status = sync?.status();
  bar.replaceChildren();
  bar.classList.toggle('hidden', !status || (!status.error && !status.conflicts.length && status.supported !== false));
  if (!status) return;
  const message = document.createElement('span');
  bar.appendChild(message);
  const button = (label, action) => {
    const b = document.createElement('button'); b.textContent = label;
    b.disabled = status.busy; b.onclick = action; bar.appendChild(b);
  };
  if (state.device?.readOnly) {
    bar.classList.remove('hidden');
    message.textContent = 'Terminals only · Read-only access on ' + state.device.name + '.';
  } else if (status.supported === false) {
    message.textContent = 'Update Tote on this device to save layouts safely. Layout changes here are temporary.';
  } else if (status.conflicts.length) {
    const id = status.conflicts.includes(state.workspaces.active) ? state.workspaces.active : status.conflicts[0];
    const name = state.workspaces.list.find(w => w.id === id)?.name || id;
    message.textContent = `Layout changed elsewhere for “${name}”. Your local layout is kept.`;
    button('Use saved layout', () => {
      if (!sync.resolve(id, 'saved')) toast('Save or close the affected unsaved documents before using the saved layout.', 'error');
    });
    button('Replace saved layout', () => {
      if (confirm(`Replace the saved layout for “${name}” with this window’s layout? Other viewers will receive your layout.`)) sync.resolve(id, 'local');
    });
  } else if (status.error) {
    message.textContent = 'Layout not saved: ' + status.error;
    button('Retry', () => sync.refresh());
  }
}
const webProviders = () => state.deviceKey ? state.hostProviders : state.providers;
const providerOf = (id) => webProviders().find((p) => p.id === id);
const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// A pane's title bar shows loading state; there is no global tab strip.
function setTabLoading(tabId, on, device) {
  const p = panes.get(paneKey({ kind: 'web', ref: tabId }, device));
  if (p) p.el.classList.toggle('loading', on);
}

// Open a provider as a new pane in the active space.
function openTab(providerId) {
  const V = wsViews();
  const tab = { id: newId('t'), providerId };
  V.tabs.push(tab);
  state.activeTab = tab.id;
  openPane(T.leaf(newLeafId(), 'web', tab.id));
  return tab.id;
}

// Invoked by the local main process for an authenticated device request.
async function prepareSharedTab(wsId, tabId, providerId) {
  if (state.deviceKey || !state.sliceLoaded || state.workspaces.active !== wsId) throw Error('Workspace changed on the selected computer.');
  if (!providerOf(providerId)) throw Error('Unknown web provider.');
  if (tabId == null) {
    const existing = wsViews().tabs?.find(t => t.providerId === providerId);
    if (existing) return existing.id;
    const sync = layoutSync();
    if (sync.status().conflicts.length) throw Error('Resolve the layout conflict on the computer first.');
    tabId = openTab(providerId);
    await sync.flush();
    if (sync.status().pending || sync.status().error) throw Error('Resolve the layout on the computer before sharing this pane.');
    return tabId;
  }
  const tab = wsViews().tabs?.find(t => t.id === tabId && t.providerId === providerId);
  if (!tab) throw Error('Waiting for the web pane on the selected computer.');
  if (!state.tabs.get(tabId)?.wv) {
    const group = groups().find(g => T.leaves(g.tree).some(l => l.kind === 'web' && l.ref === tabId));
    if (!group) throw Error('Waiting for the web pane on the selected computer.');
    const leaf = T.leaves(group.tree).find(l => l.kind === 'web' && l.ref === tabId);
    const pane = mountLeaf(leaf);
    if (group.id === wsViews().activeGroup) applyTiles();
    else {
      // A phone can select a group the local window has never opened.
      // Size its guest without switching the computer's group or editing the tree.
      const rect = T.rectsFor(group.tree, hostRect(), { gutter: GUTTER }).get(leaf.id);
      pane.el.style.width = rect.w + 'px';
      pane.el.style.height = rect.h + 'px';
      pane.el.classList.add('hidden');
      keepWebPaneRendering(wsId, tabId);
    }
  }
  return tabId;
}

// A display:none guest loses its Chromium surface. Keep its last dimensions
// while another device is watching it behind a different workspace or group.
function keepWebPaneRendering(wsId, tabId) {
  const entry = sliceFor(LOCAL)?.tabs.get(tabId);
  const el = entry?.wv?.closest('.pane');
  if (!el || entry.wsId !== wsId) return;
  el.classList.add('sharing-web');
  el.inert = el.classList.contains('hidden');
  clearTimeout(entry.shareTimer);
  entry.shareTimer = setTimeout(() => { el.classList.remove('sharing-web'); el.inert = false; }, 4500);
}

function ensureWebview(tab, provider, container) {
  let entry = state.tabs.get(tab.id);
  if (entry?.remote) return entry.remote.element;
  if (entry && entry.wv) return entry.wv;
  const device = state.deviceKey, wsId = state.workspaces.active;
  if (device) {
    const remote = RemoteWeb.mount(container, data => tote.webPane({ wsId, tabId: tab.id, ...data }, device),
      () => state.deviceKey === device && state.workspaces.active === wsId && !state.deviceDown, tab.providerId === 'dsh-local');
    state.tabs.set(tab.id, { remote, providerId: tab.providerId, wsId });
    return remote.element;
  }
  const wv = document.createElement('webview');
  wv.className = 'provider-view';
  wv.setAttribute('partition', `persist:tote-${provider.id}`);
  if (!provider.local) wv.setAttribute('src', window.SessionContinuity?.web(wsId,tab) || provider.url);
  wv.setAttribute('allowpopups', '');
  wv.addEventListener('dom-ready', () => {
    tote.registerWebPane?.({ wsId, tabId: tab.id, providerId: provider.id, wcId: wv.getWebContentsId() }).catch(() => {});
  });
  wv.addEventListener('did-start-loading', () => setTabLoading(tab.id, true, device));
  wv.addEventListener('did-stop-loading', () => setTabLoading(tab.id, false, device));
  wv.addEventListener('page-title-updated', (e) => {
    const btn = document.querySelector(`[data-tab="${tab.id}"]`);
    if (btn) btn.title = e.title || provider.url;
  });
  wv.addEventListener('did-fail-load', (e) => {
    // -3 = ABORTED (normal during redirects); ignore subframe failures
    if (e.errorCode === -3 || !e.isMainFrame) return;
    toast(`${provider.name}: failed to load (${e.errorDescription || e.errorCode}). Right-click the tab → reload.`, 'error');
  });
  wv.addEventListener('render-process-gone', () => {
    wv.remove();
    const en = sliceFor(device)?.tabs.get(tab.id);
    if (en?.wv === wv) en.wv = null; // pane stays; the next applyTiles recreates the webview
    toast(provider.name + ' pane crashed - it will reload.', 'error');
  });
  // A click inside the guest never reaches the pane's mousedown, so this is
  // how the logical focus follows it. Guarded, because focusPane on a web leaf
  // re-focuses this very element.
  wv.addEventListener('focus', () => {
    const leaf = wv.closest('.pane') && wv.closest('.pane').dataset.leaf;
    if (leaf && tiles().focus !== leaf) focusPane(leaf);
  });
  (container || $('#tiles')).appendChild(wv);
  entry = { wv, providerId: provider.id, wsId: state.workspaces.active };
  state.tabs.set(tab.id, entry);
  if (provider.local) {
    const body = wv.parentElement;
    body.classList.add('local-provider');
    body.querySelector('.local-provider-controls')?.remove();
    const controls = document.createElement('form');
    controls.className = 'local-provider-controls';
    const status = document.createElement('span');
    status.className = 'local-provider-status';
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.placeholder = 'Paste local startup URL (including login token)';
    input.setAttribute('aria-label', 'Local service startup URL');
    const connect = document.createElement('button');
    connect.type = 'submit'; connect.textContent = 'Connect URL';
    const paste = document.createElement('button');
    paste.className = 'local-provider-paste';
    paste.type = 'button'; paste.textContent = 'Paste URL';
    paste.onclick = async () => {
      const previous = input.value;
      try {
        const text = await tote.readClipboardText();
        if (!controls.isConnected || !controls.getClientRects().length || input.value !== previous) return;
        input.value = text.trim();
        status.textContent = input.value ? 'Startup URL pasted. Select Connect URL to sign in.' : 'The clipboard is empty. Copy the startup URL from the service first.';
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      } catch {
        if (controls.isConnected) status.textContent = 'Could not read the clipboard. Paste into the field with your keyboard instead.';
      }
    };
    const retry = document.createElement('button');
    retry.className = 'local-provider-retry';
    retry.type = 'button'; retry.textContent = 'Retry connection';
    controls.append(status, input, paste, connect, retry);
    body.appendChild(controls);
    let generation = 0, connected = false;
    const connectionProblem = message => {
      connected = false;
      controls.classList.remove('hidden');
      status.textContent = message;
    };
    // A submitted URL is only an attempt. Use the guest's actual HTTP result,
    // including the clean URL after login redirects, to decide whether it worked.
    wv.addEventListener('did-navigate', e => {
      if (e.httpResponseCode >= 200 && e.httpResponseCode < 300) {
        const heldFocus = controls.contains(document.activeElement);
        connected = true;
        input.value = '';
        status.textContent = 'Connected';
        controls.classList.add('hidden');
        if (heldFocus && wv.getClientRects().length) wv.focus();
      } else if (e.httpResponseCode === 401 || e.httpResponseCode === 403) {
        connectionProblem('Sign-in required. Paste the full startup link, including ?token=…, then select Connect URL.');
      } else if (e.httpResponseCode >= 400) {
        connectionProblem(`The local service returned HTTP ${e.httpResponseCode}. Check the service, then retry the connection.`);
      }
    });
    wv.addEventListener('did-fail-load', e => {
      if (e.errorCode !== -3 && e.isMainFrame) {
        connectionProblem('Could not load the local service. Check that it is running, then retry the connection.');
      }
    });
    controls.onsubmit = e => {
      e.preventDefault();
      let url;
      try {
        url = new URL(input.value.trim());
        if (!['http:', 'https:'].includes(url.protocol) ||
            !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password) throw Error();
      } catch {
        status.textContent = 'Use a localhost URL starting with http:// or https://.';
        return;
      }
      ++generation; // A pending auto-start must not replace the user's URL.
      input.value = '';
      connected = false;
      status.textContent = 'Connecting…';
      wv.setAttribute('src', url.href);
      retry.disabled = false;
    };
    const start = async () => {
      // An already loaded app may contain an unsent draft. Do not reload it
      // merely because a retry click was queued while the login completed.
      if (connected) return;
      const attempt = ++generation;
      retry.disabled = true;
      status.textContent = 'Connecting to the local service on this computer…';
      try {
        const result = await tote.ensureLocal(provider.id);
        // Capture this element, not the active device's tab map: a startup
        // may finish after a workspace/device switch or after the pane closes.
        if (!wv.isConnected || attempt !== generation) return;
        wv.setAttribute('src', result.url || provider.url);
      } catch (error) {
        if (wv.isConnected && attempt === generation) connectionProblem(error.message);
      } finally {
        if (attempt === generation) retry.disabled = false;
      }
    };
    retry.onclick = start;
    start();
  }
  return wv;
}

function destroyTabWebview(tabId) {
  const en = state.tabs.get(tabId);
  en?.remote?.dispose();
  clearTimeout(en?.shareTimer);
  if (en && en.wv) en.wv.remove();
  state.tabs.delete(tabId);
}

// Forget a web instance. The pane element and the tree leaf are handled by
// closePane, which is the only caller.
function closeTabInstance(tabId) {
  const V = wsViews();
  const idx = V.tabs.findIndex((t) => t.id === tabId);
  if (idx >= 0) V.tabs.splice(idx, 1);
  destroyTabWebview(tabId);
}

// Bring the ACTIVE space's panes to the front. Other spaces' webviews and PTYs
// stay alive in the background; applyTiles hides any pane not in this tree.
function showWorkspaceViews() {
  applyTiles();
  renderGroupBar();
  // The watcher only ever binds the ACTIVE space's root, so doc panes in a
  // space that was in the background catch up the moment it comes forward.
  recheckDocs();
  focusActivePaneContent();
  renderLayoutStatus();
}

$('#btn-add-tab').onclick = (e) => {
  e.stopPropagation();
  const menu = $('#tab-add-menu');
  if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
  menu.innerHTML = '';
  menu.appendChild(menuNote(state.deviceKey ? 'Web panes on ' + state.device.name : 'web providers — each gets its own login partition'));
  if (state.deviceKey && !webProviders().length) menu.appendChild(menuNote('Update Tote and its background host on this device to open shared web panes.'));
  for (const p of webProviders()) {
    const item = document.createElement('button');
    item.className = 'term-menu-item';
    const dot = document.createElement('span');
    dot.className = 'avail';
    dot.style.background = p.color || '#888';
    item.appendChild(dot);
    item.appendChild(document.createTextNode(p.name));
    const cmd = document.createElement('span');
    cmd.className = 'cmd';
    if (state.deviceKey) cmd.textContent = state.device?.name || '';
    else try { cmd.textContent = new URL(p.url).hostname; } catch { cmd.textContent = p.url; }
    item.appendChild(cmd);
    item.onclick = () => { menu.classList.add('hidden'); openTab(p.id); };
    menu.appendChild(item);
  }
  showPanePicker(menu, 'Open web', document.activeElement === $('#w-web') ? $('#w-web') : $('#btn-add-tab'));
};
document.addEventListener('click', () => $('#tab-add-menu').classList.add('hidden'));

/* ---------------- workspace tree ---------------- */
const treeNavigation = fileTreeNavigation($('#tree'),()=>{
  const leaf = panes.get('files')?.el.dataset.leaf;
  if (leaf) focusPane(leaf,{focusContent:false});
});
let treeRequest = 0;
async function refreshTree() {
  const ticket = ++treeRequest, device = state.deviceKey;
  if (state.device?.readOnly) { state.treeData = []; state.treeWs = null; renderTree(); return; }
  const ws = state.workspaces.active;
  const current = () => ticket === treeRequest && state.deviceKey === device && state.workspaces.active === ws;
  try {
    const data = await tote.tree();
    if (!current()) return;
    state.treeData = data;
    state.treeWs = ws;
  } catch (e) {
    if (!current()) return;
    // A disconnected remote is a state, not a failure, and the banner carries
    // the reason -- but what is already on screen decides what to do with it.
    //
    // Keeping the old tree is only right when it is THIS space's: a blip while
    // connected should not blank a listing that is merely stale. When it
    // belongs to another space it has to go, or the pane shows one space's
    // files under another's header and invites a click on a file that is not
    // there. That is the same rule panes follow -- never show another
    // workspace's view -- and it is why an empty tree is acceptable here: the
    // banner above it is what stops it reading as "this project has no files".
    if (state.treeWs !== ws) {
      state.treeData = [];
      state.treeWs = ws;
      renderTree();
    }
    if (isRemote(activeWorkspace())) {
      const info = await tote.remoteState(ws);
      if (!current()) return;
      state.remote[ws] = info;
      renderRemote();
      return;
    }
    toast(e.message, 'error');
    return;
  }
  renderTree();
  renderRemoteBanner();
}

function renderTree() {
  treeNavigation.replace(JSON.stringify([state.deviceKey,state.workspaces.active]),renderNodes(state.treeData, '',1));
}

// ASCII tree: rows are flat, each carrying its guide string (├─ └─ │)
// computed from ancestor context, instead of nested indents and icons.
function renderNodes(nodes, prefix, level) {
  const frag = document.createDocumentFragment();
  nodes.forEach((n, i) => {
    const last = i === nodes.length - 1;
    const row = document.createElement('div');
    const sel = state.treeSel && state.treeSel.ws === state.workspaces.active && state.treeSel.path === n.path;
    row.className = 'tree-row' + (sel ? ' sel' : '');
    row.dataset.path = n.path;
    row.tabIndex = -1;
    row.setAttribute('role','treeitem');
    row.setAttribute('aria-label',n.name);
    row.setAttribute('aria-selected',String(!!sel));
    row.setAttribute('aria-level',level);
    row.setAttribute('aria-setsize',nodes.length);
    row.setAttribute('aria-posinset',i+1);
    row.setAttribute('aria-keyshortcuts','Shift+F10');
    const guide = document.createElement('span');
    guide.className = 'guide';
    guide.setAttribute('aria-hidden','true');
    guide.textContent = prefix + (last ? '└─ ' : '├─ ');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = n.type === 'dir' ? n.name + '/' : n.name;
    name.title = n.path;
    row.append(guide, name);
    if (n.type === 'dir') {
      row.classList.add('dir');
      row.setAttribute('aria-expanded',String(state.expanded.has(n.path)));
      row.onclick = () => {
        state.expanded.has(n.path) ? state.expanded.delete(n.path) : state.expanded.add(n.path);
        renderTree();
      };
    } else {
      row.onclick = (e) => openFile(n, e);
      const download = document.createElement('button');
      download.className = 'tree-download';
      download.tabIndex = -1; // also available in the item's actions menu
      download.textContent = '↓';
      download.title = 'Download to this computer';
      download.setAttribute('aria-label', 'Download ' + n.name);
      download.onclick = e => { e.stopPropagation(); fileTransfers.download(n.path); };
      row.appendChild(download);
    }
    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      treeNavigation.select(row);
      showContextMenu(e, n);
    };
    frag.appendChild(row);
    if (n.type === 'dir' && state.expanded.has(n.path) && n.children) {
      frag.appendChild(renderNodes(n.children, prefix + (last ? '   ' : '│  '),level+1));
    }
  });
  return frag;
}

/* ---------------- context menu ---------------- */
const menuNavigation = contextNavigation($('#context-menu'),treeNavigation.focus);
function hideContextMenu() { menuNavigation.close(); }
document.addEventListener('click', hideContextMenu);
// Any right-click elsewhere replaces (or just closes) the open menu; Esc closes it.
document.addEventListener('contextmenu', hideContextMenu, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });
addEventListener('blur', hideContextMenu);

function ctxItem(label, fn, danger) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'ctx-item' + (danger ? ' danger' : '');
  el.textContent = label;
  el.onclick = async () => {
    hideContextMenu();
    await fn();
  };
  return el;
}

const REVEAL_LABEL = navigator.platform.startsWith('Mac') ? 'Reveal in Finder'
  : navigator.platform.startsWith('Win') ? 'Show in Explorer'
  : 'Show in file manager';

function localMention(wsId) {
  return !state.deviceKey && activeWorkspace()?.id === wsId && !isRemote(activeWorkspace());
}
async function revealMention(name, wsId) {
  if (!localMention(wsId)) return;
  try {
    if (await tote.revealMention(name, wsId)) return;
  } catch {}
  toast('Could not find or reveal this path in the current workspace.', 'error');
}
tote.onPathMention?.(revealMention);

const fileTransfers = window.FileTransfer.actions({
  scope() {
    const device = state.deviceKey || '', wsId = state.workspaces.active;
    const label = [state.device?.name, activeWorkspace()?.name].filter(Boolean).join(' / ');
    return { wsId, device, label, connect: async () => req => tote.transferFile(req, device) };
  },
  save: req => tote.saveTransfer(req),
  notify: message => toast(message),
  refresh: target => { if ((state.deviceKey || '') === target.device && state.workspaces.active === target.wsId) refreshTree(); },
  status(message, cancellable) {
    const bar = $('#transfer-bar'); bar.hidden = !message;
    bar.querySelector('span').textContent = message;
    bar.querySelector('button').hidden = !cancellable;
  },
});
$('#btn-upload').onclick = () => fileTransfers.pick();
$('#transfer-bar button').onclick = fileTransfers.cancel;
function showContextMenu(event, node) {
  const menu = $('#context-menu');
  menu.innerHTML = '';
  const parentDir = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '.';
  // Handing a file to this machine's file manager or default app cannot mean
  // anything for a file on another machine, so those entries are simply absent
  // rather than present and failing.
  const local = !state.deviceKey && !isRemote(activeWorkspace());

  if (node.type === 'file') {
    menu.appendChild(ctxItem('Open', () => openFile(node)));
    menu.appendChild(ctxItem('Download to this computer…', () => fileTransfers.download(node.path)));
    if (node.kind !== 'binary') {
      menu.appendChild(ctxItem('Open in new pane', () => openDoc(node.path, { newPane: true })));
    }
    if (local) {
      menu.appendChild(ctxItem('Open externally', () => tote.openPath(node.path)));
      menu.appendChild(ctxItem(REVEAL_LABEL, () => tote.revealPath(node.path)));
    }
    menu.appendChild(ctxItem('Send to active tab (experimental)', () => sendToTab(node.path)));
    menu.appendChild(ctxItem('Copy path', () => tote.writeClipboardText(node.path)));
  } else {
    menu.appendChild(ctxItem('Upload files here…', () => fileTransfers.pick(node.path)));
    menu.appendChild(ctxItem('New file here', () => newFile(node.path)));
    menu.appendChild(ctxItem('New folder here', () => newFolder(node.path)));
    if (local) {
      menu.appendChild(ctxItem('Open externally', () => tote.openPath(node.path)));
      menu.appendChild(ctxItem(REVEAL_LABEL, () => tote.revealPath(node.path)));
    }
  }
  menu.appendChild(Object.assign(document.createElement('div'), { className: 'ctx-sep' }));
  menu.appendChild(
    ctxItem('Rename…', async () => {
      const name = await askInput('Rename to', node.name);
      if (!name || name === node.name) return;
      const to = parentDir === '.' ? name : parentDir + '/' + name;
      try {
        await tote.rename(node.path, to);
        refreshTree();
      } catch (e) {
        toast(e.message, 'error');
      }
    }),
  );
  menu.appendChild(
    ctxItem('Delete', async () => {
      const where = isRemote(activeWorkspace()) ? '.tote-trash/ on ' + activeWorkspace().host : 'trash';
      if (!confirm(`Move "${node.name}" to ${where}?`)) return;
      try {
        await tote.trash(node.path);
        refreshTree();
      } catch (e) {
        toast(e.message, 'error');
      }
    }, true),
  );

  menuNavigation.show(event);
}

/* ---------------- doc panes ---------------- */
/* A file is a pane, not a modal. The leaf kind is 'doc' and its ref is an
 * INSTANCE id, never a path: clicking another file retargets the pane you are
 * already looking at, so the tree is never edited, focus does not churn and the
 * split ratio you dragged survives. Instances live per space in views.json
 * beside `tabs`; only { id, path, mode } is persisted -- an unsaved buffer
 * never reaches disk.
 *
 * Which kind a file is (text, md, image, pdf, binary) is decided in main, so
 * the tree node and readDoc can never disagree about it. */

function wsDocs(wsId = state.workspaces.active) {
  const V = wsViews(wsId);
  if (!V.docs) V.docs = [];
  return V.docs;
}
const docOf = (id) => wsDocs().find((d) => d.id === id);
const docPane = (id) => panes.get(paneKey({kind:'doc', ref:id}));
const docState = (id) => state.docs.get(id);
// Only a doc that carries text can be dirty; an image or a PDF never is.
function isDirty(id) {
  const st = state.docs.get(id);
  return !!(st && st.savedText != null && st.text !== st.savedText);
}

// A file the pane cannot show goes to the system app, as it always has.
async function openFile(node, e) {
  if (!node || node.type !== 'file') return;
  if (node.kind === 'binary') {
    if (state.deviceKey) await fileTransfers.download(node.path);
    else await tote.openPath(node.path).catch(e => toast(e.message, 'error'));
    return;
  }
  // highlighted in the tree until another file opens (per space: paths repeat)
  state.treeSel = { ws: state.workspaces.active, path: node.path };
  renderTree();
  const fromTree = document.activeElement?.matches('.tree-row') && !e?.detail;
  const group = tiles(), key = state.deviceKey;
  await openDoc(node.path, { newPane: !!(e && (e.metaKey || e.ctrlKey)) });
  if (!fromTree || key!==state.deviceKey || group!==tiles()) return;
  // The source textarea is created asynchronously. Only move focus if
  // this is still the file the user chose and no other control took it.
  const doc = focusedDoc() || wsDocs().find(d=>d.path===node.path);
  if (!doc || doc.path!==node.path) return;
  await docPane(doc.id)?.loading;
  const active = document.activeElement;
  if (key===state.deviceKey && group===tiles() && focusedDoc()?.id===doc.id && doc.path===node.path
      && (active===document.body || active?.dataset.path===node.path))
    focusActivePaneContent();
}

// The single entry point for showing a file in a pane.
async function openDoc(rel, { newPane = false } = {}) {
  const S = tiles();
  const open = T.leaves(S.tree).filter((l) => l.kind === 'doc');
  const same = open.find((l) => (docOf(l.ref) || {}).path === rel);
  if (same) { focusPane(same.id); return; }

  const target = newPane ? null : (open.find((l) => l.id === S.focus) || lastDocLeaf(open));
  if (target) return retargetDoc(target, rel);

  const doc = { id: newId('d'), path: rel, mode: 'view' };
  wsDocs().push(doc);
  const leaf = openPane(T.leaf(newLeafId(), 'doc', doc.id));  // -> mountLeaf -> loadDoc
  noteDocFocus(leaf.id);
}

// The most recently focused doc pane still in this tree: the one a plain click
// retargets when focus is somewhere else entirely, like a terminal.
function lastDocLeaf(open) {
  for (let i = state.docOrder.length - 1; i >= 0; i--) {
    const hit = open.find((l) => l.id === state.docOrder[i]);
    if (hit) return hit;
  }
  return open[0] || null;
}

function noteDocFocus(leafId) {
  state.docOrder = state.docOrder.filter((x) => x !== leafId);
  state.docOrder.push(leafId);
}

// Point an existing pane at another file. The pane element stays exactly where
// it is -- this is the whole reason a doc ref is an instance and not a path.
async function retargetDoc(leaf, rel) {
  const doc = docOf(leaf.ref);
  if (!doc) return;
  if (docState(doc.id)?.saving) { toast('Wait for this save to finish.', 'error'); return; }
  if (isDirty(doc.id) && !confirm('"' + doc.path + '" has unsaved changes.\nDiscard them?')) return;
  window.DocumentRecovery?.forget(docState(doc.id));
  doc.path = rel;
  doc.mode = 'view';
  state.docs.delete(doc.id);
  focusPane(leaf.id);
  noteDocFocus(leaf.id);
  await loadDoc(doc.id);
  saveViews();
}

const docLoads = new Map();
async function loadDoc(id) {
  const doc = docOf(id);
  const p = docPane(id);
  if (!doc || !p) return;
  p.title.textContent = doc.path;
  p.head.setAttribute('aria-label',doc.path + ' pane actions');
  p.head.querySelector('.pane-x').setAttribute('aria-label','Close ' + doc.path);
  p.el.title = doc.path;

  const wanted = doc.path;
  const key = state.deviceKey, requestKey = JSON.stringify([key, id]);
  const ticket = Symbol(), original = state.docs.get(id)?.text;
  docLoads.set(requestKey, ticket);
  let res;
  try {
    res = await tote.readDoc(wanted, key);
  } catch (err) {
    res = { kind: 'text', error: err.message || String(err) };
  }
  // Two fast clicks start two reads. Whichever returns second must not win if
  // the pane has already been pointed somewhere else.
  const S = sliceFor(key);
  const stillOpen = S && Object.values(S.views).flatMap(v => v.docs || []).find(d => d.id === id);
  if (!stillOpen || stillOpen.path !== wanted || docLoads.get(requestKey) !== ticket) return;
  const buffer = S.docs.get(id);
  // Typing during an asynchronous refresh wins over the disk response.
  if (buffer && (buffer.saving || (buffer.text !== original && buffer.text !== buffer.savedText))) return;
  S.docs.set(id, {
    path: doc.path,
    kind: res.kind,
    text: res.text == null ? '' : res.text,
    savedText: res.text == null ? null : res.text,
    dataUrl: res.dataUrl || null,
    fileUrl: res.fileUrl || null,
    mtimeMs: res.mtimeMs,
    size: res.size,
    error: res.error || null,
    base: res.base,
    preview:res.preview,
    conflict: null,
  });
  if (S === state) renderDocBody(id);
}

// Rebuild the pane's BODY. The pane element itself is never touched, never
// replaced and never reparented.
function renderDocBody(id) {
  const doc = docOf(id), st = docState(id), p = docPane(id);
  if (!doc || !st || !p) return;
  p.body.textContent = '';
  p.body.classList.remove('has-stale');   // the bar's element went with textContent
  renderDocControls(id);
  updateDocHead(id);
  if (st.conflict) noteConflict(id, st.conflict.file, st.conflict.reason);
  if (st.error) { p.body.appendChild(docErrorEl(doc.path, st.error)); return; }
  if (st.kind === 'md' && doc.mode !== 'src') {
    p.body.appendChild(docMarkdownEl(id));
    return;
  }
  if (st.kind === 'image' && doc.mode !== 'src') {
    p.body.appendChild(docImageEl(id));
    return;
  }
  if (st.kind === 'pdf') {
    p.body.appendChild(docPdfEl(id));
    return;
  }
  if (st.kind === 'html' && doc.mode !== 'src') {
    p.body.appendChild(docHtmlEl(id));
    return;
  }
  p.body.appendChild(docSourceEl(id));
}

function docImageEl(id) {
  const wrap = document.createElement('div');
  wrap.className = 'doc-image';
  const img = document.createElement('img');
  img.onload = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    img.style.setProperty('--image-width', img.naturalWidth + 'px');
    img.style.setProperty('--image-ratio', img.naturalWidth / img.naturalHeight);
  };
  img.src = docState(id).dataUrl || '';
  img.alt = docOf(id).path;
  wrap.appendChild(img);
  return wrap;
}

// The two kinds a pane shows by pointing a <webview> at the file itself. A
// webview is out of process, so the host's `script-src 'self'` CSP does not
// apply inside it and the file needs no copy -- readDoc hands over a file://
// URL rather than megabytes of base64. Attributes go on before `src`, because
// setting that is what starts the load.
function docWebviewEl(id, cls, attrs, failMsg, src = docState(id).fileUrl) {
  const wv = document.createElement('webview');
  wv.className = cls;
  const pane = docPane(id), buffer = docState(id);
  wv.addEventListener('focus', () => {
    if (pane.el.dataset.leaf) focusPane(pane.el.dataset.leaf, {focusContent:false});
  });
  if (cls === 'doc-html') wv.addEventListener('dom-ready', () => {
    if (wv.isConnected) wv.setZoomFactor(buffer.zoom / 100);
  });
  for (const [k, v] of Object.entries(attrs)) wv.setAttribute(k, v);
  wv.setAttribute('src', src || '');
  wv.addEventListener('did-fail-load', (e) => {
    if (e.errorCode === -3 || !e.isMainFrame) return;   // -3 = ABORTED, normal
    const p = docPane(id), doc = docOf(id);
    if (!p || !doc || !p.body.contains(wv)) return;
    p.ctrls.replaceChildren();
    p.body.textContent = '';
    p.body.appendChild(docErrorEl(doc.path, failMsg));
  });
  return wv;
}

// Electron renders a PDF with Chromium's own viewer, which is a plugin.
const docPdfEl = (id) =>
  docWebviewEl(id, 'doc-pdf', { plugins: '', partition:'tote-pdf' }, 'This PDF could not be shown in a pane.');

// Trust is deliberately local to this rendering. A restored layout, new
// revision or retargeted pane must never silently run downloaded code.
function docHtmlEl(id) {
  const gate = document.createElement('div');
  gate.className = 'doc-view html-gate';
  const st = docState(id), path = st.path, wsId = state.workspaces.active, key = state.deviceKey;
  const text = (tag,value) => {
    const el = document.createElement(tag); el.textContent = value; gate.append(el); return el;
  };
  text('h2','HTML preview');
  text('p',path);
  const base = st.base || st.preview;
  const dirty = st.savedText != null && st.text !== st.savedText;
  if (dirty) text('p','Save your edits before running the preview.');
  else if (!base) text('p',st.size > 16*1024*1024 ? 'This page is larger than the 16 MiB preview limit.'
    : 'A safe preview needs a newer host. Let your agents finish before updating the background host.');
  else text('p','Run scripts only if you trust this page. The preview can use local scripts, styles and media in its folder. Network requests and provider logins are blocked.' +
    (isRemote(activeWorkspace()) ? ' SSH previews include only the page itself.' : ''));
  if (st.savedText != null) text('button','View source').onclick = () => setDocMode(id,'src');
  if (dirty || !base) return gate;
  const run = text('button','Run isolated preview');
  run.onclick = async () => {
    run.disabled = true;
    try {
      const {partition,src} = await tote.previewDocument({path,wsId,base},key);
      if (!gate.isConnected || docState(id) !== st || state.deviceKey !== key || state.workspaces.active !== wsId) return;
      gate.replaceWith(docWebviewEl(id,'doc-html',{partition},'The isolated preview could not load.',src));
    } catch (e) { run.disabled = false; toast(e.message,'error'); }
  };
  return gate;
}

// The kinds with both a rendered and an editable face: markdown, HTML, and SVG
// -- which readDoc hands back as an image that also carries its own source.
// The source half is what may be missing (a file over the read cap), so the
// toggle follows the text rather than the kind.
const docHasModes = (id) => {
  const st = docState(id);
  if (!st) return false;
  return st.kind === 'md' || ((st.kind === 'html' || st.kind === 'image') && st.savedText != null);
};

function renderDocControls(id) {
  const p = docPane(id), doc = docOf(id);
  if (!p) return;
  p.ctrls.textContent = '';
  if (!doc || docState(id).error) return;
  addDocumentZoom(p, docState(id));
  if (!docHasModes(id)) return;
  for (const m of ['src', 'view']) {
    const b = document.createElement('button');
    b.setAttribute('aria-pressed', String(doc.mode === m));
    b.className = 'pane-mode' + (doc.mode === m ? ' on' : '');
    b.textContent = m;
    b.onclick = (e) => { e.stopPropagation(); setDocMode(id, m); };
    p.ctrls.appendChild(b);
  }
}

function setDocMode(id, mode) {
  const doc = docOf(id);
  if (!doc || !docHasModes(id) || doc.mode === mode) return;
  doc.mode = mode;
  renderDocBody(id);
  saveViews();
}

function docMarkdownEl(id) {
  const box = document.createElement('div');
  box.className = 'doc-view';
  box.appendChild(renderBlocks(Markdown.parse(docState(id).text), docOf(id).path));
  return box;
}

/* ----- markdown tokens -> DOM -----
 * createElement only. Nothing here ever assigns innerHTML, which is what makes
 * the parser's "raw HTML stays literal text" rule actually hold in the page. */

function renderBlocks(blocks, rel) {
  const frag = document.createDocumentFragment();
  for (const b of blocks) frag.appendChild(blockEl(b, rel));
  return frag;
}

function blockEl(b, rel) {
  if (b.type === 'heading') {
    const h = document.createElement('h' + b.level);
    h.appendChild(renderSpans(b.spans, rel));
    return h;
  }
  if (b.type === 'paragraph') {
    const p = document.createElement('p');
    p.appendChild(renderSpans(b.spans, rel));
    return p;
  }
  if (b.type === 'hr') return document.createElement('hr');
  if (b.type === 'code') {
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    if (b.lang) code.dataset.lang = b.lang;
    code.textContent = b.text;
    pre.appendChild(code);
    return pre;
  }
  if (b.type === 'quote') {
    const q = document.createElement('blockquote');
    q.appendChild(renderBlocks(b.blocks, rel));
    return q;
  }
  if (b.type === 'list') {
    const list = document.createElement(b.ordered ? 'ol' : 'ul');
    if (b.ordered && b.start !== 1) list.start = b.start;
    for (const item of b.items) {
      const li = document.createElement('li');
      if (item.checked !== null) {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = item.checked;
        box.disabled = true;               // a rendered doc is not a form
        li.className = 'task';
        li.appendChild(box);
      }
      li.appendChild(renderSpans(item.spans, rel));
      if (item.blocks) li.appendChild(renderBlocks(item.blocks, rel));
      list.appendChild(li);
    }
    return list;
  }
  if (b.type === 'table') {
    const wrap = document.createElement('div');
    wrap.className = 'doc-table';         // its own scroller: the pane must not scroll sideways
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    b.head.forEach((cell, i) => hrow.appendChild(cellEl('th', cell, b.align[i], rel)));
    thead.appendChild(hrow);
    const tbody = document.createElement('tbody');
    for (const row of b.rows) {
      const tr = document.createElement('tr');
      row.forEach((cell, i) => tr.appendChild(cellEl('td', cell, b.align[i], rel)));
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    wrap.appendChild(table);
    return wrap;
  }
  return document.createTextNode('');
}

function cellEl(tag, spans, align, rel) {
  const el = document.createElement(tag);
  if (align) el.style.textAlign = align;
  el.appendChild(renderSpans(spans, rel));
  return el;
}

function renderSpans(spans, rel) {
  const frag = document.createDocumentFragment();
  for (const sp of spans || []) {
    if (sp.type === 'text') { frag.appendChild(document.createTextNode(sp.text)); continue; }
    if (sp.type === 'code') {
      const c = document.createElement('code');
      c.textContent = sp.text;
      frag.appendChild(c);
      continue;
    }
    if (sp.type === 'image') { frag.appendChild(mdImageEl(sp, rel)); continue; }
    if (sp.type === 'link') { frag.appendChild(mdLinkEl(sp, rel)); continue; }
    const el = document.createElement(sp.type === 'strong' ? 'strong' : sp.type === 'em' ? 'em' : 's');
    el.appendChild(renderSpans(sp.spans, rel));
    frag.appendChild(el);
  }
  return frag;
}

async function openWebLink(url, destination) {
  try { await tote.openLink(url, destination); }
  catch { toast('Could not open this web link.', 'error'); }
}

function webLinkItems(menu, url, open = openWebLink) {
  menu.append(ctxItem('Open in system browser', () => open(url, 'system')),
    ctxItem('Open inside Tote', () => open(url, 'tote')),
    ctxItem('Copy link address', () => tote.writeClipboardText(url).catch(() => toast('Could not copy link.', 'error'))));
}

// The parser already rejected every scheme but http(s) and mailto, so a link is
// either external or a path inside this space -- which opens in a pane.
function mdLinkEl(sp, rel) {
  const a = document.createElement('a');
  a.href = '#';
  a.title = sp.href;
  a.appendChild(renderSpans(sp.spans, rel));
  const web = /^https?:/i.test(sp.href);
  if (web) a.oncontextmenu = e => {
    e.preventDefault();
    e.stopPropagation();
    const menu = $('#context-menu');
    menu.replaceChildren();
    webLinkItems(menu, sp.href);
    menuNavigation.show(e, a);
  };
  a.onclick = (e) => {
    e.preventDefault();
    if (web) return openWebLink(sp.href);
    if (/^mailto:/i.test(sp.href)) { tote.openExternal(sp.href); return; }
    const target = resolveRel(rel, sp.href.split('#')[0]);
    if (target) openDoc(target);
  };
  return a;
}

// A relative image is fetched through readDoc, so resolveSafe still guards it
// and the CSP needs no file: relaxation. http(s) sources load directly.
function mdImageEl(sp, rel) {
  const img = document.createElement('img');
  img.className = 'doc-md-img';
  img.alt = sp.alt || '';
  if (/^https?:/i.test(sp.src)) { img.src = sp.src; return img; }
  const target = resolveRel(rel, sp.src);
  if (target) {
    tote.readDoc(target)
      .then((d) => { if (d && d.dataUrl) img.src = d.dataUrl; })
      .catch(() => {});
  }
  return img;
}

// Join a link against the doc's own folder, keeping the result relative to the
// space root. resolveSafe in main is still the guard; this only builds the
// string it will check, and returns null rather than asking about an escape.
function resolveRel(fromRel, href) {
  if (!href) return null;
  const out = href.startsWith('/') ? [] : String(fromRel).split('/').slice(0, -1);
  for (const seg of href.replace(/^\//, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!out.length) return null; out.pop(); }
    else out.push(seg);
  }
  return out.length ? out.join('/') : null;
}

function docSourceEl(id) {
  const st = docState(id);
  const ta = document.createElement('textarea');
  ta.className = 'doc-src';
  ta.setAttribute('aria-label', 'Editing ' + st.path);
  ta.spellcheck = false;
  ta.value = st.text;
  const key = state.deviceKey, wsId = state.workspaces.active;
  ta.addEventListener('input', () => {
    if (sliceFor(key)?.docs.get(id)!==st) return;
    st.text = ta.value;
    window.DocumentRecovery?.edit(id,st,key,wsId);
    if (key===state.deviceKey) updateDocHead(id);
  });
  return ta;
}

function docErrorEl(rel, message) {
  const box = document.createElement('div');
  box.className = 'doc-error';
  const msg = document.createElement('div');
  msg.textContent = message;
  const btn = document.createElement('button');
  btn.textContent = 'open externally';
  btn.onclick = () => tote.openPath(rel);
  box.append(msg, btn);
  return box;
}

// The dot in the pane head is the unsaved marker; the title stays the path.
function updateDocHead(id) {
  const p = docPane(id);
  if (!p) return;
  const dirty = isDirty(id);
  p.dot.style.display = dirty ? '' : 'none';
  p.dot.style.background = '#e0a33e';
  p.dot.title = dirty ? 'unsaved changes' : '';
  p.el.classList.toggle('doc-dirty', dirty);
}

/* ----- external change -----
 * The watcher ping carries no path, so every open doc re-reads its own file.
 * A save needs no suppression flag: afterwards the disk matches savedText, so
 * the tick it causes is a no-op. */

async function recheckDocs() {
  const key = state.deviceKey, wsId = state.workspaces.active;
  for (const doc of wsDocs()) {
    if (state.deviceKey !== key || state.workspaces.active !== wsId) return;
    const st = docState(doc.id);
    if (!st || st.path !== doc.path) continue;
    if (st.saving) { st.checkAfterSave = true; continue; }
    const ticket = st.checkTicket = Symbol();
    const current = () => st.checkTicket === ticket && state.deviceKey === key &&
      state.workspaces.active === wsId && st === docState(doc.id) && docOf(doc.id)?.path === st.path;
    let res;
    try { res = await tote.readDoc(st.path, key); }
    catch (e) {
      if (current() && /ENOENT|no such file/i.test(e.message)) {
        if (isDirty(doc.id)) noteConflict(doc.id, null, 'missing');
        else markDocGone(doc.id);
      }
      continue;
    }
    if (!current()) continue;
    const moved = st.base && res.base && res.base.target !== st.base.target;
    if (isDirty(doc.id)) {
      if (moved || res.text !== st.savedText || st.recoveredFrom && res.base?.revision!==st.recoveredFrom) {
        if (!st.conflict || st.conflict.file?.base?.revision !== res.base?.revision ||
            st.conflict.file?.base?.target !== res.base?.target)
          noteConflict(doc.id, res, moved ? 'target' : 'changed');
      } else { st.conflict = null; hideStale(doc.id); if (res.base) st.base = res.base; }
      continue;
    }
    if (res.text == null && !st.gone && res.mtimeMs === st.mtimeMs && res.size === st.size && !st.conflict) continue;
    if (!st.gone && res.text != null && res.text === st.savedText && !moved) {
      if (res.base) st.base = res.base;
      st.conflict = null; hideStale(doc.id); updateDocHead(doc.id); continue;
    }
    const top = docScrollTop(doc.id);
    Object.assign(st, {kind:res.kind, base:res.base, preview:res.preview, conflict:null, gone:false,
      text:res.text ?? '', savedText:res.text ?? null, dataUrl:res.dataUrl || null,
      fileUrl:res.fileUrl || null, mtimeMs:res.mtimeMs, size:res.size, error:res.error || null});
    renderDocBody(doc.id);
    docScrollTo(doc.id, top);
  }
}

const docScroller = (id) => {
  const p = docPane(id);
  return p ? p.body.querySelector('.doc-view, .doc-src, .doc-image') : null;
};
const docScrollTop = (id) => { const el = docScroller(id); return el ? el.scrollTop : 0; };
const docScrollTo = (id, top) => { const el = docScroller(id); if (el && top) el.scrollTop = top; };
const docLeafOf = (id) =>
  T.leaves(tiles().tree).find((l) => l.kind === 'doc' && l.ref === id) || null;

function hideStale(id) {
  const p = docPane(id);
  if (!p) return;
  const bar = p.body.querySelector('.doc-stale');
  if (bar) bar.remove();
  p.body.classList.remove('has-stale');
}

function markDocGone(id) {
  const st = docState(id), doc = docOf(id), p = docPane(id);
  if (!st || !doc || !p || st.gone) return;
  st.gone = true;
  p.body.textContent = '';
  p.body.classList.remove('has-stale');
  p.ctrls.textContent = '';
  p.body.appendChild(docGoneEl(id));
}

function docGoneEl(id) {
  const doc = docOf(id), st = docState(id);
  const box = document.createElement('div');
  box.className = 'doc-error';
  const msg = document.createElement('div');
  msg.textContent = doc.path + ' is no longer on disk.';
  const row = document.createElement('div');
  row.className = 'doc-error-row';
  if (st.savedText != null) {
    const write = document.createElement('button');
    write.textContent = isDirty(id) ? 'write my version back' : 'write it back';
    write.onclick = () => { noteConflict(id, null, 'missing'); reviewConflict(id); };
    row.appendChild(write);
  }
  const close = document.createElement('button');
  close.textContent = 'close pane';
  close.onclick = () => { const leaf = docLeafOf(id); if (leaf) closePane(leaf.id); };
  row.append(close);
  box.append(msg, row);
  return box;
}

// Forget a doc instance. The pane element and the tree leaf are handled by
// closePane, which is the only caller -- the same contract closeTabInstance has.
function closeDocInstance(id) {
  window.DocumentRecovery?.forget(docState(id));
  const list = wsDocs();
  const i = list.findIndex((d) => d.id === id);
  if (i >= 0) list.splice(i, 1);
  state.docs.delete(id);
}

/* ---------------- files ---------------- */

async function newFile(baseDir = '.') {
  const name = await askInput('New file name (in ' + baseDir + ')');
  if (!name) return;
  try {
    await tote.createFile(baseDir === '.' ? name : baseDir + '/' + name);
    refreshTree();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function newFolder(baseDir = '.') {
  const name = await askInput('New folder name (in ' + baseDir + ')');
  if (!name) return;
  try {
    await tote.createFolder(baseDir === '.' ? name : baseDir + '/' + name);
    refreshTree();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function sendToTab(relPath) {
  const visible = T.leaves(tiles().tree).filter(leaf => leaf.kind === 'web');
  const target = visible.find(leaf => leaf.ref === state.activeTab) || visible[0];
  const en = target && state.tabs.get(target.ref);
  if (en?.remote) {
    if (await en.remote.attach(relPath)) toast('Sent ' + relPath + ' to the web pane.', 'success');
    return;
  }
  if (!en || !en.wv) {
    toast('Open a web tab first, then send the file.', 'error');
    return;
  }
  const wv = en.wv;
  let wcId;
  try {
    wcId = wv.getWebContentsId();
  } catch {
    toast('Tab is still loading - try again in a second.', 'error');
    return;
  }
  try {
    const how = await tote.sendFileToTab(wcId, relPath);
    toast(relPath + ' → ' + how, 'success');
  } catch (e) {
    toast('Send failed: ' + e.message, 'error');
  }
}

/* ---------------- devices ----------------
 * A window can show another machine's Tote instead of this one's: main routes
 * every host call to whichever device the window is on, so the renderer never
 * asks who answers.
 *
 * Each device gets its own SLICE of `state` -- its spaces, views, terminals,
 * tabs, docs, tree -- and switching swaps slices the way switching space swaps
 * trees: nothing is torn down. The other device's panes stay alive and hidden
 * (applyTiles hides every pane not in the active tree), its terminals keep
 * streaming into them, its webviews keep their pages and unsent drafts. Only
 * #tiles is shared, and it is flat, so no pane is ever reparented.
 *
 * Events from another machine carry its key (see preload), and sliceFor()
 * files each one under the right device, current or not. */

const LOCAL = '';                    // this machine's slice key
const SLICE = ['hostProviders', 'profiles', 'workspaces', 'treeData', 'treeWs', 'treeSel', 'views', 'tabs', 'activeTab', 'terms',
               'sessions', 'sessionsLoading', 'cliAvail', 'docs', 'docOrder', 'remote', 'activeTermByWs', 'expanded',
               'sliceLoaded', 'deviceDown', 'deviceDownReason', 'needsReattach'];
state.deviceKey = LOCAL;
state.slices = new Map();            // device key -> a stashed slice (never the current one)

function freshSlice() {
  return {
    hostProviders: [], profiles: [], workspaces: { active: null, list: [] }, treeData: [], treeWs: null, treeSel:null, views: {},
    tabs: new Map(), activeTab: null, terms: new Map(), sessions: new Map(), cliAvail: new Map(),
    docs: new Map(), docOrder: [], remote: {}, activeTermByWs: {}, expanded: new Set(['inbox']),
    sliceLoaded: false, deviceDown: false, deviceDownReason: '', needsReattach: false,
  };
}

const keyOf = (dev) => dev || LOCAL;
function sliceFor(dev) {
  const k = keyOf(dev);
  return k === state.deviceKey ? state : state.slices.get(k) || null;
}

// Every terminal of the slice being left is about to be hidden; flag it so the
// viewport is re-measured when it comes back (see repairViewport).
function stashSlice() {
  const s = {};
  for (const k of SLICE) s[k] = state[k];
  for (const t of state.terms.values()) {
    t.wasHidden = true;
    t.pane.dropView = null;
  }
  state.slices.set(state.deviceKey, s);
}

function unstashSlice(key) {
  const s = state.slices.get(key) || freshSlice();
  state.slices.delete(key);
  for (const k of SLICE) state[k] = s[k];
  state.deviceKey = key;
}

/* Everything the current device's host owns, read fresh. Shared by boot and
 * by the first visit to a device. */
async function refreshHostedProviders(key) {
  if (!key) return;
  const providers = await tote.webProviders(key).catch(() => []);
  const slice = sliceFor(key);
  if (slice) slice.hostProviders = Array.isArray(providers) ? providers : [];
}
async function loadHostState() {
  await refreshHostedProviders(state.deviceKey);
  state.profiles = await tote.getCliProfiles();
  state.workspaces = await tote.listWorkspaces();
  await layoutSync().refresh();
  if (layoutSync().status().error) throw new Error(layoutSync().status().error);
  await refreshSessions();     // before the first applyTiles, or every term leaf is pruned
  // Control sockets outlive Tote (ControlPersist=yes), so a remote space is
  // usually already connected by the time we ask -- which is the point.
  for (const w of state.workspaces.list.filter(isRemote)) {
    try { state.remote[w.id] = await tote.remoteState(w.id); } catch {}
  }
  window.SessionContinuity?.restore();
  state.sliceLoaded = true;
  renderWorkspaceSwitcher();
  showWorkspaceViews();
  renderedViews.set(state.deviceKey, JSON.parse(JSON.stringify(state.views)));
  await refreshTree();
}

/* Back to a device this window already holds. Its panes are all still here;
 * what may have moved on while it was hidden is the registry and views.json
 * (edited from its own screen, say), so those are re-read and applied the
 * way another window's save is. A device that is down shows its last state
 * under the offline banner instead. */
async function catchUpSlice() {
  renderOfflineBanner();
  if (state.deviceDown) {
    renderWorkspaceSwitcher();
    showWorkspaceViews();
    return;
  }
  if (state.needsReattach) { await reattachSlice(); return; }
  try {
    state.workspaces = await tote.listWorkspaces();
    await layoutSync().refresh();
    await reconcileViews(state.deviceKey);
  } catch {}
  renderWorkspaceSwitcher();
  showWorkspaceViews();
  await refreshTree();
}

/* The connection came back (a slept laptop, a blip). The host made a NEW
 * viewer for it: put it back in this window's space, and re-attach every
 * terminal -- each replays its screen (a reset first, so nothing doubles),
 * catching up on everything the agent printed while the link was down. */
async function reattachSlice() {
  const key = state.deviceKey;
  state.needsReattach = false;
  await refreshHostedProviders(key);
  if (state.deviceKey !== key) return;
  try { await tote.setActiveWorkspace(state.workspaces.active); } catch {}
  await refreshSessions(key);
  const slice = sliceFor(key);
  if (!slice) return;
  for (const [sid, t] of slice.terms) {
    if (!slice.sessions.has(sid) && key === state.deviceKey && window.SessionContinuity?.entry(sid,key)) {
      forgetTermPane(sid);
      continue;
    }
    if (!slice.sessions.has(sid)) { t.alive = false; t.pane && t.pane.el.classList.add('dead'); continue; }
    attachTerm(t).catch(() => {});
  }
  if (state.deviceKey !== key) return;
  try {
    const workspaces = await tote.listWorkspaces();
    if (state.deviceKey !== key) return;
    state.workspaces = workspaces;
    await layoutSync(key).refresh();
    await reconcileViews(key);
  } catch {}
  if (state.deviceKey !== key) return;
  renderWorkspaceSwitcher();
  showWorkspaceViews();
  await refreshTree();
}

function renderDeviceChip() {
  const d = state.device;
  $('#device-name').textContent = d ? d.name : 'this machine';
  $('#context-device').textContent = d ? d.name : 'this machine';
  $('#btn-device').setAttribute('aria-label', $('#device-name').textContent + ' · Switch device');
  $('#btn-device').title = d
    ? 'This window shows ' + d.name + "'s Tote — click to switch"
    : "This window shows this machine's Tote — click for your other devices";
  document.body.classList.toggle('on-device', !!d);
  document.body.classList.toggle('device-observer',!!d?.readOnly);
  for (const id of ['btn-new-term','btn-add-tab','btn-add-group','btn-add-ws','btn-files','btn-add-remote','btn-add-temp'])
    $('#' + id).disabled = !!d?.readOnly;
  document.body.classList.toggle('device-down', !!state.deviceDown);
}

// Over a device that dropped: its panes stay (an empty screen would read as
// "nothing is running there"), dimmed, with the reason and the way out.
function renderOfflineBanner() {
  const bar = $('#device-offline');
  const d = state.device;
  renderDeviceChip();
  if (!state.deviceDown) { bar.classList.add('hidden'); return; }
  if (!d) {
    bar.replaceChildren();
    const text = document.createElement('span');
    text.textContent = 'Background host disconnected. Input is not sent or retried. Reconnecting; if the host stopped, start it in Settings → About.';
    const settings = document.createElement('button'); settings.textContent = 'Host settings';
    settings.onclick = () => { $('#btn-settings').click(); showSettingsSection('about'); };
    bar.append(text, settings); bar.classList.remove('hidden'); return;
  }
  bar.innerHTML = '';
  const msg = document.createElement('span');
  msg.textContent = d.name + ' is offline' + (state.deviceDownSince ? ' since ' + state.deviceDownSince : '') +
    ' — ' + (state.deviceDownReason ? state.deviceDownReason + '. ' : '') +
    'Reconnecting by itself. Its agents keep running there; this is the last thing they showed.';
  bar.appendChild(msg);
  const b1 = document.createElement('button');
  b1.textContent = 'retry now';
  b1.onclick = () => switchDevice({ address: d.address, port: d.port, name: d.name }, { force: true });
  const b2 = document.createElement('button');
  b2.textContent = 'this machine';
  b2.onclick = () => switchDevice(null);
  bar.append(b1, b2);
  bar.classList.remove('hidden');
}

/* Show another machine's Tote in this window -- or this machine's, with null.
 * Main connects (once per device per window) and routes from then on; here
 * the current slice is stashed and the target's is brought back, or loaded
 * for the first time. */
let deviceSwitchQueue = Promise.resolve();
function switchDevice(target, options = {}) {
  deviceSwitchQueue = deviceSwitchQueue.catch(() => {}).then(() => performDeviceSwitch(target, options));
  return deviceSwitchQueue;
}
async function performDeviceSwitch(target, { force = false } = {}) {
  $('#device-menu').classList.add('hidden');
  let info;
  try {
    info = await tote.deviceView(target);
  } catch (e) {
    toast('Could not open ' + ((target && target.name) || 'that device') + ': ' + e.message, 'error');
    return;
  }
  const key = info ? info.key : LOCAL;
  if (key === state.deviceKey && !force) return;
  if (key !== state.deviceKey) {
    stashSlice();
    unstashSlice(key);
  }
  state.device = info;
  if (info && !info.up) state.deviceDown = true;
  if (info && info.up && state.deviceDown) { state.deviceDown = false; state.needsReattach = true; }
  renderDeviceChip();
  if (!state.sliceLoaded) {
    try {
      await loadHostState();
    } catch (e) {
      toast('Could not read ' + (info ? info.name : 'this machine') + ': ' + e.message, 'error');
    }
  } else {
    await catchUpSlice();
  }
  renderOfflineBanner();
  focusActivePaneContent();
  toast(info ? 'Now showing ' + info.name + "'s Tote." : "Back to this machine's Tote.", 'success');
}

const DEVICE_STATE = {
  ready: '', offline: 'offline', 'no-tote': 'Tote not running or not shared',
  update: 'needs a Tote update', refused: 'refused',
};

async function renderDeviceMenu() {
  const menu = $('#device-menu');
  menu.innerHTML = '';
  const item = (label, sub, fn, off) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.disabled = !!off;
    el.className = 'term-menu-item' + (off ? ' off' : '');
    el.appendChild(document.createTextNode(label));
    if (sub) {
      const sp = document.createElement('span');
      sp.className = 'cmd';
      sp.textContent = sub;
      el.appendChild(sp);
    }
    if (fn && !off) el.onclick = () => { closeDeviceMenu(); fn(); };
    menu.appendChild(el);
    return el;
  };
  const note = (text) => {
    const el = document.createElement('div');
    el.className = 'note';
    el.textContent = text;
    menu.appendChild(el);
  };
  item('this machine', state.device ? 'switch back' : 'showing', state.device ? () => switchDevice(null) : null, !state.device);
  const wait = document.createElement('div');
  wait.className = 'note';
  wait.textContent = 'looking for your devices…';
  menu.appendChild(wait);
  let res;
  try { res = await tote.devicesList(); } catch (e) { res = { devices: [], error: e.message }; }
  // Machines this window already holds, even if discovery no longer finds them
  // (asleep): their panes are still here, so they must stay reachable.
  let open = [];
  try { open = await tote.devicesOpen(); } catch {}
  wait.remove();
  if (res.error) note(res.error);
  const seen = new Set();
  for (const d of res.devices || []) {
    const held = open.find((o) => o.address === d.ip4);
    seen.add(d.ip4);
    const here = state.device && state.device.address === d.ip4;
    const sub = here ? 'showing' : held && !held.up ? 'offline · panes kept' : held ? 'open' : DEVICE_STATE[d.state] || d.state;
    const go = () => switchDevice({ address: d.ip4, name: d.name, port: held && held.port });
    item(d.name, sub, go, here || (!held && d.state !== 'ready'));
  }
  for (const o of open) {
    if (seen.has(o.address)) continue;
    const here = state.device && state.device.key === o.key;
    item(o.name, here ? 'showing' : o.up ? 'open' : 'offline · panes kept',
      () => switchDevice({ address: o.address, port: o.port, name: o.name }), here);
  }
  if (res.devices && !res.devices.length && !open.length && !res.error) note('No other devices of yours on this tailnet.');
  const sep = document.createElement('div');
  sep.className = 'ctx-sep';
  menu.appendChild(sep);
  const sh = res.share || {};
  note(sh.on ? 'This machine is shared on ' + sh.address + '.'
    : sh.error ? 'Sharing this machine failed: ' + sh.error
    : 'To share this computer, open Settings → Devices.');
}

function closeDeviceMenu(restore=false) {
  $('#device-menu').classList.add('hidden');
  $('#btn-device').setAttribute('aria-expanded','false');
  if (restore) $('#btn-device').focus();
}
$('#device-wrap').addEventListener('keydown',e=>{
  if ($('#device-menu').classList.contains('hidden')) return;
  if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); closeDeviceMenu(true); }
  if (e.key==='Tab') requestAnimationFrame(()=>{
    if (!$('#device-wrap').contains(document.activeElement)) closeDeviceMenu();
  });
});
$('#btn-device').onclick = async (e) => {
  e.stopPropagation();
  const menu = $('#device-menu');
  if (!menu.classList.contains('hidden')) { closeDeviceMenu(); return; }
  menu.classList.remove('hidden');
  $('#btn-device').setAttribute('aria-expanded','true');
  await renderDeviceMenu();
  if (!menu.classList.contains('hidden') && !e.detail && document.activeElement===$('#btn-device'))
    menu.querySelector('button:enabled')?.focus();
};
document.addEventListener('click', (e) => {
  if (!$('#device-wrap').contains(e.target)) closeDeviceMenu();
});

// A machine dropped. Its slice keeps everything; main keeps retrying.
tote.onDeviceLost((m) => {
  const S = sliceFor(m.key);
  if (!S) return;
  S.deviceDown = true;
  S.deviceDownReason = m.reason || '';
  if (S === state) {
    state.deviceDownSince = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    renderOfflineBanner();
  }
});

// ...and came back. Re-attach now if it is on screen, or on the next visit.
tote.onDeviceBack((m) => {
  const S = sliceFor(m.key);
  if (!S) return;
  S.deviceDown = false;
  S.deviceDownReason = '';
  if (S === state) {
    if (state.device) Object.assign(state.device, { up: true, readOnly:!!m.readOnly, versionNotice: m.versionNotice || '' });
    renderOfflineBanner();
    reattachSlice();
    toast(m.name + ' is back.', 'success');
  } else {
    S.needsReattach = true;
  }
});

// A remote space's login page, for a connect started in THIS window -- opened
// in this machine's browser, where the person who clicked is.
tote.onRemoteAuth((m) => {
  tote.openExternal(m.url);
  toast('Opened the login page for that remote space in your browser.', 'success');
});

/* ---------------- native apps launcher ---------------- */
async function renderAppsMenu() {
  const menu = $('#apps-menu');
  menu.innerHTML = '';
  if (state.apps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'term-menu-item';
    empty.textContent = 'No apps yet - add one below';
    menu.appendChild(empty);
  }
  for (const a of state.apps) {
    const item = document.createElement('button');
    item.className = 'term-menu-item';
    item.appendChild(document.createTextNode(a.name));
    const cmd = document.createElement('span');
    cmd.className = 'cmd';
    cmd.textContent = a.kind === 'claude' ? 'MCP bind' : 'launch';
    item.appendChild(cmd);
    item.onclick = async () => {
      menu.classList.add('hidden');
      try {
        const res = await tote.launchApp(a.id);
        toast(`Launched ${res.launched} (workspace: ${res.workspace})` + (res.note ? ' — ' + res.note : ''), 'success');
      } catch (e) {
        toast('Launch failed: ' + e.message, 'error');
      }
    };
    menu.appendChild(item);
  }
  const sep = document.createElement('div');
  sep.className = 'ctx-sep';
  menu.appendChild(sep);
  menu.appendChild(
    (() => {
      const add = document.createElement('button');
      add.className = 'term-menu-item';
      add.textContent = '+ add app…';
      add.onclick = async () => {
        menu.classList.add('hidden');
        const name = await askInput('App name (e.g. Kimi)');
        if (!name) return;
        const list = await tote.addApp(name); // main opens a binary picker
        if (list) {
          state.apps = list;
          toast('App "' + name + '" added.', 'success');
        }
      };
      return add;
    })(),
  );
}

$('#btn-apps').onclick = async (e) => {
  e.stopPropagation();
  const menu = $('#apps-menu');
  if (menu.classList.contains('hidden')) {
    state.apps = await tote.listApps();
    await renderAppsMenu();
    showPanePicker(menu, 'Apps', $('#btn-apps'));
  } else {
    menu.classList.add('hidden');
  }
};
document.addEventListener('click', (e) => {
  if (!$('#apps-wrap').contains(e.target)) $('#apps-menu').classList.add('hidden');
});

/* ---------------- terminals ---------------- */
const Fit = window.FitAddon && window.FitAddon.FitAddon;

// Viewers render the host grid, even when their pane is a different size.
// Measure a proposed local size without resizing xterm ahead of incoming bytes.
// Only the controlling viewer may apply automatic layout changes to the PTY.
let ptyResizeTimer = null;
function refitTerms() {
  for (const t of state.terms.values()) {
    if (!t.pane) continue;
    if (t.pane.el.classList.contains('hidden')) { t.wasHidden = true; continue; }
    sizeTermElement(t);
    if (t.wasHidden) { t.wasHidden = false; repairViewport(t.term); }
  }
  clearTimeout(ptyResizeTimer);
  ptyResizeTimer = setTimeout(() => {
    for (const t of state.terms.values()) {
      if (t.alive) pushTermSize(t);
    }
  }, 150);
}

function sizeTermElement(t) {
  const screen = t.term.element?.querySelector('.xterm-screen');
  if (!screen || !t.pane || t.pane.el.classList.contains('hidden')) return;
  // A passive viewer may be smaller than the host grid: let it scroll rather
  // than wrapping the program's cursor-addressed output at a different column.
  const style = getComputedStyle(t.term.element);
  // xterm 6 draws its own scrollbar; the legacy viewport has no native scroll.
  const scrollbar = t.term.element.querySelector('.xterm-scrollable-element > .scrollbar.vertical')?.getBoundingClientRect().width || 0;
  const px = (name) => parseFloat(style[name]) || 0;
  const grid = screen.getBoundingClientRect();
  t.pane.body.style.overflow = 'auto';
  // Let CSS fill the pane. Rounded client sizes can exceed a fractional pane
  // by half a pixel, adding scrollbars; the next measurement then removes them.
  Object.assign(t.term.element.style, { right: 'auto', bottom: 'auto',
    minWidth: '100%', minHeight: '100%',
    width: (grid.width + px('paddingLeft') + px('paddingRight') + scrollbar) + 'px',
    height: (grid.height + px('paddingTop') + px('paddingBottom')) + 'px' });
  const bounds = t.term.element.getBoundingClientRect();
  if (bounds.width !== t.viewportWidth || bounds.height !== t.viewportHeight) {
    t.viewportWidth = bounds.width; t.viewportHeight = bounds.height;
    // A forced repair also restores xterm's last parsed scroll position. Do
    // this only on geometry changes, not on output racing a native scroll.
    repairViewport(t.term);
  }
}

function pushTermSize(t, { claim = false } = {}) {
  if (!t.alive || t.readOnly || t.accessPending || !t.pane || t.pane.el.classList.contains('hidden')) return;
  if (!claim && !t.controlsSize) return;
  const size = t.fit?.proposeDimensions();
  if (!size || size.cols < 20 || size.rows < 4) return;
  if (!claim && size.cols === t.hostCols && size.rows === t.hostRows) return;
  if (claim) t.controlsSize = true;
  // Older hosts do not broadcast geometry. Retain their local-fit behavior
  // until both ends are updated, without bypassing queued xterm writes.
  if (!t.sizeSync) t.stream.write({ data: '', cols: size.cols, rows: size.rows });
  try { tote.ptyResize(t.sid, size.cols, size.rows, claim, t.deviceKey); } catch {}
}

function renderTermAccess(t) {
  const b = t.accessButton;
  b.hidden = !t.accessControl && !t.readOnly;
  const owner = t.controller === 'this-viewer' ? 'size here'
    : t.controller === 'another-viewer' ? 'size elsewhere' : 'size unclaimed';
  const access = t.readOnly ? (t.observationConfirmed ? 'Read-only' : 'Input paused') : 'Shared input';
  const label = t.readOnly && !t.accessControl ? 'Input paused · older host' : access + ' · ' + owner;
  if (b.textContent !== label) b.textContent = label;
  b.disabled = !!t.accessPending;
}

async function setTermAccess(t, mode) {
  if (t.accessPending) return;
  t.accessPending = true;
  if (mode === 'observe') {
    t.readOnly = true;
    sessionStorage.setItem(t.accessKey, 'observe');
  }
  renderTermAccess(t);
  try {
    const access = t.accessControl ? await tote.ptyAccess(t.sid, mode, t.deviceKey)
      : { readOnly: false, controller: t.controller };
    t.controlsSize = access.controller === 'this-viewer';
    t.controller = access.controller;
    t.readOnly = access.readOnly;
    t.observationConfirmed = access.readOnly;
    if (t.readOnly) sessionStorage.setItem(t.accessKey, 'observe');
    else sessionStorage.removeItem(t.accessKey);
  } catch (e) { toast(e.message, 'error'); }
  finally {
    t.accessPending = false;
    renderTermAccess(t);
    if (mode === 'control' && t.deviceKey === state.deviceKey) pushTermSize(t);
  }
}

// xterm 6 measures scrolling from the render grid, including while hidden.
// Repaint on reveal/geometry changes through the public API, without touching
// its private viewport or resetting the user's position in scrollback.
function repairViewport(term) {
  term.refresh(0, term.rows - 1);
}

// The grey heading line at the top of the +web / +term menus.
function menuNote(text) {
  return Object.assign(document.createElement('div'), { className: 'menu-note', textContent: text });
}

async function renderTermMenu() {
  const menu = $('#term-menu');
  menu.innerHTML = '';
  menu.appendChild(menuNote('agent terminals — real ptys'));
  for (const p of state.profiles) {
    // Which machine the agent must exist on depends on the space, so this is
    // cached per space: a remote host and this laptop rarely have the same set.
    const key = state.workspaces.active + '|' + p.id;
    if (!state.cliAvail.has(key)) {
      state.cliAvail.set(key, await tote.checkCommand(p.command));
    }
    const item = document.createElement('button');
    item.className = 'term-menu-item';
    const dot = document.createElement('span');
    const found = state.cliAvail.get(key);
    const where = isRemote(activeWorkspace()) ? activeWorkspace().host : 'this machine';
    dot.className = 'avail ' + (found ? 'ok' : 'missing');
    dot.title = (found ? 'found on PATH on ' : 'not found on PATH on ') + where;
    item.appendChild(dot);
    item.appendChild(document.createTextNode(p.name));
    const cmd = document.createElement('span');
    cmd.className = 'cmd';
    // What you need to know before clicking: installed, or how to install it.
    cmd.textContent = !p.command ? '$SHELL'
      : found ? '✓ installed'
      : p.install ? 'install: ' + p.install : 'not found';
    cmd.title = p.command || 'your default shell';
    item.appendChild(cmd);
    item.onclick = () => {
      menu.classList.add('hidden');
      spawnTerm(p);
    };
    menu.appendChild(item);
  }
}

/* A dropped file lands as its path, exactly as a native terminal does it:
 * shell-escaped, space-separated, and with NO trailing newline -- when to send
 * stays the agent's decision. */
const shellEscapePath = (p) => p.replace(/([\s"'`\\$&*()|[\]{}<>;?!#~])/g, '\\$1');

function terminalDropPath(path) {
  if (typeof path !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(path)) throw Error('Cannot insert a path containing terminal control characters.');
  if (/^(?:[a-z]:\\|\\\\)/i.test(path)) return "'" + path.replace(/['‘’‚‛]/g, "'$&") + "'";
  return shellEscapePath(path);
}

function acceptFileDrop(el, onFiles) {
  el.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer.types || [])].includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('drop-file');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove('drop-file');
  });
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-file');
    const files = [...(e.dataTransfer.files || [])];
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const hasFolder = [...(e.dataTransfer.items || [])].some(item => item.webkitGetAsEntry?.()?.isDirectory);
    onFiles(files, hasFolder);
  });
}

// One terminal palette for every xterm (agent panes and the wizard installer),
// tuned against the Terminal Native chrome: near-black background, warm ANSI
// colors that stay saturated on it, amber cursor. The explicit palette entries
// matter — TUI chrome (Claude Code's prompt and status pills especially)
// washes out to gray on an un-tuned pure-black theme.
const XTERM_THEME = {
  background: '#0a0a0a',
  foreground: '#c9c9c4',
  cursor: '#e0a458',
  cursorAccent: '#0a0a0a',
  selectionBackground: '#4d3d24',
  black: '#1c1c1a',
  red: '#c96a5a',
  green: '#8faf7a',
  yellow: '#d7c9a0',
  blue: '#7a9eb0',
  magenta: '#b48ead',
  cyan: '#88b3a0',
  white: '#c9c9c4',
  brightBlack: '#94948b',
  brightRed: '#e0907c',
  brightGreen: '#a9c48f',
  brightYellow: '#e0a458',
  brightBlue: '#93b7c9',
  brightMagenta: '#c9a5c0',
  brightCyan: '#9ec8b5',
  brightWhite: '#efeee8',
};

function selectTerminalText(term) {
  const dialog = $('#terminal-copy'), field = $('#terminal-copy-text');
  field.value = window.TermClipboard.bufferText(term.buffer.active);
  $('#terminal-copy-error').hidden = true;
  $('#terminal-copy-submit').disabled = true;
  dialog.showModal();
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  field.scrollTop = field.scrollHeight;
}
$('#terminal-copy-text').onselect = () => {
  const field = $('#terminal-copy-text');
  $('#terminal-copy-submit').disabled = field.selectionStart === field.selectionEnd;
};
$('#terminal-copy-submit').onclick = async () => {
  const field = $('#terminal-copy-text');
  const text = field.value.slice(field.selectionStart, field.selectionEnd);
  if (!text) return;
  try { await tote.writeClipboardText(text); $('#terminal-copy').close(); }
  catch (e) {
    const error = $('#terminal-copy-error');
    error.textContent = e.message;
    error.hidden = false;
  }
};
$('#terminal-copy-close').onclick = () => $('#terminal-copy').close();
$('#terminal-copy').onclose = () => { $('#terminal-copy-text').value = ''; };
$('#terminal-copy').onkeydown = e => e.stopPropagation();

// A terminal pane, up to the point where something has to be attached to it.
// Two things use this: an agent terminal, and a remote space's connect session
// -- which is a pane rather than a modal precisely because re-authenticating is
// not a one-off setup step, and must not interrupt whatever else is open.
//
// The session id is chosen here, before the pty exists: the pane has to be
// placed and fitted first so the pty starts at its real size, and its leaf --
// which names the session -- is in the tree from that moment on. `place:
// false` builds the pane for a leaf that is already in the tree: a session
// some other window (or an earlier load of this one) started.
function terminalOptions() {
  return {
    fontFamily: '"SF Mono", Menlo, Consolas, monospace',
    fontSize: terminalTextSize(),
    scrollback: 5000, // Match the host mirror and Android viewer.
    screenReaderMode:!!state.settings.terminalReader,
    cursorBlink: true,
    theme: XTERM_THEME,
  };
}

function createTermPane(title, { sid = newId('s'), wsId = state.workspaces.active, place = true } = {}) {
  const pane = paneShell(paneKey({kind:'term', ref:sid}), title);
  const deviceKey = state.deviceKey;

  // OSC 8 links can disguise their destination. Keep xterm's confirmation
  // for those, while plain URLs already display the address being opened.
  let hovered;
  function terminalLinks(masked, isPath = false) {
    const open = (url, destination) => {
      if (masked && !/^(?:https?|file):\/\//i.test(url)) return;
      if (masked && !confirm('Open this terminal link?\n\n' + url)) return;
      if (isPath || /^file:/i.test(url)) return !deviceKey && revealMention(url,wsId);
      return openWebLink(url, destination);
    };
    return {
      activate(event, url) {
        if (event.button === 0 && !term.hasSelection() && term.modes.mouseTrackingMode === 'none') open(url);
      },
      hover(_event, url) {
        hovered = isPath || /^file:/i.test(url) ? {path:url,open} :
          /^https?:\/\//i.test(url) ? {url,open} : null;
      },
      leave() { hovered = null; },
    };
  }
  const term = new Terminal({
    ...terminalOptions(),
    linkHandler: {...terminalLinks(true),allowNonHttpProtocols:true},
  });
  const links = terminalLinks(false);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(links.activate, links));
  const paths = terminalLinks(false,true);
  term.registerLinkProvider({
    provideLinks(y, done) {
      if (deviceKey || !localMention(wsId) || term.modes.mouseTrackingMode !== 'none') return done(undefined);
      done(TermPaths.links(term.buffer.active,y,term.cols).map(link => ({...link,...paths})));
    },
  });
  let fit = null;
  if (Fit) {
    fit = new Fit();
    term.loadAddon(fit);
  }
  term.open(pane.body);
  term.textarea?.setAttribute('aria-label',title+' terminal input');

  const clip = window.TermClipboard.create(term, {
    readText: () => tote.readClipboardText(),
    writeText: (text) => tote.writeClipboardText(text),
  }, { mac: navigator.platform.startsWith('Mac'), onError: (e) => toast(e.message, 'error') });
  pane.body.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menu = $('#context-menu');
    menu.replaceChildren();
    const selected = term.getSelection();
    if (hovered?.url && !selected && term.modes.mouseTrackingMode === 'none')
      webLinkItems(menu, hovered.url, hovered.open);
    const mention = selected ? PathLinks.candidate(selected) : hovered?.path;
    if (mention && !deviceKey && localMention(wsId)) {
      const open = selected ? () => revealMention(mention,wsId) : hovered.open;
      menu.appendChild(ctxItem(REVEAL_LABEL, () => open(mention)));
    }
    if (selected) menu.appendChild(ctxItem('Copy', () => clip.copy(selected)));
    else menu.appendChild(ctxItem('Copy text…', () => selectTerminalText(term)));
    menu.appendChild(ctxItem('Find in terminal…', () => window.WorkspaceSearch.show('terminal',term)));
    window.Tasks?.termMenu(entry,menu);
    menu.appendChild(ctxItem('Paste', clip.paste));
    menu.appendChild(ctxItem('Select all', () => term.selectAll()));
    menuNavigation.show(e,pane.head);
  }, true);

  const accessKey = 'tote.observe.' + JSON.stringify([deviceKey, sid]);
  const accessButton = document.createElement('button');
  accessButton.className = 'pane-mode';
  accessButton.title = 'Terminal access options';
  accessButton.setAttribute('aria-haspopup', 'menu');
  accessButton.onclick = e => paneMenu(e, pane.el.dataset.leaf);
  pane.ctrls.appendChild(accessButton);
  const entry = { term, fit, sid, pane, starting:place, name: title, wsId, alive: false, controlsSize: place,
    deviceKey, accessKey, accessButton, readOnly: sessionStorage.getItem(accessKey) === 'observe' };
  window.TermVisualization.attach(term, pane.ctrls,
    () => state.deviceKey === deviceKey && state.workspaces.active === wsId && state.terms.get(sid) === entry &&
      !state.device?.readOnly && !state.deviceDown && !pane.el.classList.contains('hidden'),
    () => window.WorkspaceSearch.show('visualization', term));
  renderTermAccess(entry);
  entry.stream = window.TermStream.create(term, {
    onSize: (p) => {
      entry.hostCols = p.cols; entry.hostRows = p.rows;
      if (p.controller && p.controller !== entry.controller) {
        entry.controller = p.controller; entry.accessControl = true; renderTermAccess(entry);
      }
      if (typeof p.controlsSize === 'boolean') { entry.controlsSize = p.controlsSize; entry.sizeSync = true; }
    },
    onParsed: () => {
      if (!entry.measureFrame) entry.measureFrame = requestAnimationFrame(() => {
        entry.measureFrame = 0; sizeTermElement(entry);
      });
    },
  });
  state.terms.set(sid, entry);
  const send = (d) => {
    if (entry.alive && !entry.readOnly && !entry.accessPending) {
      if (!entry.controlsSize) pushTermSize(entry, { claim: true });
      tote.ptyWrite(sid, d, deviceKey, entry.runId);
    }
  };
  term.onData((d) => {
    if (window.TermReports.isTermReport(d)) return; // The host mirror answers once.
    // xterm also reports focus when an app enables focus tracking during a
    // redraw or replay. Only the current controller speaks for shared focus.
    if ((d === '\x1b[I' || d === '\x1b[O') && !entry.controlsSize) return;
    send(d);
  });

  // Keys Tote steals from the agent. A TUI owns every bare key, so both of these
  // ride on Shift, which Claude Code and Codex leave alone:
  //   Enter -- Shift+Enter must open a new line, not send the message. xterm emits
  //     a bare CR for Enter and Shift+Enter alike, so an agent TUI cannot tell them
  //     apart; we send LF (0x0a) instead -- the byte Ctrl+J produces, which is the
  //     newline every agent TUI accepts without a per-terminal setup step. ESC+CR
  //     was tried first and Claude Code now reads it as "escape, then send".
  //   Arrows/Home/End -- scroll the scrollback. A bare Up/Down is the agent's prompt
  //     history, so without this a long answer is only reachable with the wheel or
  //     Shift+PageUp (Fn+Shift+Up on a laptop). Shift+PageUp/PageDown stay xterm's
  //     own bindings. On the alternate screen (vim, less) there is no scrollback,
  //     so the key belongs to the app.
  // And one key xterm steals from the agent, which we hand back:
  //   Alt+Up/Down -- on every platform but macOS xterm rewrites ESC[1;3A/B
  //     (Alt+arrow) into ESC[1;5A/B (Ctrl+arrow), a readline hack in its
  //     Keyboard.ts. Codex binds Alt+Up to "answer the queued questions", so on
  //     Linux and Windows that prompt could never be opened. We write the standard
  //     sequence ourselves, on every platform so the bytes never depend on the OS.
  const SCROLL = {
    ArrowUp: () => term.scrollLines(-1),
    ArrowDown: () => term.scrollLines(1),
    Home: () => term.scrollToTop(),
    End: () => term.scrollToBottom(),
  };
  const ALT_ARROW = { ArrowUp: 'A', ArrowDown: 'B' };
  term.attachCustomKeyEventHandler((e) => {
    if (filesShortcut(e) || window.WorkspaceSearch?.shortcut(e) || !clip.key(e)) return false;
    if (e.type !== 'keydown') return true;
    if (e.altKey && !e.ctrlKey && !e.metaKey && ALT_ARROW[e.key]) {
      // xterm modifier code: 1 + Shift(1) + Alt(2)
      send('\x1b[1;' + (e.shiftKey ? 4 : 3) + ALT_ARROW[e.key]);
      e.preventDefault();
      return false;
    }
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
    if (e.key === 'Enter') {
      send('\n');
      return false;
    }
    const scroll = SCROLL[e.key];
    if (!scroll || term.buffer.active.type === 'alternate') return true;
    e.preventDefault();
    scroll();
    return false;
  });

  acceptFileDrop(pane.el, async (files, hasFolder) => {
    const writable = () => entry.alive && !entry.readOnly && !entry.accessPending && !state.deviceDown &&
      state.deviceKey === deviceKey && state.workspaces.active === wsId && state.terms.get(sid) === entry &&
      !pane.el.classList.contains('hidden');
    if (!writable()) {
      if (entry.readOnly) toast('Take control of this terminal to drop files.');
      return;
    }
    const ws = activeWorkspace();
    term.focus();
    try {
      let paths;
      if (deviceKey || isRemote(ws)) {
        if (hasFolder) throw Error('Choose files to copy into the workspace inbox.');
        const root = isRemote(ws) ? remoteInfo(wsId)?.root : ws.path;
        // Hiding the pane invalidates this insertion even if it is shown again.
        const dropView = pane.dropView ??= {};
        paths = await fileTransfers.drop(files, root);
        if (!paths?.length) return;
        if (pane.dropView !== dropView || !writable()) { toast('Files saved in the inbox. The original terminal is no longer available for input.'); return; }
      } else {
        paths = files.map(f => tote.filePath(f)).filter(Boolean);
      }
      if (paths.length) send(paths.map(terminalDropPath).join(' ') + ' ');
    } catch (error) { toast(error.message, 'error'); }
  });

  // Place the pane first so it has real dimensions, then fit synchronously: the
  // PTY must be created at the true size, not 80x24. An adopted pane is not
  // laid out yet -- fitting it now would size its xterm to 2x1 -- so it waits
  // for the refit applyTiles schedules.
  if (place) {
    openPane(T.leaf(newLeafId(), 'term', sid));
    if (fit) { try { fit.fit(); } catch {} }
  }
  return { sid, entry, term, fit, pane };
}

// The host has started the session this pane names: input flows from here on.
// Output has been flowing all along -- the host subscribed this window before
// the pty existed.
function bindTerm(ctx) {
  ctx.entry.alive = true;
  pushTermSize(ctx.entry, { claim: true });
  ctx.term.focus();
}

async function attachTerm(t) {
  const meta = await tote.ptyAttach(t.sid, t.readOnly, t.deviceKey, t.runId);
  t.runId = meta.runId;
  t.accessControl = !!meta.accessControl;
  t.observationConfirmed = !!meta.readOnly;
  if (meta.readOnly) {
    t.readOnly = true;
    sessionStorage.setItem(t.accessKey, 'observe');
  }
  // An exit may already have been delivered with the replay.
  t.alive = !!meta.alive && !t.pane.el.classList.contains('dead');
  renderTermAccess(t);
}

/* A session that exists on the host but has no pane in this window yet: one
 * started by another window, or by this one before a reload. The host replays
 * its screen and scrollback as ordinary pty:data, then streams live output, so
 * nothing here differs from a terminal this window started -- the entry just
 * has to be registered before the replay can arrive. */
function adoptSession(meta) {
  const ctx = createTermPane(meta.title || 'terminal', { sid: meta.id, wsId: meta.wsId, place: false });
  ctx.entry.alive = !!meta.alive;
  ctx.entry.runId = meta.runId;
  if (meta.restricted) ctx.entry.readOnly = true;
  ctx.entry.sizeSync = !!meta.sizeSync;
  ctx.entry.accessControl = !!meta.accessControl; renderTermAccess(ctx.entry);
  if (meta.cols && meta.rows) ctx.entry.stream.write({ data: '', ...meta });
  if (!meta.alive) ctx.pane.el.classList.add('dead');
  attachTerm(ctx.entry).catch(() => {
    ctx.entry.alive = false;
    ctx.pane.el.classList.add('dead');
  });
  return ctx.entry;
}

const sessionReads = new Map();
async function refreshSessions(key = state.deviceKey) {
  const ticket = {};
  sessionReads.set(key,ticket);
  const slice = sliceFor(key);
  if (slice) slice.sessionsLoading = true;
  try {
    const [list] = await Promise.all([tote.ptyList(key),window.SessionContinuity?.refresh(key)]);
    const S = sliceFor(key);
    if (S && sessionReads.get(key) === ticket) S.sessions = new Map(list.map(m => [m.id,m]));
  } catch {} finally {
    const S = sliceFor(key);
    if (S && sessionReads.get(key) === ticket) S.sessionsLoading = false;
  }
}

async function spawnTerm(profile) {
  const ctx = createTermPane(profile.name);
  const { term, pane } = ctx;
  try {
    const res = await tote.ptySpawn(ctx.sid, profile.id, term.cols || 80, term.rows || 24);
    const where = res.host ? res.host + ':' + res.cwd : res.cwd;
    term.writeln('\x1b[90m[Tote] workspace "' + res.workspace + '" · cwd ' + where + '\x1b[0m');
    if (profile.hint) term.writeln('\x1b[33m' + profile.hint + '\x1b[0m');
    ctx.entry.runId = res.runId;
    ctx.entry.sizeSync ||= !!res.sizeSync;
    ctx.entry.accessControl = !!res.accessControl; ctx.entry.controller = 'this-viewer'; renderTermAccess(ctx.entry);
    bindTerm(ctx);
  } catch (e) {
    term.writeln('\x1b[31mCould not start ' + profile.name + ':\x1b[0m ' + e.message);
    pane.el.classList.add('dead');
  } finally { ctx.entry.starting = false; }
}

// Two id spaces share these events: host sessions (string ids this renderer
// picked) and the wizard's own installer pty (a number from pty:run).
tote.onPtyData((ptyId, data, dev, replay, grid = {}) => {
  const consumed = () => { if (grid.delivery) tote.ackDeviceOutput(dev, grid.delivery); };
  // Filed under the device it came from: a hidden device's terminals keep
  // streaming into their hidden panes, like another space's do.
  const S = sliceFor(dev);
  const t = S && S.terms.get(ptyId);
  if (t) {
    // A replay is the whole screen as the host has it; on a re-attach this
    // xterm already shows an older copy, and writing on top would double it.
    t.stream.write({ ...grid, data, replay }).then(consumed);
    return;
  }
  if (dev) { consumed(); return; }
  if (wizTerm && ptyId === wizTermPty) {
    wizTerm.write(data);
    // Buffer for the post-exit npm diagnostics; warnings sit at the tail, so
    // keeping only the newest chunk is safe if an install gets chatty.
    wizBuf = (wizBuf + data).slice(-131072);
    return;
  }
});

tote.onPtyExit((ptyId, code, dev) => {
  const S = sliceFor(dev);
  const t = S && S.terms.get(ptyId);
  if (t) {
    if (!t.alive && t.pane && t.pane.el.classList.contains('dead')) return;   // already told
    t.alive = false;
    if (t.pane) t.pane.el.classList.add('dead');
    // A null code is a kill: the pane was closed in another window.
    t.stream.write({ data: '\r\n\x1b[90m[' + (code == null ? 'closed in another window'
      : 'process exited with code ' + code) + ']\x1b[0m\r\n' });
    return;
  }
  if (dev || typeof ptyId === 'string') return;
  if (wizOnExit) wizOnExit(ptyId, code);
});

$('#btn-new-term').onclick = async (e) => {
  e.stopPropagation();
  const menu = $('#term-menu');
  if (menu.classList.contains('hidden')) {
    await renderTermMenu();
    showPanePicker(menu, 'New terminal', document.activeElement === $('#w-term') ? $('#w-term') : $('#btn-new-term'));
  } else {
    menu.classList.add('hidden');
  }
};


/* ---------------- tiling layout ----------------
 * One binary tree per space (TileTree, layout.js -- pure, tested by `npm test`).
 *
 * #tiles is FLAT: every pane is a DIRECT child, created once per content
 * instance (a web tab, a pty, the files tree) and never reparented. A tree edit
 * changes which RECT an element receives, never which parent it has. That is
 * load-bearing: reparenting a <webview> detaches its guest and the page reloads,
 * losing scroll position and unsent chat drafts. Measured, not assumed --
 * docs/superpowers/specs/2026-08-18-tiling-layout-design.md. */

const T = window.TileTree;
const GUTTER = 6;
const MIN_PANE = 140;

// Random, not counted: two windows edit one views.json (last edit wins), and
// two per-window counters would both hand out "L12".
const newLeafId = () => newId('L');
const newGroupId = () => newId('G');

// Every group of every space, including a not-yet-migrated single tiling.
const groupsOf = (V) => (V ? (V.groups || (V.tiling ? [V.tiling] : [])) : []);

/* Groups are the space's virtual desktops: each holds its own tiling tree, and
 * switching brings one tree to the front. Panes in the other groups stay alive
 * and hidden -- exactly how another space's panes behave -- because applyTiles
 * hides every pane that is not a leaf of the tree being applied. */
function groups() {
  const V = wsViews();
  if (!V.groups) {
    let base = V.tiling;
    if (!base) {
      const m = T.migrate(
        { tabs: V.tabs || [], active: V.active, layout: V.layout || state.settings.layout || {} },
        newLeafId, { w: innerWidth || 1400, h: innerHeight || 800 });
      base = { tree: m.tree, focus: m.focus, zoom: null };
      delete V.layout;
    }
    delete V.tiling;
    V.groups = [{ id: newGroupId(), name: '1', tree: base.tree, focus: base.focus, zoom: base.zoom || null }];
  }
  if (!V.groups.length) V.groups.push({ id: newGroupId(), name: '1', tree: null, focus: null, zoom: null });
  if (!V.groups.some((g) => g.id === V.activeGroup)) V.activeGroup = V.groups[0].id;
  return V.groups;
}

// The active group's tiling state. Everything below edits this and nothing else,
// so the tree code never has to know groups exist.
function tiles() {
  const gs = groups();
  const active = wsViews().activeGroup;
  return gs.find((g) => g.id === active) || gs[0];
}

function hostRect() {
  const r = $('#tiles').getBoundingClientRect();
  return { x: 0, y: 0, w: r.width, h: r.height };
}

/* ----- pane elements: one per content instance, created once, never moved ----- */

const panes = new Map();
const paneKey = (lf, device = state.deviceKey) => lf.kind === 'files' ? 'files'
  : device ? JSON.stringify([device, lf.kind, lf.ref]) : lf.kind + ':' + lf.ref;

function paneShell(key, titleText, dotColor) {
  let p = panes.get(key);
  if (p) return p;
  const el = document.createElement('div');
  el.className = 'pane';
  el.dataset.pane = key;
  const head = document.createElement('div');
  head.className = 'pane-head';
  head.tabIndex = 0;
  head.setAttribute('role','group');
  head.setAttribute('aria-label',titleText + ' pane actions');
  head.setAttribute('aria-haspopup','menu');
  head.setAttribute('aria-keyshortcuts','Shift+F10');
  head.setAttribute('aria-description','Enter for actions');
  head.addEventListener('focus',()=>{ if (el.dataset.leaf) focusPane(el.dataset.leaf,{focusContent:false}); });
  const idx = document.createElement('span');
  idx.className = 'pane-idx';
  const dot = document.createElement('span');
  dot.className = 'pane-dot';
  if (dotColor) dot.style.background = dotColor; else dot.style.display = 'none';
  const title = document.createElement('span');
  title.className = 'pane-title';
  title.textContent = titleText;
  title.title = 'Enter or Shift+F10 for actions · Double-click to zoom';
  const ctrls = document.createElement('span');
  ctrls.className = 'pane-ctrls';       // per-kind head controls; empty for most panes
  const keyHint = document.createElement('span');
  keyHint.className = 'pane-key';       // ⌘N, filled in by applyTiles
  const x = document.createElement('button');
  x.className = 'pane-x';
  x.setAttribute('aria-label', 'Close ' + titleText);
  x.textContent = '✕';
  x.title = 'Close pane';
  head.append(idx, dot, title, ctrls, keyHint, x);
  const body = document.createElement('div');
  body.className = 'pane-body';
  el.append(head, body);
  $('#tiles').appendChild(el);

  p = { el, head, body, title, dot, ctrls, idx, keyHint, key };
  panes.set(key, p);

  el.addEventListener('mousedown', e => {
    if (!el.dataset.leaf || e.target === x) return;
    // The local service form is viewer UI beside a guest webview. Let the
    // browser focus/select its controls without first activating the guest.
    focusPane(el.dataset.leaf, { focusContent: !e.target.closest('.local-provider-controls, .pane-ctrls') });
  }, true);
  x.onclick = (e) => { e.stopPropagation(); if (el.dataset.leaf) closePane(el.dataset.leaf); };
  head.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;          // right button opens paneMenu instead
    if (e.target === x || (e.target.closest && e.target.closest('.pane-ctrls'))) return;
    startPaneDrag(e, el);
  });
  head.addEventListener('contextmenu', (e) => { if (el.dataset.leaf) paneMenu(e, el.dataset.leaf); });
  // Double-click the head to zoom (and again to unzoom). The mousedown above
  // has already focused the leaf, which is what toggleZoom acts on.
  head.addEventListener('dblclick', (e) => {
    if (!el.dataset.leaf || e.target === x || (e.target.closest && e.target.closest('.pane-ctrls'))) return;
    focusPane(el.dataset.leaf);
    toggleZoom();
  });
  return p;
}

// Give a leaf its element, creating the content if this is its first showing.
// Returns null when the instance is gone (a pty that died, a tab that was
// closed elsewhere) so the caller can prune the leaf.
function mountLeaf(lf) {
  const key = paneKey(lf);
  if (lf.kind === 'files') {
    const p = paneShell(key, 'files');
    if (!p.body.firstChild) p.body.appendChild($('#files-panel'));
    return p;
  }
  if (lf.kind === 'web') {
    const V = wsViews();
    const tab = (V.tabs || []).find((t) => t.id === lf.ref);
    const provider = tab && (providerOf(tab.providerId) || (state.deviceKey && { id: tab.providerId, name: tab.providerId }));
    if (!provider) return null;
    const p = paneShell(key, provider.name, provider.color);
    ensureWebview(tab, provider, p.body);
    return p;
  }
  if (lf.kind === 'doc') {
    const doc = (wsViews().docs || []).find((d) => d.id === lf.ref);
    if (!doc) return null;                       // stale leaf from a previous run
    const p = paneShell(key, doc.path);
    if (!state.docs.has(doc.id)) p.loading = loadDoc(doc.id);  // first showing: read from disk
    return p;
  }
  if (lf.kind === 'term') {
    // A terminal belongs to the space that spawned it, the way a web leaf must
    // name a tab of this space. Anything else -- a session the host no longer
    // has, or a leaf pointing at another space's agent -- is pruned by
    // returning null. A session this window has no pane for yet is adopted.
    let t = state.terms.get(lf.ref);
    if (!t) {
      const meta = state.sessions.get(lf.ref);
      if (!meta) return window.SessionContinuity?.placeholder(lf,key) || null;
      if (meta.wsId !== state.workspaces.active) return null;
      window.SessionContinuity?.clearPlaceholder(key);
      t = adoptSession(meta);
    }
    if (t.wsId !== state.workspaces.active) return null;
  }
  return panes.get(key) || null;   // terminals are built by createTermPane
}

/* ----- applying the tree ----- */

function applyTiles() {
  // Resize observers can fire between the layout snapshot and pty:list. Until
  // both are loaded, an unknown terminal is pending, not a stale saved leaf.
  if (!state.sliceLoaded) return;
  const S = tiles();
  const host = hostRect();

  // prune leaves whose instance no longer exists
  for (const lf of T.leaves(S.tree)) {
    if (!mountLeaf(lf)) { S.tree = T.removeLeaf(S.tree, lf.id); if (S.focus === lf.id) S.focus = null; }
  }
  const visible = visibleTiles(S.tree);
  showHiddenControl(visible.hidden);
  const live = T.leaves(visible.tree);
  if (!live.some((l) => l.id === S.focus)) S.focus = live.length ? live[0].id : null;
  // The files dock alone is still a sidebar, never a full-window pane: it keeps
  // its dock width and the empty-group welcome takes the rest. Applied to the
  // rect, not the tree, so closing the last content pane lands here too.
  window.SessionContinuity?.remember();
  const dockOnly = visible.tree?.type === 'leaf' && visible.tree.kind === 'files';
  if (dockOnly) S.zoom = null;
  if (S.zoom && !live.some((l) => l.id === S.zoom)) S.zoom = null;

  const rects = T.rectsFor(visible.tree, host, { gutter: GUTTER });
  const dockW = dockOnly ? Math.round(host.w * filesRatio()) : 0;
  if (dockOnly) rects.set(visible.tree.id, { x: host.x, y: host.y, w: dockW, h: host.h });
  for (const p of panes.values()) p.el.dataset.leaf = '';

  for (const lf of live) {
    const p = panes.get(paneKey(lf));
    if (!p) continue;
    const r = S.zoom === lf.id ? host : rects.get(lf.id);
    p.el.dataset.leaf = lf.id;
    p.el.classList.remove('hidden');
    p.el.classList.toggle('focused', S.focus === lf.id);
    p.el.inert = !!S.zoom && S.zoom!==lf.id;
    p.el.style.left = r.x + 'px';
    p.el.style.top = r.y + 'px';
    p.el.style.width = r.w + 'px';
    p.el.style.height = r.h + 'px';
    p.el.style.zIndex = S.zoom === lf.id ? 20 : 1;
  }
  for (const p of panes.values()) {
    if (!p.el.dataset.leaf) {
      p.el.classList.add('hidden');
      p.dropView = null;
    }
  }

  for (const el of $('#tiles').querySelectorAll('.sharing-web'))
    el.inert = el.classList.contains('hidden') || !!S.zoom && el.dataset.leaf!==S.zoom;

  // number the visible panes in leaf order — the index is what ⌘1-9 focuses
  live.forEach((lf, i) => {
    const p = panes.get(paneKey(lf));
    if (!p || !p.idx) return;
    p.idx.textContent = i + 1;
    p.keyHint.textContent = i < 9 ? PANE_KEY + (i + 1) : '';
    p.keyHint.title = i < 9 ? 'focus this pane' : '';
  });

  renderDividers(S, host, visible);
  const welcome = $('#welcome');
  welcome.style.display = live.some((l) => l.kind !== 'files') ? 'none' : '';
  welcome.style.left = dockOnly ? dockW + GUTTER + 'px' : '';
  $('#btn-files').classList.toggle('on', live.some((l) => l.kind === 'files'));
  requestAnimationFrame(refitTerms);
}

function renderDividers(S, host, visible) {
  // Keep each separator mounted while its ratio changes. Replacing it
  // would lose focus and interrupt key repeats or screen reader feedback.
  const remaining = new Map([...$('#tiles').querySelectorAll('.divider')].map(el=>[el.dataset.split,el]));
  for (const d of S.zoom ? [] : T.dividersFor(visible.tree,host,{gutter:GUTTER})) {
    d.path = visible.path(d.path);
    const id = d.path.join('');
    const el = remaining.get(id) || document.createElement('div');
    remaining.delete(id);
    el.dataset.split = id;
    const ratio = d.path.reduce((node,k)=>node[k],S.tree).ratio;
    keyboardDivider(el,d,ratio,value=>T.clampRatio(d.host,d.dir,value,MIN_PANE),value=>{
      if (tiles()!==S || S.zoom || !el.isConnected || state.deviceDown || state.device?.readOnly) return;
      S.tree = T.setRatio(S.tree,d.path,value);
      applyTiles();
      saveViews();
    });
    el.className = 'divider ' + d.dir;
    el.style.left = d.rect.x + 'px';
    el.style.top = d.rect.y + 'px';
    el.style.width = d.rect.w + 'px';
    el.style.height = d.rect.h + 'px';
    el.onmousedown = e => startDividerDrag(e,d);
    if (!el.isConnected) $('#tiles').appendChild(el);
  }
  for (const el of remaining.values()) el.remove();
}

/* ----- interaction ----- */

function focusPane(leafId, { focusContent = true } = {}) {
  const S = tiles();
  if (!leafId) return;
  const lf = T.findLeaf(S.tree, leafId);
  if (lf?.kind === 'web') state.activeTab = lf.ref;
  if (S.focus === leafId) { if (focusContent) focusPaneContent(lf); return; }
  S.focus = leafId;
  for (const p of panes.values()) p.el.classList.toggle('focused', p.el.dataset.leaf === leafId);
  if (focusContent) focusPaneContent(lf);
  if (lf && lf.kind === 'doc') noteDocFocus(leafId);
  saveViews();
}

/* The files tree is a DOCK, not a tile: it takes the whole left edge whatever
 * else is open, and comes back at the width it had when it was closed. The
 * width is remembered per space so it survives group and app restarts. */
const FILES_DEFAULT_PX = 270, FILES_MIN_RATIO = 0.1, FILES_MAX_RATIO = 0.6;

function filesRatio() {
  const V = wsViews();
  const host = hostRect();
  const want = typeof V.filesRatio === 'number'
    ? V.filesRatio
    : (host.w ? FILES_DEFAULT_PX / host.w : 0.2);
  return Math.max(FILES_MIN_RATIO, Math.min(FILES_MAX_RATIO, want));
}

// Called before the leaf leaves the tree, while it still has a rect. A sole
// pane fills the host and says nothing about the dock width, so keep the old one.
function rememberFilesRatio(leafId) {
  const S = tiles();
  const host = hostRect();
  if (!host.w || !S.tree || S.tree.type === 'leaf') return;
  const r = T.rectsFor(S.tree, host, { gutter: GUTTER }).get(leafId);
  if (r) wsViews().filesRatio = r.w / host.w;
}

function openFilesPane() {
  const S = tiles();
  const node = T.leaf(newLeafId(), 'files');
  const had = T.leaves(S.tree).length;
  S.tree = T.insertRoot(S.tree, node, 'left', filesRatio());
  // A dock does not steal focus: whatever you were working in stays focused, so
  // the next pane you open still splits the content area and not the sidebar.
  if (!had) S.focus = node.id;
  S.zoom = null;
  applyTiles();
  renderGroupBar();
  saveViews();
  return node;
}

/* Which pane gets split. The focused one -- except the files dock, which would
 * wedge a web view or a terminal into a sidebar-width column. */
function splitTarget(S) {
  const live = T.leaves(S.tree);
  const focused = S.focus ? T.findLeaf(S.tree, S.focus) : null;
  const content = live.filter((l) => l.kind !== 'files');
  if (focused && (focused.kind !== 'files' || !content.length)) return focused.id;
  return (content[0] || live[0]).id;
}

// Put a leaf into any group's tree, the active one or not: every group is laid
// out in the same host rect, so the dwindle split is computed the same way.
function placeLeaf(S, node) {
  if (!S.tree) {
    S.tree = node;
  } else if (node.kind === 'files') {
    S.tree = T.insertRoot(S.tree, node, 'left', filesRatio());
  } else if (!T.leaves(S.tree).some((l) => l.kind !== 'files')) {
    // Only the dock is open: the first content pane takes the rest of the width
    // instead of cutting the sidebar in half.
    S.tree = T.insertRoot(S.tree, node, 'right', 1 - filesRatio());
  } else {
    const rects = T.rectsFor(visibleTiles(S.tree).tree, hostRect(), { gutter: GUTTER });
    const target = splitTarget(S);
    S.tree = T.splitLeaf(S.tree, target, node, T.dirFor(rects.get(target) || hostRect()));
  }
}

// Opening a pane splits the focused one along its longer axis (dwindle).
function openPane(node) {
  const S = tiles();
  placeLeaf(S, node);
  S.focus = node.id;
  S.zoom = null;
  applyTiles();
  renderGroupBar();
  saveViews();
  return node;
}

function destroyPaneEl(key) {
  const p = panes.get(key);
  if (!p) return;
  p.el.remove();
  panes.delete(key);
}

function toggleZoom() {
  const S = tiles();
  if (!S.focus) return;
  S.zoom = S.zoom === S.focus ? null : S.focus;
  applyTiles();
  saveViews();
}

/* Divider drag. body.dragging puts pointer-events:none on webviews -- without
 * it the guest swallows mousemove the moment the cursor crosses it. */
function startDividerDrag(e, d) {
  e.preventDefault();
  if (e.button!==0 || state.deviceDown || state.device?.readOnly) return;
  document.body.classList.add('dragging');
  const S = tiles();
  const move = (ev) => {
    const raw = d.dir === 'row'
      ? (ev.clientX - $('#tiles').getBoundingClientRect().left - d.host.x) / d.host.w
      : (ev.clientY - $('#tiles').getBoundingClientRect().top - d.host.y) / d.host.h;
    S.tree = T.setRatio(S.tree, d.path, T.clampRatio(d.host, d.dir, raw, MIN_PANE));
    applyTiles();
  };
  const up = () => {
    document.body.classList.remove('dragging');
    removeEventListener('mousemove', move);
    removeEventListener('mouseup', up);
    refitTerms(true);
    saveViews();
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
}

/* Pane drag: drop on the centre to swap, on an edge to re-split. Both are tree
 * edits -- no DOM node moves, so nothing reloads. */
function startPaneDrag(e, el) {
  e.preventDefault();
  const fromId = el.dataset.leaf;
  if (!fromId) return;
  document.body.classList.add('dragging');
  const hint = document.createElement('div');
  hint.className = 'drop-hint hidden';
  $('#tiles').appendChild(hint);

  let drop = null, chip = null;
  const move = (ev) => {
    // Over the group list: a chip takes the pane to that group, + to a new one.
    const over = ev.target.closest && ev.target.closest('.group-chip:not(.active), #btn-add-group');
    if (over !== chip) {
      if (chip) chip.classList.remove('drop-into');
      chip = over;
      if (chip) chip.classList.add('drop-into');
    }
    if (chip) { drop = null; hint.classList.add('hidden'); return; }
    drop = dropTargetAt(ev.clientX, ev.clientY, fromId);
    if (!drop) { hint.classList.add('hidden'); return; }
    hint.classList.remove('hidden');
    const r = drop.rect, e2 = drop.edge;
    const box = e2 === 'centre' ? r
      : e2 === 'left'  ? { x: r.x, y: r.y, w: r.w / 2, h: r.h }
      : e2 === 'right' ? { x: r.x + r.w / 2, y: r.y, w: r.w / 2, h: r.h }
      : e2 === 'top'   ? { x: r.x, y: r.y, w: r.w, h: r.h / 2 }
      :                  { x: r.x, y: r.y + r.h / 2, w: r.w, h: r.h / 2 };
    hint.style.left = box.x + 'px'; hint.style.top = box.y + 'px';
    hint.style.width = box.w + 'px'; hint.style.height = box.h + 'px';
  };
  const up = () => {
    document.body.classList.remove('dragging');
    hint.remove();
    removeEventListener('mousemove', move);
    removeEventListener('mouseup', up);
    if (chip) {
      chip.classList.remove('drop-into');
      moveToGroup(fromId, chip.dataset.group || newGroup().id);
    } else if (drop && drop.id !== fromId) {
      const S = tiles();
      S.tree = drop.edge === 'centre'
        ? T.swapLeaves(S.tree, fromId, drop.id)
        : T.moveLeaf(S.tree, fromId, drop.id, drop.edge);
      applyTiles();
      saveViews();
    }
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
}

// Which pane is under the cursor, and which quarter of it?
function dropTargetAt(clientX, clientY, fromId) {
  const S = tiles();
  const box = $('#tiles').getBoundingClientRect();
  const x = clientX - box.left, y = clientY - box.top;
  const rects = T.rectsFor(visibleTiles(S.tree).tree, hostRect(), { gutter: GUTTER });
  for (const [id, r] of rects) {
    if (id === fromId) continue;
    if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
    const fx = (x - r.x) / r.w, fy = (y - r.y) / r.h;
    let edge = 'centre';
    const m = 0.25;
    if (fx < m && fx <= fy && fx <= 1 - fy) edge = 'left';
    else if (fx > 1 - m && 1 - fx <= fy && 1 - fx <= 1 - fy) edge = 'right';
    else if (fy < m) edge = 'top';
    else if (fy > 1 - m) edge = 'bottom';
    return { id, rect: r, edge };
  }
  return null;
}

/* ----- groups: the space's virtual desktops ----- */

// Lowest unused integer, so closing group 2 of 3 frees the name "2".
function nextGroupName(gs) {
  const taken = new Set(gs.map((g) => g.name));
  for (let i = 1; ; i++) if (!taken.has(String(i))) return String(i);
}

function renderGroupBar() {
  const host = $('#group-tabs');
  host.innerHTML = '';
  const V = wsViews();
  const gs = groups();
  $('#context-group').textContent = (gs.find((g) => g.id === V.activeGroup) || {}).name || '';
  for (const [index, g] of gs.entries()) {
    const chip = document.createElement('button');
    chip.className = 'group-chip' + (g.id === V.activeGroup ? ' active' : '');
    const name = document.createElement('span');
    name.className = 'nav-label';
    name.textContent = g.name;
    const number = document.createElement('span');
    number.className = 'group-number';
    number.textContent = index + 1;
    chip.append(name, ' ', number);
    chip.setAttribute('aria-label', g.name + ' ' + (index + 1));
    chip.setAttribute('aria-pressed', String(g.id === V.activeGroup));
    chip.dataset.group = g.id;
    const count = T.leaves(g.tree).length;
    chip.title = count ? g.name + ' — ' + count + ' pane(s)' : g.name + ' — empty';
    chip.onclick = () => switchGroup(g.id);
    chip.oncontextmenu = (e) => {
      e.preventDefault();
      if (state.device?.readOnly) return;
      e.stopPropagation();
      hideContextMenu();
      const menu = $('#context-menu');
      menu.innerHTML = '';
      menu.appendChild(ctxItem('switch here', () => switchGroup(g.id)));
      menu.appendChild(ctxItem('rename…', () => renameGroup(g)));
      if (gs.length > 1) menu.appendChild(ctxItem('close group', () => closeGroup(g.id), true));
      menuNavigation.show(e);
    };
    host.appendChild(chip);
  }
}

// Bring a group's tree to the front. Nothing is torn down: the other groups'
// webviews and PTYs keep running behind the applied tree.
function switchGroup(id) {
  const V = wsViews();
  if (V.activeGroup === id) return;
  V.activeGroup = id;
  applyTiles();
  renderGroupBar();
  focusActivePaneContent();
  saveViews();
}

// An empty group at the end of the list; the caller decides whether to go there.
function newGroup() {
  const gs = groups();
  const g = { id: newGroupId(), name: nextGroupName(gs), tree: null, focus: null, zoom: null };
  gs.push(g);
  return g;
}

function addGroup() {
  const g = newGroup();
  wsViews().activeGroup = g.id;
  applyTiles();
  renderGroupBar();
  saveViews();
}

/* Move a pane of the active group into another group. Only the trees change:
 * the pane's element, webview and PTY are untouched -- leaving the active tree
 * just hides it, exactly as a group switch would -- so a chat draft or a
 * running agent travels intact. The view stays here; the pane is focused in
 * its new group for when you go there. */
function moveToGroup(leafId, groupId) {
  const S = tiles();
  const lf = T.findLeaf(S.tree, leafId);
  const dest = groups().find((g) => g.id === groupId);
  if (!lf || !dest || dest === S) return;
  if (lf.kind === 'files') rememberFilesRatio(leafId);
  S.tree = T.removeLeaf(S.tree, leafId);
  if (S.zoom === leafId) S.zoom = null;
  if (S.focus === leafId) S.focus = null;     // applyTiles falls back to the first live pane
  // The files dock is one element shared by every group: a group that already
  // has it just keeps its own.
  if (!(lf.kind === 'files' && T.leaves(dest.tree).some((l) => l.kind === 'files'))) {
    placeLeaf(dest, lf);
    dest.focus = lf.id;
    dest.zoom = null;
  }
  applyTiles();
  renderGroupBar();
  focusActivePaneContent();
  saveViews();
}

// Right-click on a pane head: where else it could live.
function paneMenu(e, leafId) {
  e.preventDefault();
  e.stopPropagation();
  hideContextMenu();
  const V = wsViews();
  const menu = $('#context-menu');
  menu.innerHTML = '';
  const lf = T.findLeaf(tiles().tree, leafId);
  const t = lf?.kind === 'term' && state.terms.get(lf.ref);
  if (t) {
    menu.appendChild(ctxItem('Copy text…', () => selectTerminalText(t.term)));
    menu.appendChild(ctxItem('Find in terminal…', () => window.WorkspaceSearch.show('terminal',t.term)));
    window.AgentCenter?.termMenu(t, menu);
    window.Tasks?.termMenu(t,menu);
  }
  const accessAction = (label, mode) => {
    const button = document.createElement('button');
    button.className = 'ctx-item';
    button.textContent = label;
    button.onclick = () => { hideContextMenu(); return setTermAccess(t, mode); };
    menu.appendChild(button);
  };
  if (state.device?.readOnly) {
    menu.appendChild(menuNote('Read-only device · Terminals only'));
  } else if (t?.readOnly && !t.accessControl) {
    accessAction('Enable input on this viewer', 'control');
  } else if (t?.accessControl) {
    if (t.controller !== 'this-viewer' || t.readOnly) accessAction('Take control', 'control');
    if (!t.readOnly || !t.observationConfirmed) accessAction('View read-only', 'observe');
  }
  const zoomed = tiles().zoom === leafId;
  menu.appendChild(ctxItem(zoomed ? 'unzoom pane' : 'zoom pane', () => { focusPane(leafId); toggleZoom(); }));
  if (!state.device?.readOnly) {
    menu.appendChild(Object.assign(document.createElement('div'), { className: 'ctx-sep' }));
    for (const g of groups()) {
      if (g.id === V.activeGroup) continue;
      menu.appendChild(ctxItem('move to group ' + g.name, () => moveToGroup(leafId, g.id)));
    }
    menu.appendChild(ctxItem('move to new group', () => moveToGroup(leafId, newGroup().id)));
  }
  menu.appendChild(ctxItem('close pane', () => closePane(leafId), true));
  menuNavigation.show(e);
}

async function renameGroup(g) {
  const name = await askInput('Rename group', g.name);
  if (!name || name === g.name) return;
  g.name = name;
  renderGroupBar();
  saveViews();
}

// Put keyboard focus INSIDE the focused pane. The `focused` class is only a
// border: a pane that is hidden by a space switch (display:none) drops its DOM
// focus, a click on the workspace sidebar lands focus on body, and a window that
// was blurred hands Electron's webview host back its focus but not the guest
// page inside it -- the next keystroke goes nowhere until the user clicks a
// second time. So this runs after every space or group switch and on every
// window activation, and focusPane applies it even when the leaf is unchanged.
function focusPaneContent(lf, { claim = true } = {}) {
  if (!lf) return;
  if (lf.kind === 'term') {
    const t = state.terms.get(lf.ref);
    if (!t) return;
    t.term.focus();
    if (t.alive) pushTermSize(t, { claim });
  } else if (lf.kind === 'web') {
    const en = state.tabs.get(lf.ref);
    if (en?.remote) { if (!en.remote.element.contains(document.activeElement)) en.remote.stage.focus(); return; }
    if (!en || !en.wv) return;
    // While sign-in is visible, a guest blur/focus round trip on window
    // activation can land *after* a click in the URL field. Leave an existing
    // form selection or deliberate guest click alone. On pane entry, direct
    // paste to the viewer's private input until a successful navigation.
    const controls = en.wv.parentElement?.querySelector('.local-provider-controls:not(.hidden)');
    if (controls) {
      if (!controls.contains(document.activeElement) && document.activeElement !== en.wv)
        controls.querySelector('input')?.focus({preventScroll:true});
      return;
    }
    // When the host element already IS the active element, focus() is a DOM
    // no-op and the guest stays unfocused; blurring first makes it real.
    if (document.activeElement === en.wv) en.wv.blur();
    en.wv.focus();
  } else if (lf.kind === 'doc') {
    const p = panes.get(paneKey(lf));
    const ta = p && p.body.querySelector('textarea.doc-src');
    if (ta) ta.focus();
    else if (p?.head) p.head.focus({preventScroll:true});
  } else if (lf.kind==='files') treeNavigation.focus();
}

function focusActivePaneContent({ claim = false } = {}) {
  const S = tiles();
  focusPaneContent(S.focus && T.findLeaf(S.tree, S.focus), { claim });
}

$('#btn-add-group').onclick = addGroup;

/* ----- toolbar + keyboard ----- */

$('#btn-files').onclick = () => {
  const S = tiles();
  const existing = T.leaves(S.tree).find((l) => l.kind === 'files');
  if (existing) closePane(existing.id);
  else openFilesPane();
};

const MOD = (e) => (IS_MAC ? e.metaKey : e.ctrlKey) && e.altKey;
const ARROW = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

// The focused pane's doc, if it is one -- what Cmd+S and MOD+E act on.
function focusedDoc() {
  const S = tiles();
  const lf = S.focus ? T.findLeaf(S.tree, S.focus) : null;
  if (!lf || lf.kind !== 'doc') return null;
  const doc = docOf(lf.ref);
  return doc && state.docs.has(doc.id) ? doc : null;
}

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (!$('#pane-picker').classList.contains('hidden')) {
    if (e.key === 'Escape') { e.preventDefault(); closePanePicker(); }
    return;
  }
  // The settings page covers the panes: Esc closes it, and no pane key acts
  // on panes you cannot see. A prompt opened from it (.modal) handles its own Esc.
  if (!$('#settings-modal').classList.contains('hidden')) {
    if (e.key === 'Escape' && !document.querySelector('.modal:not(.hidden)')) {
      e.preventDefault();
      closeSettings();
    }
    return;
  }
  if (!$('#agent-inbox').hidden) {
    if (e.key === 'Escape') { e.preventDefault(); window.AgentCenter?.close(); }
    return;
  }
  if (filesShortcut(e)) { e.preventDefault(); focusFiles(); return; }
  if (documentZoomKey(e)) return;
  // Plain Cmd/Ctrl+S. A new modifier shape in this listener -- MOD is Cmd+Alt
  // for pane keys -- but nothing else in Tote has anything to save.
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
    const doc = focusedDoc();
    if (doc) { e.preventDefault(); saveDoc(doc.id); return; }
  }
  // Another window on this same Tote: its own space, the same terminals.
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key === 'n' || e.key === 'N')) {
    e.preventDefault();
    tote.newWindow();
    return;
  }
  if (e.ctrlKey && !e.altKey && e.key === '`') {
    e.preventDefault();
    const S = tiles();
    const term = T.leaves(visibleTiles(S.tree).tree).find((l) => l.kind === 'term');
    if (term) focusPane(term.id);
    else $('#btn-new-term').click();
    return;
  }
  // Plain Cmd+1-9 (Ctrl elsewhere) focuses the Nth pane of the active group,
  // and Cmd+Enter opens the web menu. Group switching keeps MOD+digit
  // (Cmd/Ctrl+Alt+N), so the two never collide. Off macOS, Ctrl+digit and
  // Ctrl+Enter are bytes a terminal program may want, so a focused terminal
  // keeps them; Cmd never reaches an xterm on macOS anyway.
  if (CMD(e) && (IS_MAC || !inTerminal(e.target))) {
    if (e.key >= '1' && e.key <= '9') {
      const lf = T.leaves(visibleTiles(tiles().tree).tree)[+e.key - 1];
      if (lf) { e.preventDefault(); focusPane(lf.id); }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#btn-add-tab').click();
      return;
    }
  }
  // Esc leaves zoom -- unless a terminal has the keyboard, where Esc belongs
  // to the agent (interrupt). MOD+F and a double-click on the head still work.
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && tiles().zoom
      && !inTerminal(e.target) && !e.target.closest?.('input, textarea, .modal:not(.hidden)')) {
    e.preventDefault();
    toggleZoom();
    return;
  }
  if (!MOD(e)) return;
  const S = tiles();
  const dir = ARROW[e.key];
  if (dir) {
    e.preventDefault();
    const rects = T.rectsFor(visibleTiles(S.tree).tree, hostRect(), { gutter: GUTTER });
    if (e.shiftKey) {
      const target = T.neighbour(rects, S.focus, dir);
      if (target) {
        const edge = dir === 'up' ? 'top' : dir === 'down' ? 'bottom' : dir;
        S.tree = T.moveLeaf(S.tree, S.focus, target, edge);
        applyTiles();
        saveViews();
      }
    } else {
      focusPane(T.neighbour(rects, S.focus, dir));
    }
    return;
  }
  // MOD+Shift+N sends the focused pane to group N (a new group when N is one
  // past the last). e.code, because Shift turns e.key into '!', '@', ...
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && e.shiftKey) {
    e.preventDefault();
    const gs = groups(), n = +digit[1];
    const g = gs[n - 1] || (n === gs.length + 1 ? newGroup() : null);
    if (g && S.focus) moveToGroup(S.focus, g.id);
    return;
  }
  if (e.key >= '1' && e.key <= '9') {          // switch group, like OS desktops
    e.preventDefault();
    const g = groups()[+e.key - 1];
    if (g) switchGroup(g.id);
    return;
  }
  if (e.key === 'e' || e.key === 'E') {        // flip a markdown, HTML or SVG pane
    const doc = focusedDoc();
    if (doc && docHasModes(doc.id)) {
      e.preventDefault();
      setDocMode(doc.id, doc.mode === 'src' ? 'view' : 'src');
      return;
    }
  }
  if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleZoom(); }
  if (e.key === 'w' || e.key === 'W') { e.preventDefault(); if (S.focus) closePane(S.focus); }
});

function inTerminal(el) {
  return !!(el && el.closest && el.closest('.xterm'));
}

/* ---------------- keyline status + clock ---------------- */
// The hint strip's right end is live: zoom mode, pane count and name of the
// active group, dirty docs. The clock sits at the bottom of the sidebar.
// One interval reads all of them from the DOM/tree instead of hunting down
// every mutation site.
function updateKeyline() {
  const S = tiles();
  const n = S.tree ? T.leaves(S.tree).length : 0;
  const dirty = document.querySelectorAll('.pane.doc-dirty').length;
  $('#keyline .mode').textContent =
    (S.zoom ? 'ZOOM' : 'NORMAL') + ' · ' + n + ' pane' + (n === 1 ? '' : 's') +
    ' · grp ' + (S.name || '1') + (dirty ? ' · ' + dirty + ' dirty' : '');
  const d = new Date();
  $('#clock').textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
setInterval(updateKeyline, 1000);

function filesShortcut(e) {
  return (IS_MAC ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.code==='KeyE';
}
function focusFiles() {
  if ($('#btn-files').disabled || state.deviceDown) return;
  const S = tiles();
  const leaf = T.leaves(S.tree).find(l=>l.kind==='files') || openFilesPane();
  if (S.zoom) { S.zoom = null; applyTiles(); }
  focusPane(leaf.id);
}
$('#w-files').onclick = focusFiles;
$('#btn-files').title = 'Files pane · ' + (IS_MAC?'⌘⇧E':'Ctrl+Shift+E') + ' to browse';
// Keyline hints name the real modifier off macOS.
if (!IS_MAC) {
  $('#w-files kbd').textContent = 'Ctrl+Shift+E';
  $('#w-web kbd').textContent = 'Ctrl+Enter';
  for (const b of document.querySelectorAll('#keyline b')) {
    b.textContent = b.textContent.replace('⌘⌥', 'ctrl+alt+').replace('⌘', 'ctrl+');
  }
}

$('#w-web').onclick = (e) => { e.stopPropagation(); $('#btn-add-tab').click(); };
$('#w-term').onclick = (e) => { e.stopPropagation(); $('#btn-new-term').click(); };

// Anywhere else, a dropped file is swallowed: letting it through means Chromium
// navigates away from the app.
addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
addEventListener('drop', (e) => e.preventDefault());

addEventListener('resize', () => applyTiles());
(() => {
  let raf = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => applyTiles());
  }).observe($('#tiles'));
})();

/* ---------------- settings ----------------
 * A full-window page over the app (concept 02): left nav, one section shown.
 * Every section is rebuilt on open, so it never shows a stale list. */

// One row: a name with optional tags, a dim sub line, then any buttons.
function setRow(name, { tags = [], sub, title, dot } = {}) {
  const row = document.createElement('div');
  row.className = 'set-row';
  if (dot) {
    const d = document.createElement('span');
    d.className = 'dot';
    d.style.background = dot;
    row.appendChild(d);
  }
  const grow = document.createElement('span');
  grow.className = 'grow';
  const nm = document.createElement('span');
  nm.className = 'name';
  nm.textContent = name;
  grow.appendChild(nm);
  for (const t of tags) {
    const tag = document.createElement('span');
    tag.className = 'tag' + (t.cls ? ' ' + t.cls : '');
    tag.textContent = t.text;
    grow.appendChild(tag);
  }
  const subEl = document.createElement('span');
  subEl.className = 'sub';
  subEl.textContent = sub || '';
  if (sub != null) grow.appendChild(subEl);
  if (title) grow.title = title;
  row.appendChild(grow);
  const button = (label, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = fn;
    row.appendChild(b);
    return b;
  };
  return { row, sub: subEl, button };
}

let aboutTimer, hostUpdatePending = false, readingHostStatus = false;
async function linkSettings() {
  const select = $('#set-link-target'), status = $('#link-status');
  select.disabled = true;
  status.textContent = '';
  try {
    let settings = await tote.desktopSession({type:'settings'});
    select.value = settings.linkTarget;
    select.onchange = async () => {
      select.disabled = true;
      try {
        const saved = await tote.desktopSession({type:'preferences',linkTarget:select.value});
        settings = saved;
        status.textContent = 'Link preference saved.';
      } catch {
        select.value = settings.linkTarget;
        status.textContent = 'Could not save your link preference.';
      } finally { select.disabled = false; }
    };
    select.disabled = false;
  } catch { status.textContent = 'Could not load your link preference.'; }
}
function showSettingsSection(sec) {
  clearInterval(aboutTimer);
  state.settingsSec = sec;
  for (const n of document.querySelectorAll('#set-nav .ni')) n.classList.toggle('active', n.dataset.sec === sec);
  for (const x of document.querySelectorAll('#set-content .sec')) x.classList.toggle('active', x.dataset.sec === sec);
  if (sec === 'devices') { renderDevicesSection(); window.DevicePermissions?.refresh(); }
  if (sec === 'diagnostics') refreshDiagnostics();
  if (sec === 'links') linkSettings();
  if (sec === 'recovery') { window.DocumentRecovery?.refresh(); window.SessionContinuity?.settings(); }
  if (sec === 'about') {
    $('#set-version-notice').textContent = state.device?.versionNotice || '';
    refreshHostStatus();
    const progress = () => tote.updateStatus?.().then(renderUpdateProgress).catch(() => {});
    progress();
    let ticks = 0;
    aboutTimer = setInterval(() => {
      if ($('#settings-modal').classList.contains('hidden')) return clearInterval(aboutTimer);
      progress();
      if (++ticks % 5 === 0 && hostUpdatePending && !readingHostStatus) refreshHostStatus();
    }, 1000);
  }
}
for (const n of document.querySelectorAll('#set-nav .ni')) n.onclick = () => showSettingsSection(n.dataset.sec);

let diagnosticsReport = null, diagnosticsRequest = 0;
async function refreshDiagnostics() {
  const ticket = ++diagnosticsRequest, key = state.deviceKey;
  diagnosticsReport = null; $('#diagnostics-save').disabled = true;
  $('#diagnostics-status').textContent = 'Collecting diagnostics…';
  $('#diagnostics-preview').textContent = ''; $('#diagnostics-summary').replaceChildren();
  const terminals = [...state.terms.values()].slice(0, 64).map(t => ({
    id: t.sid, alive: t.alive, focused: t.pane.el.classList.contains('focused'),
    host: { cols: t.hostCols, rows: t.hostRows },
    local: { cols: t.term.cols, rows: t.term.rows, width: t.pane.el.clientWidth, height: t.pane.el.clientHeight },
  }));
  try {
    const value = await tote.diagnosticsGet({ deviceKey: key, terminals });
    if (ticket !== diagnosticsRequest) return;
    if (key !== state.deviceKey) { $('#diagnostics-status').textContent = 'Device changed. Refresh diagnostics.'; return; }
    diagnosticsReport = window.ToteDiagnostics.report(value);
    window.ToteDiagnostics.render($('#diagnostics-summary'), diagnosticsReport);
    $('#diagnostics-preview').textContent = window.ToteDiagnostics.stringify(diagnosticsReport);
    $('#diagnostics-save').disabled = false;
    $('#diagnostics-status').textContent = 'Snapshot ready. Recent errors are categorized; raw messages are excluded.';
  } catch { if (ticket === diagnosticsRequest) $('#diagnostics-status').textContent = 'Could not collect diagnostics. Try refreshing.'; }
}
$('#diagnostics-refresh').onclick = refreshDiagnostics;
$('#diagnostics-save').onclick = async () => {
  if (!diagnosticsReport) return;
  const snapshot = diagnosticsReport;
  try { if (await tote.diagnosticsExport(snapshot)) $('#diagnostics-status').textContent = 'Report saved.'; }
  catch { $('#diagnostics-status').textContent = 'Could not save the report.'; }
};

async function refreshHostStatus() {
  if (!tote.hostStatus) return; // isolated UI fixtures may not provide host controls
  readingHostStatus = true;
  try {
    const status = await tote.hostStatus();
    $('#host-status').textContent = status.running
      ? `Running · host ${status.version} · ${status.terminals} active terminal(s).${status.keepAwakeError ? ' ' + status.keepAwakeError : ''}`
      : status.stopping ? 'Stopping background host…' : 'Stopped or unavailable. ' + (status.error || '');
    $('#host-start').disabled = status.running || status.stopping;
    $('#host-stop').disabled = !status.running;
    const pending = status.running && window.ToteUpdates.compare(status.viewerVersion,status.version) === 1;
    if (status.running) hostUpdatePending = pending && status.automatic;
    if (pending && status.automatic) {
      $('#host-status').textContent += status.updateError ? ' Update will retry. ' + status.updateError :
        status.terminals ? ' The host will update automatically when its last terminal exits.' : ' Updating the host automatically.';
    }
    $('#host-upgrade').hidden = !pending || status.automatic;
    $('#host-upgrade').disabled = status.terminals > 0;
    $('#host-upgrade').title = status.terminals ? 'Finish host terminals before upgrading the host.' : '';
    $('#host-startup').checked = status.startAtLogin;
  } catch (error) { $('#host-status').textContent = error.message; }
  finally { readingHostStatus = false; }
}
$('#host-refresh').onclick = refreshHostStatus;
$('#host-upgrade').onclick = async () => {
  $('#host-upgrade').disabled = true;
  try {
    const result = await tote.hostUpgrade();
    await refreshHostStatus();
    if (result.deferred) $('#host-status').textContent = `${result.activeTerminals} host terminals are running. Finish them before upgrading the host.`;
  } catch (error) { $('#host-status').textContent = error.message; $('#host-upgrade').disabled = false; }
};
for (const action of ['start', 'stop']) $('#host-' + action).onclick = async () => {
  $('#host-' + action).disabled = true;
  try {
    await (action === 'start' ? tote.hostStart() : tote.hostStop());
    // Stop acknowledges before disconnecting; wait briefly for the status probe.
    if (action === 'stop') await new Promise(resolve => setTimeout(resolve, 300));
    await refreshHostStatus();
  } catch (error) { $('#host-status').textContent = error.message; $('#host-' + action).disabled = false; }
};
$('#host-startup').onchange = async () => {
  try { $('#host-startup').checked = await tote.hostStartup($('#host-startup').checked); }
  catch (error) { $('#host-startup').checked = !$('#host-startup').checked; $('#host-status').textContent = error.message; }
};

let updateGuardToken = null, releaseUpdateLock = null;
tote.onUpdateGuard?.(async ({ token, release }) => {
  if (release) {
    if (updateGuardToken === token) { releaseUpdateLock?.(); releaseUpdateLock = null; updateGuardToken = null; }
    return;
  }
  updateGuardToken = token;
  releaseUpdateLock?.(); releaseUpdateLock = window.ToteUpdateLock(document);
  try {
    await Promise.all([...layoutSyncs.values()].map(sync => sync.flush()));
    const clean = !document.querySelector('.task-board[open]:is([data-unsaved],[aria-busy])') && [state, ...state.slices.values()].every(slice =>
      [...slice.docs.values()].every(doc => !doc.saving && (doc.savedText == null || doc.text === doc.savedText))) &&
      [...layoutSyncs.values()].every(sync => !sync.status().pending && !sync.status().busy) &&
      ![...document.querySelectorAll('.remote-web input')].some(input => input.value);
    if (updateGuardToken === token) tote.updateGuardReply(token, clean);
  } catch { if (updateGuardToken === token) tote.updateGuardReply(token, false); }
});
const updateInterval = $('#set-update-interval');
updateInterval.onchange = async () => {
  updateInterval.disabled = true;
  try { renderUpdateProgress(await tote.setUpdateInterval(Number(updateInterval.value))); }
  catch (error) {
    $('#set-update-status').textContent = error.message;
  } finally {
    updateInterval.disabled = false;
  }
};
function renderUpdateProgress(s) {
  if (s.automatic != null) $('#set-update-schedule').hidden = !s.automatic;
  if (s.intervalHours && !updateInterval.disabled) updateInterval.value = String(s.intervalHours);
  if (s.automatic != null) $('#set-update-policy').textContent = s.automatic
    ? 'Tote downloads verified updates automatically and applies them the next time you open it. You can also install a ready update now.'
    : 'Check GitHub for a stable release.';
  $('#set-update-install').hidden = s.phase !== 'ready' || s.supported === false;
  $('#set-update-cancel').hidden = s.phase !== 'downloading';
  $('#set-update-download').disabled = s.phase === 'downloading';
  $('#set-update-progress').textContent = s.phase === 'downloading' ? (s.total ? `Downloading… ${Math.floor(100*s.received/s.total)}%` : 'Preparing download…')
    : s.phase === 'ready' ? `Tote ${s.version} is verified and ready to install.` : s.message || '';
}
$('#set-update-download').onclick = async () => {
  renderUpdateProgress({phase:'downloading'});
  try { renderUpdateProgress(await tote.downloadUpdate()); }
  catch (error) { renderUpdateProgress({phase:'error',message:error.message}); }
};
$('#set-update-cancel').onclick = () => tote.cancelUpdate();
$('#set-update-install').onclick = async () => {
  $('#set-update-install').disabled = true;
  try { await tote.installUpdate(); }
  catch (error) { $('#set-update-status').textContent = error.message; }
  finally { $('#set-update-install').disabled = false; }
};

$('#set-update-check').onclick = async () => {
  $('#set-update-check').disabled = true; $('#set-update-open').hidden = true; $('#set-update-download').hidden = true;
  $('#set-update-status').textContent = 'Checking GitHub…'; $('#set-update-advice').textContent = '';
  try {
    const r = await tote.checkUpdates();
    $('#set-update-status').textContent = r.missingMacBuild ? `Tote ${r.latest} has no update package for this Mac. Installed: ${r.current}.`
      : r.available ? `Tote ${r.latest} is available. Installed: ${r.current}.`
      : `Installed: ${r.current}. Latest stable release: ${r.latest}. No newer stable release is available.`;
    $('#set-update-advice').textContent = r.missingMacBuild ? '' : r.supported ? 'Install reopens the desktop viewer. Your background host and agents keep running.' : (r.reason || window.ToteUpdates.installAdvice(r.activeTerminals));
    $('#set-update-download').hidden = r.missingMacBuild || !r.available || !r.supported;
    if (tote.updateStatus) renderUpdateProgress(await tote.updateStatus());
    $('#set-update-open').hidden = r.missingMacBuild || !r.available || r.supported; $('#set-update-open').disabled = r.activeTerminals > 0;
  } catch { $('#set-update-status').textContent = 'Could not check for updates. Check your internet connection and try later.'; }
  finally { $('#set-update-check').disabled = false; }
};
$('#set-update-open').onclick = async () => {
  try {
    const r = await tote.openUpdate();
    if (r.deferred) { $('#set-update-advice').textContent = window.ToteUpdates.installAdvice(r.activeTerminals); $('#set-update-open').disabled = true; }
  } catch { $('#set-update-status').textContent = 'Could not open the download page. Try checking again.'; }
};

function splitProfileArgs(text) {
  const out = [];
  let cur = '', quote = '', has = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) { cur += text[++i]; has = true; }
      else { cur += ch; has = true; }
    } else if (ch === '"' || ch === "'") { quote = ch; has = true; }
    else if (ch === '\\' && i + 1 < text.length) { cur += text[++i]; has = true; }
    else if (/\s/.test(ch)) { if (has) { out.push(cur); cur = ''; has = false; } }
    else { cur += ch; has = true; }
  }
  if (has) out.push(cur);
  return out;
}

function renderSettings() {
  // spaces
  const wHost = $('#settings-workspaces');
  wHost.innerHTML = '';
  for (const w of state.workspaces.list) {
    const tags = [];
    if (w.id === 'global') tags.push({ text: 'default' });
    if (w.id === state.workspaces.active) tags.push({ text: 'active', cls: 'you' });
    if (w.temp) tags.push({ text: 'temp · swept when stale', cls: 'temp' });
    if (isRemote(w)) tags.push({ text: 'remote' });
    const where = isRemote(w) ? w.host + ':' + w.path : w.path;
    const r = setRow(w.name, { tags, sub: where, title: where });
    const act = (fn) => async () => { await fn(); renderSettings(); };
    r.button('rename', act(() => renameWorkspace(w)));
    if (w.temp) {
      r.button('keep…', act(() => promoteWorkspace(w)));
      if (state.workspaces.list.length > 1) r.button('discard', act(() => discardWorkspace(w)), 'danger');
    } else {
      r.button('folder…', act(() => changeWorkspaceFolder(w)));
      if (state.workspaces.list.length > 1) r.button('remove', act(() => removeWorkspace(w)), 'danger');
    }
    wHost.appendChild(r.row);
  }

  // providers
  const pHost = $('#settings-providers');
  pHost.innerHTML = '';
  for (const p of state.providers) {
    const r = setRow(p.name, { sub: p.url, dot: p.color || '#888' });
    r.button('remove', async () => {
      if (!confirm('Remove provider "' + p.name + '"?')) return;
      // close every tab of this provider in every workspace
      for (const [tabId, en] of [...state.tabs]) if (en.providerId === p.id) destroyTabWebview(tabId);
      for (const v of Object.values(state.views)) {
        v.tabs = v.tabs.filter((t) => t.providerId !== p.id);
        if (v.active && !v.tabs.some((t) => t.id === v.active)) v.active = null;
      }
      state.providers = state.providers.filter((x) => x.id !== p.id);
      await tote.saveProviders(state.providers);
      saveViews();
      showWorkspaceViews();
      renderSettings();
    }, 'danger');
    pHost.appendChild(r.row);
  }

  // native apps
  const aHost = $('#settings-apps');
  aHost.innerHTML = '';
  for (const a of state.apps) {
    const r = setRow(a.name, { sub: a.path });
    r.button('remove', async () => {
      state.apps = await tote.removeApp(a.id);
      renderSettings();
    }, 'danger');
    aHost.appendChild(r.row);
  }
  if (!state.apps.length) aHost.appendChild(setRow('none yet', { sub: 'add one below' }).row);

  window.AgentCenter?.settings();
  // behavior + device toggles
  $('#set-bridge').checked = state.settings.bridgeDownloads !== false;
  $('#set-reader').checked = !!state.settings.terminalReader;
  // Keep-awake belongs to the machine on screen -- including another one, whose
  // agents are the ones that need it -- so it is read from that machine's host.
  $('#awake-who').textContent = state.device ? state.device.name : 'this machine';
  tote.deviceSettings().then((d) => { $('#set-awake').checked = d.keepAwake; }, () => {});
  $('#set-share').checked = state.settings.shareDevice === true;

  // cli agents: found / missing on the machine this space's terminals run on
  const cHost = $('#settings-clis');
  cHost.innerHTML = '';
  for (const p of state.profiles) {
    const r = setRow(p.name, { sub: p.command ? 'checking…' : 'your default shell' });
    if (p.command) {
      const key = state.workspaces.active + '|' + p.id;
      const known = state.cliAvail.has(key)
        ? Promise.resolve(state.cliAvail.get(key))
        : tote.checkCommand(p.command).then((f) => { state.cliAvail.set(key, f); return f; });
      known.then((found) => {
        const args = (p.args || []).join(' ');
        r.sub.textContent = found
          ? 'found · ' + p.command + (args ? ' ' + args : '')
          : 'missing' + (p.install ? ' — install with: ' + p.install : ' — "' + p.command + '" is not on PATH');
        if (found) {
          const ok = Object.assign(document.createElement('span'), { className: 'tag ok', textContent: 'ok' });
          r.row.insertBefore(ok, r.row.querySelector('button'));
        } else if (p.install) {
          const b = r.button('install', () => $('#btn-run-wizard').click(), 'primary');
          r.row.insertBefore(b, r.row.querySelector('button'));
        }
      }, () => { r.sub.textContent = 'could not check'; });
      const eb = r.button('edit args', async () => {
        const value = await askInput('Arguments for ' + p.name + ' (e.g. --yolo)', (p.args || []).join(' '), { allowEmpty: true });
        if (value === null) return;
        p.args = splitProfileArgs(value);
        state.cliAvail.clear();
        await tote.saveCliProfiles(state.profiles);
        renderSettings();
      });
      eb.title = 'Edit command-line arguments';
    }
    r.button('remove', async () => {
      if (!confirm('Remove profile "' + p.name + '"?')) return;
      state.profiles = state.profiles.filter((x) => x.id !== p.id);
      state.cliAvail.clear();
      await tote.saveCliProfiles(state.profiles);
      renderSettings();
    }, 'danger');
    cHost.appendChild(r.row);
  }

  tote.appVersion().then((v) => { $('#set-version').textContent = v; }, () => {});
  showSettingsSection(state.settingsSec || 'spaces');
}

// The Tailscale card and the device list, from the same discovery the device
// chip uses. The card states follow what `tailscale status` can tell us.
async function renderDevicesSection() {
  const st = $('#ts-st'), stateEl = $('#ts-state'), bd = $('#ts-bd'), acts = $('#ts-acts'), list = $('#dev-list');
  st.className = 'st warn';
  stateEl.textContent = 'checking…';
  bd.textContent = 'looking for the tailscale daemon…';
  acts.innerHTML = '';
  list.innerHTML = '';
  let res;
  try { res = await tote.devicesList(); } catch (e) { res = { devices: [], error: e.message }; }
  if (state.settingsSec !== 'devices') return;
  const act = (label, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = fn;
    acts.appendChild(b);
  };
  if (!res.self) {
    const err = res.error || 'tailscale is not reachable';
    const missing = /not found|ENOENT|no tailscale/i.test(err);
    st.className = 'st' + (missing ? '' : ' warn');
    stateEl.textContent = missing ? 'not installed' : 'not connected';
    bd.textContent = missing
      ? 'tailscale is how your machines recognize each other. install it, or skip — tote works single-machine too.'
      : err;
    act(missing ? 'install from tailscale.com' : 'open tailscale.com', () => tote.openExternal('https://tailscale.com/download'), 'primary');
    act('check again', renderDevicesSection);
    list.style.opacity = 0.35;
    return;
  }
  st.className = 'st ok';
  stateEl.textContent = 'connected';
  bd.textContent = '';
  bd.append('this device ');
  bd.appendChild(Object.assign(document.createElement('span'), {
    className: 'me', textContent: res.self.name + (res.self.ip4 ? ' · ' + res.self.ip4 : ''),
  }));
  bd.append('. your other devices are below; the sidebar\'s device chip switches between them.');
  act('check again', renderDevicesSection);
  list.style.opacity = 1;

  const sh = res.share || {};
  const me = setRow(res.self.name, {
    tags: [{ text: 'this machine', cls: 'you' }],
    sub: sh.on ? 'shared on ' + sh.address + ' · serves this window' : sh.error ? 'sharing failed: ' + sh.error : 'not shared · serves this window',
  });
  me.row.classList.add('devrow');
  me.row.appendChild(Object.assign(document.createElement('span'), { className: 'ip', textContent: res.self.ip4 || '' }));
  list.appendChild(me.row);
  for (const d of res.devices || []) {
    const r = setRow(d.name, { sub: (d.os ? d.os + ' · ' : '') + (DEVICE_STATE[d.state] || d.state || 'ready') });
    r.row.appendChild(Object.assign(document.createElement('span'), { className: 'ip', textContent: d.ip4 || '' }));
    if (d.state === 'ready') {
      r.button('open', () => {
        $('#btn-settings-close').click();
        switchDevice({ address: d.ip4, name: d.name });
      });
    }
    list.appendChild(r.row);
  }
  if (!(res.devices || []).length) {
    list.appendChild(Object.assign(document.createElement('div'), { className: 'note', textContent: 'No other devices of yours on this tailnet.' }));
  }
}

let settingsOpener;
function closeSettings() {
  $('#settings-modal').classList.add('hidden');
  const origin = settingsOpener;
  settingsOpener = null;
  (origin?.isConnected && origin.getClientRects().length && origin!==document.body && !origin.disabled
    ? origin : $('#btn-settings')).focus({preventScroll:true});
}
$('#btn-settings').onclick = () => {
  if ($('#settings-modal').classList.contains('hidden')) settingsOpener = document.activeElement;
  renderSettings();
  $('#settings-modal').classList.remove('hidden');
  $('#btn-settings-close').focus();
};
$('#btn-settings-close').onclick = closeSettings;
$('#btn-repo').onclick = () => tote.openExternal('https://github.com/yusufkaraaslan/tote');
$('#btn-open-config').onclick = () => tote.openConfigDir();

setupTextSizes();

$('#set-reader').onchange = async ({target}) => {
  const enabled = target.checked;
  target.disabled = true;
  try {
    const settings = {...await tote.getSettings(),terminalReader:enabled};
    await tote.saveSettings(settings);
    state.settings = settings;
    for (const slice of [state,...state.slices.values()])
      for (const {term} of slice.terms.values()) term.options.screenReaderMode = enabled;
  } catch (e) { target.checked = !enabled; toast(e.message,'error'); }
  finally { target.disabled = false; }
};

$('#set-bridge').onchange = async (e) => {
  state.settings.bridgeDownloads = e.target.checked;
  await tote.saveSettings(state.settings);
  toast('Downloads bridge ' + (e.target.checked ? 'enabled' : 'disabled') + '.', 'success');
};

$('#set-share').onchange = async (e) => {
  const value = e.target.checked;
  e.target.disabled = true;
  try {
    if (value) {
      let policy;
      try { policy = await tote.deviceAccess?.(); } catch {}
      if (policy?.suspended) throw Error('Check your recovered permissions and choose a default first.');
      const defaults = {blocked:'Blocked',observe:'Terminals only',full:'Full control'};
      if (!confirm('Share this computer with your own Tailscale devices?\n\n' +
          (policy ? 'Default access · ' + defaults[policy.defaultRole] + '. Individual rules below override the default.'
            : 'This older host gives all your devices full control.') +
          '\n\nFull control includes running commands and changing files. Review the access list before continuing.')) {
        e.target.checked = false;
        return;
      }
    }
    const settings = {...await tote.getSettings(),shareDevice:value};
    await tote.saveSettings(settings);
    state.settings = settings;
    toast(value ? 'Sharing enabled. Check the device list for connection status.' : 'This computer is no longer shared.', 'success');
    window.DevicePermissions?.refresh();
    renderDevicesSection();
  } catch (error) { e.target.checked = !value; toast(error.message,'error'); }
  finally { e.target.disabled = false; }
};

$('#set-awake').onchange = async (e) => {
  const who = state.device ? state.device.name : 'This machine';
  try {
    await tote.setKeepAwake(e.target.checked);
    toast(e.target.checked ? who + ' will not idle to sleep while Tote runs.' : 'Keep awake off for ' + who + '.', 'success');
  } catch (err) {
    e.target.checked = !e.target.checked;
    toast(err.message, 'error');
  }
};

$('#nw-add').onclick = async () => {
  if (await addWorkspace()) renderSettings();
};

$('#na-add').onclick = async () => {
  const name = $('#na-name').value.trim();
  if (!name) return;
  const list = await tote.addApp(name);
  if (list) {
    state.apps = list;
    $('#na-name').value = '';
    renderSettings();
  }
};

$('#np-add').onclick = async () => {
  const name = $('#np-name').value.trim();
  const url = $('#np-url').value.trim();
  if (!name || !/^https?:\/\//.test(url)) {
    toast('Give a name and a full https:// URL.', 'error');
    return;
  }
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36);
  state.providers.push({
    id,
    name,
    url,
    color: '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'),
  });
  $('#np-name').value = $('#np-url').value = '';
  await tote.saveProviders(state.providers);
  renderSettings();
};

$('#nc-add').onclick = async () => {
  const name = $('#nc-name').value.trim();
  const cmd = $('#nc-cmd').value.trim();
  const args = splitProfileArgs($('#nc-args').value);
  if (!name) return;
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36);
  state.profiles.push({ id, name, command: cmd, args });
  state.cliAvail.clear();
  $('#nc-name').value = $('#nc-cmd').value = $('#nc-args').value = '';
  await tote.saveCliProfiles(state.profiles);
  renderSettings();
};

/* ---------------- sidebar buttons ---------------- */
$('#btn-new-file').onclick = () => newFile('.');
$('#btn-new-folder').onclick = () => newFolder('.');
$('#btn-refresh').onclick = refreshTree;

/* ---------------- setup wizard ---------------- */
let wizStep = 0;
let wizTerm = null; // xterm instance used for installs
let wizTermPty = null; // pty id currently attached to wizTerm
let wizOnExit = null; // callback for the running install
let wizBuf = ''; // output of the current install run, for npm diagnostics

function openWizard() {
  renderWizardStep();
  $('#wizard-modal').classList.remove('hidden');
}
function closeWizard() {
  $('#wizard-modal').classList.add('hidden');
}

function renderWizardStep() {
  document.querySelectorAll('.wz-dot').forEach((d) => d.classList.toggle('active', +d.dataset.step === wizStep));
  document.querySelectorAll('.wz-page').forEach((p) => p.classList.toggle('hidden', +p.dataset.page !== wizStep));
  $('#wz-back').style.visibility = wizStep === 0 ? 'hidden' : 'visible';
  $('#wz-next').textContent = wizStep === 4 ? 'finish' : 'next';
  if (wizStep === 0) renderWzSystem();
  if (wizStep === 1) renderWzClis();
  if (wizStep === 2) renderWzConnections();
  if (wizStep === 3) renderWzSpaces();
}

function wzRow(host, label, status, sub, action) {
  const row = document.createElement('div');
  row.className = 'wz-row';
  const dot = document.createElement('span');
  dot.className = 'wz-status ' + status;
  const grow = document.createElement('span');
  grow.className = 'grow';
  grow.textContent = label;
  if (sub) {
    const s = document.createElement('span');
    s.className = 'sub';
    s.textContent = sub;
    grow.appendChild(s);
  }
  row.append(dot, grow);
  if (action) row.appendChild(action);
  host.appendChild(row);
}

async function renderWzSystem() {
  const host = $('#wz-system');
  host.innerHTML = '';
  const s = await tote.systemCheck();
  const rows = [
    ['Node.js', s.node ? 'v' + s.node : null, 'install Node 20+ from nodejs.org'],
    ['npm', s.npm ? 'v' + s.npm : null, 'ships with Node.js'],
    ['git', s.git, 'needed for project spaces and many agents'],
    ['terminal layer (node-pty)', s.pty.ok ? 'ok' : null, 'run: npm rebuild node-pty (needs build tools)'],
    ['home folder writable', s.homeWritable ? 'ok' : null, 'check permissions on your home directory'],
  ];
  for (const [label, val, hint] of rows) {
    wzRow(host, label, val ? 'ok' : 'bad', val || 'missing — ' + hint, null);
  }
}

async function renderWzClis() {
  const host = $('#wz-clis');
  host.innerHTML = '';
  for (const p of state.profiles) {
    if (p.id === 'shell') continue;
    const installed = await tote.checkCommand(p.command);
    const btn = document.createElement('button');
    if (installed) {
      btn.textContent = 'installed';
      btn.disabled = true;
    } else if (!p.install) {
      btn.textContent = 'runs via npx';
      btn.disabled = true;
    } else {
      btn.textContent = 'install';
      btn.onclick = () => runWizardInstall(p, btn);
    }
    wzRow(host, p.name, installed ? 'ok' : 'unknown', p.install || (p.command + ' ' + (p.args || []).join(' ')), btn);
  }
}

function ensureWizTerm() {
  if (wizTerm) {
    requestAnimationFrame(() => { try { wizTermFit && wizTermFit.fit(); } catch {} });
    return wizTerm;
  }
  wizTerm = new Terminal({
    fontSize: 12,
    fontFamily: '"SF Mono", Menlo, Consolas, monospace',
    theme: XTERM_THEME,
  });
  if (Fit) {
    wizTermFit = new Fit();
    wizTerm.loadAddon(wizTermFit);
  }
  wizTerm.open($('#wz-term'));
  setTimeout(() => { try { wizTermFit && wizTermFit.fit(); } catch {} }, 60);
  wizTerm.onData((d) => {
    if (wizTermPty) tote.ptyWrite(wizTermPty, d);
  });
  return wizTerm;
}
let wizTermFit = null;

// One install run in the wizard terminal; resolves with the run's output when
// the process exits, so the caller can look at what npm said.
function wizRunOnce(term, cmdline) {
  return new Promise((resolve, reject) => {
    term.writeln('\x1b[36m$ ' + cmdline + '\x1b[0m');
    tote.ptyRun(cmdline).then(({ id }) => {
      wizBuf = '';
      wizTermPty = id;
      wizOnExit = (ptyId) => {
        if (ptyId !== id) return;
        wizOnExit = null;
        wizTermPty = null;
        resolve(wizBuf);
      };
    }, reject);
  });
}

// Self-healing install: run the profile's install command, and when npm hits
// one of the two failures we can mend, mend it and re-run — each mend at most
// once, so the loop is bounded at three runs. Both detectors are npm-specific,
// so non-npm installers pass straight through.
async function runWizardInstall(profile, btn) {
  const term = ensureWizTerm();
  const note = (msg) => term.writeln('\x1b[33m' + msg + '\x1b[0m');
  btn.disabled = true;
  btn.textContent = 'installing…';
  try {
    let cmd = profile.install;
    let triedPrefix = false;
    let triedScripts = false;
    for (;;) {
      const out = await wizRunOnce(term, cmd);
      // A root-owned global prefix (distro npm) fails before anything installs.
      if (!triedPrefix && NpmFix.eacces(out)) {
        triedPrefix = true;
        const fix = await tote.fixNpmPrefix();
        if (fix.fixed) {
          note("npm's global folder isn't writable — set npm's prefix to " + fix.prefix + ' (in ~/.npmrc) and retrying.');
          continue;
        }
        note("npm's global folder isn't writable (" + fix.reason + ').');
        note('Fix once with: npm config set prefix ~/.local — then install again.');
        break;
      }
      // npm >= 12 blocks dependency install scripts, which silently skips
      // native builds; it names the exact flag that allows them.
      const pkgs = triedScripts ? null : NpmFix.blockedScripts(out);
      if (pkgs) {
        triedScripts = true;
        note('npm blocked install scripts for ' + pkgs + ' — re-running with them allowed.');
        cmd = profile.install + ' --allow-scripts=' + pkgs;
        continue;
      }
      break;
    }
  } catch (e) {
    term.writeln('\x1b[31m' + e.message + '\x1b[0m');
  }
  term.writeln('\x1b[90m[install process finished]\x1b[0m');
  const ok = await tote.checkCommand(profile.command);
  btn.textContent = ok ? 'installed' : 'install';
  btn.disabled = ok;
  if (!ok) term.writeln('\x1b[33m"' + profile.command + '" still not on PATH — check output above.\x1b[0m');
}

async function renderWzConnections() {
  const host = $('#wz-connections');
  host.innerHTML = '';

  const st = await tote.claudeStatus();
  const bindBtn = document.createElement('button');
  bindBtn.textContent = st.bound ? 're-bind to active workspace' : 'bind to active workspace';
  bindBtn.onclick = async () => {
    try {
      const r = await tote.bindClaude();
      toast(`Claude Desktop bound to "${r.workspace}" — restart Claude Desktop to apply.`, 'success');
      renderWzConnections();
      renderWzSnippet();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  wzRow(
    host,
    'Claude Desktop (MCP filesystem)',
    st.bound ? 'ok' : 'unknown',
    st.bound
      ? 'bound to ' + st.boundTo
      : st.configExists
        ? 'config found, workspace not bound yet'
        : 'no config yet — binding creates it',
    bindBtn,
  );

  renderWzSnippet();
}

async function renderWzSnippet() {
  $('#wz-snippet').value = await tote.mcpSnippet();
}

function renderWzSpaces() {
  const host = $('#wz-spaces');
  host.innerHTML = '';
  for (const w of state.workspaces.list) {
    const isActive = w.id === state.workspaces.active;
    wzRow(host, w.name, isActive ? 'ok' : 'unknown', w.path + (isActive ? ' (active)' : ''), null);
  }
}

$('#wz-copy-snippet').onclick = () => {
  tote.writeClipboardText($('#wz-snippet').value);
  toast('MCP snippet copied.', 'success');
};

$('#wz-add-space').onclick = async () => {
  const name = await askInput('New workspace name (e.g. nexus-core)');
  if (!name) return;
  const res = await tote.addWorkspace(name);
  if (res) {
    state.workspaces = res;
    renderWorkspaceSwitcher();
    refreshTree();
    renderWzSpaces();
  }
};

$('#wz-recheck').onclick = renderWzSystem;

$('#wz-next').onclick = async () => {
  if (wizStep < 4) {
    wizStep++;
    renderWizardStep();
    return;
  }
  state.settings.setupDone = $('#wz-dont-show').checked;
  await tote.saveSettings(state.settings);
  closeWizard();
};
$('#wz-back').onclick = () => {
  if (wizStep > 0) {
    wizStep--;
    renderWizardStep();
  }
};
document.querySelectorAll('.wz-dot').forEach((d) => {
  d.onclick = () => {
    wizStep = +d.dataset.step;
    renderWizardStep();
  };
});
$('#btn-run-wizard').onclick = () => {
  $('#settings-modal').classList.add('hidden');
  wizStep = 0;
  openWizard();
};

/* ---------------- events from main ---------------- */
// Tree, registry and views events matter only for the device on screen: a
// hidden device is re-read when it comes back (catchUpSlice).
const onScreen = (dev) => keyOf(dev) === state.deviceKey;
tote.onWorkspaceChanged((dev) => { if (onScreen(dev)) { refreshTree(); recheckDocs(); } });
tote.onWorkspacesChanged((dev) => { if (onScreen(dev)) onSpacesChanged(); });
tote.onViewsChanged((_views, dev) => { layoutSyncs.get(keyOf(dev))?.refresh(); });

/* Another window changed the space registry: a space added, renamed,
 * re-pointed, reordered -- or removed, in which case the host has already
 * moved this window to another space, and listing is how we find out. */
async function onSpacesChanged() {
  const key = state.deviceKey, was = activeWorkspace();
  const updated = await tote.listWorkspaces();
  if (state.deviceKey !== key) return;
  state.workspaces = updated;
  renderWorkspaceSwitcher();
  if (state.workspaces.active !== was?.id || activeWorkspace()?.path !== was?.path ||
      activeWorkspace()?.rootVersion !== was?.rootVersion) {
    showWorkspaceViews();
    await refreshTree();
  }
}

/* Apply the controller's accepted state without replacing pane elements.
 * Sessions are re-listed FIRST -- a term leaf for a terminal the other window
 * just started would otherwise be pruned here as unknown, and the next save
 * from this window would delete it from theirs. Then every instance that no
 * longer exists anywhere is torn down, the way closePane would have. */
async function reconcileViews(key) {
  if (key !== state.deviceKey) return;
  const ticket = (layoutRenders.get(key) || 0) + 1;
  layoutRenders.set(key, ticket);
  await refreshSessions();
  if (key !== state.deviceKey || ticket !== layoutRenders.get(key)) return;
  const before = renderedViews.get(key) || {};
  const tabs = new Set(), docs = new Map(), terms = new Set();
  for (const V of Object.values(state.views)) {
    for (const t of V.tabs || []) tabs.add(t.id);
    for (const d of V.docs || []) docs.set(d.id, d);
    for (const g of groupsOf(V)) {
      for (const lf of T.leaves(g.tree)) if (lf.kind === 'term') terms.add(lf.ref);
    }
  }
  for (const id of [...state.tabs.keys()]) {
    if (!tabs.has(id)) { destroyPaneEl(paneKey({ kind: 'web', ref: id }, key)); destroyTabWebview(id); }
  }
  window.SessionContinuity?.cleanup(key,terms);
  for (const [sid] of [...state.terms]) {
    if (!terms.has(sid)) { tote.ptyDetach(sid); forgetTermPane(sid); }
  }
  const oldDocs = new Map();
  for (const V of Object.values(before || {})) for (const d of V.docs || []) oldDocs.set(d.id, d);
  for (const id of [...state.docs.keys()]) {
    const d = docs.get(id);
    if (!d) { destroyPaneEl(paneKey({kind:'doc',ref:id})); state.docs.delete(id); continue; }
    const was = oldDocs.get(id);
    if (state.docs.get(id).path !== d.path) loadDoc(id);          // retargeted over there
    else if (was && was.mode !== d.mode) renderDocBody(id);       // src/view flipped
  }
  applyTiles();
  renderGroupBar();
  renderedViews.set(key, JSON.parse(JSON.stringify(state.views)));
}
// Let the activating click establish its target before repairing pane focus.
// Webview focus crosses processes: starting it during activation can otherwise
// arrive after a click on the local service input and steal its focus back.
tote.onWindowFocus(() => requestAnimationFrame(() => {
  if ($('#agent-inbox').hidden && !document.querySelector('dialog[open]') && $('#settings-modal').classList.contains('hidden'))
    focusActivePaneContent({claim:true});
}));
// A pane key pressed inside a web page, caught by main before the page saw it:
// replay it through the same keydown listener as any other keystroke.
tote.onWindowKey((k) => dispatchEvent(new KeyboardEvent('keydown', k)));
tote.onRemoteState((info, dev) => {
  const S = sliceFor(dev);
  if (S === state) onRemoteState(info);
  else if (S) S.remote[info.id] = info;
});

tote.onDownloadDone((m) => {
  if (m.state === 'completed') {
    toast(`${m.provider} → ${m.filename} saved to ${m.workspace}/inbox/${m.providerId}/`, 'success');
  } else {
    toast(`${m.provider}: ${m.filename} — ${m.state}`, 'error');
  }
  refreshTree();
});

/* ---------------- boot ---------------- */
const viewerReady = (async function init() {
  const avail = await tote.ptyAvailable();
  if (!avail.ok) {
    toast('node-pty unavailable - terminals disabled. Rebuild with: npm rebuild node-pty', 'error');
  }
  state.providers = await tote.getProviders();
  state.apps = await tote.listApps();
  state.settings = await tote.getSettings();
  await window.SessionContinuity?.boot();
  // A reload while showing another machine comes back up showing it: main
  // still routes this window there.
  state.device = await tote.deviceCurrent();
  state.deviceKey = state.device ? state.device.key : LOCAL;
  if (state.device && !state.device.up) state.deviceDown = true;
  renderDeviceChip();
  await loadHostState();
  window.AgentCenter?.start();
  window.SessionContinuity?.ready();
  renderOfflineBanner();
  if (state.settings.setupDone === false) {
    wizStep = 0;
    openWizard();
  }
})();
