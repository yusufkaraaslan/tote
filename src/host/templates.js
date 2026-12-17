// A review is bound to one viewer, workspace, layout and configuration. No
// command, session identifier or saved input is accepted from a template.
const {randomUUID,createHash} = require('node:crypto');
const fs = require('node:fs');
const {scope} = require('../main/downloads');
const {docKind} = require('../main/workspace');
const Profiles = require('./sessionData');
const TemplatesModel = require('../shared/workspaceTemplates');
const T = require('../renderer/layout');
const {starter} = require('../shared/tasks');

const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const changed = () => Error('The workspace, layout or available tools changed. Review the template again.');
const expired = () => Error('This preview expired or was used. Check the destination before opening another copy.');
const leaves = plan => plan.groups.flatMap(g => T.leaves(g.tree));

function workflows(cfg) {
  const builtIn = starter.map((w,i)=>({...w,id:'starter-'+i}));
  return builtIn.concat(cfg.getTasks().workflows.map(({id,title,steps})=>({id,title,steps})));
}

async function documentReady(ws,path) {
  if (docKind(path) === 'binary') return false;
  try {
    const remote = ws.backend();
    if (remote) return (await remote.stat(path)).type === 'file';
    return fs.statSync(ws.resolveSafe(path)).isFile();
  } catch { return false; }
}

class Templates {
  constructor(host) {
    this.host = host;
    this.tickets = new Map();
  }
  cancel(viewerId) { this.tickets.delete(viewerId); }

  capture(ctx) {
    const {sessions,continuity,views} = this.host;
    return TemplatesModel.capture(views.snapshot().views[ctx.wsId],sid=>{
      const meta = sessions.get(sid);
      if (meta) return meta.kind === 'agent' && meta.wsId === ctx.wsId ? meta.profileId : null;
      return continuity.rows.find(r=>r.id === sid && r.wsId === ctx.wsId)?.profileId;
    }, process.platform === 'win32');
  }

  inspect(ctx,record) {
    const {host} = this;
    const {wsId,origin} = record;
    const space = host.workspace.space(wsId);
    if (!space || host.viewers.get(ctx.viewer.id) !== ctx.viewer || ctx.viewer.readOnly ||
        ctx.viewer.wsId !== origin || ctx.wsId !== origin) throw changed();
    const snap = host.views.snapshot();
    const revision = snap.revisions[wsId] ?? null;
    const providers = host.cfg.getProviders(), profiles = host.cfg.getCliProfiles();
    // Bind even the settings that are deliberately never sent to the viewer.
    const signature = hash([scope(space),space.name,revision,providers,profiles]);
    if (record.signature && signature !== record.signature) throw changed();
    return {space,revision,before:snap.views[wsId],signature,profiles,providers};
  }

  async check(ctx,record) {
    const {profiles,providers,space,signature} = this.inspect(ctx,record);
    record.signature = signature;
    const {host} = this;
    const ws = host.workspace.scoped(space.id);
    const conn = host.workspace.conn(space);
    const offline = conn && conn.state !== 'up';
    const checked = new Map();
    const checks = [];
    // Limit simultaneous SSH operations. Do not begin an interactive login,
    // run a configured custom command, read a document or open a provider.
    for (const lf of leaves(record.plan)) {
      if (this.tickets.get(ctx.viewer.id) !== record) throw expired();
      let name = 'Files', reason = '';
      if (lf.kind === 'term') {
        const profile = profiles.find(p=>p.id === lf.profileId);
        name = profile?.name || lf.profileId;
        if (!profile) reason = 'Missing CLI profile';
        else if (!Profiles.standard(profile)) reason = 'Custom command · open manually';
        else if (!host.ptys.available().ok) reason = 'Terminals unavailable';
        else if (offline) reason = 'Connect to SSH first';
        else {
          if (!checked.has(profile.id)) checked.set(profile.id,
            await host.methods['cli:check']({viewer:ctx.viewer,wsId:space.id},profile.command));
          if (!checked.get(profile.id)) reason = 'CLI not installed';
        }
      } else if (lf.kind === 'web') {
        const provider = providers.find(p=>p.id === lf.providerId);
        name = provider?.name || lf.providerId;
        if (!provider) reason = 'Provider unavailable';
        else if (provider.local) reason = 'Local service · open manually';
      } else if (lf.kind === 'doc') {
        name = lf.path;
        if (offline) reason = 'Connect to SSH first';
        else if (!await documentReady(ws,lf.path)) reason = 'File missing or unavailable';
      }
      checks.push({name,reason});
    }
    return checks;
  }

