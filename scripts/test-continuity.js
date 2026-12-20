const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {randomUUID} = require('node:crypto');
const {EventEmitter} = require('node:events');
const {execFileSync} = require('node:child_process');
const {ConfigStore} = require('../src/main/config');
const {WorkspaceManager} = require('../src/main/workspace');
const {Host} = require('../src/host/host');
const {DesktopSession,fitBounds,chatPath,chatURL} = require('../src/main/desktopSession');
const {parameters,validChat,options} = require('../src/host/sessionData');
const hook = require('../src/shared/sessionLink');
const events = require('../src/shared/agentHooks');
const posix = {skip:process.platform === 'win32'};

function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-continuity-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const cfg = new ConfigStore({getPath:()=>dir},{onRecovery:()=>{}});
  cfg.saveWorkspaces({active:'alpha',list:[{id:'alpha',name:'Alpha',path:dir},{id:'beta',name:'Beta',path:dir}]});
  return {cfg,dir};
}

function fixture(t) {
  const {cfg,dir} = store(t);
  const launches = [], input = [], exits = [];
  const ptys = {
    launch(spec,owner,data,exit) {
      if (ptys.fail) throw Error('Simulated spawn failure');
      launches.push(spec); exits.push(exit);
      return launches.length;
    },
    write(id,value) { input.push(value); },
    resize() {},kill() {},
  };
  let host;
  function stop() {
    if (!host) return;
    host.continuity.shutdown();
    for (const id of host.sessions.map.keys()) host.sessions.forget(id);
  }
  function start() {
    stop();
    const workspace = new WorkspaceManager(cfg);
    workspace.watchSpaces = async () => {};
    host = new Host({cfg,workspace,ptys,platform:{}});
    for (const id of ['desk','phone','restricted']) host.addViewer({id,readOnly:id === 'restricted',send(){}});
    return host;
  }
  start();
  t.after(stop);
  const op = (request,viewer='desk') => host.call('ops:continuity',viewer,[request]);
  const list = async viewer => (await op({type:'list'},viewer)).rows;
  const create = (sid,profileId='codex',extra={}) => host.call('pty:spawn','desk',[{sid,profileId,cols:98,rows:33,...extra}]);
  const link = async (sid,chat) => op({...((await list()).find(r => r.id === sid)),type:'link',chat});
  return {cfg,dir,start,create,op,list,link,launches,ptys,exits,input,get host(){return host;}};
}

