// The host: the half of Tote that OWNS a device -- its spaces, views.json,
// terminals, watchers and remote connections -- and serves them to viewers.
// A window is a viewer; in the devices design another machine is one too
// (docs/superpowers/specs/2026-10-12-devices-design.md).
//
// Nothing under src/host/ may require electron. The few things that need the
// OS shell (the wastebasket, the system browser) come in through `platform`,
// so a windowless host can be started later with a plain-node one. The rule is
// enforced by scripts/test-devices.js, not by good intentions.
const fs = require('fs');
const {Downloads} = require('./downloads');
const path = require('path');
const { execSync } = require('child_process');
const Diagnostics = require('../shared/diagnostics');
const { Sessions, SID } = require('./sessions');
const {Continuity} = require('./continuity');
const SessionData = require('./sessionData');
const Documents = require('./documents');
const Signals = require('./signals');
const {Operations} = require('./operations');
const {Tasks,scope,knownProfile} = require('./tasks');
const { WebPanes } = require('./webPanes');
const { Views } = require('./views');
const { shellCommand } = require('../main/ptyManager');
const { shq } = require('../main/sshfix');
const { expandTilde } = require('../main/workspace');

// A typed folder path (from another machine, where no picker can browse this
// disk): `~` is THIS machine's home, and it must be absolute after that, or
// mkdir and rename would act relative to wherever the process happens to be.
function hostPath(p) {
  const abs = expandTilde(String(p || '').trim());
  if (!path.isAbsolute(abs)) throw new Error('Give an absolute path, or one starting with ~/');
  return abs;
}

const SEND_FILE_MAX = 15 * 1024 * 1024;
// Transfers between devices move in slices, so a 200 MB download or PDF never
// sits in one frame (the protocol caps frames at 64 MB) or one buffer.
const CHUNK_MAX = 4 * 1024 * 1024;

class Host {
  constructor({ cfg, workspace, ptys, platform }) {
    this.cfg = cfg;
    this.workspace = workspace;
    this.ptys = ptys;
    this.platform = platform;
    this.diagnostics = Diagnostics.createLog();
    // viewerId -> { id, wsId, send(event, payload) }
    this.viewers = new Map();
    this.views = new Views(cfg, id => !!workspace.space(id));
    this.webPanes = new WebPanes();
    this.sessions = new Sessions(ptys, (viewerId, ev, payload) => {
      const v = this.viewers.get(viewerId);
      if (v) v.send(ev, payload);
    });
    this.continuity = new Continuity(this);
    this.sessions.continuity = this.continuity;
    this.operations = new Operations(this);
    this.tasks = new Tasks(this);
    this.templates = new (require('./templates').Templates)(this);
    this.search = new (require('./search').WorkspaceSearch)();
    this.methods = methods(this);
    this.fileTransfers = new (require('./fileTransfers').FileTransfers)(workspace);
    this.uploads = new Downloads(workspace);
  }

  /* ----- viewers ----- */

  // A viewer starts on the space the registry last had active, which is where
  // a freshly opened window has always opened.
  addViewer({ id, send, readOnly = false }) {
    const v = { id, send, readOnly, wsId: this.workspace.activeId() };
    this.viewers.set(id, v);
    this.syncWatches();
    return v;
  }

  removeViewer(id) {
    this.fileTransfers.drop(id);
    this.uploads.drop(id);
    this.search.cancel(id);
    this.tasks.cancel(id);
    this.templates.cancel(id);
    this.webPanes.remove(id);
    this.sessions.detachAll(id);
    this.viewers.delete(id);
    this.syncWatches();
  }

  // Everything a host method needs to know about who is asking. The space is
  // the VIEWER's, read when the call arrives and never cached -- the old rule
  // "the active workspace is resolved at call time", now per viewer.
  ctx(viewerId) {
    const viewer = this.viewers.get(viewerId);
    if (!viewer) throw new Error('Unknown viewer: ' + viewerId);
    return { viewer, wsId: viewer.wsId };
  }

  // The workspace manager scoped to the caller's space.
  ws(ctx) {
    return this.workspace.scoped(ctx.wsId);
  }

