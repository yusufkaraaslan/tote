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
  fs.writeFileSync(path.join(site,'demo.html'),'<!doctype html><title>waiting</title><script src="local.js"></script>');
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
    assert.equal((await control.admin('local:status')).terminals, 1);
    assert(fs.existsSync(path.join(dir,'verified')));
    console.log('Safety UI passed — delayed and conflicting edits, cancellation, hidden and stopped shells, multi-window Quit, host continuity.');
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
  let delay = 0, refuse = false;
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => handle(channel, async (...args) => {
    if (channel === 'workspace:saveDoc') {
      if (delay) await pause(delay);
      if (refuse) throw Error('Simulated write failure');
    }
    return fn(...args);
  });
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
  await run("openFilesPane(); openDoc('site/demo.html')");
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
  win.webContents.sendInputEvent({type:'keyDown', keyCode:'S',modifiers:['control']});
  win.webContents.sendInputEvent({type:'keyUp', keyCode:'S',modifiers:['control']});
  await wait("!!document.querySelector('dialog.compare-dialog[open]')");
  assert.equal(disk(),'Someone else');
  assert.deepEqual(await run("[...document.querySelectorAll('.doc-compare textarea')].map(el => el.value)"), ['Draft A + B','Someone else']);
  fs.writeFileSync(file(dir),'Second change');
  await choose('overwrite');
  await run('recheckDocs()');
  assert.equal(disk(),'Second change');
  await run('void saveDoc(did)');
  await choose('overwrite');
  await wait('!isDirty(did)');
  assert.equal(disk(),'Draft A + B');
  await input('Keep me');
  fs.unlinkSync(file(dir));
  await run('recheckDocs()');
  await run('void saveDoc(did)');
  await choose('create');
  await wait('!isDirty(did)');
  assert.equal(disk(),'Keep me');
  await input('Tentative');
  await run('spawnTerm(state.profiles[0])');
  await wait('[...state.terms.values()].some(t => t.alive)');
  await run('window.shell = [...state.terms.values()][0]; window.review = newGroup().id; saveViews(); layoutSync().flush()');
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
  app.quit();
  await choose('discard');
  await choose('cancel',other);
  await wait('!document.body.inert && isDirty(did)');
  assert(await run("document.querySelector('textarea.doc-src').value === 'Different window'",other));
  other.close(); await choose('discard',other);
  await until(() => other.isDestroyed(),'second viewer closes');
  await input('Save before quitting');
  fs.writeFileSync(path.join(dir,'verified'),'1');
  app.quit();
  await choose('save');
}
if (process.versions.electron) viewer().catch(e => { console.error(e); require('electron').app.exit(1); });
else parent().catch(e => { console.error(e); process.exitCode = 1; });
