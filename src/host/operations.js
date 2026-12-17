const {randomUUID} = require('node:crypto');
const Inbox = require('../shared/inbox');

// Metadata comes from the host that owns the PTY, independent of the selected
// workspace. Never put cwd, command lines, user input or output in the Inbox.
class Operations {
  constructor(host) { this.host = host; }
  snapshot(ctx, preview=false) {
    const {workspace, sessions} = this.host;
    const spaces = workspace.list().map(({id,name}) => ({id,name}));
    const rows = sessions.list().filter(s => s.kind === 'agent').map(s => ({
      id:s.id, runId:s.runId, wsId:s.wsId, title:s.title, profileId:s.profileId, profileTitle:s.profileTitle,
      alive:s.alive, exitCode:s.exitCode, viewers:s.viewers, startedAt:s.startedAt, endedAt:s.endedAt,
      lastOutputAt:s.lastOutputAt, lastEventAt:s.lastEventAt, attention:s.attention,
      working:s.working, source:s.agentSource, signaling:s.signaling, signalsUnavailable:s.signalsUnavailable,
      taskInput:!!s.taskInput && !ctx.viewer.readOnly,
      readOnly:!!ctx.viewer.readOnly || sessions.map.get(s.id).observers.has(ctx.viewer.id),
    }));
    const result = {version:1, spaces, sessions:rows, readOnly:!!ctx.viewer.readOnly};
    if (!preview && !ctx.viewer.readOnly && this.host.cfg.getTasks) {
      try { result.tasks = this.host.tasks.snapshot(); }
      catch { result.tasksUnavailable = true; }
    }
    return result;
  }
  // The phone may request a small foreground preview with its authenticated
  // probe. Never add task content, unreferenced workspaces or terminal text.
  preview(readOnly = false) {
    const {spaces,sessions} = this.snapshot({viewer:{readOnly}},true);
    const names = new Map(spaces.map(w => [w.id,w.name]));
    const result = {version:1, spaces:[], sessions:[], readOnly, partial:false};
    const included = new Set();
    let left = 96 * 1024 - 256;
    const rank = s => s.attention ? 0 : s.alive ? 1 : 2;
    for (const s of sessions.sort((a,b) => rank(a)-rank(b))) {
      const space = !included.has(s.wsId) && names.has(s.wsId) && {id:s.wsId, name:names.get(s.wsId)};
      const {id,runId,wsId,title,profileTitle,alive,exitCode,startedAt,endedAt,lastOutputAt,attention,working,signaling,signalsUnavailable} = s;
      const row = {id,runId,wsId,title,profileTitle,alive,exitCode,startedAt,endedAt,lastOutputAt,attention,working,signaling,signalsUnavailable};
      const bytes = Buffer.byteLength(JSON.stringify([space,row]));
      if (bytes > left || result.sessions.length >= 128) { result.partial = true; continue; }
      left -= bytes;
      if (space) { result.spaces.push(space); included.add(space.id); }
      result.sessions.push(row);
    }
    return result;
  }
  // An explicitly enabled Android background check only needs routing IDs
  // and a generic notification category. No names, prompts, paths or output.
  alerts() {
    const result = {version:1,items:[],partial:false};
    let left = 48*1024;
    const active = this.host.sessions.list()
      .filter(s=>s.kind==='agent' && s.attention?.id && !s.attention.sentAt)
      .sort((a,b)=>(b.attention.at||0)-(a.attention.at||0));
    for (const s of active) {
      const kind = Inbox.kind(s);
      if (!['reply','permission','failed','review'].includes(kind)) continue;
      const {id,wsId,runId} = s;
      if (![id,wsId,runId,s.attention.id].every(key=>typeof key==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(key))) {
        result.partial = true;
        continue;
      }
      const entry = {id,wsId,runId,attentionId:s.attention.id,type:kind==='review'?'review':'attention'};
      const size = Buffer.byteLength(JSON.stringify(entry))+1;
      if (size > left || result.items.length >= 128) { result.partial = true; continue; }
      left -= size;
      result.items.push(entry);
    }
    return result;
  }
  session(ctx, request) {
    const sessions = this.host.sessions;
    const s = sessions.map.get(request?.id);
    if (!s || s.meta.kind !== 'agent' || s.meta.runId !== request.runId || s.meta.wsId !== request.wsId)
      throw Error('This session changed. Refresh the Inbox first.');
    sessions.assertWritable(s,ctx.viewer.id);
    s.signals?.drain(s.meta);
    return s;
  }
  action(ctx, request) {
    if (ctx.viewer.readOnly) throw Error('This device has read-only access.');
    const {meta} = this.session(ctx,request);
    if (request.type === 'name') {
      if (!meta.alive || request.previousTitle !== meta.title)
        throw Error('This session ended or its name changed. Reopen it before renaming.');
      const name = request.name;
      if (typeof name !== 'string' || name.length > 64 ||
          /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(name))
        throw Error('Use one line of up to 64 characters for the name.');
      meta.title = name.trim().normalize('NFC') || meta.profileTitle;
      this.host.continuity?.update(meta.runId,{title:meta.title});
    } else if (request.type === 'mark') {
      if (meta.attention) throw Error('This session already has a request.');
      meta.attention = {kind:'review', id:randomUUID(), at:Date.now(), manual:true};
    } else if (request.type === 'acknowledge') {
      if (!meta.attention || meta.attention.id !== request.attentionId)
        throw Error('The request changed. Review the latest event first.');
      meta.attention = null;
    } else throw Error('Unknown Inbox action.');
    return {ok:true};
  }
}
module.exports = {Operations};