  // Own properties only: `methods` is a plain object, and a name like
  // 'constructor' or '__proto__' would otherwise resolve to Object.prototype's.
  // That matters most once a method name arrives over the network.
  async call(name, viewerId, args) {
    const fn = Object.hasOwn(this.methods, name) ? this.methods[name] : null;
    if (typeof fn !== 'function') throw new Error('Not a host method: ' + name);
    const ctx = this.ctx(viewerId);
    if (ctx.viewer.readOnly) return require('./access').observe(this,ctx,name,args || []);
    try { return await fn(ctx, ...(args || [])); }
    catch (error) {
      if (name.startsWith('pty:')) this.diagnostics.add('terminal', error);
      throw error;
    }
  }

  emit(event, payload, filter = () => true) {
    for (const v of this.viewers.values()) {
      if (v.readOnly && !['views:changed','workspaces:changed'].includes(event)) continue;
      if (filter(v)) { try { v.send(event, v.readOnly ? null : payload); } catch {} }
    }
  }

  /* ----- spaces ----- */

  // Watch exactly the spaces somebody is looking at. A change pings only the
  // viewers in that space; the ping still carries no path.
  syncWatches() {
    const ids = [...this.viewers.values()].filter(v => !v.readOnly).map((v) => v.wsId);
    this.workspace.watchSpaces(ids, (wsId) =>
      this.emit('workspace:changed', wsId, (v) => v.wsId === wsId));
  }

  setViewerSpace(ctx, id, options) {
    const space = this.workspace.setActive(id, options);   // stamps lastUsed, makes the inbox
    ctx.viewer.wsId = id;
    ctx.wsId = id;
    this.syncWatches();
    return space;
  }

  wsState(ctx) {
    return { active: ctx.viewer.wsId, list: this.workspace.list() };
  }

  // After any change to the registry. A viewer whose space just went away
  // (removed or discarded from another window) is moved to the registry's
  // active one, every viewer is told, and the watchers follow -- a re-pointed
  // folder re-arms here because its watch key changed.
  spacesChanged() {
    const fallback = this.workspace.activeId();
    for (const v of this.viewers.values()) {
      if (!this.workspace.space(v.wsId)) v.wsId = fallback;
    }
    this.emit('workspaces:changed', null);
    this.syncWatches();
  }

  // The terminals that die with a space, by title -- for the discard dialog.
  termTitles(wsId) {
    return this.sessions.list().filter((s) => s.wsId === wsId && s.alive).map((s) => s.title);
  }

  dropSpace(id, viewerId, discard = false) {
    this.sessions.assertWorkspaceWritable(id, viewerId);
    // Validation and registry persistence can both fail. Leave the PTYs and
    // any SSH connection untouched until the workspace operation succeeds.
    const connection = this.workspace.conns.get(id);
    if (discard) this.workspace.discardTemp(id);
    else this.workspace.remove(id);
    this.continuity.forgetWhere(r => r.wsId === id);
    this.sessions.killWhere(s => s.wsId === id);
    if (connection) {
      this.workspace.conns.delete(id);
      connection.disconnect().catch(() => {});
    }
  }

  /* A remote space's login page belongs on the machine of whoever clicked
   * "connect" -- which, with devices, need not be this one. So the URL goes as
   * an event to that one viewer, whose renderer opens it in ITS browser. With
   * no owner (a silent reconnect) nothing opens; the banner offers the link. */
  authUrl(url, owner) {
    const v = owner && this.viewers.get(owner.viewerId);
    if (v) { try { v.send('remote:auth', { id: owner.wsId, url }); } catch {} }
  }