  async preview(ctx,req) {
    if (typeof req.wsId !== 'string' || !TemplatesModel.valid(req.plan)) throw Error('Invalid workspace template.');
    const record = {wsId:req.wsId,origin:ctx.wsId,plan:structuredClone(req.plan),token:randomUUID()};
    this.tickets.set(ctx.viewer.id,record);
    const checks = await this.check(ctx,record);
    const {space} = this.inspect(ctx,record);
    if (this.tickets.get(ctx.viewer.id) !== record) throw expired();
    const options = workflows(this.host.cfg);
    record.workflows = new Map(options.map(w=>[w.id,hash(w)]));
    record.checks = checks;
    record.until = Date.now()+180000;
    return {token:record.token,wsId:space.id,name:space.name,checks,
      workflows:options.map(({id,title,steps})=>({id,title,count:steps.length}))};
  }

  reviewed(ctx,req) {
    const record = this.tickets.get(ctx.viewer.id);
    if (!record || !record.until || record.until < Date.now() || record.token !== req.token || record.wsId !== req.wsId)
      throw expired();
    return record;
  }

  workflow(record,id) {
    const workflow = workflows(this.host.cfg).find(w=>w.id === id);
    if (!workflow || record.workflows.get(id) !== hash(workflow)) throw changed();
    return workflow;
  }

  async apply(ctx,req) {
    const {host} = this, key = ctx.viewer.id;
    const record = this.reviewed(ctx,req);
    const deadline = record.until;
    record.until = 0; // Consume before asynchronous checks. Never replay a launch.
    const slots = req.slots;
    if (!Array.isArray(slots) || !slots.length || slots.length > record.checks.length ||
        new Set(slots).size !== slots.length || slots.some(n=>!Number.isInteger(n) || record.checks[n]?.reason !== ''))
      throw Error('Select available panes from this preview.');
    const checks = await this.check(ctx,record);
    if (this.tickets.get(key) !== record || Date.now() > deadline) throw expired();
    this.cancel(key);
    if (slots.some(i=>checks[i].reason)) throw changed();
    const {space,before,revision,profiles} = this.inspect(ctx,record);
    const wsId = space.id;
    const conn = host.workspace.conn(space);
    const workflow = req.workflow == null ? null : this.workflow(record,req.workflow);
    const {view,active,added,launches} = TemplatesModel.expand(before,record.plan,new Set(slots),randomUUID);
    const launchesById = launches.map(job=>{
      const profile = profiles.find(p=>p.id === job.profileId);
      if (!Profiles.standard(profile) || (conn && conn.state !== 'up')) throw changed();
      const size = req.sizes?.[job.slot];
      if (!Profiles.size(size?.cols) || !Profiles.size(size?.rows)) throw Error('Check terminal dimensions.');
      return {...job,profile,cols:size.cols,rows:size.rows};
    });

    // The first irreversible operation is a revision-checked append. No await
    // between this point, all launches and the final patch for failed panes.
    const saved = host.views.patch({changes:[{wsId,revision,value:view}]});
    if (!saved.ok) throw changed();
    const failed = [], started = [];
    let taskCount = 0, warning = '';
    try {
      for (const job of launchesById) {
        try {
          const run = host.launch({viewer:ctx.viewer,wsId,template:true,templateRole:job.role},job,job.profile,space,conn);
          started.push(run.id);
        } catch {
          failed.push(job.slot);
          for (const g of added) {
            const leaf = T.leaves(g.tree).find(l => l.ref === job.sid);
            if (!leaf) continue;
            g.tree = T.removeLeaf(g.tree,leaf.id);
            if (g.focus === leaf.id) g.focus = T.leaves(g.tree)[0]?.id || null;
          }
        }
      }
      if (failed.length) {
        view.groups = view.groups.filter(g=>!added.includes(g) || g.tree);
        if (!view.groups.some(g=>g.id === view.activeGroup)) view.activeGroup = view.groups[0]?.id || null;
        const value = added.some(g=>g.tree) ? view : before ?? null;
        try {
          if (!host.views.patch({changes:[{wsId,revision:saved.snapshot.revisions[wsId],value}]}).ok)
            warning = 'Refresh the layout to check failed panes.';
        } catch { warning = 'Could not clean up missing panes. Inspect the layout before continuing.'; }
      } else if (workflow) {
        try {
          taskCount = host.tasks.call(ctx,{op:'queue',id:randomUUID(),wsId,steps:workflow.steps}).count;
        } catch { warning = 'The groups were added but the workflow could not be confirmed. Check Tasks before adding it again.'; }
      }
    } finally { host.emit('views:changed',null); }
    const opened = added.filter(g=>g.tree);
    return {wsId,group:opened.find(g=>g.id === active)?.id || opened[0]?.id || null,
      groups:opened.length,started:started.length,failed,taskCount,warning};
  }

  call(ctx,req) {
    if (ctx.viewer.readOnly) throw Error('Templates require full access.');
    if (req?.op === 'capture') return this.capture(ctx);
    if (req?.op === 'preview') return this.preview(ctx,req);
    if (req?.op === 'workflow') {
      const record = this.reviewed(ctx,req);
      this.inspect(ctx,record);
      return this.workflow(record,req.workflow);
    }
    if (req?.op === 'apply') return this.apply(ctx,req);
    throw Error('Unknown template operation.');
  }
}
module.exports = {Templates};
