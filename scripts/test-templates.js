const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {randomUUID} = require('node:crypto');
const {ConfigStore} = require('../src/main/config');
const {WorkspaceManager} = require('../src/main/workspace');
const {Host} = require('../src/host/host');
const {DeviceServer} = require('../src/host/server');
const {DeviceClient} = require('../src/main/devices');
const Model = require('../src/shared/workspaceTemplates');
const Library = require('../src/main/templateLibrary');
const T = require('../src/renderer/layout');
const [dev,research] = require('../config/workspace-starters.json');
const leaves = plan => plan.groups.flatMap(g => T.leaves(g.tree));
const size = {cols:105,rows:41};
const all = new Set([0,1,2,3,4]);
const selected = (p,slots = [...all],workflow = null) => ({op:'apply',wsId:p.wsId,token:p.token,
  slots,sizes:{1:size,2:size,3:size},workflow});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-templates-'));
  const cfg = new ConfigStore({getPath:()=>dir},{onRecovery:()=>{}});
  const spaces = ['alpha','beta'].map(id=>({id,path:path.join(dir,id),name:id.toUpperCase()}));
  for (const w of spaces) fs.mkdirSync(w.path);
  fs.writeFileSync(path.join(spaces[1].path,'README.md'),'# Existing document');
  cfg.saveWorkspaces({active:'alpha',list:spaces});
  cfg.saveSettings({agentSignals:false,shareDevice:false});
  const launches = [], input = [];
  const ptys = {
    available:()=>({ok:true}),
    launch(spec) {
      if (ptys.fail?.(spec)) throw Error('Test launch failed.');
      launches.push(spec);
      return launches.length;
    },
    write(id,value) { input.push(value); },
    resize() {}, kill() {},
  };
  const workspace = new WorkspaceManager(cfg);
  workspace.watchSpaces = async()=>{};
  const host = new Host({cfg,workspace,ptys,platform:{}});
  host.methods['cli:check'] = async()=>true;
  for (const id of ['desktop','another','observer']) host.addViewer({id,readOnly:id==='observer',send(){}});
  const op = (req,id = 'desktop') => host.call('ops:templates',id,[req]);
  const preview = (wsId='beta',plan=dev.plan) => op({op:'preview',wsId,plan});
  t.after(()=>{
    host.continuity.shutdown();
    for (const id of host.sessions.map.keys()) host.sessions.forget(id);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return {dir,cfg,host,spaces,op,preview,launches,input,ptys,workspace};
}

test('templates have a closed portable schema, including nested layout nodes',()=>{
  for (const item of [dev,research]) assert.ok(Model.valid(item.plan));
  for (const attack of [plan=>{plan.token='hidden';},plan=>{plan.groups[0].task={};},
    plan=>{leaves(plan)[2].command='run';},plan=>{leaves(plan)[1].args=['--resume'];},
    plan=>{leaves(plan)[2].role='first\nsecond';},plan=>{plan.groups[0].tree.ratio=Infinity;},
    plan=>{plan.groups[0].focus=3;},plan=>{plan.active=-1;},plan=>{plan.groups[1].tree.a={kind:'files',type:'leaf'};
      plan.groups[1].tree.b={kind:'files',type:'leaf'};},plan=>{plan.groups.length++;}]) {
    const plan = structuredClone(dev.plan);
    attack(plan);
    assert.equal(Model.valid(plan),false);
  }
  for (const value of ['../file','a/./b','double//file','con.txt','Dir/COM4','*.txt','foo/../file','c:\\data','C:/work/a','//net/file',
    '/etc/test','docs/x:stream','a\0b','file.','dir /f','x\\y','a/\u202ereport.pdf']) assert.equal(Model.portable(value),false,value);
  for (const value of ["docs/A&B İzmir's notes.md",'日本語/文献.pdf','sub/.env.example']) assert.ok(Model.portable(value));
  const limit = structuredClone(dev.plan);
  limit.groups = Array(12).fill(dev.plan.groups[0]);
  assert.equal(Model.valid(limit),false);
});

test('capture rebuilds IDs and omits chats, command lines, drafts, unsafe documents and unavailable sessions',()=>{
  const {view,launches} = Model.expand(null,dev.plan,all,randomUUID);
  const second = Model.expand(view,research.plan,all,randomUUID).view;
  second.docs[0].path = 'src\\note.md';
  second.docs[0].text = 'private unsaved';
  second.tabs[0].url = 'https://test.invalid/private?token=hidden';
  second.groups[0].tree.b.b.input = 'private history';
  const captured = Model.capture(second,sid=>launches.find(l=>l.sid===sid && l.slot!==1)?.profileId,true);
  assert.deepEqual(captured.omitted,['terminal']);
  assert.ok(Model.valid(captured.plan));
  assert.ok(leaves(captured.plan).some(l=>l.path==='src/note.md'));
  assert.equal(captured.plan.groups[0].focus,1);
  const text = JSON.stringify(captured);
  for (const forbidden of ['private','token','unsaved','history','url','cwd','role',...leaves(second).map(l=>l.id),...launches.map(l=>l.sid)])
    assert.equal(text.includes(forbidden),false);
  assert.ok(Model.capture(second,()=>null).omitted.includes('document'));
  assert.throws(()=>Model.capture(null,()=>null),/Open/);
});

test('template library handles duplicate, rename, stale windows and validation without changing workspaces',t=>{
  const {cfg} = fixture(t);
  const call = request=>Library.call(cfg,request);
  const save = title=>call({op:'save',title,plan:dev.plan});
  const created = save('Build');
  const original = created.items[0];
  assert.throws(()=>save('  bUild  '),/already/);
  assert.throws(()=>save(dev.title),/already/);
  assert.throws(()=>call({op:'save',title:'Test',plan:{...dev.plan,views:[]}}),/relative/);
  const duplicate = save('Build copy').items[1];
  assert.notEqual(duplicate.id,original.id);
  const renamed = call({op:'edit',...original,title:'Shipping'}).items[0];
  assert.notEqual(renamed.revision,original.revision);
  assert.throws(()=>call({op:'delete',...original}),/another window/);
  assert.deepEqual(call({op:'delete',...renamed}).items,[duplicate]);
  assert.throws(()=>cfg.write('workspace-templates.json',{version:1,items:[{...duplicate,url:'private'}]}));
  assert.deepEqual(call({op:'list'}).items,[duplicate]);
  assert.deepEqual(cfg.getViews(),{});
});

test('opening the same reviewed team twice appends new groups and runs, with no replay or task delivery',async t=>{
  const f = fixture(t);
  f.cfg.saveViews({beta:{groups:[{tree:null,id:'g',name:'Build',focus:null}],tabs:[],docs:[],activeGroup:'g'}});
  const p = await f.preview();
  assert.ok(p.checks.every(c=>c.reason===''));
  assert.equal(f.launches.length,0);
  assert.equal(f.cfg.getTasks().tasks.length,0);
  const results = await Promise.allSettled([f.op(selected(p,[...all],'starter-0')),f.op(selected(p))]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const first = results[0].value;
  assert.deepEqual([first.groups,first.started,first.taskCount],[2,3,3]);
  const before = f.cfg.getViews().beta;
  const second = await f.op(selected(await f.preview()));
  const after = f.cfg.getViews().beta;
  assert.equal(second.taskCount,0);
  assert.notEqual(first.group,second.group);
  assert.deepEqual(after.groups.slice(0,3),before.groups);
  assert.deepEqual(after.groups.map(g=>g.name),['Build','Build (2)','Review','Build (3)','Review (2)']);
  assert.equal(after.activeGroup,'g');
  assert.equal(new Set(leaves(after).map(l=>l.id)).size,10);
  assert.equal(new Set(leaves(after).map(l=>l.ref).filter(Boolean)).size,8);
  assert.equal(new Set(f.host.sessions.list().map(s=>s.runId)).size,6);
  assert.ok(f.launches.every(l=>l.cols===size.cols && l.rows===size.rows && l.cwd===f.spaces[1].path));
  assert.deepEqual(f.host.sessions.list().slice(0,3).map(m=>m.title),['Architect','Developer','Reviewer']);
  const tasks = f.cfg.getTasks().tasks;
  assert.ok(tasks.every(task=>task.wsId==='beta' && task.status==='queued' && !task.agent));
  assert.equal(tasks[1].after,tasks[0].id);
  assert.deepEqual(f.input,[]);
  assert.equal(f.host.ctx('desktop').wsId,'alpha');
  await f.host.call('workspaces:setActive','desktop',['beta']);
  assert.equal(leaves((await f.op({op:'capture'})).plan).filter(l=>l.kind==='term').length,6);
});
test('a missing tool, unavailable provider or document is skipped only by explicit choice',async t=>{
  const f = fixture(t);
  const profiles = f.cfg.getCliProfiles();
  profiles.find(p=>p.id==='codex').command = 'custom-program';
  f.cfg.saveCliProfiles(profiles);
  const checked = [];
  f.host.methods['cli:check'] = async(ctx,command)=>{ checked.push([ctx.wsId,command]); return false; };
  const preview = await f.preview('alpha');
  assert.deepEqual(checked,[['alpha','claude']]);
  assert.match(preview.checks[1].reason,/not installed/);
  assert.match(preview.checks[2].reason,/Custom/);
  assert.match(preview.checks[4].reason,/missing/);
  await assert.rejects(f.op(selected(preview)),/available/);
  f.cfg.saveProviders(f.cfg.getProviders().filter(p=>p.id!=='gemini'));
  const p = await f.preview('alpha',research.plan);
  assert.match(p.checks[4].reason,/unavailable/);
  const result = await f.op(selected(p,[1,2]));
  assert.equal(result.groups,1);
  assert.deepEqual(f.cfg.getViews().alpha.tabs.map(tab=>tab.providerId),['chatgpt','claude']);
  assert.equal(f.launches.length,0);
  const copy = await f.preview('alpha',research.plan);
  await f.op(selected(copy,[1,2]));
  assert.equal(new Set(f.cfg.getViews().alpha.tabs.map(tab=>tab.id)).size,4);
});

test('tickets bind the viewer, pane choices, tool configuration, destination and layout',async t=>{
  const f = fixture(t);
  const req = selected(await f.preview());
  await assert.rejects(f.op(req,'another'));
  await assert.rejects(f.op(req,'observer'));
  await assert.rejects(f.op({op:'capture'},'observer'));
  await assert.rejects(f.op({...req,wsId:'alpha'}));
  for (const slots of [[],[1,1],[999],['1'],[-1]]) await assert.rejects(f.op(selected(await f.preview(),slots)));
  await assert.rejects(f.op({...selected(await f.preview()),sizes:{}}),/dimensions/);
  const invalidated = async (action) => {
    const r = selected(await f.preview(),[0,2,4]);
    action();
    await assert.rejects(f.op(r),/changed|expired/);
  };
  await invalidated(()=>f.host.templates.tickets.get('desktop').until=1);
  await invalidated(()=>f.cfg.saveViews({beta:{groups:[],tabs:[],docs:[]}}));
  await invalidated(()=>f.cfg.saveWorkspaces({active:'alpha',list:[f.spaces[0],{...f.spaces[1],rootVersion:randomUUID()}]}));
  await invalidated(()=>f.cfg.saveCliProfiles(f.cfg.getCliProfiles().slice(1)));
  await invalidated(()=>f.cfg.saveProviders([]));
  await invalidated(()=>f.host.ctx('desktop').viewer.wsId='beta');
  assert.deepEqual(f.launches,[]);
  assert.equal(f.cfg.getViews().beta.groups.length,0);
});

test('an edited workflow, missing file or disconnected viewer cancels the entire reviewed operation',async t=>{
  const f = fixture(t);
  const stored = {id:randomUUID(),revision:randomUUID(),title:'My queue',steps:[{title:'Review',body:'Read the spec.'}]};
  f.cfg.saveTasks({version:1,tasks:[],workflows:[stored]});
  const p = await f.preview();
  assert.ok(!JSON.stringify(p).includes('Read the spec.'));
  const read = {op:'workflow',wsId:p.wsId,token:p.token,workflow:stored.id};
  assert.deepEqual((await f.op(read)).steps,stored.steps);
  await assert.rejects(f.op(read,'another'));
  await assert.rejects(f.op(read,'observer'));
  stored.steps[0].body='Different instructions.';
  f.cfg.saveTasks({version:1,tasks:[],workflows:[stored]});
  await assert.rejects(f.op(read),/changed/);
  await assert.rejects(f.op(selected(p,[...all],stored.id)),/changed/);
  const q = await f.preview();
  fs.unlinkSync(path.join(f.spaces[1].path,'README.md'));
  await assert.rejects(f.op(selected(q)),/changed/);
  const a = await f.preview();
  const promise = f.op(selected(a,[2]));
  f.host.removeViewer('desktop');
  await assert.rejects(promise,/expired|changed/);
  assert.deepEqual(f.cfg.getTasks().tasks,[]);
  assert.deepEqual(f.cfg.getViews(),{});
  assert.deepEqual(f.launches,[]);
});

test('an SSH workspace stays offline until the user connects',async t=>{
  const f = fixture(t);
  const id = f.workspace.addRemote('Remote','test.invalid','~/fixture');
  const called = [];
  f.workspace.conns.set(id,{state:'offline',silentConnect(){called.push('connect');},run(){called.push('run');}});
  f.host.methods['cli:check'] = ()=>{ called.push('cli'); return true; };
  const preview = await f.preview(id);
  assert.ok(preview.checks.slice(1).every(c=>c.reason.includes('SSH')));
  assert.deepEqual(called,[]);
  assert.equal(f.workspace.space(id).path,'~/fixture');
  assert.deepEqual(f.launches,[]);
});

test('project file symlinks outside a workspace are unavailable',{skip:process.platform==='win32'},async t=>{
  const f = fixture(t);
  fs.symlinkSync(path.join(f.spaces[1].path,'README.md'),path.join(f.spaces[0].path,'README.md'));
  assert.match((await f.preview('alpha')).checks[4].reason,/missing/);
});

test('partial and complete launch failures keep existing work and cannot retry or enqueue a workflow',async t=>{
  const f = fixture(t);
  f.ptys.fail = ()=>f.launches.length===1;
  const p = selected(await f.preview(),[1,2,3],'starter-0');
  const r = await f.op(p);
  assert.deepEqual(r.failed,[2,3]);
  assert.equal(r.groups,1);
  const before = f.cfg.getViews();
  assert.equal(leaves(before.beta).length,1);
  assert.equal(f.host.sessions.list().length,1);
  await assert.rejects(f.op(p),/expired/);
  const failed = await f.op(selected(await f.preview(),[2,3],'starter-0'));
  assert.equal(failed.groups,0);
  assert.deepEqual(f.cfg.getViews(),before);
  assert.deepEqual(f.cfg.getTasks().tasks,[]);
  assert.deepEqual(f.input,[]);
});

test('a second computer can instantiate a reviewed plan without accessing the local library or replaying after reconnect',async t=>{
  const f = fixture(t);
  const server = new DeviceServer({host:f.host,device:'test-host',tote:'0.8.0',authorize:async()=>({ok:true})});
  const address = await server.start({bind:'127.0.0.1',port:0});
  const client = ()=>new DeviceClient({address:'127.0.0.1',port:Number(address.split(':').pop()),device:'test-viewer',onEvent(){}});
  let c = client();
  try {
    await c.connect();
    await assert.rejects(c.call('desktop:templates',[{op:'list'}]));
    const call = req=>c.call('ops:templates',[req]);
    const p = await call({op:'preview',wsId:'beta',plan:dev.plan});
    await call(selected(p,[0,2,4]));
    await c.call('workspaces:setActive',['beta']);
    const captured = await call({op:'capture'});
    assert.deepEqual(leaves(captured.plan).map(l=>l.kind),['files','term','doc']);
    const next = await call({op:'preview',wsId:'beta',plan:dev.plan});
    c.close();
    c = client();
    await c.connect();
    await assert.rejects(call(selected(next)));
    assert.equal(f.launches.length,1);
    assert.equal(f.host.ctx('desktop').wsId,'alpha');
  } finally { c.close(); await server.stop(); }
});
