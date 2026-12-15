// Device policy is managed exclusively on the authenticated local socket.
// A name or address may change. Only a Tailscale stable node ID can be a key.
const {randomUUID} = require('node:crypto');
const TS = require('./tailscale');
const roles = new Set(['full','observe','blocked']);
function valid(data) {
  return data != null && TS.stableId(data.revision) && roles.has(data.defaultRole) &&
    typeof data.suspended === 'boolean' && Array.isArray(data.rules) && data.rules.length <= 2048 &&
    data.rules.every(rule => rule && TS.stableId(rule.id) && roles.has(rule.role) &&
      typeof rule.name === 'string' && rule.name.length <= 120) &&
    new Set(data.rules.map(r => r.id)).size === data.rules.length;
}
function roleFor(data, id) {
  if (data.suspended) return 'blocked';
  // Do not let an older whois response bypass a particular device's rule.
  if (!TS.stableId(id)) return !data.rules.length && data.defaultRole === 'full' ? 'full' : 'blocked';
  return data.rules.find(r => r.id === id)?.role || data.defaultRole;
}
class DeviceAccess {
  constructor(config, server, status = TS.status) {
    this.config = config;
    this.server = server;
    this.status = status;
  }
  role(id) { return roleFor(this.config.getAccess(),id); }
  async discovery() {
    const status = await this.status();
    const policy = this.config.getAccess();
    return {...status,peers:status.peers.filter(p => roleFor(policy,p.id) !== 'blocked')};
  }
  async list() {
    let status;
    try { status = await this.status(); } catch { /* keep existing rules available offline */ }
    const policy = this.config.getAccess();
    const peers = new Map();
    for (const {id,name} of policy.rules) peers.set(id,{id,name,online:false});
    for (const p of status?.peers || []) {
      if (p.ours && TS.stableId(p.id)) peers.set(p.id,{id:p.id,name:String(p.name || p.host || p.id).slice(0,120),
        online:p.online,os:p.os,address:p.ip4});
    }
    const connected = this.server()?.activePeers() || [];
    for (const {id,name} of connected)
      if (TS.stableId(id) && !peers.has(id)) peers.set(id,{id,name,online:true});
    return {revision:policy.revision,defaultRole:policy.defaultRole,suspended:policy.suspended,
      available:!!status && status.backend === 'Running', active:connected.length,
      peers:[...peers.values()].map(p=>({...p,role:policy.rules.find(r => r.id === p.id)?.role || 'default',
        viewers:connected.filter(v => v.id === p.id).length}))};
  }
  async change(request) {
    if (!request || !roles.has(request.role) && request.role !== 'default') throw Error('Invalid device role.');
    const list = await this.list();
    const previous = this.config.getAccess();
    if (request.revision !== previous.revision || list.revision !== previous.revision)
      throw Error('Device permissions changed in another window. Review them again.');
    const policy = {...previous,revision:randomUUID()};
    if (request.id === null && roles.has(request.role)) {
      policy.defaultRole = request.role;
      policy.suspended = false;
    } else {
      const peer = list.peers.find(p => p.id === request.id);
      if (!peer) throw Error('This device is unavailable. Refresh devices first.');
      policy.rules = policy.rules.filter(r => r.id !== peer.id);
      if (request.role !== 'default') policy.rules.push({id:peer.id,name:peer.name,role:request.role});
    }
    if (!valid(policy)) throw Error('Cannot save these device permissions.');
    this.config.saveAccess(policy);
    this.server()?.recheck();
    return this.list();
  }
}

// A restricted viewer gets a synthetic, terminal-only layout. Never forward
// normal settings, paths, command lines, auth panes or unfiltered events.
function terminal(meta) {
  const {id,runId,wsId,kind,title,profileId,alive,exitCode,cols,rows,sizeSync,attention,signaling,working,
    startedAt,endedAt,controller} = meta;
  return {id,runId,wsId,kind,title,profileId,alive,exitCode,cols,rows,sizeSync,attention,signaling,working,
    startedAt,endedAt,controller,readOnly:true,accessControl:true,restricted:true};
}
function observe(host,ctx,method,args) {
  const {sessions,workspace} = host;
  const [id,options] = args;
  const visible = () => sessions.list().filter(s => s.kind === 'agent');
  const row = ({id,name}) => ({id,name});
  switch (method) {
    case 'ops:snapshot': return host.operations.snapshot(ctx);
    case 'workspaces:list': return {active:ctx.viewer.wsId,list:workspace.list().map(row)};
    case 'workspaces:setActive': {
      const ws = workspace.space(id);
      if (!ws) throw Error('Unknown workspace.');
      ctx.viewer.wsId = ws.id;
      return row(ws);
    }
    case 'views:get': case 'views:snapshot': {
      const views = Object.create(null);
      for (const s of visible()) {
        const value = views[s.wsId] ||= {tabs:[],docs:[],groups:[],activeGroup:'g_'+s.id};
        const leaf = 'term_'+s.id;
        value.groups.push({id:'g_'+s.id,name:s.title || 'Terminal',focus:leaf,
          tree:{type:'leaf',kind:'term',ref:s.id,id:leaf}});
      }
      return method === 'views:get' ? views : {protocol:0,revisions:{},views};
    }
    case 'pty:list': return visible().map(terminal);
    case 'pty:attach':
      if (sessions.get(id)?.kind !== 'agent') throw Error('Unavailable terminal.');
      return terminal(sessions.attach(id,ctx.viewer.id,true,options?.runId));
    case 'pty:detach': return sessions.detach(id?.id,ctx.viewer.id);
    case 'config:getCliProfiles': case 'web:providers': return [];
    default: throw Error('This device has read-only access to agent terminals.');
  }
}

module.exports = {DeviceAccess,roleFor,valid,observe};
