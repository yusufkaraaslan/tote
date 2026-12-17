import { version } from '../package.json';
import { Terminal } from '@xterm/xterm';
import { App } from '@capacitor/app';
import { renderTerminalReading, TERMINAL_THEME } from './reading.js';
import { attachTerminalTouch } from './terminalTouch.js';
import { createRecovery } from './draftRecovery.js';
import { createPhoneChrome } from './phoneChrome.js';
import { createNavigation } from './navigation.js';
import { createIncoming } from './incoming.js';
import { createFileBrowser } from './files.js';
import { createPermissionChoice } from './permissionChoice.js';
import { createInbox, requestLabel } from './inbox.js';
import SessionName from '../../src/shared/sessionName.js';
import { ComputerSearch } from './discovery.js';
import { DeviceClient } from './client.js';
import FileTransfer from '../../src/shared/fileTransfer.js';
import { createAlerts } from './alerts.js';
import { Alerts, Files, Share, Drafts, Native, Updater, Speech, Discovery, Browser, initNative, socketFactory } from './native.js';
import { webUrl } from './web.js';
import RemoteWeb from '../../src/renderer/remoteWeb.js';
import { tailnetAddress, portNumber, workspaceGroups, chooseSelection, draftKey, leaves } from './model.js';
import SessionPanel from '../../src/shared/sessionPanel.js';
import TaskBoard from '../../src/shared/taskBoard.js';
import TaskModel from '../../src/shared/tasks.js';
import Activity from '../../src/shared/inbox.js';
import Finder from '../../src/shared/finder.js';
import Search from '../../src/shared/search.js';
import Clipboard from '../../src/renderer/termclipboard.js';
import Review from '../../src/shared/review.js';
import Updates from '../../src/shared/updates.js';
import lockUpdateEditing from '../../src/shared/updateLock.js';
import Diagnostics from '../../src/shared/diagnostics.js';
import TermStream from '../../src/renderer/termstream.js';

