// An isolated two-host Inbox. Deliberately reuse a terminal id and group id
// on each host. The phone speaks its real WebSocket protocol over loopback.
const {app,BrowserWindow,ipcMain} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {Host} = require('../src/host/host');
const {DeviceServer} = require('../src/host/server');
const {ConfigStore} = require('../src/main/config');
const {WorkspaceManager} = require('../src/main/workspace');
const Signals = require('../src/host/signals');
const root = path.join(__dirname,'..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'tote-inbox-'));
app.setPath('userData', path.join(scratch,'profiles'));
const preload = path.join(scratch,'preload.js');
const names = [...new Set([...fs.readFileSync(path.join(root,'src/preload/preload.js'),'utf8').matchAll(/^\s*(\w+):\s*(?:\(|[a-zA-Z])/gm)].map(m => m[1]))];
fs.writeFileSync(preload, `
const {contextBridge,ipcRenderer} = require('electron');
const api = Object.fromEntries(${JSON.stringify(names)}.map(name => [name,name.startsWith('on')?()=>{}:(...args)=>ipcRenderer.invoke('fixture',name,args)]));
api.onPtyData = cb => ipcRenderer.on('pty:data',(_e,p,key)=>cb(p.id,p.data,key,!!p.replay,p));
contextBridge.exposeInMainWorld('tote',api);
`);
const writes = [], resizes = [], spawns = [], errors = [], notices = [];
let preferences = {setupDone:true,notifyAgents:true};
let win, selected = '', remoteUp = true, server, primary, phone, localReads = 0;
const remote = {key:'studio',name:'Studio PC',address:'fixture',port:1};
const sleep = ms => new Promise(r => setTimeout(r,ms));

function make(key, space, entries) {
  const directory = path.join(scratch,space);
  fs.mkdirSync(directory);
  if (key) {
    const git = (...args) => require('node:child_process').execFileSync('git',args,{cwd:directory,
      env:{...process.env,GIT_CONFIG_GLOBAL:os.devNull,GIT_CONFIG_NOSYSTEM:'1'}});
    git('init','-q');
    const source = path.join(directory,'migration.js');
    fs.writeFileSync(source,'function load(save) {\n  return save;\n}\n');
    git('add','migration.js');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
    fs.writeFileSync(source,'function load(save) {\n  if (save.version < 3) return migrate(save);\n  return save;\n}\n');
    fs.writeFileSync(path.join(directory,'migration.test.js'),'test("keeps old saves", () => {});\n');
  }
  const cfg = new ConfigStore({getPath:() => path.join(scratch,space+'-profile')});
  cfg.saveWorkspaces({active:'a',list:[{id:'a',name:space,path:directory}]});
  cfg.saveViews({a:{tabs:[],activeGroup:'group0',groups:entries.map(([id,title],i)=>({
    id:'group'+i,name:title,focus:'leaf'+i,tree:{type:'leaf',kind:'term',id:'leaf'+i,ref:id},
  }))}});
  const workspace = new WorkspaceManager(cfg);
  workspace.watchSpaces = async () => {};
  const ptys = {
    launch() { spawns.push(key); return spawns.length; },
    write(id,data) { writes.push([key,id,data]); },
    resize(id,cols,rows) { resizes.push([key,id,cols,rows]); },
    kill() {},
  };
  const host = new Host({cfg,workspace,ptys,platform:{}});
  host.methods['device:peers'] = () => [];
  host.addViewer({id:'desktop',send:(e,p) => {
    if (e === 'pty:data' && win && !win.isDestroyed()) win.webContents.send(e,p,key);
  }});
  for (const [sid,title] of entries)
    host.sessions.spawn({sid,meta:{wsId:'a',title,profileId:'codex',taskInput:true,taskScope:require('../src/host/tasks').scope(workspace.space('a'))},spec:{cols:120,rows:40},viewerId:'original'});
  return host;
}

const local = make('','Website',[['same','Research'],['docs','Copy review']]);
const peer = make('studio','Game prototype',[['tests','Build checks'],['same','Save migration'],['assets','Art review']]);
const permissions = new (require('../src/host/access').DeviceAccess)(local.cfg,()=>null,async()=>({
  backend:'Running',peers:[{id:'test-android',name:'Phone',os:'Android',ip4:'100.64.1.2',ours:true,online:true}],
}));
const target = peer.sessions.map.get('same').meta;
Signals.observe(target,'reply');
const byKey = key => key ? peer : local;
const call = (key,m,...args) => byKey(key).call(m,'desktop',args);
ipcMain.handle('fixture',(_e,name,args) => {
  switch(name) {
    case 'deviceAccess': return permissions.list();
    case 'setDeviceAccess': return permissions.change(args[0]);
    case 'devicesList': return {self:{name:'This computer'},devices:[]};
    case 'deviceSettings': return {};
    case 'findFiles': return call(args[1],'workspace:find',args[0]);
    case 'readDoc': return call(args[1],'workspace:readDoc',args[0]);
    case 'changes': return call(args[1],'workspace:changes',args[0]);
    case 'opsSnapshot':
      if (!args[0]) localReads++;
      return call(args[0],'ops:snapshot');
    case 'opsTasks': return call(args[1],'ops:tasks',args[0]);
    case 'opsAction': return call(args[1],'ops:action',args[0]);
    case 'opsNotify': notices.push(args); return true;
    case 'listWorkspaces': return call(args[0] ?? selected,'workspaces:list');
    case 'getViewsSnapshot': return call(args[0],'views:snapshot');
    case 'patchViews': return call(args[1],'views:patch',args[0]);
    case 'ptyList': return call(args[0] ?? selected,'pty:list');
    case 'ptyAttach': return call(args[2] ?? selected,'pty:attach',args[0],{readOnly:args[1],runId:args[3]});
    case 'ptyResize': if (args[3]) resizes.push(['claimed',...args]); return;
    case 'ptySpawn': case 'ptyWrite': errors.push(name); return;
    case 'deviceView': selected = args[0]?.key || ''; return selected ? {...remote,up:remoteUp} : null;
    case 'devicesOpen': return [{...remote,up:remoteUp}];
    case 'getSettings': return preferences;
    case 'saveSettings': preferences = args[0]; return;
    case 'getProviders': case 'tree': case 'listApps': case 'webProviders': case 'getCliProfiles': return [];
    case 'ptyAvailable': return {ok:true};
    default: return null;
  }
});
const run = source => win.webContents.executeJavaScript(source,true);
async function until(expr) {
  for (let i=0;i<180;i++) { if (await run(expr)) return; await sleep(40); }
  throw Error('Timed out — ' + expr + ' ' + JSON.stringify(errors) + ' ' + await run("document.getElementById('toasts').textContent + ' · ' + (document.querySelector('.finder[open] .find-status,.change-review[open] .review-summary,.task-board[open] .task-alert')?.textContent || '')"));
}
async function capture(name) {
  await require('./audit-operations-ui')(run,name);
  if (!process.env.TOTE_UI_EVIDENCE) return;
  win.showInactive();
  await sleep(340);
  fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,name+'.png'),(await win.webContents.capturePage()).toPNG());
}
async function test() {
  const {DeviceClient} = await import('../mobile/src/client.js');
  server = new DeviceServer({host:peer, device:'Studio PC', tote:require('../release.json').version,authorize:()=>({ok:true})});
  await server.start({bind:'127.0.0.1',port:0});
  primary = new DeviceServer({host:local, device:'Laptop', tote:require('../release.json').version,authorize:()=>({ok:true})});
  await primary.start({bind:'127.0.0.1',port:0});
  await new Promise(resolve=>peer.sessions.map.get('same').mirror.write(
    'Save migration\r\n\r\nVersion 3 uses the new file format.\r\nShould we keep support for older saves?\r\n\r\n> ',resolve));
  for (const inbox of [false,true]) {
    const probe = new DeviceClient({socketFactory:(_,port) => new (require('ws'))('ws://127.0.0.1:'+port),role:'probe',inbox});
    const hello = await probe.connect('127.0.0.1',server.wss.address().port);
    assert.equal(hello.inbox?.sessions.length,inbox ? 3 : undefined);
    if (inbox) assert.equal(hello.inbox.sessions[0].attention.kind,'reply');
    probe.close();
  }
  const connect = async () => {
    const c = new DeviceClient({socketFactory:(_,port) => new (require('ws'))('ws://127.0.0.1:'+port)});
    await c.connect('127.0.0.1',server.wss.address().port);
    return c;
  };
  win = new BrowserWindow({width:1340,height:820,show:false,webPreferences:{preload,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  win.webContents.on('console-message',({message})=>{if (/Uncaught|ReferenceError|TypeError/.test(message)) errors.push(message);});
  await win.loadFile(path.join(root,'src/renderer/index.html'));
  await until("state.sliceLoaded && window.AgentCenter?.data.rows.length===5");
  await run("document.getElementById('btn-inbox').click()");
  await until("document.querySelectorAll('.open-agent').length===5");
  assert.equal(await run("document.getElementById('needs-count').textContent"),'1');
  assert.equal(notices.length,0,'startup does not repeat old notifications');
  await capture('inbox');
  await run("document.querySelector('.open-agent').click()");
  await until("state.deviceKey==='studio' && tiles().id==='group1' && tiles().focus==='leaf1' && document.querySelector('#agent-inbox').hidden");
  assert(await run("state.terms.get('same').pane.el!==state.slices.get('').terms.get('same').pane.el"));
  assert.equal(resizes.length,0);
  const typeSearch = value => run("(()=>{ const f=document.querySelector('.finder[open] input.find-input');f.value="+JSON.stringify(value)+";f.dispatchEvent(new Event('input'));})()");
  await run("state.terms.get('same').term.write('Resumé für Straße and tests')");
  await until("window.TermClipboard.bufferText(state.terms.get('same').term.buffer.active).includes('Straße')");
  const key = (code,key,other={}) => run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',"+JSON.stringify({bubbles:true,code,key,...other})+"))");
  const keys = process.platform==='darwin'?{metaKey:true,shiftKey:true}:{ctrlKey:true,shiftKey:true};
  await key('KeyF','F',keys);
  await typeSearch('STRASSE');
  await until("document.querySelector('.finder mark')?.textContent==='Straße'");
  await run("document.querySelector('.finder[open] .find-close').click()");
  await key('KeyK','K',keys);
  await typeSearch('research');
  await until("document.querySelector('.finder[open] .find-result[aria-selected=true]')?.textContent.includes('Website')");
  await key('ArrowDown','ArrowDown'); await key('ArrowUp','ArrowUp');
  await key('Enter','Enter');
  await until("state.deviceKey==='' && tiles().id==='group0' && !document.querySelector('.finder[open]')");
  await run("document.querySelector('#btn-search').click()");
  await typeSearch('migration');
  await key('Enter','Enter');
  await until("state.deviceKey==='studio' && state.sliceLoaded && tiles().id==='group1' && !document.querySelector('.finder[open]')");
  await run("document.querySelector('#btn-search').click();document.querySelectorAll('.finder[open] .find-tabs button')[1].click();document.querySelector('.finder[open] .find-option input').click()");
  await typeSearch('migrate(save)');
  await until("document.querySelector('.finder[open] .find-result')?.textContent.includes('migration.js') && document.querySelector('.finder[open] .find-result')?.textContent.includes('Line 2')");
  await capture('search');
  await key('Enter','Enter');
  await until("document.querySelector('.doc-src')?.selectionStart>0");
  assert.match(await run("(()=>{const f=document.querySelector('.doc-src');return f.value.slice(f.selectionStart,f.selectionEnd)})()"),/return migrate/);
  await run("AgentCenter.reveal(AgentCenter.data.waiting[0])");
  assert.equal(resizes.length,0);
  const input = await require('../mobile/tests/connected.cjs').answerFromPhone({
    folder:path.join(scratch,'phone'), primary, studio:server,
  });
  assert.deepEqual(writes,[['studio',peer.sessions.map.get('same').ptyId,'Support old saves.\r']]);
  assert.equal(spawns.length,5); assert.equal(resizes.length,0);
  await run("AgentCenter.fresh()");
  await until("state.terms.get('same')?.name==='Save file QA'");
  assert.equal(await run("state.slices.get('').terms.get('same').name"),'Research');
  assert.equal(await run("state.terms.get('same').pane.title.textContent"),'Save file QA');
  await run("state.terms.get('same').pane.head.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:70}));[...document.querySelectorAll('#context-menu .ctx-item')].find(b=>b.textContent.includes('Name session')).click()");
  await until("document.querySelector('.session-name[open] input')?.value==='Save file QA'");
  await capture('session-name');
  await run("document.querySelector('.session-name input').value='';document.querySelector('.session-name button.primary').click()");
  await until("state.terms.get('same').name==='Save migration' && !document.querySelector('.session-name[open]')");
  assert.equal(writes.length,1);
  assert.equal(spawns.length,5); assert.equal(resizes.length,0);
  phone = await connect();
  const snapshot = await phone.call('ops:snapshot');
  assert.equal(snapshot.sessions.filter(s=>s.attention).length,1);
  const {id,wsId,runId,attention} = snapshot.sessions.find(s=>s.attention);
  assert.deepEqual([input.id,input.wsId,input.runId,input.attentionId],[id,wsId,runId,attention.id]);
  assert(attention.sentAt);
  await phone.call('pty:attach',[id]);
  await assert.rejects(phone.call('pty:submit',[input]),/already submitted/);
  await run("AgentCenter.open();AgentCenter.refresh()");
  assert(await run("document.querySelector('.ops-state').textContent.includes('Awaiting confirmation')"));
  await run("document.querySelector('.open-agent').click()");
  await until("state.deviceKey==='studio' && tiles().id==='group1' && tiles().focus==='leaf1' && document.querySelector('#agent-inbox').hidden");
  assert.equal(writes.length,1);
  await run("AgentCenter.open()");
  Signals.observe(target,'working');
  await run("AgentCenter.refresh()");
  assert(await run("document.querySelector('#needs-count').hidden"));
  Signals.observe(target,'review');
  await run("AgentCenter.refresh()"); await run("AgentCenter.refresh()");
  assert.equal(notices.length,1);
  assert.equal(notices[0][1],'review');
  assert.equal(notices[0][2],runId);
  const mute = () => run("(()=>{const menu=document.createElement('div'); AgentCenter.termMenu(state.terms.get('same'),menu); const choice=menu.firstElementChild; choice.click(); return choice.textContent})()");
  assert.match(await mute(),/^Mute session/);
  await until("state.settings.mutedRuns?.length===1");
  assert.deepEqual(preferences.mutedRuns,[runId]);
  Signals.observe(target,'working'); Signals.observe(target,'review');
  await run("AgentCenter.fresh()");
  assert.equal(notices.length,1,'mute only suppresses notifications');
  assert.equal(await run('AgentCenter.data.review.length'),1);
  assert.match(await mute(),/^Unmute session/);
  await until("!state.settings.mutedRuns?.length");
  await run("AgentCenter.fresh()");
  assert.equal(notices.length,1,'unmuting does not announce an old request');
  await run("document.querySelector('.ops-changes').click()");
  await until("document.querySelectorAll('.change-review[open] .review-file').length===2");
  assert.equal(await run("document.querySelectorAll('.change-review[open] .patch-line').length"),0);
  await run("document.querySelector('.change-review[open] .review-file').click()");
  await until("document.querySelector('.change-review[open] .patch-line.insert code')?.textContent.includes('migrate(save)')");
  await capture('changes');
  await run("document.querySelector('.change-review[open] .review-close').click()");
  await until("!document.querySelector('.change-review')");
  await run("document.querySelector('.ops-done:not(.ops-changes)').click()");
  await until("document.getElementById('needs-count').hidden");
  const clicked = selector => run("document.querySelector("+JSON.stringify(selector)+").click()");
  const field = (selector,value)=>run("(()=>{const f=document.querySelector("+JSON.stringify(selector)+");f.value="+JSON.stringify(value)+";f.dispatchEvent(new Event('input',{bubbles:true}));})()");
  const taskView = view=>until("document.querySelector('.task-board[open]')?.dataset.view==="+JSON.stringify(view)+" && !document.querySelector('.task-board[aria-busy]')");
  await new Promise(resolve=>peer.sessions.map.get('same').mirror.write('\x1b[?2004h',resolve));
  await run('AgentCenter.close();document.querySelector("#btn-changes").click()');
  await until("document.querySelector('.change-review[open] .review-file')");
  await clicked('.change-review[open] .review-file');
  await until("document.querySelector('.change-review[open] .patch-line.insert code')");
  await run("(()=>{const s=getSelection(),r=document.createRange();r.selectNodeContents(document.querySelector('.change-review[open] .patch-line.insert code'));s.removeAllRanges();s.addRange(r);})()");
  await until("!document.querySelector('.change-review[open] .review-use').disabled");
  await clicked('.change-review[open] .review-use');
  await taskView('edit');
  assert.match(await run("document.querySelector('.task-context').value"),/migration.js.*\n.*migrate\(save\)/);
  await field('input.task-title','Check older saves');
  await field('textarea.task-body','Run the migration checks.\nReport any incompatible saves.');
  await field('select.task-agent',target.runId);
  await capture('task-new');
  await clicked('.task-save');
  await taskView('detail');
  assert.equal((await phone.call('ops:snapshot')).tasks.length,1);
  assert.equal(local.cfg.getTasks().tasks.length,0);
  assert.equal(writes.length,1,'queuing does not send');
  await clicked('.task-preview');
  await taskView('send');
  await capture('task-preview');
  assert.match(await run("document.querySelector('.task-prompt').textContent"),/migrate\(save\)/);
  assert.equal(writes.length,1);
  await run("document.querySelector('.task-send').click();document.querySelector('.task-send').click()");
  await taskView('detail');
  assert.equal(writes.length,2);
  assert.equal(writes[1][0],'studio');
  assert.match(writes[1][2],/^\x1b\[200~Task: Check older saves[\s\S]+migrate\(save\);?\x1b\[201~\r$/);
  await field('.task-result','Tests passed, including saves from version two.');
  await clicked('.task-to-review');
  await taskView('detail');
  await capture('task-review');
  await clicked('.task-done');
  await until("document.querySelector('dialog.task-confirm[open]')");
  await clicked('dialog.task-confirm button.primary');
  await taskView('detail');
  await clicked('.task-follow');
  await taskView('edit');
  assert.match(await run("document.querySelector('.task-context').value"),/version two/);
  await field('.task-title','Write migration notes');
  await run("document.querySelector('.task-device').value='';document.querySelector('.task-device').dispatchEvent(new Event('change'))");
  await clicked('.task-save');
  await until("document.querySelector('dialog.task-confirm[open]')");
  assert.equal(local.cfg.getTasks().tasks.length,0);
  await clicked('dialog.task-confirm button.primary');
  await taskView('detail');
  assert.equal(local.cfg.getTasks().tasks[0].title,'Write migration notes');
  assert.equal(local.cfg.getTasks().tasks[0].agent,null);
  await clicked('.task-workflows');
  await taskView('workflows');
  await clicked('.task-suggestion');
  await taskView('workflow');
  assert.equal(await run("document.querySelectorAll('.task-step').length"),3);
  await clicked('.task-queue-steps');
  await until("document.querySelector('dialog.task-confirm[open]')");
  await clicked('dialog.task-confirm button.primary');
  await taskView('detail');
  assert.equal((await phone.call('ops:snapshot')).tasks.filter(t=>t.waitingFor).length,2);
  await capture('tasks');
  await clicked('.task-close');
  await until("!document.querySelector('.task-board[open]')");
  await run("AgentCenter.open();AgentCenter.fresh()");
  await call('','ops:tasks',{op:'create',wsId:'a',id:require('node:crypto').randomUUID(),
    title:'Check the handoff',dueAt:Date.now()-100});
  await run("AgentCenter.fresh()"); await run("AgentCenter.fresh()");
  assert.equal(notices.filter(n=>n[1]==='due').length,1,'one notice when a scheduled task becomes ready');
  assert.equal(writes.length,2,'a due reminder never runs the task');
  await run("sliceFor('').deviceDown=true; AgentCenter.fresh()");
  const before = localReads;
  await run("AgentCenter.fresh()");
  assert.equal(localReads,before,'do not poll a disconnected background host');
  assert.equal(await run("document.querySelectorAll('.open-agent:disabled').length"),2);
  await run("sliceFor('').deviceDown=false; AgentCenter.fresh()");
  assert(localReads>before,'refresh after the host returns');
  assert.equal(await run("document.querySelectorAll('.open-agent:disabled').length"),0);
  remoteUp = false;
  await run('AgentCenter.refresh()');
  assert(await run("document.getElementById('inbox-summary').textContent.includes('offline')"));
  assert.equal(await run("document.querySelectorAll('.open-agent:disabled').length"),3);
  assert.equal(await run("document.getElementById('needs-count').textContent"),'!');
  await capture('offline');
  await run("AgentCenter.close();document.getElementById('btn-settings').click();showSettingsSection('devices')");
  await until("document.querySelectorAll('#access-list select').length===2");
  await run("document.getElementById('device-access').scrollIntoView({block:'center'})");
  await capture('device-access');
  await run("window.confirm=()=>true;const select=document.querySelectorAll('#access-list select')[1]; select.value='observe'; select.dispatchEvent(new Event('change'))");
  await until("!document.querySelector('#access-list').inert && document.querySelectorAll('#access-list select')[1].value==='observe'");
  assert.equal(permissions.role('test-android'),'observe','rules are always local');
  await run("document.getElementById('btn-settings-close').click()");
  remoteUp = true;
  remote.readOnly = true;
  peer.viewers.get('desktop').readOnly = true;
  await run("switchDevice(null).then(()=>switchDevice({key:'studio'}))");
  await until("document.body.classList.contains('device-observer') && document.querySelector('#layout-status').textContent.includes('Terminals only')");
  await run("AgentCenter.open();AgentCenter.refresh()");
  await until("AgentCenter.data.rows.some(r=>r.device.key==='studio' && r.readOnly)");
  await run("AgentCenter.reveal(AgentCenter.data.rows.find(r=>r.device.key==='studio' && r.id==='assets'))");
  await until("state.terms.get('assets')?.readOnly && state.deviceKey==='studio'");
  await capture('observer');
  assert.equal(writes.length,2); assert.equal(writes[0][0],'studio');
  assert.equal(spawns.length,5); assert.equal(resizes.length,0);
  const menu = async first => {
    const options = first ? ' ❯ 1. Yes\r\n   2. No' : '   1. Yes\r\n ❯ 2. No';
    peer.sessions.onData('same','\x1b[2J\x1b[HFile change requested\r\n\r\nCreate migration.test.js?\r\n\r\n' + options + '\r\n\r\n Esc to cancel');
    await new Promise(resolve=>peer.sessions.map.get('same').mirror.write('',resolve));
  };
  Signals.observe(target,'permission');
  await menu(true);
  await require('../mobile/tests/connected.cjs').answerFromPhone({
    folder:path.join(scratch,'review-phone'), primary, studio:server, changeMenu:()=>menu(false),
  });
  assert.deepEqual(writes.slice(2),[['studio',peer.sessions.map.get('same').ptyId,'\r']],'the stale screen and duplicate tap send zero extra keys');
  assert(target.permission.sentAt);
  assert.equal(spawns.length,5); assert.equal(resizes.length,0);
  await run('Promise.all([...layoutSyncs.values()].map(sync=>sync.flush()))');
  assert.deepEqual(errors,[]);
  console.log('Agent Inbox passed — five sessions, two hosts, matching IDs, one phone reply and replay, cross-viewer naming, preserved follow-up, accessibility checks, private notification, permission review, stale choice rejection, scoped search, confirmed tasks, workflow, handoff and offline status.');
}
app.whenReady().then(test).then(()=>finish(0),e=>{console.error(e);finish(1);});
function finish(code) {
  if (win && !win.isDestroyed()) win.destroy();
  phone?.close();
  server?.stop(); primary?.stop();
  local.sessions.killWhere(()=>true); peer.sessions.killWhere(()=>true);
  fs.rmSync(scratch,{force:true,recursive:true,maxRetries:5,retryDelay:100});
  app.exit(code);
}
setTimeout(()=>finish(1),90000).unref();
