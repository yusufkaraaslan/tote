const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {DeviceClient} = require('../src/main/devices');
const {ConfigStore} = require('../src/main/config');
const {DeviceServer} = require('../src/host/server');
const {Host} = require('../src/host/host');
const {DeviceAccess} = require('../src/host/access');
const {HOST,HOST_ONLY} = require('../src/host/channels');
const TS = require('../src/host/tailscale');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'tote-access-'));
  const cfg = new ConfigStore({getPath:()=>root},{onRecovery:()=>{}});
  const status = TS.parseStatus({BackendState:'Running',Self:{UserID:42},Peer:{
    a:{ID:'stable',UserID:42,HostName:'Phone',OS:'android',Online:true},
    b:{ID:'other',UserID:41,HostName:'Not mine'},
    c:{ID:'third',UserID:42,HostName:'Tablet',ShareeNode:true},
    d:{ID:'desk',UserID:42,HostName:'Desktop',Online:true},
  }});
  const world = {cfg,status};
  const access = new DeviceAccess(cfg,()=>world.server,async()=>status);
  const set = async (role,id = 'stable') => access.change({role,id,revision:cfg.getAccess().revision});
  t.after(async()=>{
    await world.server?.stop();
    world.host?.sessions.killWhere(()=>true);
    fs.rmSync(root,{force:true,recursive:true});
  });
  return Object.assign(world,{access,set});
}

test('approvals survive address and hostname changes, with a local gate on recovery',async t=>{
  const {cfg,access,status,set} = fixture(t);
  assert.equal(TS.authorize(42,{Node:{StableID:'stable',User:42},UserProfile:{ID:42}}).id,'stable');
  const original = await access.list();
  assert.deepEqual(original.peers.map(p=>p.id),['stable','desk']);
  assert.equal(access.role('stable'),'full');
  await set('blocked',null);
  await assert.rejects(access.change({revision:original.revision,id:null,role:'full'}),/another window/);
  await assert.rejects(set('full','other'),/unavailable/);
  await assert.rejects(set('full','third'),/unavailable/);
  await set('observe');
  status.peers[0].name = 'Desktop';
  status.peers[0].ip4 = '100.64.12.34';
  assert.equal(access.role('stable'),'observe');
  assert.equal(access.role(null),'blocked');
  assert.equal(access.role('desk'),'blocked');
  assert.deepEqual((await access.discovery()).peers.filter(p=>p.ours).map(p=>p.id),['stable']);
  await set('full'); await set('blocked');
  assert.throws(()=>cfg.saveAccess({...cfg.getAccess(),rules:[{role:'forged'}]}),/Invalid/);
  fs.writeFileSync(path.join(cfg.getDir(),'device-access.json'),'{');
  assert.equal(access.role('stable'),'blocked','backup recovery never silently restores a grant');
  assert((await access.list()).suspended);
  await set('blocked');
  await set('blocked',null);
  assert.equal(access.role('stable'),'blocked');
  assert(!(await access.list()).suspended);
});

