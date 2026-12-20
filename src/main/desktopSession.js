// Viewer-local restart state. Shared layouts continue to own all pane trees.
// Never store arbitrary navigation URLs or device addresses in this file.
const {randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const LIMIT = 24, TABS = 128;
const modes = ['restore','ask','clean'];
const id = s => typeof s === 'string' && /^[a-zA-Z0-9_.-]{1,256}$/.test(s);
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const origins = new Map([
  ['chatgpt',['https://chatgpt.com',new RegExp('^/c/' + uuid + '$','i')]],
  ['claude',['https://claude.ai',new RegExp('^/chat/' + uuid + '$','i')]],
  ['gemini',['https://gemini.google.com',/^\/(?:u\/\d{1,2}\/)?app\/[a-f0-9]{8,64}$/i]],
  ['deepseek',['https://chat.deepseek.com',new RegExp('^/a/chat/s/' + uuid + '$','i')]],
]);
function chatPath(provider, raw) {
  const known = origins.get(provider?.id);
  if (!known || provider.local) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.origin !== known[0] ||
        new URL(provider.url).origin !== known[0]) return null;
    return known[1].test(url.pathname) ? url.pathname : null;
  } catch { return null; }
}
function chatURL(provider, path) {
  const origin = origins.get(provider?.id)?.[0];
  if (!origin || !path || chatPath(provider,origin + path) !== path) return null;
  return origin + path;
}
function validChat(c) {
  return c && id(c.wsId) && id(c.tabId) && typeof c.path === 'string' &&
    !!origins.get(c.providerId)?.[1].test(c.path);
}
function validBounds(b) {
  return b && [b.x,b.y,b.width,b.height].every(n => Number.isInteger(n) && Math.abs(n) < 1000000)
    && b.width > 0 && b.height > 0;
}
function valid(data) {
  return data?.version === 1 && (data.linkTarget === undefined || ['system','tote'].includes(data.linkTarget)) &&
    modes.includes(data.mode) && typeof data.rememberChats === 'boolean' &&
    Array.isArray(data.windows) && data.windows.length <= LIMIT && data.windows.every(w =>
      w && id(w.id) && validBounds(w.bounds) && typeof w.maximized === 'boolean' && typeof w.fullScreen === 'boolean' &&
      [w.device,w.wsId,w.group,w.focus].every(x => x === null || id(x)) &&
      Array.isArray(w.chats) && w.chats.length <= TABS && w.chats.every(validChat) &&
      (data.rememberChats || !w.chats.length)) &&
    new Set(data.windows.map(w => w.id)).size === data.windows.length;
}
// A revoked link must not be restored from .bak. Keep the last position of
// surviving windows, and only links that still point to the same chat.
function backup(previous,next) {
  const windows = [];
  for (const before of previous.windows) {
    const now = next.windows.find(w => w.id === before.id);
    if (now) windows.push({...before,chats:before.chats.filter(c => now.chats.some(n => isDeepStrictEqual(n,c)))});
  }
  return {...next,windows};
}
function fitBounds(bounds, areas) {
  if (!validBounds(bounds) || !areas.length) return {};
  const b = bounds;
  const area = areas.find(a => b.x + b.width / 2 >= a.x && b.x + b.width / 2 < a.x + a.width &&
    b.y + b.height / 2 >= a.y && b.y + b.height / 2 < a.y + a.height) || areas[0];
  const width = Math.min(area.width,Math.max(b.width,1080));
  const height = Math.min(area.height,Math.max(b.height,660));
  return {width,height,x:Math.max(area.x,Math.min(b.x,area.x + area.width - width)),
    y:Math.max(area.y,Math.min(b.y,area.y + area.height - height))};
}
const clone = value => JSON.parse(JSON.stringify(value));

function restoreTarget(status,device) {
  const peer = device && device !== 'unknown' && status.peers.find(p =>
    p.ours && p.id === device && p.online && p.ip4);
  if (!peer) throw Error('The saved computer is offline or unavailable.');
  return {address:peer.ip4,name:peer.name,restoreId:peer.id};
}

class DesktopSession {
  constructor(cfg,publishLinks = () => {}) {
    this.cfg = cfg;
    this.publishLinks = publishLinks;
    this.saved = cfg.getDesktopSession();
    this.viewers = new Map();
    this.guests = new WeakSet();
    this.seq = 0;
  }

  plans() {
    const windows = clone(this.saved.windows);
    const [primary,...extra] = windows;
    return {primary:true,window:primary,extra,mode:this.saved.mode};
  }

