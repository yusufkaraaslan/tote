// A real disposable host, viewer(s), shell and two same-named files. The
// child owns Electron so the parent can verify a normal quit and clean up.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const file = (dir, name = 'Atlas') => path.join(dir, name, 'release.txt');

async function parent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-safety-'));
  const profile = path.join(dir, 'profile'), config = path.join(profile, 'config');
  fs.mkdirSync(config, {recursive:true});
  const write = (name, data) => fs.writeFileSync(path.join(config, name + '.json'), JSON.stringify(data));
  for (const name of ['Atlas','Research']) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(file(dir, name), name);
  }
  const site = path.join(dir,'Atlas','site');
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site,'notes.md'),'# Notes');
  fs.writeFileSync(path.join(site,'map.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"/>');
  fs.writeFileSync(path.join(site,'demo.html'),'<!doctype html><title>waiting</title><script src="local.js"></script>');
  fs.writeFileSync(path.join(site,'chart.html'),`<section>
    <button class="btn" style="background:var(--viz-series-1)">Change budget</button>
    <script>
      document.title = 'Chart ready';
      document.querySelector('button').onclick = () => window.openai.setWidgetState({budget:75});
    </script>
    <script type="module">import "https://example.invalid/plot.js"</script></section>`);
  fs.writeFileSync(path.join(site,'local.js'),'document.title="Local preview";');
  fs.writeFileSync(path.join(site,'restricted.txt'),'Keep this private.');
  fs.writeFileSync(path.join(dir,'Atlas','outside.js'),'document.title="outside"');
  write('workspaces', {active:'a', list:[{id:'a',name:'Atlas',path:path.join(dir,'Atlas')}]});
  write('settings', {setupDone:true,bridgeDownloads:false,shareDevice:false,keepAwake:false});
  write('views', {}); write('providers', []); write('apps',{list:[]});
  write('cli-profiles',[{id:'probe',name:'Shell',command:'/bin/sh',args:[]}]);
  const { LocalHost } = require('../src/main/localHost');
  const control = new LocalHost(profile);
  try {
    const child = require('node:child_process').spawn(require('electron'), [__filename,'--ozone-platform=x11'], {
      env:{...process.env, TOTE_SAFETY_TEST:dir}, stdio:'inherit', timeout:70000,
    });
    const code = await new Promise(resolve => child.once('exit', resolve));
    assert.equal(code, 0);
    assert.equal(fs.readFileSync(file(dir), 'utf8'), 'Save before quitting');
    assert.equal(fs.readFileSync(file(dir,'Research'), 'utf8'), 'Research');
    assert.equal(fs.readFileSync(path.join(dir,'Atlas','site','restricted.txt'),'utf8'),'Keep this private.');
    assert.equal((await control.admin('local:status')).terminals, 1);
    assert(fs.existsSync(path.join(dir,'verified')));
    for (const suffix of ['', '.bak']) assert.equal(JSON.parse(fs.readFileSync(path.join(config,'document-drafts.json'+suffix),'utf8')).rows.length,0);
    console.log('Safety UI passed — renderer crash, protected document recovery, delayed and conflicting edits, cancellation, hidden and stopped shells, task cancellation, multi-window Quit, selective saves, host continuity.');
  } finally {
    await control.admin('local:stop', [{force:true}]).catch(() => {});
    control.close();
    await pause(400);
    fs.rmSync(dir,{force:true,recursive:true});
  }
}