  // Only the reviewed recovery method can select a prior run. Never
  // accept a workspace, commands or continuation flags from pty:spawn.
  async startAgent(ctx, {sid, profileId, cols, rows}, previous) {
    const {cfg,workspace:W} = this;
    if (typeof sid !== 'string' || !SID.test(sid)) throw Error('Invalid session id.');
    if ((cols != null && !SessionData.size(cols)) || (rows != null && !SessionData.size(rows)))
      throw Error('Invalid terminal dimensions.');
    const profile = cfg.getCliProfiles().find(p => p.id === profileId);
    if (!profile) throw Error('Unknown CLI profile: ' + profileId);
    const wsId = previous ? previous.row.wsId : ctx.wsId;
    const V = W.scoped(wsId);
    const space = V.active();
    if (space.id !== wsId) throw Error('Workspace unavailable.');
    const conn = W.isRemote(space) ? W.conn(space) : null;
    if (conn && conn.state !== 'up' && !(await conn.silentConnect()))
      throw Error(`${conn.host}: ${conn.message} — use the connect button in the files pane`);
    return this.launch(ctx,{sid,cols,rows},profile,space,conn,previous);
  }

  // Keep the final folder check and spawn synchronous. A template batch has
  // already verified the connection, profile and sizes before its layout CAS.
  launch(ctx,{sid,cols,rows},profile,space,conn,previous) {
    const {cfg,workspace:W} = this;
    const V = W.scoped(space.id), profileId = profile.id;
    const cwd = V.localCwd();
    if (scope(W.space(space.id)) !== scope(space))
      throw Error('The workspace changed. Check the folder and start the terminal again.');
    if (previous) previous.row = previous.check();
    const extra = previous ? SessionData.parameters(profileId,previous.action,previous.row.chat) : [];
    let signals, signalsUnavailable = false;
    try { signals = Signals.prepare(profile,cfg.getSettings(),conn,extra); }
    catch { signalsUnavailable = true; }
    let run;
    try {
      const command = signals?.profile || {...profile,args:[...(profile.args || []),...extra]};
      run = this.continuity.launch({sid,profile,space,cols,rows,signals,command,role:ctx.templateRole},previous,
        ({runId,identity,command,title}) => {
          const {file,args} = shellCommand(command,conn);
          return this.sessions.spawn({
            sid,runId,signals,identity,
            meta:{kind:'agent',wsId:space.id,title:title || ctx.templateRole || profile.name,profileTitle:profile.name,
              profileId:profile.id,signalsUnavailable,taskInput:knownProfile(profile),taskScope:scope(space),
              cwd:conn ? conn.root : cwd,host:conn ? conn.host : null},
            spec:{file,args,cwd,cols,rows,signalFile:signals?.file},
            viewerId:previous || ctx.template ? null : ctx.viewer.id,
          });
        });
    } catch (error) { signals?.close(); throw error; }
    return {id:sid,runId:run.runId,sizeSync:true,accessControl:true,
      workspace:space.name,cwd:conn ? conn.root : cwd,host:conn ? conn.host : null};
  }

  /* ----- remote connect sessions -----
   * RemoteConn calls this through the launchPty hook. Its pty is an ordinary
   * session, so a second viewer can watch -- and answer -- the host-key
   * question or the login URL like any other terminal. */
  launchRemotePty(spec, owner, onData, onExit) {
    const o = owner || {};
    this.sessions.spawn({
      sid: o.sid,
      meta: { kind: 'connect', wsId: o.wsId, title: o.title || 'connect' },
      spec: { ...spec, cwd: process.env.HOME || '/' },
      viewerId: o.viewerId, onData, onExit,
    });
    return o.sid;
  }
}