  register(win,plan={}) {
    const key = win.webContents.id;
    const order = plan.window && !plan.primary ? -(++this.seq) : ++this.seq;
    const state = {win,plan,order,ready:false,
      value:clone(plan.window || {id:randomUUID(),device:null,wsId:null,group:null,focus:null,chats:[]})};
    this.viewers.set(key,state);
    const geometry = () => {
      if (win.isDestroyed()) return;
      const {x,y,width,height} = win.getNormalBounds();
      if (!validBounds({x,y,width,height})) return;
      Object.assign(state.value,{bounds:{x,y,width,height},maximized:win.isMaximized(),fullScreen:win.isFullScreen()});
      if (state.ready) this.schedule();
    };
    state.geometry = geometry;
    for (const ev of ['move','resize','maximize','unmaximize','enter-full-screen','leave-full-screen','close'])
      win.on(ev,geometry);
    win.on('focus',() => { state.order = ++this.seq; if (state.ready) this.schedule(); });
    geometry();
  }

  settings() {
    const {mode,rememberChats} = this.saved;
    return {mode,rememberChats,linkTarget:this.saved.linkTarget ?? 'system',warning:this.warning};
  }

  preferences({mode=this.saved.mode,rememberChats=this.saved.rememberChats,linkTarget=this.settings().linkTarget}) {
    if (!['system','tote'].includes(linkTarget)) throw Error('Invalid link destination.');
    if (!modes.includes(mode) || typeof rememberChats !== 'boolean') throw Error('Invalid startup preferences.');
    const next = clone(this.saved);
    next.linkTarget = linkTarget;
    next.mode = mode;
    next.rememberChats = rememberChats;
    if (!rememberChats) for (const w of next.windows) w.chats = [];
    this.cfg.saveDesktopSession(next);
    this.saved = next;
    if (!rememberChats) for (const v of this.viewers.values()) {
      v.value.chats = [];
      if (v.plan.window) v.plan.window.chats = [];
      for (const w of v.plan.extra || []) w.chats = [];
      this.publishLinks(v.win,[]);
    }
    return this.settings();
  }

  // Only validated guests call this. Read from the guest, never accept a
  // URL from the renderer. Same-document events cover SPA navigation.
  observe(key, guest, {wsId,tabId,providerId}, provider) {
    const v = this.viewers.get(key);
    if (!v || !id(wsId) || !id(tabId) || !origins.has(providerId) || this.guests.has(guest)) return;
    this.guests.add(guest);
    const record = () => {
      if (!this.saved.rememberChats || this.viewers.get(key) !== v || guest.isDestroyed()) return;
      const path = chatPath(provider,guest.getURL());
      const chats = v.value.chats.filter(c => c.tabId !== tabId || c.wsId !== wsId);
      if (path) chats.push({wsId,tabId,providerId,path});
      const next = chats.slice(-TABS);
      if (isDeepStrictEqual(next,v.value.chats)) return;
      v.value.chats = next;
      this.schedule();
      this.publishLinks(v.win,this.links(v));
    };
    guest.on('did-navigate',record);
    guest.on('did-navigate-in-page',record);
    record();
  }

  links(v) {
    if (!this.saved.rememberChats) return [];
    const providers = this.cfg.getProviders();
    return v.value.chats.map(({wsId,tabId,providerId,path}) => ({
      wsId,tabId,providerId,url:chatURL(providers.find(p => p.id === providerId),path),
    })).filter(c => c.url);
  }

  select(key, request, device) {
    const v = this.viewers.get(key);
    if (!v || request.key !== (device?.key || '') || !id(request.wsId)) return false;
    const {focus,group,wsId} = request;
    const current = device ? device.stableId || 'unknown' : null;
    Object.assign(v.value,{device:current,wsId,group:id(group) ? group : null,focus:id(focus) ? focus : null});
    if (!device && Array.isArray(request.tabs) && request.tabs.length <= 4096) {
      const open = new Set(request.tabs.filter(id));
      v.value.chats = v.value.chats.filter(c => open.has(c.tabId));
    }
    v.ready = true;
    this.schedule();
    return true;
  }

  schedule() {
    // An approved Quit closes viewers one at a time. Keep the complete
    // snapshot while the remaining windows receive late geometry events.
    if (this.closing) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(),220);
    this.timer.unref();
  }

  flush() {
    clearTimeout(this.timer);
    if (this.closing) return;
    const viewers = [...this.viewers.values()].filter(v => v.ready || v.plan.window);
    if (!viewers.some(v => v.ready)) return;
    const windows = viewers.sort((a,b) => b.order - a.order).slice(0,LIMIT).map(v => clone(v.value));
    try {
      const next = {...this.saved,windows};
      this.cfg.saveDesktopSession(next);
      this.saved = next;
      this.warning = '';
    } catch { this.warning = 'Window positions could not be saved. Check free space and permissions.'; }
  }

  cancelQuit() {
    if (!this.closing) return;
    this.closing = false;
    this.schedule();
  }

  closed(key, all) {
    const v = this.viewers.get(key);
    if (!v) return;
    if (all || this.viewers.size === 1) {
      if (!this.closing) this.flush();
      this.closing = all;
      this.viewers.delete(key);
      clearTimeout(this.timer);
    } else {
      this.viewers.delete(key);
      this.flush();
    }
    if (!this.viewers.size) this.closing = false;
  }
}

module.exports = {DesktopSession,valid,backup,fitBounds,chatPath,chatURL,restoreTarget};