let webProviders = [], sharedPane;
const providerFor = id => webProviders.find(p => p.id === id);
const diagnosticLog = Diagnostics.createLog(), diagnosticCache = new Map(), hostVersions = new Map();
const $ = id => document.getElementById(id);
$('build-version').textContent = 'Android ' + version;
const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { notify('Phone storage is full. Preferences could not be saved.'); } };
let devices = load('tote.devices', []), selectedDevice = null, client = null;
let spaces = [];
let wsId = null, views = {}, sessions = [], groups = [], group = null, pane = null;
let selection = load('tote.selection', {}), drafts = new Map();
const sending = new Set(); // The host receives only explicitly submitted messages.
const closing = new Set();
const accessPending = new Set();
let sizeController = null, observationConfirmed = false, restricted = false;
const closedTerminals = new Set(load('tote.closedTerminals', []));
const hiddenTerminals = new Map();
const hiddenKey = (device,space,sid,run) => JSON.stringify([device,space,sid,run || '']);
const hereHidden = () => [...hiddenTerminals.values()].filter(t=>t.device===selectedDevice?.id && t.space===wsId);
let spaceEpoch = 0;
let connectionEpoch = 0, paneEpoch = 0, refreshEpoch = 0, reconnectTimer, retry = 0, paused = false, busy = false, attached = null;
let lastOutputTop = 0, lastReadingEnd = 0, readingTimer, unreadLines = 0, pendingReading = false;
let wrapped = load('tote.wrapText', true);
let alternateScreen = false, fitGrid = load('tote.fitGrid', true);
const reading = () => wrapped && !alternateScreen;
const terminalFont = 13;
let hostSizeSync = false;
let term = null, termStream = null, terminalSession = null, ready = false, polling, refreshTimer, messageTimer;
let discoveryInitialized = false, scanning = false, pendingProbes = 0, activeScan = null, discoveryTimer;
const availability = new Map();
const incoming = createIncoming({native:Share,socketFactory,devices:()=>devices,active:()=>!paused,notify});
const inbox = createInbox(openDevice);
let watchSupported = false, watchTimer;
const alerts = createAlerts({
  native:Alerts,load,save,active:()=>!paused,
  open:(deviceId,intent)=>{
    const show = () => {
      const active = document.querySelector('dialog[open]');
      if (active) { active.addEventListener('close',show,{once:true}); return; }
      const device = devices.find(d=>d.id===deviceId);
      if (!device || paused) return;
      navigation.close();
      cancelVoice();
      if (deviceId===selectedDevice?.id && wsId===intent.wsId && attached===intent.id &&
          pane?.session?.runId===intent.runId && pane.session.attention?.id===intent.attentionId)
        return refresh().catch(error=>notify(error.message));
      openDevice(device,intent);
    };
    show();
  },
  changed:renderAlerts,
});
function renderAlerts() {
  const {enabled,denied,supported,watch} = alerts.status();
  $('alerts-on').checked = enabled;
  $('alerts-status').textContent = !supported ? 'Notifications are unavailable on this viewer.' :
    denied ? 'Notifications are blocked. The Inbox still works.' : !enabled ? 'Alerts are off.' :
    watch ? 'Private alerts are on.' : 'Alerts are on while Tote is active.';
  $('alerts-settings').hidden = !denied;
  $('background-checks').hidden = !enabled;
  const target = devices.find(d=>d.id===watch?.device);
  const canStart = enabled && selectedDevice && ready && watchSupported && !restricted;
  const left = watch && Math.max(1,Math.ceil((watch.until-Date.now())/60000));
  $('watch-info').textContent = watch ? 'Checking '+(target?.name||'one computer')+' for up to '+left+' more min. Android may delay checks.' :
    !selectedDevice || !ready ? 'Connect to a computer to check for alerts while Tote is in the background.' :
    restricted ? 'Background checks require full device access.' :
    !watchSupported ? 'This computer needs an updated background host. You can keep using alerts while Tote is open.' :
    'Check '+selectedDevice.name+' about every 30 seconds when you leave Tote. Android may delay checks. Stop anytime from the notification.';
  $('watch-toggle').hidden = !watch && !canStart;
  $('watch-toggle').textContent = watch ? 'Stop checking' : 'Check for 1 hour';
  const current = selectedDevice && pane?.kind==='term' && pane.session?.runId;
  $('alerts-mute').hidden = !current;
  if (current) {
    $('alerts-mute').dataset.run = current;
    $('alerts-mute').textContent = (alerts.mutedRun(current) ? 'Unmute ' : 'Mute ')+pane.title+' on this phone';
  }
}
$('open-alerts').onclick = $('home-alerts').onclick = () => {
  renderAlerts();
  $('watch-error').hidden = true;
  $('phone-alerts').showModal();
  alerts.refresh().catch(()=>{});
  clearInterval(watchTimer);
  watchTimer = setInterval(()=>{ if (!paused) alerts.refresh().catch(()=>{}); },30000);
};
$('phone-alerts').onclose = ()=>clearInterval(watchTimer);
$('watch-toggle').onclick = async()=>{
  const button = $('watch-toggle');
  button.disabled=true;
  $('watch-error').hidden=true;
  try {
    if (alerts.status().watch) await alerts.stop();
    else if (watchSupported && ready && !restricted && selectedDevice) await alerts.start(selectedDevice);
  } catch (error) {
    $('watch-error').textContent = error.message;
    $('watch-error').hidden=false;
  } finally { button.disabled=false; renderAlerts(); }
};
$('alerts-close').onclick = ()=>$('phone-alerts').close();
$('alerts-on').onchange = async()=>{
  const input = $('alerts-on');
  input.disabled = true;
  try { await alerts.toggle(input.checked); }
  finally { input.disabled = false;renderAlerts(); }
};
$('alerts-settings').onclick = ()=>Alerts.settings().catch(e=>notify(e.message));
$('alerts-mute').onclick = ()=>{
  if (pane?.session?.runId===$('alerts-mute').dataset.run) alerts.mute(pane.session.runId);
  renderAlerts();
};
let inboxIntent = null, requestPending = false;
const search = new ComputerSearch({ socketFactory,
  onVerified: ({inbox:preview,...found}) => {
    const previous = devices.find(d => d.address === found.address && d.port === found.port);
    const device = { ...found, id:previous?.id || crypto.randomUUID() };
    devices = [...devices.filter(d => d.id !== device.id), device];
    inbox.verified(device,preview);
    alerts.observe(device,preview?.sessions,preview?.partial);
    availability.set(device.id, 'Ready'); save('tote.devices', devices); renderDevices(); discoveryStatus();
  },
  onUnavailable: candidate => {
    const old = devices.find(d => d.address === candidate.address && d.port === candidate.port);
    if (old) { inbox.unavailable(old.id); availability.set(old.id, 'Unavailable · check Tailscale and sharing'); renderDevices(); }
  },
  onProgress: pending => { pendingProbes = pending; discoveryStatus(); },
});
function discoveryStatus() {
  const readyCount = devices.filter(d => availability.get(d.id) === 'Ready').length;
  $('discovery-status').textContent = scanning || pendingProbes
    ? 'Finding your computers…'
    : readyCount ? readyCount + (readyCount === 1 ? ' computer ready. Tap to connect.' : ' computers ready. Tap to connect.')
    : devices.length ? 'No computers reachable right now. Check Tailscale and desktop sharing.'
    : 'No computers found yet. Check the steps below, then tap Find.';
  $('scan').disabled = scanning;
}
async function findComputers() {
  clearTimeout(discoveryTimer);
  if (!discoveryInitialized || paused || selectedDevice) return;
  Native.diagnostics().then(info => {
    $('open-tailscale').hidden = info.tailscaleInstalled === false;
    $('network-help').textContent = info.tailscaleInstalled === false
      ? 'Install Tailscale on this phone, then connect with the same account as your computer.'
      : info.tailnetActive === false ? 'No Tailscale connection detected. Open Tailscale and connect this phone.'
      : '';
  }).catch(() => { $('network-help').textContent = 'Check the Tailscale connection on this phone.'; });
  activeScan = null; await Discovery.stop().catch(() => {});
  if (paused || selectedDevice) return;
  activeScan = crypto.randomUUID(); search.reset(); availability.clear(); scanning = true; discoveryStatus();
  for (const device of devices) { availability.set(device.id, 'Checking…'); search.add(device); }
  renderDevices();
  try { await Discovery.start({ id:activeScan }); }
  catch (e) { scanning = false; discoveryStatus(); notify(e.message); }
}
function stopSearch() { clearTimeout(discoveryTimer); activeScan = null; scanning = false; search.reset(); if (discoveryInitialized) Discovery.stop().catch(() => {}); discoveryStatus(); }
async function learnComputers(c) {
  try {
    const peers = await c.call('device:peers');
    if (c !== client || !Array.isArray(peers)) return;
    for (const peer of peers.slice(0,64)) search.add(peer);
  } catch { /* Older hosts can still serve terminals without peer discovery. */ }
}
$('scan').onclick = findComputers;
$('open-tailscale').onclick = () => Discovery.openTailscale().catch(e => notify(e.message));
const selectionKey = () => JSON.stringify([selectedDevice?.id, wsId]);
const inputKey = () => draftKey(selectedDevice?.id, wsId, pane?.ref || pane?.id);
function notify(message) {
  diagnosticLog.add('terminal', message);
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => $('notice').hidden = true, 6500);
}
function banner(message) { $('connection-banner').textContent = message; $('connection-banner').hidden = !message; }
const recovery = createRecovery(Drafts, {notice:notify, changed:renderDraftCount});
function rememberDraft() {
  if (!selectedDevice || pane?.kind !== 'term') return;
  const key = inputKey(), text = $('draft').value;
  if (text) drafts.set(key, text); else drafts.delete(key);
  const current = recovery.active(key);
  recovery.edit(key,text,{
    label:[pane.title,spaces.find(w => w.id === wsId)?.name,selectedDevice.name].filter(Boolean).join(' · '),
    run:pane.session?.runId || current?.run || '', uncertain:current?.uncertain && current.text === text || false,
  });
  renderDraftCount();
}
const permissionChoice = createPermissionChoice({refresh, notice:notify, sending, controls});
const chrome = createPhoneChrome({key:inputKey, onInput:() => { rememberDraft(); controls(); }});
function fitDraft() {
  const d = $('draft'), follow = followingOutput();
  d.style.height = '48px';
  d.style.height = Math.min(140, Math.max(48, d.scrollHeight + 2)) + 'px';
  if (follow && !pendingReading) revealOutput();
}
function observerKey() { return 'tote.observe.' + inputKey(); }
function inputBlocked() { return restricted || sessionStorage.getItem(observerKey()) === 'observe' || accessPending.has(inputKey()); }
function terminalWritable() {
  return ready && !busy && pane?.kind === 'term' && pane.session?.alive && attached === pane.ref &&
    !inputBlocked() && !closing.has(inputKey());
}
function renderAccess() {
  const observing = restricted || sessionStorage.getItem(observerKey()) === 'observe';
  const supported = pane?.session?.accessControl === true;
  const label = $('terminal-access');
  label.hidden = !supported && !observing;
  const where = sizeController === 'this-viewer' ? 'size here'
    : sizeController === 'another-viewer' ? 'size elsewhere' : 'size unclaimed';
  const access = observing ? (observationConfirmed ? 'Read-only' : 'Input paused') : 'Shared input';
  label.textContent = observing && !supported ? 'Input paused · older host' : access + ' · ' + where;
  $('observe').hidden = restricted || !supported || (observing && observationConfirmed);
  $('take-control').hidden = restricted || !observing && (!supported || sizeController === 'this-viewer');
  $('take-control').querySelector('span').textContent = !supported && observing ? 'Enable input on this viewer' : 'Take control';
  $('observe').disabled = $('take-control').disabled = !ready || busy || attached !== pane?.ref || accessPending.has(inputKey());
}
function controls() {
  renderAccess();
  const request = pane?.kind === 'term' && pane.session;
  $('name-session').hidden = restricted || !request?.profileTitle || !request.alive || request.kind !== 'agent';
  $('name-session').disabled = !ready || busy || inputBlocked() || attached !== pane?.ref;
  $('request-action').hidden = restricted || !request?.confirmedInput || !!(request.kind && request.kind !== 'agent');
  $('request-action').disabled = !ready || busy || inputBlocked() || requestPending;
  $('request-action').querySelector('span').textContent = request?.attention ? 'Acknowledge' : 'Mark for review';
  $('request-status').hidden = $('request-action').hidden;
  const menu = request?.alive && request.permission;
  $('request-status').textContent = menu ? (menu.sentAt ? 'Awaiting agent' : 'Permission requested') : request ? requestLabel(request) : '';
  const writable = terminalWritable();
  const enabled = writable && !sending.has(inputKey());
  $('send').disabled = !enabled || !!menu || !$('draft').value.trim();
  $('open-keys').hidden = restricted || !request?.alive || !!menu;
  $('codex-keys').hidden = request?.profileId !== 'codex';
  $('open-keys').disabled = $('all-keys').disabled = !enabled || !!menu;
  document.querySelectorAll('[data-key]').forEach(b => b.disabled = !enabled || !!menu);
  permissionChoice.render(menu && !restricted ? {
    client, key:inputKey(), writable:enabled, sent:!!menu.sentAt,
    request:{id:pane.ref, wsId, runId:request.runId, permissionId:menu.id, attentionId:request.attention?.id ?? null},
  } : null);
  $('find').disabled = !ready || busy || (restricted && (pane?.kind !== 'term' || !term));
  $('sessions').disabled = $('tasks').disabled = $('changes').disabled = !ready || busy || restricted;
  $('new-terminal').disabled = restricted || busy || !ready; $('fit').disabled = !writable;
  $('reading-mode').hidden = !request?.alive;
  $('fit').hidden = restricted || !request?.alive;
  for (const id of ['close-terminal', 'close-terminal-menu']) {
    $(id).hidden = restricted || pane?.kind !== 'term';
    $(id).disabled = busy || !ready || (pane?.session && inputBlocked()) || closing.has(inputKey()) || sending.has(inputKey());
  }
  $('hide-terminal').hidden = pane?.kind !== 'term' || !pane?.session?.alive;
  $('hide-terminal').disabled = busy || !ready || closing.has(inputKey()) || sending.has(inputKey());
  const hidden = hereHidden();
  $('show-hidden').querySelector('span').textContent = 'Hidden terminals ('+hidden.length+')';
  $('show-hidden').hidden = !hidden.length;
  $('show-hidden').disabled = busy || !ready;
  $('mic').disabled = restricted || pane?.kind !== 'term'; $('draft').disabled = restricted || pane?.kind !== 'term';
  renderNavigation();
  fitDraft();
}
function options(id, values, selected) {
  const el = $(id);
  const unchanged = el.options.length === values.length && values.every((v, i) =>
    el.options[i].value === v.id && el.options[i].textContent === (v.name || v.title));
  if (!unchanged) el.replaceChildren(...values.map(v => {
    const o = document.createElement('option'); o.value = v.id; o.textContent = v.name || v.title; return o;
  }));
  if (selected != null && el.value !== selected) el.value = selected;
}
function renderDevices() {
  incoming.refreshDevices();
  inbox.render(devices);
  $('devices').replaceChildren();
  for (const d of devices) {
    const row = document.createElement('div'); row.className = 'device-row';
    const button = document.createElement('button'); button.className = 'connect'; button.textContent = d.name;
    if (selection.lastDevice === d.id) {
      const badge = document.createElement('span'); badge.className = 'resume-device'; badge.textContent = 'Continue'; button.append(badge);
    }
    const sub = document.createElement('small'); sub.textContent = availability.get(d.id) || 'Remembered computer'; button.append(sub); button.onclick = () => openDevice(d);
    const remove = document.createElement('button'); remove.className = 'remove'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remove ' + d.name);
    remove.onclick = async () => {
      if (recovery.status().enabled) {
        if (!confirm('Remove “' + d.name + '” and delete its protected drafts from this phone?')) return;
        try { await recovery.removeDevice(d.id); } catch { return; }
        for (const key of drafts.keys()) if (JSON.parse(key)[0] === d.id) drafts.delete(key);
      }
      alerts.remove(d.id);
      devices = devices.filter(x => x.id !== d.id);
      for (const [key,entry] of hiddenTerminals) if (entry.device===d.id) hiddenTerminals.delete(key);
      save('tote.devices',devices);
      renderDevices(); renderDraftCount();
    };
    row.append(button, remove); $('devices').append(row);
  }
}
$('add-device').onsubmit = e => {
  e.preventDefault();
  try {
    const address = tailnetAddress($('device-address').value), port = portNumber($('device-port').value);
    const existing = devices.find(d => d.address === address && d.port === port);
    const device = { id: existing?.id || crypto.randomUUID(), name: $('device-name').value.trim() || address, address, port };
    devices = [...devices.filter(d => d.id !== device.id), device]; save('tote.devices', devices); renderDevices(); openDevice(device);
  } catch (e) { notify(e.message); }
};
function stopConnection() {
  sessionPanel?.dialog.close();
  chrome.dismiss();
  resetReading();
  fileBrowser.close();
  sharedPane?.dispose(); sharedPane = null; webProviders = [];
  connectionEpoch++; spaceEpoch++; refreshEpoch++; paneEpoch++; clearTimeout(reconnectTimer); clearInterval(polling);
  watchSupported = false;
  const old = client; client = null; ready = false; busy = false; attached = null; old?.close(); controls();
}
function openDevice(device, intent = null) {
  inboxIntent = intent;
  setRestricted(false);
  $('version-notice').hidden = true;
  stopSearch(); rememberDraft(); stopConnection(); selectedDevice = device; wsId = null; group = null; pane = null; retry = 0;
  terminalSession = null; $('draft').value = ''; $('terminal-scroll').hidden = true; $('file-view').hidden = true; $('composer').hidden = true; $('keys').hidden = true;
  spaces = []; groups = []; renderNavigation(); showEmpty('Connecting to ' + device.name + '…');
  $('home').hidden = true; $('workspace').hidden = false; $('device-label').textContent = device.name;
  connect();
}
function setRestricted(value) {
  restricted = value;
  $('workspace').classList.toggle('restricted',restricted);
  for (const id of ['files','changes','tasks','sessions','fit','open-web','new-terminal']) $(id).hidden = restricted;
}
async function connect() {
  if (!selectedDevice || paused) return;
  const restoreFiles = pane?.id === '_files' ? wsId : null;
  if (!inboxIntent && pane?.kind === 'term' && pane.session?.runId) {
    inboxIntent = {id:pane.ref,wsId,runId:pane.session.runId};
  }
  stopConnection(); const epoch = connectionEpoch; const device = selectedDevice;
  let connectedAt = 0;
  banner(retry ? 'Reconnecting… Your sessions are still on the computer.' : 'Connecting…');
  const c = client = new DeviceClient({ socketFactory,
    onEvent: (event, payload) => { if (client === c) return hostEvent(event, payload); },
    onClose: error => {
      if (client !== c) return;
      if (connectedAt && Date.now() - connectedAt >= 30000) retry = 0;
      diagnosticLog.add('connection', error);
      ready = false; attached = null; controls(); renderAlerts(); clearInterval(polling); banner(error.message);
      scheduleReconnect();
    },
  });
  try {
    const hello = await c.connect(device.address, device.port);
    if (epoch !== connectionEpoch) return;
    setRestricted(hello.readOnly === true);
    watchSupported = !restricted && hello.alertWatch===1;
    $('version-notice').textContent = Updates.peer(hello, version).message;
    $('version-notice').hidden = !$('version-notice').textContent;
    hostVersions.set(device.id, Diagnostics.report({host:{version:hello.tote}}).host.version);
    const catalog = await c.call('web:providers').catch(() => []);
    if (epoch !== connectionEpoch) return;
    webProviders = Array.isArray(catalog) ? catalog : [];
    ready = true; connectedAt = Date.now(); await refresh(true);
    if (epoch===connectionEpoch) renderAlerts();
    if (epoch !== connectionEpoch) return;
    if (!restricted && restoreFiles && wsId === restoreFiles) {
      await showPane({id:'_files',kind:'files',title:'Files'});
      if (epoch !== connectionEpoch) return;
    }
    banner(''); controls(); learnComputers(c); polling = setInterval(() => refresh().catch(e => notify(e.message)), 10000);
  } catch (e) { if (epoch === connectionEpoch) { banner(e.message); scheduleReconnect(); } }
}
function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  if (paused || !selectedDevice) return;
  reconnectTimer = setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(retry++, 4)));
}
async function refresh(forceAttach = false) {
  const c = client, epoch = connectionEpoch;
  if (!c?.ready || busy) return;
  const rev = ++refreshEpoch;
  const [registry, nextViews, nextSessions] = await Promise.all([c.call('workspaces:list'), c.call('views:get'), c.call('pty:list')]);
  if (epoch !== connectionEpoch || rev !== refreshEpoch) return;
  views = nextViews || {}; sessions = nextSessions || [];
  alerts.observe(selectedDevice,sessions);
  const preferred = inboxIntent?.wsId || selection[JSON.stringify([selectedDevice.id, 'space'])];
  if (inboxIntent && !registry.list.some(w => w.id === preferred)) return staleSession();
  const nextWs = registry.list.find(w => w.id === wsId)?.id || registry.list.find(w => w.id === preferred)?.id || registry.active;
  spaces = registry.list;
  if (nextWs !== wsId || forceAttach) { await changeSpace(nextWs, forceAttach); return; }
  await renderGroups(forceAttach);
}
async function changeSpace(id, force = false) {
  if (!client?.ready) return;
  fileBrowser.close();
  rememberDraft(); refreshEpoch++; paneEpoch++; const token = ++spaceEpoch, c = client, epoch = connectionEpoch; busy = true; controls();
  $('terminal-scroll').hidden = true; $('file-view').hidden = true; $('composer').hidden = true; $('keys').hidden = true;
  showEmpty('Loading workspace…');
  try {
    if (attached) { const old = attached; attached = null; await c.call('pty:detach', [{ id: old }]); }
    if (epoch !== connectionEpoch || token !== spaceEpoch) return;
    await c.call('workspaces:setActive', [id]);
    if (epoch !== connectionEpoch || token !== spaceEpoch) return;
    const [nextViews, nextSessions] = await Promise.all([c.call('views:get'), c.call('pty:list')]);
    if (epoch !== connectionEpoch || token !== spaceEpoch) return;
    views = nextViews || {}; sessions = nextSessions || [];
    wsId = id; selection.lastDevice = selectedDevice.id; selection[JSON.stringify([selectedDevice.id, 'space'])] = id; save('tote.selection', selection);
    group = null; pane = null; await renderGroups(true);
  } finally { if (epoch === connectionEpoch && token === spaceEpoch) { busy = false; controls(); } }
}
function staleSession() {
  home();
  notify('This session changed. Choose a session from the refreshed Inbox.');
}
async function renderGroups(force = false) {
  if (!force && pane?.id === '_files') return;
  groups = workspaceGroups(views[wsId], sessions, wsId);
  if (inboxIntent) {
    closedTerminals.delete(draftKey(selectedDevice.id,wsId,inboxIntent.id));
    hiddenTerminals.delete(hiddenKey(selectedDevice.id,wsId,inboxIntent.id,inboxIntent.runId));
  }
  for (const hidden of hereHidden()) {
    if (!sessions.some(s=>s.id===hidden.sid && s.wsId===wsId && s.runId===hidden.runId)) hiddenTerminals.delete(hidden.key);
  }
  for (const g of groups) g.panes = g.panes.filter(p => p.kind !== 'term' ||
    (!hiddenTerminals.has(hiddenKey(selectedDevice.id,wsId,p.ref,p.session?.runId)) &&
      (p.session?.alive || !closedTerminals.has(draftKey(selectedDevice.id,wsId,p.ref)))));
  for (const g of groups) for (const p of g.panes) if (p.kind === 'web') p.title = providerFor(p.providerId)?.name || p.providerId || 'Web tab';
  const saved = selection[selectionKey()] || {};
  if (inboxIntent) {
    const matches = p => p.kind === 'term' && p.ref === inboxIntent.id && p.session?.runId === inboxIntent.runId;
    group = groups.find(g => g.panes.some(matches));
    if (!group || wsId !== inboxIntent.wsId || (inboxIntent.attentionId &&
        group.panes.find(matches)?.session?.attention?.id!==inboxIntent.attentionId)) return staleSession();
    const intended = group.panes.find(matches);
    await showPane(intended);
    if (pane?.session?.runId === intended.session.runId) inboxIntent = null;
    return;
  }
  const chosen = chooseSelection(groups, group?.id || saved.group || views[wsId]?.activeGroup, pane?.id || saved.pane, force);
  if (pane?.kind === 'term' && pane.session?.runId && chosen.pane?.ref === pane.ref &&
      chosen.pane?.session && pane.session.runId !== chosen.pane.session.runId) return staleSession();
  group = chosen.group;
  if (force || chosen.pane?.id !== pane?.id || chosen.pane?.ref !== pane?.ref || (chosen.pane?.kind === 'term' && !chosen.pane.unavailable && attached !== chosen.pane.ref)) await showPane(chosen.pane);
  else { pane = chosen.pane; if (!hostSizeSync && pane?.session && termStream) termStream.write({ data:'', cols:pane.session.cols, rows:pane.session.rows }); controls(); }
}
const navigation = createNavigation({
  onSpace: id => changeSpace(id).catch(e => notify(e.message)),
  onGroup: id => changeGroup(id).catch(e => notify(e.message)),
  onPane: id => showPane(group?.panes.find(p => p.id === id)).catch(e => notify(e.message)),
});
function renderNavigation() {
  chrome.render({title:pane?.title, group:group?.name, workspace:spaces.find(w => w.id === wsId)?.name || 'Connecting…',
    computer:selectedDevice?.name, kind:pane?.kind, observing:inputBlocked(), ready:ready && !busy,
    attention:pane?.session?.permission || pane?.session?.attention, request:$('request-status').textContent,
    access:$('terminal-access').hidden ? '' : $('terminal-access').textContent});
  if (restricted) $('quick-files').hidden = true;
  $('pane-label').textContent = pane?.title || 'No terminal selected';
  $('group-label').textContent = group?.name || '';
  Object.assign($('workspace').dataset,{space:wsId || '',group:group?.id || '',pane:pane?.id || '',ready:String(ready && !busy)});
  navigation.update({ spaces, groups, wsId, groupId:group?.id, paneId:pane?.id, device:selectedDevice?.name, disabled:busy || !ready });
}
async function changeGroup(id) {
  const g = groups.find(g => g.id === id); if (!g || busy || !ready) return;
  group = g; const chosen = g.panes.find(p => !p.unavailable) || g.panes[0];
  await showPane(chosen);
}
async function showPane(next) {
  resetReading();
  fileBrowser.close();
  sharedPane?.dispose(); sharedPane = null;
  rememberDraft(); const token = ++paneEpoch, c = client;
  termStream?.dispose(); termStream = null;
  const old = attached; attached = null; sizeController = null; observationConfirmed = false; pane = next;
  selection[selectionKey()] = { group: group?.id, pane: pane?.id }; save('tote.selection', selection);
  const activeDraft = recovery.active(inputKey());
  if (activeDraft && (pane?.kind !== 'term' || (pane.session && activeDraft.run !== (pane.session.runId || '')))) {
    recovery.retire(inputKey());
    drafts.delete(inputKey());
    notify('An unsent message for the previous session is in Drafts.');
  }
  $('draft').value = drafts.get(inputKey()) || ''; controls();
  $('terminal-scroll').hidden = true; $('file-view').hidden = true;
  showEmpty('Loading pane…');
  if (old && c?.ready) await c.call('pty:detach', [{ id: old }]);
  if (token !== paneEpoch || c !== client) return;
  $('file-view').hidden = true; $('empty').hidden = true; $('terminal-scroll').hidden = true; $('composer').hidden = pane?.kind !== 'term'; $('keys').hidden = true; $('toggle-keys').setAttribute('aria-expanded','false');
  if (!pane || pane.unavailable) {
    showEmpty(restricted ? 'Terminals only · No sessions in this workspace.' : pane ?
      'This terminal is no longer running. Review sessions on this computer or choose ⋮ → Terminal → New terminal.' :
      'No panes in this group. Open Files or choose ⋮ → Terminal → New terminal.');
    if (!restricted) {
      const button = document.createElement('button');
      button.textContent = 'Review sessions';
      button.className = 'review-sessions';
      button.onclick = () => openSessions(pane?.ref);
      $('empty').append(button);
    }
    return;
  }
  if (pane.kind === 'files' || pane.kind === 'doc') {
    return fileBrowser.open({client:c, key:selectionKey(), wsId, label:spaces.find(w => w.id === wsId)?.name || 'Workspace'},
      pane.kind === 'doc' ? pane.path : null);
  }
  if (pane.kind === 'web') {
    const tabId = pane.ref, space = wsId;
    showEmpty('');
    sharedPane = RemoteWeb.mount($('empty'), data => c.call('web:pane', [{ wsId: space, tabId, ...data }]),
      () => ready && !busy && client === c && token === paneEpoch && !paused, pane.providerId === 'dsh-local');
    const key = inputKey(), field = sharedPane.input;
    field.value = drafts.get(key) || '';
    field.oninput = () => { if (field.value) drafts.set(key, field.value); else drafts.delete(key); };
    return;
  }
  if (pane.kind !== 'term') { showEmpty('This pane is not supported on Android.'); return; }
  $('terminal-scroll').hidden = false;
  if (!term) {
    term = new Terminal({ cols: pane.session.cols || 80, rows: pane.session.rows || 24, fontSize: terminalFont, fontFamily: 'monospace', scrollback: 5000, theme: TERMINAL_THEME, convertEol: false });
    term.open($('terminal'));
    term.onLineFeed(() => { if (reading()) unreadLines = Math.min(1000, unreadLines + 1); });
    attachTerminalTouch($('terminal-scroll'), term, {
      paneEpoch: () => paneEpoch,
      canSend: () => terminalWritable() && !sending.has(inputKey()) && !pane.session.permission,
      focusDraft: () => $('draft').focus({preventScroll:true}),
      sendWheel: data => writeInput(data).catch(e => notify(e.message)),
    });
  }
  // Keep one renderer alive: xterm 5.5 has pending viewport callbacks after dispose.
  await new Promise(resolve => term.write('', resolve));
  if (token !== paneEpoch || c !== client) return;
  const terminalId = JSON.stringify([inputKey(),pane.session.runId]);
  if (terminalSession !== terminalId) term.reset();
  terminalSession = terminalId;
  clearTimeout(readingTimer); readingTimer = null; $('terminal-text').textContent = '';
  $('terminal-scroll').scrollTop = 0; $('terminal-scroll').scrollLeft = 0; lastOutputTop = 0;
  let gridCols = pane.session.cols || 80, gridRows = pane.session.rows || 24;
  setTerminalSize(gridCols, gridRows);
  hostSizeSync = !!pane.session.sizeSync;
  termStream = TermStream.create(term, {
    onSize: p => {
      if (token !== paneEpoch) return;
      if (typeof p.controlsSize === 'boolean') hostSizeSync = true;
      if (p.controller && sizeController !== p.controller) { sizeController = p.controller; renderAccess(); }
      if (pane?.session) Object.assign(pane.session, {cols:p.cols,rows:p.rows});
      if (gridCols !== p.cols || gridRows !== p.rows) {
        gridCols = p.cols; gridRows = p.rows;
        setTerminalSize(gridCols, gridRows);
      }
    },
    onParsed: p => {
      if (token !== paneEpoch) return;
      if (alternateScreen !== (term.buffer.active.type === 'alternate')) applyReadingMode();
      else if (reading()) { if (p.replay) renderReading(true); else if (p.data) scheduleReading(); }
      else if (p.replay || (p.follow && followingOutput())) revealOutput();
    },
  });
  attached = pane.ref; // replay may arrive before attach's return frame
  const storageKey = observerKey();
  try {
    const meta = await c.call('pty:attach', [pane.ref, { readOnly: sessionStorage.getItem(storageKey) === 'observe', runId:pane.session.runId }]);
    if (token === paneEpoch) {
      pane.session = meta;
      observationConfirmed = !!meta.readOnly;
      if (observationConfirmed) sessionStorage.setItem(storageKey, 'observe');
      controls();
    }
  }
  catch (e) { if (token === paneEpoch) { attached = null; controls(); } throw e; }
}
function cellSize(fontSize = terminalFont) {
  const context = document.createElement('canvas').getContext('2d');
  context.font = fontSize + 'px monospace';
  const metrics = context.measureText('W');
  const row = term?.element?.querySelector('.xterm-rows > div');
  const height = term?.options.fontSize === fontSize && row?.getBoundingClientRect().height;
  return {width:metrics.width, height:height || Math.ceil(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) || 16};
}
function layoutTerminal() {
  if (!term) return;
  const available = $('terminal-scroll').clientWidth - 34; // padding and xterm scrollbar
  const base = cellSize();
  const fontSize = alternateScreen && fitGrid && available > 0
    ? Math.max(1, Math.min(terminalFont, Math.floor(terminalFont * available / (term.cols * base.width))))
    : terminalFont;
  if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize;
  const cell = fontSize === terminalFont ? base : cellSize(fontSize);
  $('terminal').style.width = Math.ceil(term.cols * cell.width + 18) + 'px';
  $('terminal').style.height = alternateScreen ? 'auto' : Math.ceil(term.rows * cell.height) + 'px';
}
function setTerminalSize(cols, rows) {
  term.resize(cols, rows);
  layoutTerminal();
}
function showEmpty(text) { $('empty').textContent = text; $('empty').hidden = false; controls(); }
// A desktop terminal can be much taller than the phone. Follow the active
// output row in the outer scroller as well as xterm's own scrollback viewport.
function followingOutput() {
  if (alternateScreen) return false; // A full-screen app owns the grid. Keep the reader’s pan position.
  if (reading()) { const el = $('terminal-scroll'); return el.scrollHeight - el.clientHeight - el.scrollTop <= 1; }
  return term && Math.abs($('terminal-scroll').scrollTop - lastOutputTop) <= 1 &&
    term.buffer.active.viewportY >= term.buffer.active.baseY;
}
function revealOutput() {
  if (!term || $('terminal-scroll').hidden) return;
  if (alternateScreen) return;
  if (reading()) {
    const el = $('terminal-scroll');
    el.scrollTop = el.scrollHeight;
    lastReadingEnd = el.scrollTop;
    return;
  }
  term.scrollToBottom();
  const screen = $('terminal').querySelector('.xterm-screen');
  const rowHeight = screen?.getBoundingClientRect().height / term.rows || cellSize().height;
  const scroller = $('terminal-scroll');
  scroller.scrollTop = Math.max(0, (term.buffer.active.cursorY + 2) * rowHeight + 16 - scroller.clientHeight);
  lastOutputTop = scroller.scrollTop;
}
// When the 2,000-row window rolls, hold the visible snapshot in place. xterm still
// parses and acknowledges every packet. Rebuild just once when returning
// to the prompt, even if the entire 2,000-row reading window rolled over.
function resetReading() {
  clearTimeout(readingTimer); readingTimer = null;
  pendingReading = false; unreadLines = 0; $('jump-latest').hidden = true;
}
function renderReading(forceFollow = false) {
  if (!term || !reading() || $('terminal-scroll').hidden) return;
  if (!forceFollow && (pendingReading || !followingOutput())) {
    pendingReading = true;
    const count = unreadLines === 1000 ? '999+' : String(unreadLines);
    $('jump-latest').textContent = (unreadLines ? count + ' new ' + (unreadLines === 1 ? 'line' : 'lines') : 'New output') + ' · Latest ↓';
    $('jump-latest').hidden = false;
    if (term.buffer.active.length < 2000) {
      const offset = $('terminal-scroll').scrollTop;
      renderTerminalReading($('terminal-text'), term.buffer.active, {theme:term.options.theme,brightBold:term.options.drawBoldTextInBrightColors});
      $('terminal-scroll').scrollTop = offset;
    }
    return;
  }
  resetReading();
  renderTerminalReading($('terminal-text'), term.buffer.active, {theme:term.options.theme,brightBold:term.options.drawBoldTextInBrightColors});
  revealOutput();
}
$('jump-latest').onclick = () => renderReading(true);
$('terminal-scroll').addEventListener('scroll', () => {
  if (!reading() || !followingOutput()) return;
  lastReadingEnd = $('terminal-scroll').scrollTop;
  if (pendingReading) renderReading(true);
});
function scheduleReading() {
  if (!reading() || readingTimer) return;
  const token = paneEpoch;
  readingTimer = setTimeout(() => { readingTimer = null; if (token === paneEpoch) renderReading(); }, 60);
}
function applyReadingMode() {
  resetReading();
  alternateScreen = term?.buffer.active.type === 'alternate';
  const scroller = $('terminal-scroll');
  scroller.classList.toggle('reading', reading());
  $('terminal-text').hidden = !reading();
  const button = $('reading-mode');
  button.querySelector('span').textContent = alternateScreen ? 'Fit grid to width' : 'Wrap text';
  button.setAttribute('aria-pressed', String(alternateScreen ? fitGrid : wrapped));
  layoutTerminal();
  if (reading()) renderReading(true);
  else if (term) {
    term.refresh(0, term.rows - 1);
    if (alternateScreen) { scroller.scrollTop = 0; scroller.scrollLeft = 0; }
    else revealOutput();
  }
}
$('reading-mode').onclick = () => {
  if (alternateScreen) { fitGrid = !fitGrid; save('tote.fitGrid', fitGrid); }
  else { wrapped = !wrapped; save('tote.wrapText', wrapped); }
  applyReadingMode();
};
applyReadingMode();
new ResizeObserver(() => {
  if (alternateScreen) layoutTerminal();
  // A keyboard animation can restore a scroll position beyond the last
  // recorded end when it shrinks the viewport in several steps. Keep up
  // with it, but don't pull a reader back down from history.
  else if (followingOutput() || (reading() && !pendingReading &&
      $('terminal-scroll').scrollTop >= lastReadingEnd - 1)) revealOutput();
}).observe($('stage'));
function hostEvent(event, p) {
  if (event === 'pty:data' && p.id === attached && term) {
    return termStream?.write({ ...p, follow: p.replay || followingOutput() });
  } else if (event === 'pty:exit' && p.id === attached) {
    if (pane?.session) pane.session.alive = false;
    notify('Terminal exited' + (p.exitCode == null ? '.' : ' with code ' + p.exitCode + '.')); controls();
  } else if (['views:changed','workspaces:changed'].includes(event)) {
    clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(e => notify(e.message)), 150);
  }
}
$('open-inbox').onclick = home;
$('name-session').onclick = () => {
  if ($('name-session').disabled || $('name-session').hidden) return;
  const s = pane.session, c = client;
  const where = [spaces.find(w => w.id === wsId)?.name,selectedDevice?.name].filter(Boolean).join(' · ');
  SessionName.show(s,where,async request => {
    if (client !== c || pane?.session?.runId !== s.runId || wsId !== s.wsId || inputBlocked())
      throw Error('Reopen the session before naming it.');
    await c.call('ops:action',[request]);
    if (client === c) refresh().catch(e=>notify(e.message));
  });
};
$('request-action').onclick = async () => {
  if ($('request-action').disabled || $('request-action').hidden) return;
  const s = pane.session, c = client, id = s.id;
  const type = s.attention ? 'acknowledge' : 'mark';
  if (type === 'acknowledge' && !confirm('Clear this item for everyone? The agent receives no input or approval.')) return;
  requestPending = true;
  controls();
  try {
    await c.call('ops:action',[{type,id,wsId,runId:s.runId,attentionId:s.attention?.id}]);
    if (c === client) await refresh();
  } catch (e) { notify(e.message); }
  finally { requestPending = false; controls(); }
};
async function writeInput(data, composed = false) {
  if (!terminalWritable()) throw new Error('Terminal is not ready. Your draft is kept on the phone.');
  const s = pane.session, c = client;
  if (s.permission && (composed || !['\x1b','\x1b[A','\x1b[B'].includes(data) || s.permission.sentAt))
    throw Error('Review this permission menu before sending input.');
  if (composed && s.confirmedInput && s.runId) {
    const inputId = crypto.randomUUID();
    const result = await c.call('pty:submit', [{id:attached, data, wsId, runId:s.runId, inputId, attentionId:s.attention?.id ?? null}]);
    if (!result?.accepted || inputId !== result.inputId) throw Error('Host did not confirm delivery.');
    if (c === client) {
      if (s.attention && pane?.session?.runId === s.runId && pane.session.attention?.id === s.attention.id) {
        // A receipt says only that the input reached the host. Keep the item
        // visible while refreshing, even when the fresh snapshot is delayed.
        pane.session.attention.sentAt = Date.now();
        controls();
      }
      refresh().catch(e => notify(e.message));
    }
  } else {
    try { await c.call('pty:write', [{id:attached, data, runId:s.runId, permissionId:s.permission?.id ?? null}]); }
    catch (error) {
      if (client === c) refresh().catch(()=>{});
      throw error;
    }
  }
}
async function hideHere() {
  if (busy || !ready || closing.has(inputKey()) || sending.has(inputKey()) || pane?.kind!=='term' || !pane.session?.alive) return;
  const device = selectedDevice.id, space = wsId, sid = pane.ref, runId = pane.session.runId;
  const key = hiddenKey(device,space,sid,runId);
  hiddenTerminals.set(key,{key,device,space,sid,runId,title:pane.title});
  try {
    await renderGroups(true);
    notify('Hidden here. Reopen from ⋮ → Terminal → Hidden terminals.');
  } catch (error) { hiddenTerminals.delete(key); notify(error.message); }
  finally { controls(); }
}
$('hide-terminal').onclick = hideHere;
$('phone-hidden-close').onclick = () => $('phone-hidden').close();
$('show-hidden').onclick = () => {
  const dialog = $('phone-hidden');
  $('phone-hidden-list').replaceChildren(...hereHidden().map(row=>{
    const b = document.createElement('button');
    b.textContent = 'Reopen '+row.title+(row.runId?' · '+row.runId.slice(-6):'');
    b.onclick = async()=>{
      dialog.close();
      if (!ready || busy || selectedDevice.id!==row.device || wsId!==row.space) return;
      const c = client;
      try {
        const latest = await c.call('pty:list');
        if (c!==client || busy || wsId!==row.space || selectedDevice?.id!==row.device) return;
        if (!latest.some(s=>s.id===row.sid && s.wsId===row.space && s.runId===row.runId)) {
          hiddenTerminals.delete(row.key);
          await refresh();
          return notify('This session is no longer available.');
        }
        sessions = latest;
        inboxIntent = {id:row.sid,wsId:row.space,runId:row.runId};
        await renderGroups(true);
      } catch(error) {notify(error.message);}
      finally { if (c===client && inboxIntent?.id===row.sid) inboxIntent=null; controls(); }
    };
    return b;
  }));
  dialog.showModal();
};
const phoneClose = $('phone-close');
for (const choice of ['cancel','hide','stop']) $('phone-close-'+choice).onclick = () => phoneClose.close(choice);
function closeChoice(current) {
  const live = !!current.session?.alive;
  $('phone-close-title').textContent = current.title;
  $('phone-close-info').textContent = live ?
    'Hiding keeps the agent running. Stopping ends this terminal on the computer for every viewer.' :
    'This terminal is unavailable or ended. Dismiss it on this phone.';
  $('phone-close-hide').hidden = !live;
  $('phone-close-stop').textContent = live ? 'Stop for everyone' : 'Dismiss on phone';
  phoneClose.returnValue = 'cancel';
  return new Promise(resolve=>{
    phoneClose.onclose = () => resolve(phoneClose.returnValue);
    phoneClose.showModal();
    $('phone-close-cancel').focus();
  });
}
async function closeTerminal() {
  if (!ready || busy || (pane?.session && inputBlocked()) || pane?.kind !== 'term' || closing.has(inputKey()) || sending.has(inputKey())) return;
  const c = client, epoch = connectionEpoch, space = wsId, id = pane.ref, key = inputKey();
  if (phoneClose.open) return;
  const session = pane.session, alive = !!session?.alive, selection = paneEpoch;
  const action = await closeChoice(pane);
  if (action==='cancel' || c!==client || epoch!==connectionEpoch || !ready || busy || selection!==paneEpoch ||
      attached && attached!==id || pane?.ref!==id || pane.session?.runId!==session?.runId || !!pane.session?.alive!==alive) return;
  if (action==='hide') return hideHere();
  if (action!=='stop' || alive && inputBlocked()) return;
  rememberDraft(); closing.add(key); controls();
  try {
    // Capture the session and connection before awaiting; never retry a kill
    // after reconnecting or redirect it to a newly selected pane/device.
    if (alive && session.runId) {
      const result = await c.call('pty:stop', [[{ id, wsId:space, runId:pane.session.runId, alive:!!pane.session.alive }]]);
      if (result?.stopped !== 1) throw Error('Host did not confirm the stop.');
    } else if (alive) {
      const current = (await c.call('pty:list')).find(s=>s.wsId===space && s.id===id);
      if (client!==c || !current?.alive || current.runId || current.startedAt!==session.startedAt || current.title!==session.title)
        throw Error('Session changed. Select it again.');
      await c.call('pty:kill', [{ id }]);
    }
    closedTerminals.add(key);
    save('tote.closedTerminals', [...closedTerminals]);
    if (c === client && epoch === connectionEpoch && wsId === space) {
      sessions = sessions.filter(s => s.id !== id);
      await renderGroups(pane?.kind === 'term' && pane.ref === id);
    }
  } catch (e) {
    notify('Could not confirm the terminal closed. Check its status before retrying. ' + e.message);
  } finally {
    closing.delete(key); controls();
  }
}
async function changeAccess(mode) {
  const c = client, id = attached, key = inputKey(), storageKey = observerKey(), epoch = paneEpoch;
  if (!ready || busy || !id || id !== pane?.ref || accessPending.has(key)) return;
  accessPending.add(key);
  // Keep observation selected across a lost reply and the next attach.
  if (mode === 'observe') sessionStorage.setItem(storageKey, 'observe');
  controls();
  try {
    const access = pane.session?.accessControl ? await c.call('pty:access', [{ id, mode }])
      : { readOnly: false, controller: null };
    if (c === client && epoch === paneEpoch && id === attached) {
      if (!access.readOnly) sessionStorage.removeItem(storageKey);
      observationConfirmed = access.readOnly;
      sizeController = access.controller;
    }
  } catch (e) { notify(e.message); }
  finally { accessPending.delete(key); controls(); }
}
$('observe').onclick = () => changeAccess('observe');
$('take-control').onclick = () => changeAccess('control');
$('close-terminal').onclick = closeTerminal;
$('close-terminal-menu').onclick = closeTerminal;
$('draft').oninput = ({target}) => {
  rememberDraft(); controls();
  if (target.selectionStart === target.value.length) target.scrollTop = target.scrollHeight;
};
$('composer').onsubmit = async e => {
  e.preventDefault(); const text = $('draft').value, key = inputKey(); if (!text.trim() || $('send').disabled) return;
  if (recovery.active(key)?.uncertain && !confirm('The previous message may have arrived. Send again to this terminal?')) return;
  rememberDraft();
  sending.add(key); controls();
  try {
    // xterm paste wraps multiline input only when the host application enabled bracketed paste.
    const data = term?.modes.bracketedPasteMode ? '\x1b[200~' + text + '\x1b[201~\r' : text.replace(/\r?\n/g, '\n') + '\r';
    await writeInput(data,true);
    if (inputKey() === key && $('draft').value === text) $('draft').value = '';
    if (drafts.get(key) === text) {
      drafts.delete(key); recovery.edit(key,''); renderDraftCount();
      recovery.flush().catch(() => {});
    }
  } catch (e) {
    const current = recovery.active(key);
    if (current?.text === text) {
      recovery.edit(key,text,{...current,uncertain:true});
      recovery.flush().catch(() => {});
    }
    refresh().catch(()=>{});
    notify(e.message + ' Input may have reached the host. Check before resending.');
  }
  sending.delete(key); controls();
};
const keys = {
  esc:'\x1b', tab:'\t', enter:'\r', interrupt:'\x03',
  up:'\x1b[A', down:'\x1b[B', left:'\x1b[D', right:'\x1b[C',
  'alt-up':'\x1b[1;3A', 'alt-down':'\x1b[1;3B',
  'shift-up':'\x1b[1;2A', 'shift-down':'\x1b[1;2B', 'shift-left':'\x1b[1;2D', 'shift-right':'\x1b[1;2C',
};
document.querySelectorAll('[data-key]').forEach(b => b.onclick = () => writeInput(keys[b.dataset.key]).catch(e => notify(e.message)));
// The draft keeps focus and its selection while a shortcut goes to the PTY.
for (const id of ['toggle-keys', 'keys']) $(id).addEventListener('mousedown', event => {
  if (document.activeElement === $('draft')) event.preventDefault();
});
$('draft').addEventListener('keydown', event => {
  if (event.isComposing || !event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
  const key = {ArrowUp:'alt-up', ArrowDown:'alt-down'}[event.key];
  if (!key) return;
  event.preventDefault();
  if (!event.repeat) $('keys').querySelector(`[data-key="${key}"]`).click();
});
function expandKeys(expanded) {
  $('keys').classList.toggle('expanded', expanded);
  $('keys').scrollTop = 0;
  $('all-keys').setAttribute('aria-expanded', String(expanded));
  $('all-keys').textContent = expanded ? 'Less' : 'All keys';
}
$('draft').addEventListener('focus', () => {
  // Reopening the IME must give the bottom row back to the message box.
  if ($('keys').classList.contains('expanded')) expandKeys(false);
});
$('all-keys').onclick = () => {
  const follow = followingOutput();
  // In landscape an open IME can leave less than two rows of space.
  if (innerHeight <= 200 && !$('keys').classList.contains('expanded')) $('draft').blur();
  expandKeys(!$('keys').classList.contains('expanded'));
  if (follow) revealOutput();
};
$('toggle-keys').onclick = () => {
  // Check before the tray shrinks the viewport and the prompt slips below it.
  const follow = followingOutput();
  expandKeys(false);
  $('keys').hidden = !$('keys').hidden;
  $('toggle-keys').setAttribute('aria-expanded', String(!$('keys').hidden));
  if (follow) revealOutput();
};
$('open-keys').onclick = () => {
  if ($('keys').hidden) $('toggle-keys').click();
  $('toggle-keys').focus({preventScroll:true});
};
$('refresh').onclick = () => $('file-view').hidden ? refresh().catch(e => notify(e.message)) : fileBrowser.refresh();
$('fit').onclick = async () => {
  if (!term || !attached || inputBlocked() || !confirm('Resize the shared terminal to this phone? Other viewers will see the new size too.')) return;
  const cell = cellSize();
  const cols = Math.max(20, Math.floor(($('stage').clientWidth - 34) / cell.width)), rows = Math.max(6, Math.floor(($('stage').clientHeight - 16) / cell.height));
  const stream = termStream;
  try { await client.call('pty:resize', [{ id: attached, cols, rows }]); if (stream === termStream && !hostSizeSync) stream?.write({data:'',cols,rows}); } catch (e) { notify(e.message); }
};
const fileTransfers = FileTransfer.actions({
  scope() {
    const device = selectedDevice, space = wsId;
    return {wsId:space, device, label:[device.name, spaces.find(w => w.id === space)?.name].filter(Boolean).join(' / '),
      async connect() {
        // The Android document picker can background Tote. Wait for that same
        // workspace to reconnect before starting. An in-flight job keeps its original socket.
        const until = Date.now() + 20000;
        while ((!ready || busy) && selectedDevice === device && wsId === space && Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        if (selectedDevice !== device || wsId !== space || !ready || busy) throw Error('Reconnect to the selected workspace and try again.');
        const connection = client;
        return request => connection.call('workspace:transfer', [request]);
      }};
  },
  save: req => Files.save(req), notify,
  refresh: (target,folder) => {
    if (selectedDevice === target.device && wsId === target.wsId) fileBrowser.uploaded(folder);
  },
  status(message, cancellable) {
    $('file-progress').hidden = !message;
    $('file-progress').querySelector('span').textContent = message;
    $('cancel-transfer').hidden = !cancellable;
  },
});
const fileBrowser = createFileBrowser(fileTransfers);
let review, finder, taskBoard, sessionPanel;
function openSessions(initial) {
  if (!ready || busy || restricted || !selectedDevice || sessionPanel?.dialog.open) return;
  const c = client, key = selectedDevice.id, epoch = connectionEpoch;
  const check = () => {
    if (!ready || selectedDevice?.id !== key || busy || restricted || c !== client || epoch !== connectionEpoch)
      throw Error('The connection changed. Reopen Sessions to check this computer.');
  };
  const rpc = async (method,args=[]) => {
    check();
    const result = await c.call(method,args);
    check();
    return result;
  };
  sessionPanel = SessionPanel.show({
    name:selectedDevice.name,initial,
    async load() {
      const data = await rpc('ops:continuity',[{type:'list'}]).catch(() => null);
      if (data?.version === 1 && Array.isArray(data.rows)) {
        const web = spaces.flatMap(w => (views[w.id]?.tabs || []).map(t => ({id:t.id,wsId:w.id,
          space:w.name,title:providerFor(t.providerId)?.name || 'Web tab',status:'web',actions:[]})));
        return {...data,rows:SessionPanel.locate([...data.rows,...web],views,leaves)};
      }
      const list = await rpc('pty:list');
      return {warning:'Live sessions only. Update this computer’s host after running work finishes.',
        rows:list.filter(s => s.kind === 'agent').map(s => ({...s,actions:[],profile:s.profileTitle,
          space:spaces.find(w => w.id === s.wsId)?.name,status:s.alive ? 'running' : 'ended'}))};
    },
    call:request => rpc('ops:continuity',[request]),
    async changed() {
      check();
      clearTimeout(refreshTimer);
      await refresh();
    },
    async open(row) {
      if (row.status === 'web') {
        check();
        if (wsId !== row.wsId) await changeSpace(row.wsId,true);
        check();
        const matches = p => p.kind === 'web' && p.ref === row.id;
        const target = groups.find(g => g.panes.some(matches));
        if (wsId !== row.wsId || !target) throw Error('This web pane changed. Refresh Sessions.');
        group = target;
        await showPane(target.panes.find(matches));
        return;
      }
      const list = await rpc('pty:list');
      if (!list.some(s => s.id === row.id && s.wsId === row.wsId && s.runId === row.runId))
        throw Error('Session changed. Refresh and check the computer.');
      inboxIntent = {id:row.id,wsId:row.wsId,runId:row.runId};
      try { await changeSpace(row.wsId,true); }
      finally { if (client === c) inboxIntent = null; }
      check();
      if (pane?.session?.runId !== row.runId || attached !== row.id) throw Error('Check this terminal on the computer.');
    },
  });
}
$('sessions').onclick = () => openSessions();
function openTasks(initial) {
  if (taskBoard?.dialog.open) return taskBoard.launch(initial);
  if (!ready || busy || restricted || !selectedDevice) return;
  const key = selectedDevice.id;
  const check = (k=key) => {
    if (k !== key || !ready || restricted || busy || selectedDevice?.id !== key) throw Error('Reconnect to the selected computer before opening tasks.');
    return client;
  };
  const rpc = async (k,method,args=[]) => {
    const c = check(k);
    const result = await c.call(method,args);
    if (check(k) !== c) throw Error('Connection changed. Check the task and terminal.');
    return result;
  };
  taskBoard = TaskBoard.show({
    initial,where:{key,wsId},model:TaskModel,search:Search,
    load:async()=> {
      const data = await Activity.read(()=>rpc(key,'ops:snapshot'),()=>Promise.all([rpc(key,'workspaces:list'),rpc(key,'pty:list')]));
      return Activity.index([{key,name:selectedDevice.name,online:true,data}]);
    },
    call:(k,req)=>rpc(k,'ops:tasks',[req]),
    openAgent:async row=>{
      check(row.device.key);
      if (row.wsId !== wsId || pane?.session?.runId !== row.runId || attached !== row.id) {
        const live = await rpc(key,'pty:list');
        if (!live.some(s=>s.id===row.id && s.wsId===row.wsId && s.runId===row.runId))
          throw Error('This session has changed. Check the computer before continuing.');
        inboxIntent = Activity.destination(row);
        try { await changeSpace(row.wsId,true); }
        finally { inboxIntent = null; }
      }
      check();
      return pane?.session?.runId===row.runId && attached===row.id && row.wsId===wsId && !inputBlocked();
    },
    terminalContext:row=>term && attached===row.id && pane?.session?.runId===row.runId ? Clipboard.tail(term.buffer.active) : '',
    review:async row=>{
      check(row.device.key);
      if (wsId !== row.wsId) await changeSpace(row.wsId,true);
      check();
      if (wsId !== row.wsId) throw Error('Workspace changed.');
      $('changes').click();
    },
    copy:navigator.clipboard?.writeText && (text=>navigator.clipboard.writeText(text)),
  });
}
$('tasks').onclick = () => openTasks();
$('find').onclick = () => {
  const c = client, space = wsId, current = pane?.kind === 'term' && term;
  const check = () => {
    if (!ready || busy || c !== client || space !== wsId || restricted) throw Error('Computer changed. Reopen Search.');
  };
  finder = Finder.show({
    where:[spaces.find(w => w.id === space)?.name,selectedDevice.name].join(' · '),
    search:Search, notify,
    initial:current ? 'terminal' : 'files',
    terminal:current && (() => Clipboard.bufferText(current.buffer.active)),
    files:!restricted && (async req => {
      if (!req.cancel) check();
      const result = await c.call('workspace:find',[{...req,wsId:space}]);
      if (!req.cancel) check();
      return result;
    }),
    openFile:async ({path}) => {check(); await showPane({id:'_files',kind:'doc',path,title:path});},
  });
};
$('changes').onclick = () => {
  const c = client, space = wsId;
  const check = () => {
    if (!ready || busy || c !== client || wsId !== space || restricted) throw Error('Computer changed. Reopen Changes.');
  };
  review = Review.show({
    where:[spaces.find(w=>w.id===space)?.name,selectedDevice.name].join(' · '),
    load:async args => {
      check();
      const result = await c.call('workspace:changes',[{...args,wsId:space}]);
      check();
      return result;
    },
    openFile:async path => {
      check();
      if (taskBoard?.dialog.open) taskBoard.dialog.close();
      await showPane({id:'_files',kind:'doc',path,title:path});
    },
    handoff:snippet=>{
      check();
      const source = snippet.scope+' · '+snippet.path;
      openTasks({create:{key:selectedDevice.id,wsId:space,source,context:source+'\n'+snippet.text}});
    },
    notify,
  });
};
$('cancel-transfer').onclick = fileTransfers.cancel;
$('files').onclick = () => showPane({ id:'_files', kind:'files', title:'Files' }).catch(e => notify(e.message));
async function openWeb(value) {
  try {
    const url = webUrl(value);
    await Browser.open({ url, toolbarColor: '#17191f' });
    $('web-dialog').close();
    $('web-url').value = ''; // Startup links can contain authentication tokens.
  } catch (error) {
    if ($('web-dialog').open) $('web-error').textContent = error.message;
    else notify(error.message);
  }
}
function showWebDialog() {
  $('web-error').textContent = '';
  const c = client, space = wsId;
  $('web-providers').replaceChildren();
  if (!webProviders.length) $('web-error').textContent = 'Update Tote and its background host on the selected computer to open shared panes.';
  for (const provider of webProviders) {
    const button = document.createElement('button');
    button.textContent = provider.name;
    button.onclick = async () => {
      button.disabled = true;
      try {
        const existing = groups.flatMap(g => g.panes).find(p => p.kind === 'web' && p.providerId === provider.id);
        const ref = existing?.ref ?? await c.call('web:open', [{ wsId: space, providerId: provider.id }]);
        if (client !== c || wsId !== space || !$('web-dialog').open) return;
        await refresh();
        if (client !== c || wsId !== space || !$('web-dialog').open) return;
        const target = groups.find(g => g.panes.some(p => p.kind === 'web' && p.ref === ref));
        if (!target) throw Error('The pane layout is changing. Select the pane again.');
        $('web-dialog').close();
        group = target;
        await showPane(group.panes.find(p => p.kind === 'web' && p.ref === ref));
      } catch (error) { if (client === c && wsId === space) $('web-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
    $('web-providers').append(button);
  }
  $('web-dialog').showModal();
}
$('open-web').onclick = showWebDialog;
$('cancel-web').onclick = () => { $('web-dialog').close(); $('web-url').value = ''; };
$('web-form').onsubmit = e => { e.preventDefault(); openWeb($('web-url').value); };
$('new-terminal').onclick = async () => {
  try { const profiles = await client.call('config:getCliProfiles'); options('profiles', profiles); $('start-new').disabled = !profiles.length; $('new-dialog').showModal(); } catch (e) { notify(e.message); }
};
$('cancel-new').onclick = () => $('new-dialog').close();
$('start-new').onclick = async () => {
  $('start-new').disabled = true; const c = client, epoch = connectionEpoch;
  try {
    const sid = crypto.randomUUID(); await c.call('pty:spawn', [{ sid, profileId:$('profiles').value, cols:80, rows:24 }]);
    if (epoch !== connectionEpoch) return;
    $('new-dialog').close(); group = { id:'_sessions' }; pane = null;
    selection[selectionKey()] = { group:'_sessions', pane:sid }; await refresh();
  } catch (e) { notify(e.message); } finally { $('start-new').disabled = false; }
};
let voiceToken = 0, voiceKey;
async function cancelVoice() { voiceToken++; $('recording').close(); await Speech.cancel().catch(() => {}); }
$('mic').onclick = async () => {
  const token = ++voiceToken; voiceKey = inputKey(); $('partial').textContent = ''; $('recording-title').textContent = 'Starting microphone…'; $('stop-voice').disabled = true; $('recording').showModal();
  try {
    const result = await Speech.start();
    if (token !== voiceToken) return;
    $('recording').close();
    if (inputKey() !== voiceKey) { notify('Voice destination changed. Please record again.'); return; }
    if (result.text?.trim()) { $('draft').value = [$('draft').value, result.text.trim()].filter(Boolean).join('\n'); rememberDraft(); controls(); }
    $('draft').focus(); $('draft').setSelectionRange($('draft').value.length, $('draft').value.length); await Native.showKeyboard();
  } catch (e) { if (token === voiceToken) { $('recording').close(); notify(e.message); } }
};
$('stop-voice').onclick = () => { $('stop-voice').disabled = true; $('recording-title').textContent = 'Transcribing…'; Speech.stop().catch(e => { cancelVoice(); notify(e.message); }); };
$('cancel-voice').onclick = cancelVoice;
$('recording').addEventListener('cancel', e => { e.preventDefault(); cancelVoice(); });
function home() { inboxIntent = null; inbox.pause(); inbox.render(devices); navigation.close(); cancelVoice(); rememberDraft(); selectedDevice = null; stopConnection(); $('workspace').hidden = true; $('home').hidden = false; findComputers(); }
$('back').onclick = home;
let diagnosticReport = null, diagnosticRequest = 0;
async function refreshDiagnostics() {
  const ticket = ++diagnosticRequest, device = selectedDevice, c = client;
  diagnosticReport = null; $('diagnostics-save').disabled = true;
  $('diagnostics-preview').textContent = ''; $('diagnostics-summary').replaceChildren();
  $('diagnostics-status').textContent = 'Collecting diagnostics…';
  let snapshot = diagnosticCache.get(device?.id), status = snapshot ? 'cached' : 'unavailable';
  const metrics = device && pane?.kind === 'term' && terminalSession === JSON.stringify([inputKey(),pane.session?.runId]) && term ? [{ id: pane.ref, focused: true,
    alive: pane.session?.alive, host: {cols: pane.session?.cols, rows: pane.session?.rows},
    local: { cols: term.cols, rows: term.rows, width: $('stage').clientWidth, height: $('stage').clientHeight } }] : [];
  try {
    if (c?.ready) {
      try {
        const result = await Diagnostics.withTimeout(c.call('device:diagnostics'));
        if (!result || result.format !== 'tote-diagnostics-v1') throw new Error('Incompatible host diagnostics');
        // Keep only redacted fields plus transient session IDs for viewport matching.
        const safe = Diagnostics.report(result);
        snapshot = { ...safe, terminals: safe.terminals.map((t,i) => ({ ...t, id: result.terminals[i]?.id })) };
        diagnosticCache.set(device.id, snapshot); status = 'current';
      } catch (error) {
        diagnosticLog.add('diagnostics', error);
        if (!snapshot && /Not a host method|incompatible/i.test(error.message)) status = 'unsupported';
      }
    }
    const [native, info] = await Promise.all([
      Native.diagnostics().catch(error => { diagnosticLog.add('diagnostics', error); return {}; }),
      App.getInfo ? App.getInfo().catch(() => null) : null,
    ]);
    if (ticket !== diagnosticRequest || !$('diagnostics-dialog').open) return;
    if (device !== selectedDevice || c !== client) { $('diagnostics-status').textContent = 'Connection changed. Refresh diagnostics.'; return; }
    diagnosticReport = Diagnostics.compose({ snapshot, status, metrics,
      viewer: { kind: 'android', platform: 'android', version: info?.version || version },
      hostVersion: hostVersions.get(device?.id), native,
      connection: { mode: device ? 'remote' : 'none', state: c?.ready ? 'connected' : device ? 'disconnected' : 'unknown',
        flow: c?.flow, pendingCalls: c?.pending.size || 0, queuedBytes: c?.outputBytes || 0, pendingFrames: c?.output.size || 0 },
      events: diagnosticLog.snapshot(),
    });
    Diagnostics.render($('diagnostics-summary'), diagnosticReport);
    $('diagnostics-preview').textContent = Diagnostics.stringify(diagnosticReport);
    $('diagnostics-save').disabled = false;
    $('diagnostics-status').textContent = 'Snapshot ready. Raw error messages are excluded.';
  } catch { if (ticket === diagnosticRequest) $('diagnostics-status').textContent = 'Could not collect diagnostics. Try refreshing.'; }
}
function openDiagnostics() { $('diagnostics-dialog').showModal(); refreshDiagnostics(); }
$('home-diagnostics').onclick = openDiagnostics; $('open-diagnostics').onclick = openDiagnostics;
$('diagnostics-close').onclick = () => $('diagnostics-dialog').close();
$('diagnostics-refresh').onclick = refreshDiagnostics;
$('diagnostics-save').onclick = async () => {
  if (!diagnosticReport) return;
  $('diagnostics-save').disabled = true;
  try {
    const result = await Native.exportDiagnostics({ text: Diagnostics.stringify(diagnosticReport) });
    $('diagnostics-status').textContent = result.saved ? 'Report saved.' : 'Save canceled.';
  } catch { $('diagnostics-status').textContent = 'Could not save the report.'; }
  finally { $('diagnostics-save').disabled = !diagnosticReport; }
};

let updateVersion = null;
function renderDraftCount() {
  const total = [...drafts.values()].filter(text => text.trim()).length + recovery.recovered().length;
  $('home-drafts').textContent = $('open-drafts').querySelector('span').textContent = total ? 'Drafts (' + total + ')' : 'Drafts';
  $('updates-draft-review').hidden = !total;
}
function renderUpdateDrafts() { rememberDraft(); renderDraftCount(); }
function draftList() {
  const list = $('phone-drafts'), status = recovery.status();
  list.replaceChildren();
  $('recover-on').checked = status.enabled;
  $('recover-on').disabled = status.broken;
  $('draft-reset').hidden = !status.broken;
  $('drafts-status').textContent = status.problem || (status.enabled ? 'Protected on this phone' : 'In memory until Tote closes');
  function add({key,text,label,uncertain,run,id,at}, prior) {
    if (!text.trim()) return;
    const row = document.createElement('section'), heading = document.createElement('label');
    heading.textContent = (prior ? 'Recovered · ' : '') + (label || 'Unsent message') +
      (at ? ' · ' + new Date(at).toLocaleString() : '');
    if (uncertain) heading.textContent += ' · Delivery unconfirmed';
    const value = document.createElement('textarea');
    value.value = text;
    value.readOnly = true;
    heading.append(value);
    row.append(heading);
    const sameRun = () => pane?.kind === 'term' && inputKey() === key && run && pane.session?.runId === run;
    if (prior && sameRun() && !$('draft').value) {
      const restore = document.createElement('button');
      restore.textContent = 'Restore to this message';
      restore.onclick = async () => {
        if (!sameRun() || $('draft').value || !recovery.recovered().some(item => item.id === id)) return draftList();
        $('draft').value = text;
        drafts.set(key,text);
        recovery.edit(key,text,{label,run,uncertain});
        await recovery.discard(id).catch(() => {});
        controls();
        $('drafts-dialog').close();
        $('draft').focus();
      };
      row.append(restore);
    }
    const discard = document.createElement('button');
    discard.textContent = 'Discard this draft';
    discard.className = 'discard';
    discard.onclick = async () => {
      if (!confirm('Discard this unsent draft? Copy any text you want to keep first.')) return;
      if (prior) { await recovery.discard(id).catch(() => {}); draftList(); return; }
      rememberDraft();
      if (drafts.get(key) !== text || sending.has(key)) { draftList(); return; }
      if (inputKey() === key && $('draft').value === text) { $('draft').value = ''; controls(); }
      if (inputKey() === key && sharedPane?.input.value === text) sharedPane.input.value = '';
      drafts.delete(key);
      recovery.edit(key,''); recovery.flush().catch(() => {});
      draftList();
    };
    row.append(discard);
    list.append(row);
  }
  for (const item of recovery.recovered()) add(item,true);
  for (const [key,text] of drafts) add(recovery.active(key) || {key,text},false);
  if (!list.children.length) list.textContent = 'No unsent messages.';
  renderDraftCount();
}
function openDrafts() {
  rememberDraft();
  draftList();
  $('drafts-dialog').showModal();
}
$('home-drafts').onclick = $('open-drafts').onclick = $('updates-draft-review').onclick = openDrafts;
$('drafts-close').onclick = () => $('drafts-dialog').close();
$('recover-on').onchange = async () => {
  const on = $('recover-on').checked;
  if (!on && !confirm('Turn off recovery and delete the protected copies? Open messages will stay in memory.')) return draftList();
  $('recover-on').disabled = true;
  await recovery.setEnabled(on).catch(() => {});
  draftList();
};
$('draft-reset').onclick = async () => {
  if (!confirm('Permanently remove the unreadable protected copy?')) return;
  await recovery.setEnabled(false).catch(() => {});
  draftList();
};
function updateProgress(s) {
  $('updates-install').hidden = s.phase !== 'ready';
  $('updates-cancel').hidden = s.phase !== 'downloading';
  $('updates-download').disabled = s.phase === 'downloading';
  $('updates-progress').textContent = s.phase === 'downloading' ? (s.total ? `Downloading… ${Math.floor(100*s.received/s.total)}%` : 'Preparing download…')
    : s.phase === 'ready' ? `Tote ${s.version} is verified and ready to install.` : s.message || '';
}
function openUpdates() { renderUpdateDrafts(); $('updates-dialog').showModal(); Updater.status().then(updateProgress).catch(() => {}); }
$('updates-download').onclick = async () => {
  if (!updateVersion) return;
  updateProgress({phase:'downloading'});
  const poll = setInterval(() => Updater.status().then(updateProgress).catch(() => {}), 500);
  try { updateProgress(await Updater.download({version:updateVersion})); }
  catch (error) { updateProgress({phase:'error',message:error.message}); }
  finally { clearInterval(poll); }
};
$('updates-cancel').onclick = () => Updater.cancel();
$('updates-install').onclick = async () => {
  cancelVoice(); renderUpdateDrafts();
  if (document.querySelector('.task-board[open]:is([data-unsaved],[aria-busy])')) {
    $('updates-progress').textContent = 'Finish your task or workflow edits before installing.';
    return;
  }
  if ([...document.querySelectorAll('.remote-web input[type=password]')].some(input => input.value)) {
    $('updates-status').textContent = 'Insert or clear the text in your web pane before installing.';
    return;
  }
  if ([...drafts.values()].some(text => text.trim())) {
    $('updates-progress').textContent = 'Save or clear your phone drafts before installing an update. Review unsent drafts first.'; return;
  }
  // Keep editing frozen through verification, permission settings and the OS
  // installer. Returning from settings never automatically starts installation.
  const unlock = lockUpdateEditing(document);
  try {
    const result = await Updater.install();
    $('updates-progress').textContent = result.permissionStep
      ? (result.allowed ? 'Installation allowed. Tap Install update again to continue.' : 'Android permission was not granted. Tap Install update to try again.')
      : 'Returned from Android’s installer. If installation was canceled, you can try again.';
  } catch (error) { $('updates-progress').textContent = error.message; }
  finally { unlock(); }
};
$('home-updates').onclick = openUpdates; $('open-updates').onclick = openUpdates;
$('updates-close').onclick = () => $('updates-dialog').close();
$('updates-check').onclick = async () => {
  updateVersion = null;
  $('updates-check').disabled = true; $('updates-open').hidden = true; $('updates-download').hidden = true;
  $('updates-status').textContent = 'Checking GitHub…';
  try {
    const info = App.getInfo ? await App.getInfo().catch(() => null) : null;
    const r = Updates.latest(await Native.checkUpdates(), info?.version || version);
    $('updates-status').textContent = r.available ? `Tote ${r.latest} is available. Installed: ${r.current}.` : `Installed: ${r.current}. Latest stable: ${r.latest}. No newer stable release is available.`;
    updateVersion = r.available ? r.latest : null;
    $('updates-open').hidden = !r.available; $('updates-download').hidden = !r.available;
  } catch { $('updates-status').textContent = 'Could not check for updates. Check your internet connection and try later.'; }
  finally { $('updates-check').disabled = false; }
};
$('updates-open').onclick = async () => {
  if (!updateVersion) return;
  renderUpdateDrafts();
  if ([...document.querySelectorAll('.remote-web input[type=password]')].some(input => input.value)) {
    $('updates-status').textContent = 'Insert or clear the text in your web pane before installing.';
    return;
  }
  if ([...drafts.values()].some(text => text.trim())) { $('updates-status').textContent = 'Save or clear your phone drafts before installing an update. Open Drafts to review them.'; return; }
  try { await Native.openUpdates({ version: updateVersion }); } catch { $('updates-status').textContent = 'Could not open the release page.'; }
};

async function init() {
  renderDevices();
  await initNative();
  await incoming.init().catch(()=>{});
  await recovery.init();
  await alerts.init().catch(()=>{});
  await Discovery.addListener('candidate', candidate => { if (candidate.scan === activeScan && scanning && !selectedDevice && !paused) search.add(candidate); });
  await Discovery.addListener('finished', event => { if (event.scan !== activeScan) return; scanning = false; discoveryStatus(); if (event.error) notify(event.error);
    clearTimeout(discoveryTimer);
    if (!selectedDevice && !paused) discoveryTimer = setTimeout(findComputers, 5000);
  });
  discoveryInitialized = true; findComputers();
  await Speech.addListener('state', event => { if (!$('recording').open) return; $('recording-title').textContent = event.listening ? 'Recording…' : 'Transcribing…'; $('stop-voice').disabled = !event.listening; if (event.text) $('partial').textContent = event.text; });
  await App.addListener('appStateChange', async ({isActive})=>{
    paused = !isActive;
    if (paused) {
      alerts.pause();
      incoming.pause();
      inbox.pause(); inbox.render(devices); stopSearch(); cancelVoice(); rememberDraft();
      recovery.flush().catch(()=>{}); stopConnection();
    } else {
      const before = connectionEpoch;
      incoming.resume().catch(()=>{});
      await alerts.resume();
      if (paused) return;
      if (alerts.status().enabled || alerts.status().denied) alerts.permission(false);
      if (connectionEpoch !== before) return;
      if (selectedDevice) connect(); else findComputers();
    }
  });
  await App.addListener('backButton', () => {
    if (incoming.back() || SessionName.back()) return;
    if (sessionPanel?.dialog.open) { sessionPanel.back(); return; }
    if ($('choice-dialog').open) permissionChoice.cancel();
    else if ($('phone-alerts').open) $('phone-alerts').close();
    else if (phoneClose.open) phoneClose.close('cancel');
    else if ($('phone-hidden').open) $('phone-hidden').close();
    else if (finder?.dialog.open) finder.dialog.close();
    else if (review?.dialog.open) review.back();
    else if (taskBoard?.dialog.open) taskBoard.back();
    else if ($('drafts-dialog').open) $('drafts-dialog').close();
    else if ($('updates-dialog').open) $('updates-dialog').close();
    else if ($('diagnostics-dialog').open) $('diagnostics-dialog').close();
    else if (navigation.isOpen()) navigation.close();
    else if ($('recording').open) cancelVoice();
    else if ($('web-dialog').open) { $('web-dialog').close(); $('web-url').value = ''; }
    else if ($('new-dialog').open) $('new-dialog').close();
    else if (chrome.back() || fileBrowser.back()) return;
    else if (!$('keys').hidden && $('keys').classList.contains('expanded') && $('all-keys').offsetHeight) $('all-keys').click();
    else if (!$('keys').hidden) $('toggle-keys').click();
    else if (!$('file-view').hidden) {
      const terminal = group?.panes.find(p => p.kind === 'term' && !p.unavailable);
      if (terminal) showPane(terminal).catch(e => notify(e.message)); else home();
    } else if (selectedDevice) home();
    else App.exitApp();
  });
}
init().catch(e => notify('Android initialization failed: ' + e.message));