test('live PTYs win, restart is passive, a reviewed resume swaps one leaf and never replays input',async t => {
  const f = fixture(t);
  const first = await f.create('a','codex',{chat:randomUUID(),args:['--last'],previous:{action:'resume'}});
  const second = await f.create('b');
  const other = await f.create('shell','shell');
  const a = randomUUID(), b = randomUUID();
  await f.link('a',a); await f.link('b',b);
  const leaf = ref => ({type:'leaf',kind:'term',id:'pane-'+ref,ref});
  const view = {groups:[{id:'g1',tree:{type:'split',dir:'row',ratio:0.371,a:leaf('a'),b:leaf('b')},focus:'pane-a'},
    {id:'g2',tree:leaf('shell'),focus:'pane-shell'}],activeGroup:'g2',tabs:[],docs:[]};
  f.cfg.saveViews({alpha:view});
  await f.host.call('ops:action','desk',[{...first,wsId:'alpha',type:'name',previousTitle:'Codex CLI',name:'Design'}]);
  const running = await f.list();
  assert.equal(running.filter(r => r.status === 'running').length,3);
  assert.ok(running.every(r => !r.actions.includes('resume')));
  await assert.rejects(f.op({...running[0],type:'restart'}));
  assert.doesNotMatch(JSON.stringify(f.launches),/--last|resume/);
  assert.ok(!JSON.stringify(f.host.sessions.list()).includes(a));
  const h = f.start();
  assert.equal(h.sessions.list().length,0);
  const saved = await f.list();
  assert.equal(f.launches.length,3);
  assert.ok(saved.every(r => r.status === 'interrupted'));
  assert.deepEqual(saved.find(r => r.id === other.id).actions,['restart','forget']);
  const target = saved.find(r => r.id === 'a');
  assert.equal(target.title,'Design');
  await h.call('workspaces:setActive','desk',['beta']);
  const phone = (await f.list('phone')).find(r => r.id === 'a');
  const results = await Promise.allSettled([f.op({...target,type:'resume',chat:b}),f.op({...phone,type:'resume'},'phone')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(f.launches.length,4);
  const res = results.find(r => r.status === 'fulfilled').value;
  assert.notEqual(res.id,target.id); assert.notEqual(res.runId,target.runId);
  assert.match(JSON.stringify(f.launches.at(-1).args),new RegExp(a));
  assert.ok(!JSON.stringify(f.launches.at(-1).args).includes(b));
  assert.equal(h.sessions.get(res.id).wsId,'alpha');
  assert.equal(h.sessions.get(res.id).title,'Design');
  assert.equal(h.sessions.get(res.id).cols,98);
  assert.equal(h.ctx('desk').wsId,'beta');
  view.groups[0].tree.a.ref = res.id;
  assert.deepEqual(f.cfg.getViews(),{alpha:view});
  assert.deepEqual(f.input,[]);
  await assert.rejects(f.op({...target,type:'resume'}));
  assert.equal(f.launches.length,4);
  assert.equal((await f.list()).find(r => r.runId === second.runId).chat,b);
});

test('role, observer, exact conversation, workspace, profile and ticket checks are host enforced',async t => {
  const f = fixture(t);
  await f.create('one'); await f.create('two');
  const chat = randomUUID();
  await f.link('one',chat);
  await assert.rejects(f.link('two',chat),/already linked/);
  await assert.rejects(f.link('two','--last'));
  await assert.rejects(f.link('two',chat + ' && whoami'));
  await assert.rejects(f.list('restricted'));
  f.host.sessions.setAccess('one','desk','observe');
  const observer = (await f.list()).find(r => r.id === 'one');
  assert.deepEqual(observer.actions,[]); assert.equal(observer.chat,null);
  await assert.rejects(f.op({...observer,type:'link',chat:null}));
  for (const method of ['pty:list','ops:snapshot','views:snapshot','device:diagnostics'])
    assert.equal(JSON.stringify(await f.host.call(method,'desk',[])).includes(chat),false,method);
  f.start();
  const row = (await f.list()).find(r => r.id === 'one');
  const request = {...row,type:'resume'};
  await assert.rejects(f.op(request,'phone'));
  await assert.rejects(f.op(request,'restricted'));
  for (const key of ['id','runId','wsId','token']) await assert.rejects(f.op({...request,[key]:'other'}));
  const original = f.cfg.getCliProfiles();
  f.cfg.saveCliProfiles(original.map(p => p.id === 'codex' ? {...p,args:['unsafe']} : p));
  await assert.rejects(f.op(request));
  assert.deepEqual((await f.list())[0].actions,['forget']);
  f.cfg.saveCliProfiles(original);
  const registry = f.cfg.getWorkspaces();
  registry.list[0].rootVersion = 'changed';
  f.cfg.saveWorkspaces(registry);
  await assert.rejects(f.op(request));
  assert.deepEqual((await f.list())[0].actions,['forget']);
  assert.equal(f.launches.length,2);
});

test('failed launches leave an explicit recovery option; exits, stops and host shutdown differ',async t => {
  const f = fixture(t);
  await f.create('shell','shell');
  await f.create('complete');
  await f.create('stop');
  f.exits[1](0);
  f.host.sessions.kill('stop','desk');
  f.host.continuity.shutdown();
  f.exits[0](0);
  const host = f.start();
  const rows = await f.list();
  assert.equal(rows.length,2);
  assert.equal(rows.find(r => r.id === 'complete').status,'ended');
  const shell = rows.find(r => r.id === 'shell');
  assert.equal(shell.status,'interrupted');
  f.ptys.fail = true;
  await assert.rejects(f.op({...shell,type:'restart'}),/Simulated/);
  assert.equal(host.sessions.list().length,0);
  assert.equal((await f.list()).length,2);
  f.ptys.fail = false;
  const resumed = await f.op({...shell,type:'restart'});
  assert.ok(host.sessions.get(resumed.id).alive);
  const done = (await f.list()).find(r => r.id === 'complete');
  await f.op({...done,type:'forget'});
  assert.equal((await f.list()).length,1);
});

test('opt out and unlink revoke primary and backup records without stopping living agents',async t => {
  const f = fixture(t);
  await f.create('a');
  const chat = randomUUID();
  await f.link('a',chat);
  await f.create('b');
  const file = path.join(f.cfg.getDir(),'session-recovery.json');
  const copies = () => [file,file+'.bak'].map(p => fs.readFileSync(p,'utf8'));
  assert.ok(copies().every(text => text.includes(chat)));
  await f.link('a',null);
  assert.ok(copies().every(text => !text.includes(chat)));
  f.cfg.saveSettings({rememberSessions:false});
  f.host.continuity.configure();
  assert.ok(copies().every(text => !JSON.parse(text).rows.length));
  await f.create('c');
  assert.equal(f.host.sessions.list().length,3);
  f.start();
  assert.deepEqual(await f.list(),[]);
  assert.throws(() => f.cfg.saveSessionRecovery({version:1,rows:[{id:'bad'}]}),/Invalid/);
});

test('only known fixed arguments can resume, remote hosts and ordinary shells get no native flags',() => {
  const id = randomUUID();
  assert.deepEqual(parameters('codex','resume',id),['resume',id]);
  assert.deepEqual(parameters('codex','choose'),['resume']);
  assert.deepEqual(parameters('kimi-cli','choose'),['--session']);
  assert.deepEqual(parameters('claude-code','choose'),['--resume']);
  for (const profile of ['claude-code','gemini-cli']) assert.deepEqual(parameters(profile,'resume',id),['--resume',id]);
  assert.deepEqual(parameters('opencode','resume','ses_0123456789ABCDEF'),['--session','ses_0123456789ABCDEF']);
  for (const name of ['shell','custom','__proto__']) {
    assert.equal(validChat(name,id),false);
    assert.throws(() => parameters(name,'resume',id));
  }
  assert.deepEqual(options('codex',true,id),['restart']);
  assert.throws(() => parameters('codex','resume','latest'));
  assert.throws(() => parameters('opencode','resume','ses_assignment\n--last'));
});

test('a separate, opted-in Codex hook links only a validated UUID to each originating process',posix,async t => {
  const f = fixture(t);
  f.cfg.saveSettings({agentSignals:true});
  await f.create('left'); await f.create('right');
  const base = events.settings('codex');
  const command = hook.settings(base).hooks.SessionStart.at(-1).hooks[0].command;
  assert.equal(base.hooks.SessionStart.length,1);
  const input = {hook_event_name:'SessionStart',session_id:randomUUID(),prompt:'private test fixture'};
  function fire(index,payload) {
    const signal = f.launches[index].signalFile;
    assert.equal(fs.statSync(signal+'.session').mode & 0o077,0);
    const output = execFileSync('/bin/sh',['-c',command],{
      input:JSON.stringify(payload),encoding:'utf8',timeout:4000,
      env:{PATH:path.dirname(process.execPath) + ':' + process.env.PATH,TOTE_CODEX_SIGNAL_FILE:signal},
    });
    assert.equal(output,'');
    assert.equal(fs.readFileSync(signal,'utf8'),'');
    return fs.readFileSync(signal+'.session','utf8');
  }
  assert.equal(fire(0,{...input,session_id:'--last'}),'');
  assert.equal(fire(0,{...input,agent_id:'nested'}),'');
  assert.equal(fire(0,{...input,hook_event_name:'Stop'}),'');
  assert.equal(fire(0,{...input,prompt:'x'.repeat(130000)}),'');
  assert.equal(fire(0,input),input.session_id+'\n');
  assert.equal(fire(1,{...input,session_id:randomUUID()}).includes(input.session_id),false);
  f.host.sessions.map.get('left').identity.drain();
  assert.equal((await f.list()).find(r => r.id === 'left').chat,input.session_id);
  assert.ok(!JSON.stringify(f.cfg.getSessionRecovery()).includes('private test fixture'));
  f.start();
  const row = (await f.list()).find(r => r.id === 'left');
  await f.op({...row,type:'resume'});
  const commandLine = f.launches.at(-1).args.join(' ');
  assert.match(commandLine,/--no-daemon/);
  assert.match(commandLine,/resume/);
  assert.match(commandLine,new RegExp(input.session_id));
  assert.ok(!fs.existsSync(f.launches[0].signalFile+'.session'));
});

test('supported Claude and Gemini launchers assign unique chat IDs, old executables get no new arguments',posix,async t => {
  const f = fixture(t);
  const file = path.join(f.dir,'launch');
  for (const name of ['claude','gemini']) {
    fs.writeFileSync(path.join(f.dir,name),'#!/bin/sh\nif [ "$1" = "--help" ]; then echo "$HELP"; exit 0; fi\nprintf "%s\\n" "$@" > "$OUT"\n',{mode:0o700});
  }
  const seen = new Set();
  for (const [index,profile] of ['claude-code','claude-code','gemini-cli','gemini-cli'].entries()) {
    const sid = 'test' + index;
    await f.create(sid,profile);
    const spec = f.launches.at(-1);
    const supported = index !== 3;
    execFileSync('/bin/sh',['-c',spec.args.at(-1)],{env:{PATH:f.dir+':'+process.env.PATH,OUT:file,HELP:supported ? '--session-id' : 'old'}});
    f.host.sessions.map.get(sid).identity.drain();
    const chat = (await f.list()).find(r => r.id === sid).chat;
    if (supported) {
      assert.ok(validChat(profile,chat)); assert.ok(!seen.has(chat));
      assert.deepEqual(fs.readFileSync(file,'utf8').trim().split('\n'),['--session-id',chat]);
      seen.add(chat);
    } else {
      assert.equal(chat,null);
      assert.equal(fs.readFileSync(file,'utf8').trim(),'');
    }
  }
  assert.equal(seen.size,3);
});

test('chat restoration is bound to a trusted origin and canonical path with no auth data',() => {
  const id = randomUUID();
  for (const [name,origin,path] of [
    ['chatgpt','https://chatgpt.com','/c/'+id],
    ['claude','https://claude.ai','/chat/'+id],
    ['gemini','https://gemini.google.com','/u/1/app/abcde12345678901'],
    ['deepseek','https://chat.deepseek.com','/a/chat/s/'+id],
  ]) {
    const p = {id:name,url:origin};
    assert.equal(chatPath(p,origin+path+'?token=private#code'),path);
    assert.equal(chatURL(p,path),origin+path);
    for (const bad of [origin+'/login',origin+'/authorize?code=private',origin+'/share/'+id,
      origin+path+'/other',origin+'.example.com'+path,origin.replace('https:','http:')+path,
      origin.replace('//','//name:credential@')+path,origin+'/%63/'+id,'file:///tmp/test','invalid'])
      assert.equal(chatPath(p,bad),null,bad);
    for (const pathValue of [path+'?code=abc',path+'#private','//foreign.host'+path,'javascript:alert(1)'])
      assert.equal(chatURL(p,pathValue),null);
    assert.equal(chatURL({...p,local:{}},path),null);
    assert.equal(chatURL({...p,url:'https://elsewhere.test'},path),null);
  }
  assert.equal(chatPath({id:'custom',url:'https://chatgpt.com'},'https://chatgpt.com/c/'+id),null);
});

function viewer(key,x=0) {
  const win = new EventEmitter();
  win.webContents = {id:key};
  win.isDestroyed = win.isFullScreen = win.isMaximized = () => false;
  win.getNormalBounds = () => ({x,y:12,width:1200,height:700});
  return win;
}
test('desktop link preference defaults to the browser and survives unrelated settings', t => {
  const {cfg} = store(t);
  const desktop = new DesktopSession(cfg);
  assert.equal(desktop.settings().linkTarget,'system');
  desktop.preferences({linkTarget:'tote'});
  desktop.preferences({mode:'ask'});
  assert.throws(()=>desktop.preferences({linkTarget:'file'}),/Invalid link/);
  assert.equal(new DesktopSession(cfg).settings().linkTarget,'tote');
});

test('multi-window Quit retains different selections, duplicate provider tabs and geometry',t => {
  const {cfg} = store(t);
  const desktop = new DesktopSession(cfg);
  const windows = [viewer(1),viewer(2,1100)];
  const ids = [randomUUID(),randomUUID()];
  const provider = cfg.getProviders().find(p => p.id === 'chatgpt');
  const select = (key,tabs) => desktop.select(key,{key:'',wsId:'alpha',group:'g'+key,focus:'L'+key,tabs},null);
  for (const [idx,win] of windows.entries()) {
    desktop.register(win);
    select(idx+1,['a','b']);
    for (const [i,tabId] of ['a','b'].entries()) {
      const guest = new EventEmitter();
      guest.getURL = () => provider.url+'/c/'+ids[i]+'?token=private';
      guest.isDestroyed = () => false;
      desktop.observe(idx+1,guest,{wsId:'alpha',tabId,providerId:'chatgpt'},provider);
      guest.emit('did-navigate-in-page');
    }
  }
  windows[0].emit('focus');
  desktop.closed(1,true);
  desktop.closed(2,true);
  const cleared = [];
  const reopen = new DesktopSession(cfg,(w,links) => cleared.push({id:w.webContents.id,links}));
  const plans = reopen.plans();
  assert.equal(plans.extra.length,1);
  assert.equal(plans.window.group,'g1');
  assert.equal(plans.extra[0].focus,'L2');
  assert.equal(plans.extra[0].bounds.x,1100);
  assert.equal(plans.window.chats.length,2);
  assert.ok(!JSON.stringify(cfg.getDesktopSession()).includes('private'));
  reopen.register(windows[0],plans);
  assert.deepEqual(reopen.links(reopen.viewers.get(1)).map(c=>c.url),ids.map(id => provider.url+'/c/'+id));
  reopen.select(1,{key:'',wsId:'alpha',group:'g1',focus:'L1',tabs:['b']},null);
  reopen.flush();
  assert.equal(cfg.getDesktopSession().windows[0].chats.length,1);
  reopen.register(windows[1],{window:plans.extra[0]});
  reopen.preferences({rememberChats:false});
  reopen.preferences({mode:'ask'});
  for (const id of [1,2]) {
    assert.ok(cleared.some(v => v.id === id && !v.links.length));
    assert.deepEqual(reopen.links(reopen.viewers.get(id)),[]);
  }
  for (const name of ['desktop-session.json','desktop-session.json.bak']) {
    const text = fs.readFileSync(path.join(cfg.getDir(),name),'utf8');
    assert.ok(!ids.some(id => text.includes(id)));
    assert.equal(JSON.parse(text).rememberChats,false);
  }
  assert.equal(cfg.getDesktopSession().mode,'ask');
  assert.throws(() => cfg.saveDesktopSession({...cfg.getDesktopSession(),mode:'execute'}));
});

test('offline display fallback stays in bounds and a device switch cannot misfile the last selection',t => {
  const area = {x:0,y:25,width:1280,height:700};
  const other = {x:-1920,y:0,width:1920,height:1080};
  const previous = {x:-1834,y:0,width:1490,height:800};
  assert.deepEqual(fitBounds(previous,[area,other]),previous);
  assert.deepEqual(fitBounds(previous,[area]),area);
  const {cfg} = store(t), desktop = new DesktopSession(cfg);
  desktop.register(viewer(1));
  desktop.register(viewer(2));
  const device = {key:'100.65.10.1:47821',stableId:'node_1'};
  assert.equal(desktop.select(1,{key:device.key,wsId:'alpha'},device),true);
  assert.equal(desktop.select(1,{key:'',wsId:'beta'},device),false);
  desktop.select(2,{key:'',wsId:'beta'},null);
  desktop.closed(2,false);
  const saved = cfg.getDesktopSession();
  assert.equal(saved.windows.length,1);
  assert.equal(saved.windows[0].device,'node_1');
  assert.equal(saved.windows[0].wsId,'alpha');
  assert.ok(!JSON.stringify(saved).includes('100.65.10.1'));
  desktop.closed(1,false);
});

test('custom profile panes survive restart without persisting or replaying their commands',async t => {
  const f = fixture(t);
  f.cfg.saveCliProfiles([...f.cfg.getCliProfiles(),{id:'notebook',name:'Notebook',command:'custom-program',args:['user-supplied-argument']}]);
  await f.create('paper','notebook');
  f.start();
  const row = (await f.list())[0];
  assert.equal(row.title,'Notebook');
  assert.deepEqual(row.actions,['forget']);
  assert.doesNotMatch(JSON.stringify(f.cfg.getSessionRecovery()),/custom-program|user-supplied-argument/);
  await assert.rejects(f.op({...row,type:'restart'}));
  assert.equal(f.launches.length,1);
});

test('storage failures cannot partially stop a batch or launch a reviewed run without consuming its ticket',async t => {
  const f = fixture(t);
  await f.create('x'); await f.create('y');
  f.cfg.saveSessionRecovery = () => { throw Error('Disk full'); };
  const selected = f.host.sessions.list();
  await assert.rejects(f.host.call('pty:stop','desk',[selected]),/Disk full/);
  assert.ok(selected.every(s => f.host.sessions.get(s.id).alive));
  f.start();
  const row = (await f.list())[0];
  await assert.rejects(f.op({...row,type:'choose'}),/Disk full/);
  assert.equal(f.launches.length,2);
  await f.create('z','shell');
  assert.equal(f.launches.length,3);
  assert.ok((await f.op({type:'list'})).warning);
});

test('a full recovery index never evicts an interrupted agent or blocks ordinary terminal use',async t => {
  const f = fixture(t);
  await f.create('first');
  const base = f.cfg.getSessionRecovery().rows[0];
  const rows = Array.from({length:require('../src/host/sessionData').LIMIT},(_,i) => ({...base,id:'s'+i,runId:randomUUID()}));
  f.cfg.saveSessionRecovery({version:1,rows});
  f.start();
  await f.create('another','shell');
  assert.ok(f.host.sessions.get('another').alive);
  assert.deepEqual(f.cfg.getSessionRecovery().rows,rows);
  assert.match((await f.op({type:'list'})).warning,/full/);
});

test('different groups and duplicate CLI titles remain distinguishable in a review',() => {
  const {locate} = require('../src/shared/sessionPanel');
  const {leaves} = require('../src/renderer/layout');
  const leaf = ref => ({type:'leaf',kind:'term',ref,id:'pane-'+ref});
  const views = {studio:{groups:[{name:'1',tree:{type:'split',a:leaf('a'),b:leaf('b')}},{name:'Research',tree:leaf('c')}]}};
  const rows = ['a','b','c'].map(id => ({id,title:'Codex CLI',wsId:'studio'}));
  assert.deepEqual(locate(rows,views,leaves).map(r => r.position),['Group 1 · Pane 1','Group 1 · Pane 2','Research']);
});

test('remote windows resolve a matching online owner device before connecting',() => {
  const {restoreTarget} = require('../src/main/desktopSession');
  const peer = {id:'n123',name:'Studio',ours:true,online:true,ip4:'100.68.1.90'};
  for (const change of [{id:'n999'},{ours:false},{online:false},{ip4:null}])
    assert.throws(() => restoreTarget({peers:[{...peer,...change}]},'n123'));
  assert.throws(() => restoreTarget({peers:[{...peer,id:'unknown'}]},'unknown'));
  assert.deepEqual(restoreTarget({peers:[peer]},'n123'),{address:peer.ip4,name:'Studio',restoreId:'n123'});
});
