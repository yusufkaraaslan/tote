const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const {observe,prepare} = require('../src/host/signals');
const {settings} = require('../src/shared/agentHooks');
const {shellCommand,PtyManager} = require('../src/main/ptyManager');
const Inbox = require('../src/shared/inbox');
const {Operations} = require('../src/host/operations');
const {Sessions} = require('../src/host/sessions');

const posix = {skip:process.platform === 'win32'};
const optedIn = {agentSignals:true};
test('no change to unconfigured, remote and custom agent launches', () => {
  assert.equal(prepare({command:'claude'},{}),null);
  for (const spec of [{command:''},{command:'another'},{command:'claude',args:['--settings','existing']},
    {command:'claude',args:['--settings=existing']},{command:'claude',args:['--bare']}])
    assert.equal(prepare(spec,optedIn),null);
  assert.equal(prepare({command:'codex'},optedIn,{}),null);
});

test('only fixed events reach a private per-session sink and hooks give no permission decisions',posix,t => {
  for (const source of ['codex','claude']) {
    const original = {command:source,args:['--example']};
    const sink = prepare(original,optedIn);
    t.after(sink.close);
    const {hooks} = settings(source);
    if (source === 'codex') assert.deepEqual(sink.profile,original);
    else {
      assert.deepEqual(sink.profile.args.slice(0,2),['--example','--settings']);
      assert.deepEqual(JSON.parse(sink.profile.args[2]),{hooks});
    }
    assert.equal(fs.statSync(sink.file).mode & 0o077,0);
    assert.equal(fs.statSync(path.dirname(sink.file)).mode & 0o077,0);
    const meta = {alive:true};
    const emit = event => {
      const {command} = hooks[event][0].hooks[0];
      assert.equal(execFileSync('/bin/sh',['-c',command],{encoding:'utf8',
        env:{TOTE_SIGNAL_FILE:sink.file},input:'{"prompt":"private prompt"}'}),'');
      sink.drain(meta);
    };
    emit('SessionStart');
    assert.equal(meta.signaling,true);
    emit('UserPromptSubmit'); assert.equal(Inbox.kind(meta),'working');
    emit('PermissionRequest'); assert.equal(Inbox.kind(meta),'permission');
    const first = meta.attention.id;
    observe(meta,'permissionHint'); assert.equal(meta.attention.id,first);
    emit('PermissionRequest'); assert.notEqual(meta.attention.id,first);
    const request = meta.attention.id;
    assert.equal(meta.permission.id,request);
    observe(meta,'answered'); assert.equal(meta.attention.id,request);
    if (source === 'claude') {
      assert.equal(hooks.PostToolUse[0].matcher,'^AskUserQuestion$');
      emit('PreToolUse'); assert.equal(Inbox.kind(meta),'reply');
      emit('Notification'); assert.equal(Inbox.kind(meta),'reply');
      emit('PostToolUse'); assert.equal(Inbox.kind(meta),'working');
      const filter = new RegExp(hooks.PermissionRequest[0].matcher);
      assert(!filter.test('AskUserQuestion') && filter.test('Write'));
      emit('PreToolUse'); emit('PermissionRequest');
      assert.equal(Inbox.kind(meta),'permission','a different permission must win over an old question');
    }
    emit('Stop'); assert.equal(Inbox.kind(meta),'review');
    assert.equal(meta.permission,undefined);
    if (source === 'claude') { emit('StopFailure'); assert.equal(Inbox.kind(meta),'failed'); }
    assert.doesNotMatch(fs.readFileSync(sink.file,'utf8'),/prompt|private/);
    const previous = meta.attention;
    fs.appendFileSync(sink.file,'unknown\nwork');
    sink.drain(meta); assert.equal(meta.attention,previous);
    fs.appendFileSync(sink.file,'ing\n');
    sink.drain(meta); assert.equal(meta.attention,null);
    fs.appendFileSync(sink.file,'a'.repeat(65537));
    sink.drain(meta); assert(meta.signalsUnavailable);
    assert(!fs.existsSync(sink.file));
    sink.close();
  }
});

test('login-shell quoting, real PTY environment and process cleanup for an opted-in local agent',posix,async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"tote 'program' "));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const program = path.join(dir,'claude');
  // Executable stand-in. It receives the actual launch arguments, runs only
  // the generated command and exits without talking to any model.
  fs.writeFileSync(program,'#!' + process.execPath + '\n' +
    "const {hooks}=JSON.parse(process.argv.at(-1));require('node:child_process').execFileSync('/bin/sh',['-c',hooks.PermissionRequest[0].hooks[0].command]);",{mode:0o700});
  const signals = prepare({command:program,args:[]},optedIn);
  t.after(signals.close);
  const {args} = shellCommand(signals.profile);
  const ptys = new PtyManager();
  t.after(()=>ptys.killAll());
  const sessions = new Sessions(ptys,()=>{});
  t.after(()=>sessions.killWhere(()=>true));
  const code = await new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>reject(Error('Test PTY failed to exit')),10000);
    timer.unref();
    sessions.spawn({sid:'run',meta:{wsId:'space',title:'Agent'},viewerId:'test',signals,
      spec:{file:'/bin/sh',args:['-c',args.at(-1)],cwd:dir,signalFile:signals.file},
      onExit:result=>{clearTimeout(timer);resolve(result);}});
  });
  assert.equal(code,0);
  assert(!fs.existsSync(signals.file));
  const [meta] = sessions.list();
  assert.equal(meta.attention?.kind,'permission');
  assert.equal(Inbox.kind(meta),'exited');
  assert.throws(()=>sessions.attach(meta.id,'newcomer',false,'wrong-run'),/session changed/);
  assert.throws(()=>sessions.write(meta.id,'no','newcomer','wrong-run'),/terminal changed/);
});
test('private discovery preview is bounded and prioritizes requests', () => {
  const sessions = Array.from({length:200},(_,i)=>({id:'sid'+i,wsId:'space',alive:true,runId:String(i),
    title:'Terminal',kind:'agent',cwd:'private-path',data:'private-content',attention:i===199 ? {kind:'permission',id:'decision'} : null}));
  const host = {workspace:{list:()=>[{id:'space',name:'Project'},{id:'unused',name:'private-workspace'}]},
    sessions:{list:()=>sessions,map:new Map(sessions.map(s=>[s.id,{observers:new Set()}]))}};
  const preview = new Operations(host).preview(true);
  assert.equal(preview.sessions[0].id,'sid199');
  assert(preview.partial && preview.readOnly);
  assert.equal(preview.sessions.length,128);
  const data = JSON.stringify(preview);
  assert.doesNotMatch(data,/private/);
  assert(Buffer.byteLength(data) <= 96*1024);
  const model = Inbox.index([{key:'one',name:'Studio',online:true,data:preview},{key:'two',name:'Offline',online:false,data:preview}]);
  assert.equal(model.waiting.length,1);
  assert.equal(model.live.length,128);
  assert.equal(model.offline.length,1);
  assert.equal(new Set(model.rows.map(r=>r.token)).size,256);
  assert.equal(Inbox.search(model.rows,'permission studio project').length,1);
  assert.equal(Inbox.kind({alive:true,working:true,lastOutputAt:0}),'running');
});
test('current and legacy queries never mislabel an unreachable computer',async()=>{
  const legacy = async()=>[{list:[]},[]];
  const value = await Inbox.read(async()=>{throw Error('Not a host method: ops:snapshot');},legacy);
  assert.equal(value.version,0);
  await assert.rejects(Inbox.read(async()=>{throw Error('offline');},legacy),/offline/);
});