test('terminal-only observers use a narrow protocol and can be revoked without stopping agents',async t=>{
  const world = fixture(t);
  const {cfg,access,set} = world;
  const spaces = [{id:'one',name:'First',path:'private-root'},{id:'two',name:'Second',host:'private-host'}];
  let mutations = 0;
  const workspace = {activeId:()=>spaces[0].id,list:()=>spaces,space:id=>spaces.find(w=>w.id===id),watchSpaces(){},
    setActive(){mutations++;}};
  const ptys = {launch:()=>1,kill(){mutations++;},resize(){mutations++;},write(){mutations++;}};
  const host = world.host = new Host({cfg,workspace,ptys,platform:{}});
  const server = world.server = new DeviceServer({host,access,device:'Fixture',tote:require('../release.json').version,
    authorize:()=>({ok:true,id:'stable',name:'Phone'})});
  await server.start({bind:'127.0.0.1',port:0});
  const options = {address:'127.0.0.1',port:server.wss.address().port,device:'test'};
  const events = [];
  const open = async () => {
    const client = new DeviceClient({...options,onEvent:(e,p)=>events.push([e,p])});
    t.after(()=>client.close()); await client.connect(); return client;
  };
  const s = host.sessions.spawn({sid:'a',viewerId:'original',spec:{cols:113,rows:29},
    meta:{wsId:'one',title:'Agent',cwd:'private-path'}});
  host.sessions.spawn({sid:'login',viewerId:'original',spec:{},meta:{wsId:'one',kind:'connect'}});
  const probe = () => new Promise((resolve,reject)=>{
    const ws = new (require('ws'))('ws://127.0.0.1:'+options.port);
    ws.once('open',()=>ws.send(JSON.stringify({t:'hello',v:1,role:'probe',alerts:1,inbox:1})));
    ws.once('message',data=>{ resolve(JSON.parse(data)); ws.close(); });
    ws.once('error',reject);
  });
  const full = await open();
  const source = host.sessions.map.get(s.id).meta;
  source.attention = {kind:'reply',id:'request',body:'private test'};
  const tick = await probe();
  assert.deepEqual(tick.alerts,{version:1,partial:false,items:[
    {id:'a',runId:s.runId,wsId:'one',attentionId:'request',type:'attention'}]});
  assert.ok(!tick.inbox && !JSON.stringify(tick).includes('private'));
  source.attention.sentAt=Date.now();
  assert.deepEqual((await probe()).alerts.items,[]);
  source.attention=null;
  const items=Array.from({length:160},(_,i)=>({...source,id:'item-'+i,runId:'run-'+i,
    attention:{kind:'review',id:'report-'+i,at:i,note:'private'}}));
  const limited=host.operations.alerts.call({host:{sessions:{list:()=>items}}});
  assert(limited.partial && limited.items.length===128);
  assert.equal(limited.items[0].attentionId,'report-159');
  assert.equal(limited.items[0].type,'review');
  assert(!JSON.stringify(limited).includes('private'));
  assert.equal((await access.list()).active,1);
  assert.equal((await full.call('pty:list')).length,2);
  await assert.rejects(full.call('local:setAccess',[{}]),/Not callable/);
  const closed = new Promise(resolve=>{full.onClose=resolve;});
  await set('observe');
  assert.equal(await closed,4003);
  const c = await open();
  assert.equal(c.remote.readOnly,true);
  const restricted = await probe();
  assert.ok(!restricted.alerts && !restricted.inbox);
  const call = (method,...args)=>c.call(method,args);
  const registry = await call('workspaces:list');
  assert.doesNotMatch(JSON.stringify(registry),/private/);
  await call('workspaces:setActive','two');
  assert.equal((await call('workspaces:list')).active,'two');
  assert.equal(workspace.activeId(),'one');
  const views = await call('views:snapshot');
  assert.equal(views.protocol,0);
  assert.equal(views.views.one.groups[0].tree.ref,'a');
  assert.equal((await call('ops:snapshot')).readOnly,true);
  const [session] = await call('pty:list');
  assert.equal(session.cwd,undefined);
  assert.equal(session.restricted,true);
  await assert.rejects(call('pty:attach','login'),/Unavailable/);
  const meta = await call('pty:attach','a',{readOnly:false});
  assert.equal(meta.readOnly,true);
  assert.equal(meta.cwd,undefined);
  host.emit('views:changed',{private:'secret'});
  host.emit('remote:state',{private:'secret'});
  host.sessions.onData('a','Observable terminal');
  const allowed = new Set(['workspaces:list','workspaces:setActive','views:get','views:snapshot',
    'config:getCliProfiles','web:providers','ops:snapshot','pty:list','pty:attach','pty:detach']);
  for (const m of [...HOST,...HOST_ONLY]) if (!allowed.has(m))
    await assert.rejects(call(m,{id:'a',runId:s.runId,wsId:'one',mode:'control',data:'not sent'}),/read-only/,m);
  assert.equal(mutations,0);
  assert.doesNotMatch(JSON.stringify(events),/secret/);
  assert.match(JSON.stringify(events),/Observable terminal/);
  const revoked = new Promise(resolve=>{c.onClose=resolve;});
  await set('blocked');
  assert.equal(await revoked,4003);
  assert.equal(host.sessions.get('a').alive,true);
  assert.equal(host.sessions.get('a').cols,113);
  assert.equal(server.activePeers().length,0);
  await assert.rejects(open(),/refused/);
  assert.equal(mutations,0);
});