function methods(host) {
  const W = host.workspace;
  const cfg = host.cfg;

  return {
    'web:providers': () => cfg.getProviders().map(({ id, name, color }) => ({ id, name, color })),
    'web:open': (ctx, { wsId, providerId }) => {
      if (!cfg.getProviders().some(p => p.id === providerId)) throw Error('Unknown web provider.');
      return host.webPanes.request(ctx, 'open', { wsId, providerId });
    },
    'web:pane': async (ctx, { wsId, tabId, input, source }) => {
      if (wsId !== ctx.wsId) throw Error('The selected workspace has changed.');
      if (typeof tabId !== 'string' || tabId.length > 256 ||
          (input && JSON.stringify(input).length > 100000) ||
          (source && JSON.stringify(source).length > 512)) throw Error('Invalid web pane request.');
      const tab = cfg.getViews()[wsId]?.tabs?.find(t => t.id === tabId);
      if (!tab) throw Error('Waiting for this web pane to be saved on the selected computer.');
      const file = input?.type === 'file' ? await host.methods['workspace:fileBytes'](ctx, input.path) : undefined;
      return host.webPanes.request(ctx, input ? 'input' : 'frame', {
        wsId, tabId, providerId: tab.providerId, viewerId: ctx.viewer.id, input, source, file,
      });
    },
    /* ----- spaces ----- */
    'workspaces:list': (ctx) => host.wsState(ctx),
    'workspaces:setActive': (ctx, id, options) => {
      const space = host.setViewerSpace(ctx, id, {forUpload:options?.forUpload === true});
      return space;
    },
    'workspaces:remove': async (ctx, id, expected) => {
      host.sessions.checkWorkspaceRuns(id, expected);
      host.dropSpace(id, ctx.viewer.id);
      host.spacesChanged();
      return host.wsState(ctx);
    },
    // Strip order only -- every viewer's space and every watcher stay as they are.
    'workspaces:reorder': (ctx, ids) => {
      W.reorder(ids);
      host.emit('workspaces:changed', null);
      return host.wsState(ctx);
    },
    'workspaces:rename': (ctx, id, name) => {
      W.updateSpace(id, { name });
      host.emit('workspaces:changed', null);
      return host.wsState(ctx);
    },
    'workspaces:addLocal': (ctx, name, absPath) => {
      const id = W.add(name, hostPath(absPath));
      host.setViewerSpace(ctx, id);
      host.spacesChanged();
      return host.wsState(ctx);
    },
    // Nothing on disk moves; open terminals keep their old cwd.
    'workspaces:setPathTo': (ctx, id, absPath) => {
      const remote = W.isRemote(W.space(id));
      const dest = remote ? String(absPath || '').trim() : hostPath(absPath);
      if (!dest) throw Error('Enter a remote path.');
      W.updateSpace(id, { path: dest });
      host.spacesChanged();
      return host.wsState(ctx);
    },
    // Registering and connecting are deliberately separate. The space exists
    // the moment it is named, so the connect pane -- and every later reconnect,
    // of which there will be many, because Tailscale's check expires on a
    // timer -- runs against a real space through exactly one code path.
    'workspaces:addRemote': (ctx, { name, host: h, path: remotePath }) => {
      const id = W.addRemote(name, h, remotePath);
      host.setViewerSpace(ctx, id);
      host.spacesChanged();
      return host.wsState(ctx);
    },
    'workspaces:tempName': () => W.suggestTempName(),
    'workspaces:addTemp': (ctx, name) => {
      const id = W.addTemp(name);
      host.setViewerSpace(ctx, id);
      host.spacesChanged();
      return host.wsState(ctx);
    },
    // What the discard confirm shows. The terminal list comes from here now:
    // the host is what knows which sessions belong to which space.
    'workspaces:measure': (ctx, id) => {
      const w = W.space(id);
      if (!w) throw new Error('Unknown workspace: ' + id);
      if (!w.temp) throw new Error('Not a temp space: ' + w.name);
      return { name: w.name, path: w.path, ...W.measure(w.path), terms: host.termTitles(id),
        runs: host.sessions.list().filter(s => s.wsId === id && s.alive).map(s => s.runId) };
    },
    'workspaces:discardConfirmed': async (ctx, id, expected) => {
      host.sessions.checkWorkspaceRuns(id, expected);
      const w = W.space(id);
      if (!w || !w.temp) throw new Error('Not a temp space: ' + id);
      host.dropSpace(id, ctx.viewer.id, true);
      host.spacesChanged();
      return host.wsState(ctx);
    },
    'workspaces:promoteTo': (ctx, id, absPath) => {
      W.promote(id, hostPath(absPath));
      host.spacesChanged();
      return host.wsState(ctx);
    },

    /* ----- remote spaces ----- */
    // Opens the one interactive ssh session that may authenticate. The viewer
    // picked the session id, so its pane exists before the first byte does.
    'remote:connect': (ctx, { id, cols, rows, mkdir, sid }) => {
      const space = W.space(id) || W.scoped(ctx.wsId).active();
      if (!W.isRemote(space)) throw new Error('Not a remote space: ' + space.name);
      const conn = W.conn(space);
      const owner = { sid, viewerId: ctx.viewer.id, wsId: space.id, title: 'connect ' + space.host };
      conn.connect({ cols, rows, owner, mkdir }).then(() => host.syncWatches());  // poll once up
      return conn.info();
    },
    'remote:state': (ctx, id) => host.ws(ctx).remoteState(id),
    'remote:disconnect': async (ctx, id) => {
      host.sessions.assertWorkspaceWritable(id, ctx.viewer.id);
      const space = W.space(id);
      if (space && W.isRemote(space)) await W.conn(space).disconnect();
      return host.ws(ctx).remoteState(id);
    },

    /* ----- files (the caller's space) ----- */
    'workspace:getRoot': (ctx) => host.ws(ctx).getRoot(),
    'workspace:transfer': (ctx, req) => host.fileTransfers.call(ctx, req),
    // With no request the desktop gets its usual pruned snapshot. Older hosts
    // ignore the optional argument and return that same array to Android.
    'workspace:tree': (ctx, request) => {
      const ws = host.ws(ctx);
      if (request === undefined) return ws.tree();
      if (request?.wsId !== ctx.wsId || ws.activeId() !== ctx.wsId) throw Error('Selected workspace changed');
      return ws.listDirectory(request);
    },
    'workspace:find': (ctx, request) => host.search.call(ctx,host.ws(ctx),request),
    'workspace:changes': (ctx, request) => require('./changes').changes(host.ws(ctx),request),
    'workspace:read': (ctx, rel) => host.ws(ctx).readText(rel),
    'workspace:readDoc': (ctx, rel) => Documents.read(host.ws(ctx), rel),
    'workspace:preview': (ctx, request) => require('./preview').preview(host.ws(ctx),request),
    'workspace:saveDoc': (ctx, request) => Documents.save(host.ws(ctx), request),
    'workspace:write': async (ctx, rel, content) => { await host.ws(ctx).writeText(rel, content); return true; },
    'workspace:createFile': async (ctx, rel) => { await host.ws(ctx).createFile(rel); return true; },
    'workspace:createFolder': async (ctx, rel) => { await host.ws(ctx).createFolder(rel); return true; },
    'workspace:rename': async (ctx, from, to) => { await host.ws(ctx).rename(from, to); return true; },
    'workspace:trash': async (ctx, rel) => {
      const V = host.ws(ctx);
      const R = V.backend();
      if (R) await R.trash(rel);                 // moves into the space's .tote-trash/
      else await host.platform.trash(V.resolveSafe(rel), V.getRoot());
      return true;
    },
    // A file's bytes for the in-page attach, which runs on the viewer: the
    // webview is there even when the file is not.
    'workspace:fileBytes': async (ctx, rel) => {
      const abs = await host.ws(ctx).localFileFor(rel);
      const stat = fs.statSync(abs);
      if (stat.size > SEND_FILE_MAX) throw new Error('File too large for in-page attach (> 15 MB)');
      return { name: path.basename(abs), b64: fs.readFileSync(abs).toString('base64') };
    },

    // One slice of a file, for a viewer on another machine that needs a real
    // local copy (a PDF or an HTML page for a <webview>). localFileFor makes a
    // remote space's file local HERE first, so this works for those too.
    'workspace:readChunk': async (ctx, rel, offset, length) => {
      const abs = await host.ws(ctx).localFileFor(rel);
      const size = fs.statSync(abs).size;
      const start = Math.max(0, Number(offset) || 0);
      const len = Math.min(CHUNK_MAX, Math.max(0, Number(length) || CHUNK_MAX), Math.max(0, size - start));
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(abs, 'r');
      try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
      return { b64: buf.toString('base64'), size, eof: start + len >= size };
    },
    'workspace:upload': (ctx, request) => host.uploads.receive(ctx,request),

    /* ----- settings that belong to the device ----- */
    // Keep-awake is about the machine that stays awake, so it is set THERE --
    // including from another machine that is looking at it. Sharing is not
    // here on purpose: exposing a machine is decided at that machine.
    'device:diagnostics': async ctx => {
      const operational = await host.platform.diagnostics?.() || {};
      const safe = Diagnostics.report({ ...operational, host: { version: host.platform.version, state: 'current' }, events: [...(operational.events || []), ...host.diagnostics.snapshot()].sort((a,b) => a.at - b.at) });
      // IDs associate live local viewports only. The export sanitizer removes them.
      return { ...safe, terminals: host.sessions.diagnostics(ctx.viewer.id) };
    },
    'device:peers': () => require('./discovery').discoverPeers(Number(cfg.getSettings().devicePort) || 47821),
    'device:settings': () => ({ keepAwake: cfg.getSettings().keepAwake === true }),
    'device:setKeepAwake': (ctx, on) => {
      cfg.saveSettings({ ...cfg.getSettings(), keepAwake: !!on });
      if (host.platform.applyKeepAwake) host.platform.applyKeepAwake();
      return { keepAwake: !!on };
    },

    /* ----- config that belongs to the device ----- */
    // CLI profiles live where the agents run.
    'config:getCliProfiles': () => cfg.getCliProfiles(),
    'config:saveCliProfiles': (ctx, list) => { cfg.saveCliProfiles(list); return true; },
    'views:get': (ctx) => {
      ctx.viewer.viewsBaseline = host.views.snapshot();
      return ctx.viewer.viewsBaseline.views;
    },
    'views:snapshot': () => host.views.snapshot(),
    'views:patch': (ctx, data) => {
      const result = host.views.patch(data);
      if (result.ok) host.emit('views:changed', result.snapshot.views, v => v !== ctx.viewer);
      return result;
    },
    'views:save': (ctx, data) => {
      const result = host.views.legacy(ctx.viewer, data);
      host.emit('views:changed', result.snapshot.views, (v) => v !== ctx.viewer);
      return true;
    },

    /* ----- terminals ----- */
    'pty:available': () => host.ptys.available(),
    'pty:spawn': (ctx, options) => host.startAgent(ctx,options),
    'ops:continuity': (ctx, request) => host.continuity.call(ctx,request),
    'ops:templates': (ctx, request) => host.templates.call(ctx,request),
    'ops:snapshot': ctx => host.operations.snapshot(ctx),
    'ops:tasks': (ctx, request) => host.tasks.call(ctx,request),
    'ops:action': (ctx, request) => host.operations.action(ctx,request),
    'pty:choice': (ctx, request) => host.sessions.reviewChoice(request,ctx.viewer),
    'pty:submit': (ctx, request) => host.sessions.submit(request,ctx.viewer),
    'pty:list': () => host.sessions.list(),
    'pty:attach': (ctx, sid, options) => host.sessions.attach(sid, ctx.viewer.id, options?.readOnly === true, options?.runId),
    'pty:access': (ctx, { id, mode }) => host.sessions.setAccess(id, ctx.viewer.id, mode),
    'pty:detach': (ctx, { id }) => host.sessions.detach(id, ctx.viewer.id),
    'pty:write': (ctx, { id, data, runId, permissionId }) => host.sessions.write(id, data, ctx.viewer.id, runId, permissionId),
    'pty:resize': (ctx, { id, cols, rows, claim = true }) => host.sessions.resize(id, cols, rows, ctx.viewer.id, claim),
    'pty:stop': (ctx, items) => host.sessions.stop(items, ctx.viewer.id),
    'pty:kill': (ctx, { id }) => host.sessions.kill(id, ctx.viewer.id),
    'cli:check': async (ctx, command) => {
      if (!command) return true; // plain shell profile always works
      // A remote space runs the agent on the remote, so that is where it has to
      // exist -- checking this machine would report the opposite of the truth.
      const R = host.ws(ctx).backend();
      if (R) {
        try {
          await R.conn.run(`command -v ${shq(command)} >/dev/null`);
          return true;
        } catch { return false; }
      }
      try {
        const cmd =
          process.platform === 'win32' ? `where "${command}"` : `command -v "${command}"`;
        execSync(cmd, { stdio: 'ignore', shell: process.platform === 'win32' ? undefined : '/bin/sh' });
        return true;
      } catch {
        return false;
      }
    },
  };
}

module.exports = { Host };
