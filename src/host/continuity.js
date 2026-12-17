// The live PTY is always authoritative. An entry without its original run
// can only open a NEW process after a person reviews that exact entry.
// There is deliberately no endpoint for restoring text or terminal input.
const {randomUUID,randomBytes,createHmac} = require('node:crypto');
const Data = require('./sessionData');
const Identity = require('./sessionIdentity');
const {scope} = require('../main/downloads');
const T = require('../renderer/layout');

const changed = () => Error('This session changed. Refresh Sessions before continuing.');

class Continuity {
  constructor(host) {
    this.host = host;
    this.key = randomBytes(32);
    this.pending = new Set();
    this.rows = host.cfg.getSessionRecovery?.().rows || [];
    this.configure();
  }

  configure() {
    this.enabled = !!this.host.cfg.getSessionRecovery && this.host.cfg.getSettings().rememberSessions !== false;
    if (!this.enabled) {
      for (const s of this.host.sessions.map.values()) s.identity?.dispose();
      if (this.rows.length) this.save([]);
    } else {
      // The launch-time scratch sweep may already have removed a workspace.
      const rows = this.rows.filter(r => this.host.workspace.space(r.wsId));
      if (rows.length !== this.rows.length) this.save(rows);
    }
  }

  save(rows) {
    this.host.cfg.saveSessionRecovery({version:1,rows});
    this.rows = rows;
  }

  // PTY exit and hook callbacks cannot throw through the terminal parser.
  // Surface a persistence failure in Sessions and keep the live PTY usable.
  update(runId, fields) {
    const row = this.rows.find(r => r.runId === runId);
    if (!row || this.stopping || Object.keys(fields).every(k => row[k] === fields[k])) return;
    try { this.save(this.rows.map(r => r === row ? {...row,...fields} : r)); }
    catch { this.warning = 'Some session changes could not be saved. Check free space and permissions.'; }
  }

  forgetWhere(test) {
    const rows = this.rows.filter(row => !test(row));
    if (rows.length !== this.rows.length) this.save(rows);
  }

  // Coalesce resizes from a splitter drag. Do not sample the mirror.
  resize() {
    if (!this.enabled || this.timer || this.stopping) return;
    this.timer = setTimeout(() => this.flushSizes(),800);
    this.timer.unref();
  }

  flushSizes() {
    clearTimeout(this.timer);
    this.timer = null;
    const rows = this.rows.map(row => {
      const meta = this.host.sessions.get(row.id);
      if (meta?.runId !== row.runId || meta.cols === row.cols && meta.rows === row.rows) return row;
      return {...row,cols:meta.cols,rows:meta.rows};
    });
    if (rows.some((r,i) => r !== this.rows[i])) {
      try { this.save(rows); } catch { this.warning = 'Terminal sizes could not be saved.'; }
    }
  }

  shutdown() {
    for (const s of this.host.sessions.map.values()) {
      s.identity?.drain();
      s.identity?.dispose();
    }
    this.flushSizes();
    this.stopping = true;
  }

  // This is called synchronously with spawn, after any SSH connection wait.
  // A lost receipt must never leave two usable launch tickets for one run.
  launch({sid,profile,space,cols,rows,signals,command,role}, previous, spawn) {
    if (this.stopping || this.rows.some(r => r.id === sid)) throw changed();
    const runId = randomUUID();
    if (!this.enabled || !Data.line(profile.id) || !Data.line(space.id)) {
      if (previous) throw changed();
      return spawn({runId,command});
    }
    const prior = previous?.row;
    const row = {
      id:sid, runId, wsId:space.id, profileId:profile.id, title:prior?.title || role ||
        (Data.line(profile.name) ? profile.name : profile.id),
      scope:scope(space), profile:Data.fingerprint(profile), at:Date.now(), state:'open',
      cols:Data.size(cols) ? cols : 80, rows:Data.size(rows) ? rows : 24,
      chat:previous?.action === 'resume' ? prior.chat : null,
    };
    const before = this.rows;
    const next = before.filter(r => r !== prior);
    if (next.length >= Data.LIMIT) {
      const index = next.findIndex(r => r.state === 'ended');
      if (index < 0) {
        this.warning = 'Session history is full. This terminal stays on the live host only. Forget old entries to make room.';
        return spawn({runId,command});
      }
      next.splice(index,1);
    }
    try { this.save([...next,row]); }
    catch (error) {
      // An ordinary interactive launch still works with a full disk.
      // A reviewed recovery may not consume a ticket without persisting it.
      if (previous) throw error;
      this.warning = 'Session history could not be saved. New terminals stay on the live host only.';
      return spawn({runId,command});
    }
    let identity;
    if (!space.host && Data.standard(profile)) {
      try {
        identity = Identity.track(profile.id,command,signals,!previous || previous.action === 'restart',
          chat => this.update(runId,{chat}));
      } catch { this.warning = 'Automatic conversation linking is unavailable. You can still link a session ID.'; }
    }
    try {
      return spawn({runId,identity,command:identity?.profile || command,title:row.title});
    } catch (error) {
      identity?.dispose();
      this.save(before);
      throw error;
    }
  }