async function viewer() {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const dir = process.env.TOTE_SAFETY_TEST;
  if (!dir || !fs.existsSync(file(dir))) throw Error('An isolated test directory is required.');
  app.setPath('userData',path.join(dir,'profile'));
  app.setPath('sessionData',path.join(dir,'profile'));
  app.on('browser-window-created', (_e,w) => w.webContents.setBackgroundThrottling(false));
  let delay = 0, refuse = false, searches = 0, copied = '';
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => handle(channel, async (...args) => {
    if (channel === 'workspace:find') searches++;
    if (channel === 'clipboard:writeText') { copied = args[1]; return; }
    if (channel === 'workspace:saveDoc') {
      if (delay) await pause(delay);
      if (refuse) throw Error('Simulated write failure');
    }
    return fn(...args);
  });
  const recovery = require('../src/main/documentVault');
  const fakeStorage = require('./fixture-keyring')();
  recovery.DocumentVault = class extends recovery.DocumentVault {
    constructor(cfg,_service,options) { super(cfg,fakeStorage,options); }
  };
  require('../src/main/main');
  await app.whenReady();
  async function until(check, why) {
    const end = Date.now() + 10000;
    while (Date.now() < end) { const result = await check(); if (result) return result; await pause(25); }
    throw Error('Timed out — ' + why);
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0], 'first window');
  const run = (script, w = win) => w.webContents.executeJavaScript(script, true);
  const wait = (script, w = win) => until(() => run(script,w), script);
  const ready = w => wait("typeof state !== 'undefined' && state.sliceLoaded && !layoutSync().status().busy", w);
  const choose = async (value, w = win) => {
    const selector = "document.querySelector('dialog[open] [data-choice=" + value + "]')";
    await wait("!!" + selector, w);
    await run(selector + '.click()', w);
    await pause(50);
  };
  const input = (text,w = win) => run("(() => { const el=document.querySelector('textarea.doc-src'); el.focus(); el.value=" +
    JSON.stringify(text) + "; el.dispatchEvent(new Event('input')); })()", w);
  const disk = () => fs.readFileSync(file(dir),'utf8');
  await ready(win);
  // Exercise the bundled PDF viewer. Page zoom alone can report success
  // even when the PDF viewport is still rendering at the previous scale.
  fs.writeFileSync(path.join(dir,'Atlas','sample.pdf'), await win.webContents.printToPDF({}));
  await run("openFilesPane(); openDoc('sample.pdf')");
  await wait("!!document.querySelector('webview.doc-pdf')");
  const pdf = await until(()=>require('electron').webContents.getAllWebContents()
    .find(w=>w.getURL().endsWith('/sample.pdf')), 'PDF guest');
  const frame = await until(()=>pdf.mainFrame.framesInSubtree.find(f=>f.url.startsWith('chrome-extension://')), 'PDF viewer');
  const zoom = () => frame.executeJavaScript("document.querySelector('pdf-viewer')?.viewport?.getZoom()");
  await until(()=>frame.executeJavaScript("!!document.querySelector('pdf-viewer')?.documentDimensions"), 'PDF page');
  const initialZoom = await zoom();
  const clickZoom = action => run(`document.querySelector('[data-zoom="${action}"]').click()`);
  await clickZoom('in');
  await until(async()=>await zoom() > initialZoom, 'PDF zoom in');
  const magnified = await zoom();
  await run("document.querySelector('webview.doc-pdf').focus()");
  await until(()=>pdf.isFocused(), 'PDF focus');
  for (const type of ['keyDown','keyUp']) pdf.sendInputEvent({type,keyCode:'-',modifiers:['control']});
  await until(async()=>await zoom() < magnified, 'PDF keyboard zoom out');
  await clickZoom('reset');
  await until(()=>frame.executeJavaScript("document.querySelector('pdf-viewer').viewport.fittingType === 'fit-to-width'"), 'fit PDF to width');
  assert.equal(await run("tote.pdfZoom(" + pdf.id + ", 'invalid')"),false);
  await run("openDoc('site/map.svg')");
  await wait("document.querySelector('.doc-image img')?.naturalWidth > 0");
  await clickZoom('in');
  await clickZoom('in');
  await clickZoom('in');
  assert(await run("document.querySelector('.doc-image').scrollWidth > document.querySelector('.doc-image').clientWidth"));
  await run("openDoc('site/notes.md')");
  await wait("!!document.querySelector('.doc-view h1')");
  assert.equal(await run("document.querySelector('.doc-zoom [data-zoom=reset]').textContent"),'100%');
  await run("focusActivePaneContent()");
  const shortcut = keyCode => {
    for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode,modifiers:['control']});
  };
  shortcut('=');
  await wait("document.querySelector('.doc-zoom [data-zoom=reset]').textContent === '110%'");
  assert.equal(win.webContents.getZoomFactor(),1);
  assert(await run("parseFloat(getComputedStyle(document.querySelector('.doc-view')).fontSize)>14"));
  shortcut('0');
  await wait("document.querySelector('.doc-zoom [data-zoom=reset]').textContent === '100%'");
  await run("openDoc('site/demo.html')");
  await wait("!!document.querySelector('.html-gate button')");
  assert.equal(await run("document.querySelectorAll('webview').length"),0,'restoring HTML never auto-runs a page');
  await run("document.querySelector('.html-gate button').click()");
  assert.match(await run("document.querySelector('textarea.doc-src').value"),/local.js/);
  await run("setDocMode(wsDocs()[0].id,'view');document.querySelector('.html-gate button:last-child').click()");
  await wait("!!document.querySelector('webview.doc-html')");
  const preview = await until(()=>require('electron').webContents.getAllWebContents().find(w=>w.getURL().startsWith('tote-preview://')), 'isolated preview');
  await until(()=>preview.getTitle() === 'Local preview','local script in a trusted HTML preview');
  assert.equal(await preview.executeJavaScript('typeof require + "/" + typeof window.tote'),'undefined/undefined');
  assert.equal(preview.getLastWebPreferences().sandbox,true);
  await clickZoom('in');
  await until(()=>preview.getZoomFactor() > 1,'isolated preview zoom');
  await clickZoom('reset');
  await until(()=>preview.getZoomFactor() === 1,'isolated preview reset');
  assert.equal(await preview.executeJavaScript("fetch('restricted.txt').then(r=>r.status)"),403);
  assert.equal(await preview.executeJavaScript("fetch('../outside.js').then(r=>r.status)"),403);
  assert.equal(await preview.executeJavaScript("fetch('https://example.invalid/').then(()=>true,()=>false)"),false);
  const old = await run("docState(wsDocs()[0].id).base");
  fs.writeFileSync(path.join(dir,'Atlas','site','demo.html'),'<title>Changed</title>');
  await assert.rejects(run("tote.previewDocument({wsId:'a',path:'site/demo.html',base:" + JSON.stringify(old) + "},'')"),/HTML changed/);
  await run('recheckDocs()');
  await wait("!!document.querySelector('.html-gate') && !document.querySelector('webview.doc-html')");
  await run("openDoc('release.txt')");
  await wait("!!document.querySelector('textarea.doc-src')");
  await run("document.querySelector('#btn-settings').click();showSettingsSection('recovery');document.querySelector('#set-recovery').click()");
  await wait("document.querySelector('#set-recovery').checked");
  await run("document.querySelector('#btn-settings-close').click();layoutSync().flush()");
  await input('Confidential draft for recovery');
  await run(`window.draftField = document.querySelector('.doc-src');
    draftField.setSelectionRange(2,8);
    const size = document.querySelector('#set-document-size');
    size.value='150'; size.dispatchEvent(new Event('change'));`);
  await clickZoom('in');
  assert(await run(`draftField===document.querySelector('.doc-src') && draftField.selectionStart===2 &&
    draftField.selectionEnd===8 && parseFloat(getComputedStyle(draftField).fontSize)>18`));
  await clickZoom('reset');
  const recoveryFile = path.join(dir,'profile','config','document-drafts.json');
  const protectedRows = () => JSON.parse(fs.readFileSync(recoveryFile,'utf8')).rows.length;
  await until(()=>protectedRows()===1,'copy protected on edit');
  for (const suffix of ['', '.bak']) {
    const encrypted = fs.readFileSync(recoveryFile+suffix,'utf8');
    assert.doesNotMatch(encrypted,/Confidential|Atlas|release.txt/);
  }
  const crashed = new Promise(resolve=>win.webContents.once('render-process-gone',resolve));
  // Terminate just the isolated renderer. forcefullyCrashRenderer also
  // generates a huge desktop core dump on some Linux CI systems.
  const rendererPid = win.webContents.getOSProcessId();
  assert(rendererPid > 1 && rendererPid !== process.pid);
  process.kill(rendererPid,'SIGKILL');
  await crashed;
  fs.writeFileSync(file(dir),'External change during crash');
  assert.equal(protectedRows(),1);
  const loaded = new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
  win.webContents.reload();
  await loaded;
  await ready(win);
  await wait("!document.querySelector('#recovery-alert').hidden && document.querySelector('textarea.doc-src')?.value==='External change during crash'");
  assert.equal(await run("document.querySelector('#set-document-size').value"), '150');
  await run("document.querySelector('#recovery-alert').click()");
  await wait("!!document.querySelector('#recovery-list button')");
  await run("document.querySelector('#recovery-list button').click()");
  await wait("!!document.querySelector('.recovery-compare[open]')");
  assert.deepEqual(await run("[...document.querySelectorAll('.recovery-compare textarea')].map(f=>f.value)"),['Confidential draft for recovery','External change during crash']);
  if (process.env.TOTE_UI_EVIDENCE) {
    await pause(200);
    fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,'recover-document.png'),(await win.webContents.capturePage()).toPNG());
  }
  await choose('restore');
  await wait("!!document.querySelector('.doc-stale')");
  await run('recheckDocs()');
  assert(await run("document.querySelector('textarea.doc-src').value==='Confidential draft for recovery' && !!document.querySelector('.doc-stale')"));
  assert.equal(disk(),'External change during crash');
  await run('void saveDoc(wsDocs()[0].id)');
  await choose('reload');
  await wait("document.querySelector('textarea.doc-src')?.value==='External change during crash'");
  await until(()=>protectedRows()===0,'discard releases protected document');
  await run("window.did = wsDocs()[0].id; window.original = docPane(did); window.build = tiles().id;");
  delay = 315;
  await input('Draft A');
  await run('window.savingA = saveDoc(did); void 0');
  await pause(90);
  await input('Draft A + B');
  await run("void saveDoc(did); void retargetDoc(docLeafOf(did),'another.txt')");
  await run('savingA');
  delay = 0;
  await run('recheckDocs()');
  assert.equal(disk(), 'Draft A');
  assert(await run("isDirty(did) && docState(did).text === 'Draft A + B' && docPane(did) === original && docOf(did).path === 'release.txt'"));
  assert.equal(await run('changeWorkspaceFolder(activeWorkspace())'), false);
  fs.writeFileSync(file(dir),'Someone else');
  await run('recheckDocs()');
  // A watcher can supersede the explicit recheck. Wait for the winning
  // read to surface the conflict before testing Ctrl+S on a known conflict.
  await wait("docState(did).conflict?.file?.text === 'Someone else' && focusedDoc()?.id === did");
  win.focus();
  await wait('document.hasFocus()');
  win.webContents.sendInputEvent({type:'keyDown', keyCode:'S',modifiers:['control']});
  win.webContents.sendInputEvent({type:'keyUp', keyCode:'S',modifiers:['control']});
  await wait("!!document.querySelector('dialog.compare-dialog[open]')");
  assert.equal(disk(),'Someone else');
  assert.deepEqual(await run("[...document.querySelectorAll('.doc-compare textarea')].map(el => el.value)"), ['Draft A + B','Someone else']);
  fs.writeFileSync(file(dir),'Second change');
  await choose('overwrite');
  await run('recheckDocs()');
  await wait("docState(did).conflict?.file?.text === 'Second change' && !docState(did).saving");
  assert.equal(disk(),'Second change');
  await run('void saveDoc(did)');
  await choose('overwrite');
  await wait('!isDirty(did)');
  assert.equal(disk(),'Draft A + B');
  await input('Keep me');
  fs.unlinkSync(file(dir));
  await run('recheckDocs()');
  await wait("docState(did).conflict?.reason === 'missing'");
  await run('void saveDoc(did)');
  await choose('create');
  await wait('!isDirty(did)');
  assert.equal(disk(),'Keep me');
  await input('Tentative');
  await run('spawnTerm(state.profiles[0])');
  await wait('[...state.terms.values()].some(t => t.alive)');
  // A real PTY prints the Codex fallback without exposing a path. No file
  // search until a user asks, no scripts until a separate confirmation.
  const output = "printf '\\n  Visualization unavailable on this device.\\n'\r";
  await run(`window.shell = [...state.terms.values()][0]; shell.term.input(${JSON.stringify(output)},true)`);
  await wait("!!shell.pane.ctrls.querySelector('.find-chart:not([hidden])')");
  assert.equal(searches,0);
  assert.equal(copied,'');
  await run("shell.pane.ctrls.querySelector('.find-chart').click()");
  await wait("document.querySelectorAll('.finder[open] .find-result').length === 2");
  assert.equal(await run("document.querySelector('.finder .find-input').value"),'.html');
  await run("document.querySelector('.find-chart-help button').click()");
  await until(()=>copied.includes('self-contained .html'),'offline chart request copied');
  assert(!copied.includes(dir));
  await run("[...document.querySelectorAll('.finder .find-result')].find(el=>el.textContent.includes('site/chart.html')).click()");
  await wait("!!document.querySelector('.html-gate button')");
  assert(await run("isDirty(did) && docState(did).text === 'Tentative' && !document.querySelector('webview.doc-html')"));
  await run("document.querySelector('.html-gate button:last-child').click()");
  const chart = await until(()=>require('electron').webContents.getAllWebContents()
    .find(w=>w.getURL().startsWith('tote-preview://') && w.getTitle()==='Chart ready'),'isolated chart');
  assert.equal(chart.getLastWebPreferences().sandbox,true);
  assert.equal(await chart.executeJavaScript('typeof require + "/" + typeof window.tote'),'undefined/undefined');
  assert.equal(await chart.executeJavaScript("fetch('https://example.invalid/').then(()=>true,()=>false)"),false);
  await until(()=>chart.executeJavaScript("document.querySelector('[role=status]')?.textContent.includes('online script')"),
    'explain blocked chart dependencies without allowing network access');
  assert(await chart.executeJavaScript("getComputedStyle(document.body).getPropertyValue('--viz-series-1').trim()"));
  assert.equal(await chart.executeJavaScript("document.querySelector('button').click(); window.openai.widgetState.budget"),75);
  assert.equal(await run("focusedDoc().path"),'site/chart.html');
  await run('closePane(tiles().focus); window.review = newGroup().id; saveViews(); layoutSync().flush()');
  await run('removeWorkspace(activeWorkspace())');
  const stillAlive = () => run('tote.ptyList().then(items => items.some(s => s.id === shell.sid && s.alive))');
  assert(await stillAlive());
  for (const active of ['build','review']) {
    await run('switchGroup(' + active + '); layoutSync().flush()');
    const layout = await run('JSON.stringify(state.views)');
    await run('void closeGroup(build)');
    await choose('close');
    await choose('cancel');
    assert.equal(await run('JSON.stringify(state.views)'),layout);
    assert(await run('isDirty(did) && docPane(did) === original && state.terms.get(shell.sid) === shell'));
    assert(await stillAlive());
  }
  await run("switchGroup(build); shell.pane.head.querySelector('.pane-x').click()");
  await wait("!!document.querySelector('dialog[open] [data-choice=hide]')");
  assert.equal(await run('document.activeElement.dataset.choice'),'cancel');
  await choose('hide');
  await run('discoverSessions()');
  assert(await run("shell.pane.el.classList.contains('hidden')"));
  await run("document.querySelector('#hidden-sessions').click()");
  assert(await run("!shell.pane.el.classList.contains('hidden') && state.terms.get(shell.sid) === shell"));
  await run('void closePane(shell.pane.el.dataset.leaf)');
  await choose('stop'); await choose('cancel');
  assert(await stillAlive());
  await run('void closePane(shell.pane.el.dataset.leaf)');
  await choose('stop'); await choose('close');
  await wait('!state.terms.has(shell.sid)');
  assert(!(await stillAlive()));
  await run('spawnTerm(state.profiles[0])');
  await run('layoutSync().flush()');
  win.close();
  await choose('cancel');
  assert(await run('!document.body.inert && isDirty(did)'));
  refuse = true;
  win.close();
  await choose('save');
  await wait('!document.body.inert && isDirty(did) && !docState(did).saving');
  assert.equal(disk(), 'Keep me');
  refuse = false;
  await run('tote.newWindow()');
  const other = await until(() => BrowserWindow.getAllWindows().find(w => w !== win),'second window');
  await ready(other);
  await wait("!!document.querySelector('textarea.doc-src')",other);
  await input('Different window',other);
  await until(()=>protectedRows()===2,'both windows protected');
  app.quit();
  await choose('discard');
  await choose('cancel',other);
  await wait('!document.body.inert && isDirty(did)');
  assert(await run("document.querySelector('textarea.doc-src').value === 'Different window'",other));
  assert.equal(protectedRows(),2,'a canceled quit keeps both copies');
  other.close(); await choose('discard',other);
  await until(() => other.isDestroyed(),'second viewer closes');
  await until(()=>protectedRows()===1,'discarded viewer removed its own copy');
  await run("document.getElementById('btn-tasks').click()");
  await wait("!!document.querySelector('.task-board[open]:not([aria-busy]) .task-new:enabled')");
  await run("document.querySelector('.task-new').click()");
  await wait("!!document.querySelector('.task-board[data-view=edit]:not([aria-busy]) input.task-title')");
  await run("(() => { const el=document.querySelector('input.task-title'); el.value='Wait for review'; el.dispatchEvent(new Event('input',{bubbles:true})); })()");
  win.close();
  await wait("document.querySelector('dialog.close-review[open]')?.textContent.includes('task or workflow')");
  await choose('cancel');
  assert(await run("document.querySelector('input.task-title').value==='Wait for review' && isDirty(did)"));
  await run("document.querySelector('.task-close').click()");
  await wait("!!document.querySelector('dialog.task-confirm[open] button.danger')");
  await run("document.querySelector('dialog.task-confirm button.danger').click()");
  await wait("!document.querySelector('.task-board[open]')");
  await input('Save before quitting');
  await run("openDoc('site/restricted.txt',{newPane:true})");
  await wait("[...document.querySelectorAll('textarea.doc-src')].some(el=>el.value==='Keep this private.')");
  await run("(() => {const el=[...document.querySelectorAll('textarea.doc-src')].find(t=>t.value==='Keep this private.');el.value='Do not save';el.dispatchEvent(new Event('input'));})()");
  await until(()=>protectedRows()===2,'both documents protected');
  await run("document.getElementById('btn-search').click()");
  await wait("!!document.querySelector('dialog.finder[open]')");
  fs.writeFileSync(path.join(dir,'verified'),'1');
  app.quit();
  await wait("document.querySelectorAll('dialog.close-review[open] select').length===2");
  await run("(() => {const select=[...document.querySelectorAll('.close-documents label')].find(l=>l.textContent.includes('restricted.txt')).querySelector('select');select.value='discard';select.dispatchEvent(new Event('change',{bubbles:true}));})()");
  assert(await run("document.querySelector('dialog.close-review [data-choice=save]').textContent.includes('Save 1, discard 1')"));
  if (process.env.TOTE_UI_EVIDENCE) {
    await pause(240);
    fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,'save-and-close.png'),(await win.webContents.capturePage()).toPNG());
  }
  await choose('save');
}
if (process.versions.electron) viewer().catch(e => { console.error(e); require('electron').app.exit(1); });
else parent().catch(e => { console.error(e); process.exitCode = 1; });
