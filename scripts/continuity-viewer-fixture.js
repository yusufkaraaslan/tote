const {app,BrowserWindow,webContents,session} = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const phase = process.env.TOTE_PHASE, dir = process.env.TOTE_FIXTURE;
if (!dir || !['create','live','resume','ask','clean','templates'].includes(phase)) throw Error('Isolated fixture required');
const profile = path.join(dir,'profile');
app.setPath('userData',profile);
app.setPath('sessionData',profile);
const errors = [];
app.on('browser-window-created',(_e,win) => {
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message',event => {
    if (/Uncaught|TypeError|ReferenceError/.test(event.message)) errors.push(event.message);
  });
});
// Intercept all HTTPS inside this disposable partition before loading Tote.
app.whenReady().then(() => session.fromPartition('persist:tote-chatgpt').protocol.handle('https',
  () => new Response('<!doctype html><title>Offline fixture</title>Conversation',{headers:{'Content-Type':'text/html'}})));
require('../src/main/main');
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
const windows = () => BrowserWindow.getAllWindows();
const run = (win,code) => win.webContents.executeJavaScript(code,true);
const chat = 'https://chatgpt.com/c/024fc8ef-41ea-4290-a919-4b5519968b62';
const locate = id => webContents.getAllWebContents().find(w => w.getType() === 'webview' && w.hostWebContents?.id === id);
async function until(fn,reason) {
  const end = Date.now()+13000;
  while (Date.now() < end) {
    if (errors.length) throw Error(errors.join('\n'));
    const value = await fn();
    if (value) return value;
    await pause(40);
  }
  throw Error('Timed out waiting for '+reason);
}
const wait = (win,code) => until(() => run(win,code),code);
async function capture(win,name) {
  if (!name.startsWith('failed')) await require('./audit-operations-ui')(code => run(win,code),name);
  if (!process.env.TOTE_TEST_ARTIFACTS) return;
  await pause(150);
  fs.writeFileSync(path.join(process.env.TOTE_TEST_ARTIFACTS,name+'.png'),(await win.webContents.capturePage()).toPNG());
}
const ready = win => wait(win,"typeof state !== 'undefined' && state.sliceLoaded && !!window.AgentCenter");
const flush = win => run(win,'layoutSync().flush()');
const start = (win,id) => run(win,`spawnTerm(state.profiles.find(p => p.id === '${id}'))`);
async function create(studio) {
  await ready(studio);
  studio.setBounds({width:1260,height:780,x:20,y:20});
  await start(studio,'codex');
  await start(studio,'codex');
  await run(studio,`(async()=>{
    const list = await tote.ptyList('');
    for (const [i,s] of list.entries()) await tote.opsAction({type:'name',id:s.id,wsId:s.wsId,runId:s.runId,
      previousTitle:s.title,name:i ? 'Review changes' : 'Build the prototype'},'');
  })()`);
  await run(studio,'addGroup()');
  await start(studio,'claude-code');
  await run(studio,"openTab('chatgpt')");
  await flush(studio);
  const guest = await until(() => locate(studio.webContents.id),'guest');
  await until(() => guest.getURL().startsWith('https://chatgpt.com') && !guest.isLoading(),'offline provider');
  await guest.executeJavaScript(`history.pushState({},'', '${chat}?token=private#draft')`);
  await run(studio,'tote.newWindow()');
  const notes = await until(() => windows().find(w=>w !== studio),'second window');
  await ready(notes);
  await run(notes,"switchWorkspace('notes')");
  await start(notes,'shell');
  await run(notes,"openDoc('readme.md')");
  await flush(notes);
  await wait(studio,`tote.opsContinuity({type:'list'},'').then(s=>s.rows.filter(r=>r.chat).length===3)`);
  assert.equal(await run(studio,'groups().length'),2);
  assert.equal(await run(notes,"state.workspaces.active"),'notes');
  await wait(notes,"[...state.docs.values()].some(d=>d.text?.includes('Fixture document'))");
  studio.focus();
  await pause(350);
}
async function reopen(first) {
  if (phase === 'ask' || phase === 'clean') {
    await wait(first,"!!document.querySelector('.session-start[open]')");
    assert.equal(windows().length,1);
    assert.equal(await run(first,'state.sliceLoaded || false'),false);
    assert.ok(!locate(first.webContents.id));
    await capture(first,phase);
    if (phase === 'clean') {
      await run(first,"document.querySelector('.session-start .sp-actions button').click()");
      await ready(first);
      assert.ok(await run(first,'activeWorkspace().temp && !T.leaves(tiles().tree).length'));
      assert.equal(windows().length,1);
      return;
    }
    await run(first,"document.querySelector('.session-start .sp-primary').click()");
  }
  await until(() => windows().length === 2,'two restored windows');
  const [one,two] = windows();
  await Promise.all([ready(one),ready(two)]);
  const [studio,notes] = await run(one,"state.workspaces.active === 'studio'") ? [one,two] : [two,one];
  assert.equal(await run(studio,'groups().length'),2);
  assert.equal(await run(notes,'state.workspaces.active'),'notes');
  await wait(notes,"[...state.docs.values()].some(d=>d.text?.includes('Fixture document'))");
  if (phase === 'ask') {
    assert.equal(await run(studio,'tiles().id === groups()[0].id'),true);
    assert.ok(!locate(studio.webContents.id));
    for (const win of windows()) await run(win,"document.querySelector('.session-panel[open] .sp-close')?.click()");
    await run(studio,'switchGroup(groups()[1].id)');
    await flush(studio);
  }
  await until(() => locate(studio.webContents.id)?.getURL() === chat,'canonical web URL');
  if (phase === 'ask') return;
  if (phase === 'live') {
    assert.equal(await run(studio,"document.querySelectorAll('.session-panel[open]').length"),0);
    await wait(studio,'[...state.terms.values()].some(t => t.alive)');
    await wait(notes,'[...state.terms.values()].some(t => t.alive)');
    assert.equal(await run(studio,"tote.ptyList('').then(rows => rows.length)"),4);
    return;
  }
  const primary = await until(async () => {
    for (const win of windows()) if (await run(win,"!!document.querySelector('.sp-resume-all')")) return win;
  },'session review');
  const other = primary === studio ? notes : studio;
  assert.equal(await run(other,"document.querySelectorAll('.session-panel[open]').length"),0);
  assert.equal(await run(primary,"tote.ptyList('').then(rows => rows.length)"),0);
  assert.equal(await run(primary,"document.querySelectorAll('.sp-item[data-status=interrupted]').length"),4);
  assert.equal(await run(primary,"document.querySelector('.sp-resume-all').textContent"),'Resume all (3)');
  assert.equal(await run(notes,"document.querySelectorAll('.interrupted-session').length"),1);
  await capture(primary,'sessions');
  await run(primary,"document.querySelector('.sp-resume-all').click()");
  assert.equal(await run(primary,"document.querySelectorAll('.sp-review code').length"),3);
  await capture(primary,'confirm');
  await run(primary,"document.querySelector('.sp-actions .sp-primary').click()");
  await wait(primary,"document.querySelector('.sp-notice')?.textContent.includes('Opened 3')");
  await wait(primary,"tote.ptyList('').then(rows => rows.length===3 && rows.every(r=>r.alive))");
  await wait(studio,'[...state.terms.values()].some(t => t.alive)');
  await run(primary,"document.querySelector('.sp-close').click()");
  await run(studio,'switchGroup(groups()[0].id)');
  await wait(studio,'[...state.terms.values()].filter(t => t.alive).length === 3');
  assert.equal(await run(studio,"T.leaves(tiles().tree).filter(l=>l.kind==='term').length"),2);
  assert.equal(await run(notes,"document.querySelectorAll('.interrupted-session').length"),1);
  await capture(notes,'interrupted');
  await flush(studio);
  await pause(300);
}
(async () => {
  await app.whenReady();
  const first = await until(() => windows()[0],'viewer');
  if (phase === 'templates') await require('./template-viewer-fixture')({first,ready,capture,wait,run,flush});
  else if (phase === 'create') await create(first);
  else await reopen(first);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(dir,phase+'.ok'),'ok');
  app.quit();
})().catch(async error => {
  for (const w of windows()) {
    console.error(await run(w,"document.body?.innerText.slice(-700)").catch(()=>null));
    await capture(w,'failed-'+w.id).catch(()=>{});
  }
  console.error(error);
  app.exit(1);
});
setTimeout(() => app.exit(1),45000).unref();