  describe(ctx, row, profiles, spaces) {
    const live = this.host.sessions.map.get(row.id);
    const space = spaces ? spaces.get(row.wsId) : this.host.workspace.space(row.wsId);
    const p = profiles.find(p => p.id === row.profileId);
    const observing = live?.observers.has(ctx.viewer.id);
    const status = live?.meta.alive ? 'running' : row.state === 'ended' ? 'ended' : 'interrupted';
    const reason = !space || scope(space) !== row.scope ? 'Workspace folder changed' :
      !p || Data.fingerprint(p) !== row.profile ? 'CLI profile changed' :
      !Data.standard(p) ? 'Custom profile · start manually' :
      live && live.meta.runId !== row.runId ? 'Session replaced' :
      observing ? 'Watching in read-only mode' : '';
    const actions = reason ? [] : status === 'running' ?
      (!space.host && Data.supportsLink(p.id) ? ['link'] : []) :
      Data.options(p.id,space.host,row.chat);
    const duplicate = row.chat && this.rows.some(r => r !== row && r.profileId === row.profileId &&
      r.chat === row.chat && r.state === 'open');
    if (duplicate && actions.includes('resume')) actions.splice(actions.indexOf('resume'),1);
    if (!observing && status !== 'running') actions.push('forget');
    const token = createHmac('sha256',this.key)
      .update(JSON.stringify([ctx.viewer.id,row,status,reason,actions])).digest('hex');
    const {id,runId,wsId,title,profileId,at} = row;
    return {id,runId,wsId,title,profileId,at,token,status,actions,chat:observing ? null : row.chat,
      profile:p?.name || profileId, space:space?.name || 'Removed workspace',remote:!!space?.host,
      reason:reason || (duplicate ? 'Conversation linked to another session' : '')};
  }

  snapshot(ctx) {
    const {sessions,cfg,workspace} = this.host;
    const live = sessions.list().filter(s => s.kind === 'agent');
    const profiles = cfg.getCliProfiles();
    const spaces = new Map(workspace.list().map(w => [w.id,w]));
    const rows = this.rows.map(r => this.describe(ctx,r,profiles,spaces));
    const indexed = new Set(rows.map(r => r.runId));
    for (const s of live) {
      if (indexed.has(s.runId)) continue;
      const {id,runId,wsId,title,profileId,startedAt:at} = s;
      rows.push({id,runId,wsId,title,profileId,at,space:spaces.get(wsId)?.name,
        profile:s.profileTitle, status:s.alive ? 'running' : 'ended',actions:[],
        reason:'Live host only'});
    }
    return {version:1,enabled:this.enabled,warning:this.warning,rows:rows.sort((a,b) => b.at-a.at)};
  }

  // Keep the same leaf, siblings, ratio and focus. A phone supplies no
  // layout. The host swaps just the old session reference in its own tree.
  replacePane(row, id) {
    const {wsId} = row;
    const {views,revisions} = this.host.views.snapshot();
    const value = views[wsId];
    if (!value) return;
    let edited = false;
    for (const group of value.groups || (value.tiling ? [value.tiling] : [])) {
      for (const leaf of T.leaves(group.tree)) {
        if (leaf.kind !== 'term' || leaf.ref !== row.id) continue;
        if (id) leaf.ref = id;
        else {
          group.tree = T.removeLeaf(group.tree,leaf.id);
          if (group.focus === leaf.id) group.focus = T.leaves(group.tree)[0]?.id || null;
        }
        edited = true;
      }
    }
    if (!edited) return;
    const result = this.host.views.patch({changes:[{wsId,revision:revisions[wsId],value}]});
    if (!result.ok) throw changed();
    this.host.emit('views:changed',result.snapshot.views);
  }

  async call(ctx, request) {
    const {host} = this;
    if (ctx.viewer.readOnly) throw Error('This device has read-only access.');
    if (request?.type === 'list') return this.snapshot(ctx);
    const check = () => {
      const row = this.rows.find(r => r.id === request?.id);
      if (!this.enabled || !row || this.stopping || host.viewers.get(ctx.viewer.id) !== ctx.viewer ||
          row.runId !== request.runId || row.wsId !== request.wsId) throw changed();
      const state = this.describe(ctx,row,host.cfg.getCliProfiles());
      if (state.token !== request.token || !state.actions.includes(request.type)) throw changed();
      host.sessions.assertWritable(host.sessions.map.get(row.id),ctx.viewer.id);
      return row;
    };
    const row = check();
    if (this.pending.has(row.runId)) throw changed();
    if (request.type === 'link') {
      const chat = request.chat;
      if (chat !== null && !Data.validChat(row.profileId,chat)) throw Error('Enter the exact conversation ID.');
      const normalized = chat && row.profileId !== 'opencode' ? chat.toLowerCase() : chat;
      if (normalized && this.rows.some(r => r !== row && r.profileId === row.profileId &&
        r.chat === normalized && r.state === 'open')) throw Error('That conversation is already linked.');
      this.save(this.rows.map(r => r === row ? {...r,chat:normalized} : r));
      host.sessions.map.get(row.id)?.identity?.dispose();
      return {ok:true};
    }
    if (request.type === 'forget') {
      this.forgetWhere(r => r === row);
    } else {
      this.pending.add(row.runId);
      try {
        const result = await host.startAgent(ctx,{sid:randomUUID(),profileId:row.profileId,
          cols:row.cols,rows:row.rows},{row,action:request.type,check});
        // The process already exists. Never report a layout error as a
        // failed start or encourage a second launch after this point.
        host.sessions.forget(row.id);
        try { this.replacePane(row,result.id); }
        catch { result.layoutPending = true; }
        return {ok:true,id:result.id,runId:result.runId,layoutPending:result.layoutPending};
      } finally { this.pending.delete(row.runId); }
    }
    host.sessions.forget(row.id);
    this.replacePane(row,null);
    return {ok:true};
  }
}
module.exports = {Continuity};
