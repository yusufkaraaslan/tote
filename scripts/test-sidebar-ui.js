// Run with Electron: npm run test:sidebar-ui. Isolated renderer; no real host,
// shells, device connections, or user workspace/config access.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.join(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-sidebar-ui-'));
app.setPath('userData', path.join(scratch, 'profile'));
function finish(code) {
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); }
  catch (error) { console.warn('Could not remove temporary UI fixture:', error.code); }
  app.exit(code);
}
setTimeout(() => { console.error('Sidebar UI harness exceeded 90 seconds'); finish(1); }, 90000).unref();
const accessible = process.argv.includes('--accessibility');
if (accessible) app.commandLine.appendSwitch('force-renderer-accessibility');
const source = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
const names = [...new Set([...source.matchAll(/\btote\.(\w+)/g)].map(m => m[1]))];
const preload = path.join(scratch, 'preload.js');
fs.writeFileSync(preload, `
const { contextBridge } = require('electron');
let active = 'tote', diagnosticOffline = false, updatesBusy = true, updatesFail = false;
const calls = [], sessions = [];
let intervalHours=6;
let hostVersion='0.4.0',hostTerminals=2;
const list = ['Global', 'tote', 'KnitGame', 'Genesis', ...Array.from({length: 20}, (_, i) => 'Project ' + (i + 1))].map((name, i) => ({ id: i === 0 ? 'global' : name, name, path: '/preview/' + name }));
const api = Object.fromEntries(${JSON.stringify(names)}.map(name => [name, name.startsWith('on') ? () => {} : async () => null]));
Object.assign(api, {
  updateStatus: async () => ({phase:'idle', automatic:true, intervalHours}),
  setUpdateInterval: async hours => { intervalHours=hours; return api.updateStatus(); },
  hostStatus: async () => ({running:true,version:hostVersion,viewerVersion:'0.5.0',terminals:hostTerminals}),
  testHostIdle: async () => {hostTerminals=0;},
  hostUpgrade: async () => {calls.push({method:'hostUpgrade'});hostVersion='0.5.0';return {upgraded:true};},
  testUpdates: async (busy, fail=false) => { updatesBusy=busy; updatesFail=fail; },
  checkUpdates: async () => { calls.push({method:'checkUpdates'}); if(updatesFail)throw Error('offline');return {current:'0.5.0',latest:'0.6.0',available:true,activeTerminals:updatesBusy?2:0}; },
  openUpdate: async () => { calls.push({method:'openUpdate'}); return {deferred:updatesBusy,activeTerminals:updatesBusy?2:0}; },
  testDiagnosticsOffline: async () => { diagnosticOffline = true; },
  diagnosticsGet: async metrics => ({format:'tote-diagnostics-v1',viewer:{kind:'desktop',version:'0.4.0'},host:{version:'0.4.0',state:diagnosticOffline?'cached':'current'},connection:{state:diagnosticOffline?'disconnected':'local'},terminals:[{id:'secret',host:{cols:120,rows:30},local:{cols:120,rows:30,width:500,height:300},controller:'another-viewer',data:'DO_NOT_EXPORT'}],events:[{code:'permission',message:'DO_NOT_EXPORT'}]}),
  diagnosticsExport: async report => { calls.push({method:'diagnosticsExport',report}); return true; },
  ptyAvailable: async () => ({ok:true}), getProviders: async () => [{id:'preview',name:'Preview provider',url:'about:blank'}], listApps: async () => [{id:'editor',name:'Editor',path:'/preview/Editor.app'}],
  getSettings: async () => ({setupDone:true}), deviceCurrent: async () => null,
  getCliProfiles: async () => [{id:'shell',name:'Plain Shell',command:'',args:[]}], ptyList: async () => sessions,
  tree: async () => [{name:'src',path:'src',type:'dir',children:[]},{name:'notes.md',path:'notes.md',type:'file',kind:'text'}],
  transferFile: async (request, device) => {
    calls.push({method:'transferFile',request,device});
    if (request.op==='upload' || request.op==='download') return {token:'test',size:2};
    return request.op==='read' ? '/wA=' : true;
  },
  saveTransfer: async request => { calls.push({method:'saveTransfer',request});return request.op==='open' ? {id:'sink'} : {saved:true}; },
  deviceSettings: async () => ({keepAwake:false}), checkCommand: async () => true,
  saveSettings: async settings => { calls.push({method:'saveSettings',settings}); },
  launchApp: async id => { calls.push({method:'launchApp',id}); return {launched:'Editor',workspace:active}; },
  ptySpawn: async (id,profile,cols,rows) => { calls.push({method:'ptySpawn',id,profile,cols,rows}); sessions.push({id,wsId:active,title:'Plain Shell',alive:true}); return {cwd:'/preview/'+active,workspace:active}; },
  testCalls: async () => calls,
  listWorkspaces: async () => ({ active, list }), setActiveWorkspace: async id => { active = id; },
  reorderWorkspaces: async ids => { list.sort((a,b) => ids.indexOf(a.id) - ids.indexOf(b.id)); return {active,list}; },
  getViews: async () => ({tote:{tabs:[],docs:[],activeGroup:'build',groups:[{id:'build',name:'Build',tree:${accessible} ? {type:'leaf',id:'files-test',kind:'files',ref:'files'} : null,focus:${accessible} ? 'files-test' : null},{id:'research',name:'Research',tree:null}]}}),
  devicesList: async () => ({devices:[],share:{}}), devicesOpen: async () => [],
});
if (${accessible}) {
  list.length = 7;
  api.tree = async () => [
    {name:'src',path:'src',type:'dir',children:[
      {name:'migration.js',path:'src/migration.js',type:'file',kind:'text'},
      {name:'migration.test.js',path:'src/migration.test.js',type:'file',kind:'text'}]},
    {name:'fixtures',path:'fixtures',type:'dir',children:[]},
    {name:'notes.md',path:'notes.md',type:'file',kind:'text'}];
  api.readDoc = async () => ({kind:'text',text:'function load(save) {\\n  if (save.version < 3) return migrate(save);\\n  return save;\\n}\\n'});
}
let savedViews;
api.getViewsSnapshot = async () => ({protocol:1,views:savedViews || await api.getViews(),revisions:{}});
api.patchViews = async patch => {
  savedViews ||= await api.getViews();
  for(const c of patch.changes) { if(c.value===null)delete savedViews[c.wsId];else savedViews[c.wsId]=c.value; }
  return {ok:true,snapshot:await api.getViewsSnapshot()};
};
contextBridge.exposeInMainWorld('tote', api);
`);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false, webviewTag: true, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', (_e, _level, message) => { if (/Uncaught|TypeError|ReferenceError/.test(message)) errors.push(message); });
  const run = code => win.webContents.executeJavaScript(code);
  async function waitForTransfer(method, op) {
    for (let i=0; i<100; i++) {
      const calls = await run('tote.testCalls()');
      if (calls.some(c => c.method === method && c.request.op === op)) return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw Error('Timed out waiting for ' + method + ' ' + op);
  }
  const settle = () => run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  try {
    await win.loadFile(path.join(root, 'src/renderer/index.html'));
    // The assertions wait for animation frames between screenshots. A hidden
    // Chromium surface can stop producing frames after its first capture.
    win.showInactive();
    for (let i = 0; i < 50 && !(await run("document.querySelectorAll('.ws-tab').length")); i++) await new Promise(r => setTimeout(r, 100));
    await settle();
    if (accessible) {
      await require('./check-accessibility-ui')({win,run,settle});
      assert.deepEqual(errors,[]);
      return finish(0);
    }
    const terminalFirst = () => run("document.querySelector('#btn-new-term').getBoundingClientRect().bottom <= document.querySelector('#btn-add-tab').getBoundingClientRect().top");
    assert(await terminalFirst(), 'New terminal sits above Open web');
    for (const [key, title] of [['`','New terminal'],['Enter','Open web']]) {
      await run(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},ctrlKey:true,bubbles:true,cancelable:true}))`);
      await settle();
      assert.equal(await run("document.querySelector('#picker-title').textContent"), title);
      await run("document.querySelector('#picker-cancel').click()");
    }
    assert.equal(await run("document.querySelectorAll('.ws-tab').length"), 24);
    assert.equal(await run("document.querySelector('#ws-bar').offsetWidth"), 230);
    assert.equal(await run("document.querySelector('#group-bar').previousElementSibling.getAttribute('aria-label')"), 'tote');
    assert.equal(await run("document.querySelector('#context-group').textContent"), 'Build');
    assert.equal(await run("document.querySelector('#tiles').getBoundingClientRect().left"), 230);
    await run(`(() => {
      const source = document.querySelector('.ws-tab[aria-label="Global"]');
      const target = document.querySelector('.ws-tab[aria-label="KnitGame"]');
      const dataTransfer = new DataTransfer(), r = target.getBoundingClientRect();
      source.dispatchEvent(new DragEvent('dragstart', {bubbles:true, dataTransfer}));
      target.dispatchEvent(new DragEvent('dragover', {bubbles:true, cancelable:true, dataTransfer, clientX:r.left + 1, clientY:r.bottom - 1}));
      target.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer}));
      source.dispatchEvent(new DragEvent('dragend', {bubbles:true, dataTransfer}));
    })()`);
    await settle();
    assert.deepEqual(await run("[...document.querySelectorAll('.ws-tab')].slice(0,3).map(b => b.getAttribute('aria-label'))"), ['tote', 'KnitGame', 'Global'], 'vertical drop uses pointer Y, not X');
    await run("window.originalFiles = document.querySelector('#files-panel'); document.querySelector('#btn-sidebar').click()");
    await settle();
    assert.equal(await run("document.querySelector('#ws-bar').offsetWidth"), 62);
    assert(await terminalFirst(), 'Collapsed sidebar keeps terminal first');
    assert.equal(await run("document.querySelector('#tiles').getBoundingClientRect().left"), 62);
    assert(await run("originalFiles === document.querySelector('#files-panel') && originalFiles.parentElement.id === 'tiles'"));
    assert.equal(await run("localStorage.getItem('tote.sidebarCollapsed')"), 'true');
    assert(await run("[...document.querySelectorAll('.group-chip')].every(b => b.offsetHeight > 0)"));
    await run("document.querySelector('[data-group=research]').click()");
    assert.equal(await run("document.querySelector('#context-group').textContent"), 'Research');
    await run("document.querySelector('#btn-sidebar').click(); document.querySelector('#btn-add-tab').click()");
    await settle();
    assert(await run("(() => { const r = document.querySelector('#tab-add-menu').getBoundingClientRect(); return r.left >= 230 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()"));
    assert(await run("!document.querySelector('#pane-picker').classList.contains('hidden')"));
    assert.equal(await run("document.querySelector('#picker-title').textContent"), 'Open web');
    assert(await run("(() => {const r=document.querySelector('.picker-card').getBoundingClientRect();return Math.abs((r.left+r.right)/2-innerWidth/2)<2})()"));
    await run("document.querySelector('#picker-cancel').click()");
    assert(await run("document.querySelector('#pane-picker').classList.contains('hidden')"));
    await run("document.body.click(); document.querySelector('#btn-device').click()");
    await settle();
    assert(await run("(() => { const r = document.querySelector('#device-menu').getBoundingClientRect(); return r.left >= 230 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()"));
    await run("document.body.click(); document.querySelector('#ws-tabs').scrollTop = 10000; document.querySelectorAll('.ws-tab')[23].click()");
    await settle();
    assert.equal(await run("document.querySelector('#context-space').textContent"), 'Project 20');
    assert.equal(await run("document.querySelector('#group-bar').previousElementSibling.getAttribute('aria-label')"), 'Project 20');
    assert(await run("(() => { const r = document.querySelector('.ws-tab.active').getBoundingClientRect(), b = document.querySelector('#ws-tabs').getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom; })()"));
    // Exercise the production handlers, checking calls at the host boundary.
    await run("document.querySelector('#btn-settings').click()");
    await settle();
    assert(await run("!document.querySelector('#settings-modal').classList.contains('hidden')"));
    assert.equal(await run("document.querySelector('#settings-card').offsetWidth"), 850);
    assert(await run("(() => {const r=document.querySelector('#settings-card').getBoundingClientRect();return r.top>0 && Math.abs((r.left+r.right)/2-innerWidth/2)<2})()"));
    fs.writeFileSync(path.join(os.tmpdir(), 'tote-settings-updated.png'), (await win.webContents.capturePage()).toPNG());
    for (const section of ['providers', 'agents', 'apps', 'devices', 'behavior', 'diagnostics', 'about', 'spaces']) {
      await run(`document.querySelector('#set-nav [data-sec="${section}"]').click()`);
      await settle();
      assert.equal(await run("document.querySelector('#set-content .sec.active').dataset.sec"), section);
    }
    await run("document.querySelector('#set-nav [data-sec=about]').click()"); await settle();
    assert.equal(await run("tote.testCalls().then(c=>c.filter(x=>x.method==='checkUpdates').length)"),0,'no unsolicited update requests');
    assert.equal(await run("document.querySelector('#host-upgrade').hidden"),false);
    assert.equal(await run("document.querySelector('#host-upgrade').disabled"),true,'active host upgrade is deferred');
    await run("tote.testHostIdle().then(()=>document.querySelector('#host-refresh').click())");await settle();
    assert.equal(await run("document.querySelector('#host-upgrade').disabled"),false);
    await run("document.querySelector('#host-upgrade').click()");await settle();
    assert.equal(await run("document.querySelector('#host-upgrade').hidden"),true,'upgraded host matches viewer');
    assert.equal(await run("tote.testCalls().then(c=>c.filter(x=>x.method==='hostUpgrade').length)"),1);
    await run("document.querySelector('#set-update-check').click()");await settle();
    assert.equal(await run("document.querySelector('#set-update-schedule').hidden"), false);
    assert.equal(await run("document.querySelector('#set-update-interval').value"), '6');
    await run("const intervalSelect = document.querySelector('#set-update-interval'); intervalSelect.value='24'; intervalSelect.onchange()");
    assert.equal(await run("(async () => (await tote.updateStatus()).intervalHours)()"), 24);
    assert.equal(await run("document.querySelector('#set-update-open').disabled"),true);
    assert.match(await run("document.querySelector('#set-update-advice').textContent"),/2 host terminals/);
    await run("tote.testUpdates(false).then(()=>document.querySelector('#set-update-check').click())");await settle();
    assert.equal(await run("document.querySelector('#set-update-open').disabled"),false);
    await run("tote.testUpdates(true).then(()=>document.querySelector('#set-update-open').click())");await settle();
    assert.equal(await run("document.querySelector('#set-update-open').disabled"),true,'late terminal creation defers update action');
    await run("tote.testUpdates(false,true).then(()=>document.querySelector('#set-update-check').click())");await settle();
    assert.match(await run("document.querySelector('#set-update-status').textContent"),/Could not check/);
    await run("document.querySelector('#set-nav [data-sec=diagnostics]').click()"); await settle();
    assert.equal(await run("document.querySelector('#diagnostics-save').disabled"),false);
    const preview = await run("document.querySelector('#diagnostics-preview').textContent");
    assert(!preview.includes('DO_NOT_EXPORT')); assert(!preview.includes('secret'));
    assert.match(await run("document.querySelector('#diagnostics-summary').textContent"),/another-viewer/);
    await run("document.querySelector('#diagnostics-save').click()"); await settle();
    assert.deepEqual(await run("tote.testCalls().then(c=>c.find(x=>x.method==='diagnosticsExport').report)"), JSON.parse(preview));
    fs.writeFileSync('/tmp/tote-desktop-diagnostics.png', (await win.webContents.capturePage()).toPNG());
    await run("tote.testDiagnosticsOffline().then(()=>document.querySelector('#diagnostics-refresh').click())"); await settle();
    assert.equal(await run("JSON.parse(document.querySelector('#diagnostics-preview').textContent).host.state"),'cached');
    await run("document.querySelector('#set-nav [data-sec=behavior]').click(); document.querySelector('#set-bridge').click()");
    await settle();
    assert(await run("tote.testCalls().then(calls => calls.some(c => c.method === 'saveSettings' && c.settings.bridgeDownloads === false))"));
    await run("document.querySelector('#btn-settings-close').click(); document.querySelector('#btn-apps').click()");
    await settle();
    await run("document.querySelector('#apps-menu .term-menu-item').click()");
    await settle();
    assert(await run("tote.testCalls().then(calls => calls.some(c => c.method === 'launchApp' && c.id === 'editor'))"));
    await run("document.querySelector('#btn-new-term').click()");
    await settle();
    assert.equal(await run("document.querySelector('#picker-title').textContent"), 'New terminal');
    fs.writeFileSync(path.join(os.tmpdir(), 'tote-picker-updated.png'), (await win.webContents.capturePage()).toPNG());
    await run("document.querySelector('#term-menu .term-menu-item').click()");
    await settle();
    assert(await run("tote.testCalls().then(calls => calls.some(c => c.method === 'ptySpawn' && c.profile === 'shell' && c.cols > 2 && c.rows > 1))"));
    assert(await run("!!document.querySelector('#tiles .xterm')"));
    await run("document.querySelector('#btn-add-tab').click(); document.querySelector('#tab-add-menu .term-menu-item').click()");
    await settle();
    assert.equal(await run("document.querySelectorAll('#tiles webview').length"), 1);
    await run("window.originalWeb = document.querySelector('#tiles webview'); document.querySelector('#btn-sidebar').click()");
    await settle();
    assert(await run("originalWeb === document.querySelector('#tiles webview')"));
    await run("document.querySelector('#btn-sidebar').click(); document.querySelector('#btn-files').click()");
    await settle();
    assert.equal(await run("getComputedStyle(document.querySelector('#files-panel')).backgroundColor"), 'rgb(12, 12, 11)');
    assert.equal(await run("getComputedStyle(document.querySelector('.tree-row.dir .name')).color"), 'rgb(122, 158, 176)');
    await run("document.querySelector('.tree-download').click()");
    await waitForTransfer('saveTransfer', 'finish');
    assert(await run("tote.testCalls().then(calls=>calls.some(c=>c.method==='saveTransfer'&&c.request.b64==='/wA='))"));
    await run(`(() => {
      const click=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(){
        HTMLInputElement.prototype.click=click;
        const data=new DataTransfer(); data.items.add(new File([new Uint8Array([255,0])],'audio.bin'));
        this.files=data.files; this.dispatchEvent(new Event('change'));
      };
      document.querySelector('.tree-row.dir').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
      [...document.querySelectorAll('.ctx-item')].find(e=>e.textContent.startsWith('Upload files here')).click();
    })()`);
    await waitForTransfer('transferFile', 'write');
    assert(await run("tote.testCalls().then(calls=>calls.some(c=>c.method==='transferFile'&&c.request.path==='src/audio.bin'&&c.device===''))"));
    assert(await run("document.querySelector('.tree-row .guide').textContent.includes('─')"));
    fs.writeFileSync(path.join(os.tmpdir(), 'tote-sidebar-expanded.png'), (await win.webContents.capturePage()).toPNG());
    win.setSize(800, 600);
    await settle();
    assert(await run("document.querySelector('#ws-tabs').clientHeight >= 50 && document.querySelector('#btn-settings').getBoundingClientRect().bottom <= innerHeight"));
    await run("document.querySelector('#btn-settings').click()");
    await settle();
    assert(await run("(() => {const r=document.querySelector('#settings-card').getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()"));
    await run("document.querySelector('#btn-settings-close').click(); document.querySelector('#btn-new-term').click()");
    await settle();
    await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert(await run("document.querySelector('#pane-picker').classList.contains('hidden')"));
    await run("document.querySelector('#btn-sidebar').click()");
    const reloaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.webContents.reload();
    await reloaded;
    for (let i = 0; i < 50 && !(await run("document.querySelectorAll('.ws-tab').length")); i++) await new Promise(r => setTimeout(r, 100));
    await settle();
    assert.equal(await run("document.querySelector('#ws-bar').offsetWidth"), 62, 'collapsed preference survives reload');
    assert.deepEqual(errors, []);
    console.log('Sidebar Electron checks passed: layout, nested groups, compact rail, pane identity, flyouts, workspace switch, short window, persisted preference, Settings saves, terminal creation, web panes, app launch routing, existing files theme.');
    finish(0);
  } catch (error) {
    console.error(error, errors);
    finish(1);
  }
});
