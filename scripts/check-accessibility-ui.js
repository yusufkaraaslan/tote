// Runs in the sidebar suite's disposable profile. No real files, agents or SSH.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function checkAccessibility({win,run,settle}) {
  const capture = async name => {
    if (process.env.TOTE_UI_EVIDENCE)
      fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,name+'.png'),(await win.webContents.capturePage()).toPNG());
  };
  const until = async expr => {
    for (let i=0; i<120; i++) { if (await run(expr)) return; await settle(); }
    throw Error('Waiting for ' + expr + '. Focus is ' + await run('document.activeElement.outerHTML.slice(0,200)'));
  };
  const key = async (keyCode,modifiers=[]) => {
    win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});
    if (keyCode==='Enter') win.webContents.sendInputEvent({type:'char',keyCode:'\r',modifiers});
    win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});
    await settle();
  };
  const issues = [];
  await run(require('axe-core').source);
  async function audit(label) {
    await settle();
    await capture(label);
    const report = await run(`axe.run(document,{
      runOnly:{type:'rule',values:['color-contrast','label','button-name','target-size','aria-valid-attr-value',
        'aria-required-attr','aria-required-children','aria-allowed-attr','nested-interactive','aria-input-field-name']},
      resultTypes:['violations']
    }).then(r=>r.violations.map(v=>({rule:v.id,count:v.nodes.length,examples:v.nodes.slice(0,5).map(n=>[n.target,n.failureSummary])})))`);
    console.log(label,report.length ? JSON.stringify(report) : 'passed');
    if (report.length) issues.push([label,report]);
  }
  win.setMenuBarVisibility(false);
  win.setContentSize(1366,768);
  win.show();
  win.focus();
  await until("state.sliceLoaded && document.querySelector('.tree-row.dir') && panes.get('files')?.el.dataset.leaf");
  await audit('empty-group');
  const active = async () => run("document.activeElement.dataset.path || document.activeElement.id || document.activeElement.className");
  const command = process.platform==='darwin'?'meta':'control';
  await run("document.querySelector('#w-files').focus()");
  await key('Enter');
  assert.equal(await active(),'src');
  await key('Right');
  assert(await run("document.activeElement.getAttribute('aria-expanded')==='true'"));
  await key('Right');
  assert.equal(await active(),'src/migration.js');
  await key('Down');
  assert.equal(await active(),'src/migration.test.js');
  await key('Left'); await key('Left');
  assert.equal(await active(),'src');
  assert.equal(await run('document.querySelectorAll(".tree-row").length'),3);
  await key('End'); assert.equal(await active(),'notes.md');
  await key('Home'); await key('Right'); await key('Down');
  await key('F10',['shift']);
  assert.equal(await run("document.activeElement.textContent"),'Open');
  await key('Down');
  assert.match(await run("document.activeElement.textContent"),/Download/);
  await key('Escape'); assert.equal(await active(),'src/migration.js');
  await key('F10',['shift']); await key('Down'); await key('Enter');
  await until("tote.testCalls().then(c=>c.some(x=>x.method==='saveTransfer'&&x.request.op==='finish'))");
  await run('refreshTree()');
  assert.equal(await active(),'src/migration.js','a watcher refresh keeps the active path');
  await key('Enter');
  await until("document.activeElement.matches('.doc-src')");
  assert.equal(await run('document.activeElement.getAttribute("aria-label")'),'Editing src/migration.js');
  await run("document.querySelector('#btn-new-term').click()");
  await until("document.querySelector('#term-menu .term-menu-item')");
  await run("document.querySelector('#term-menu .term-menu-item').click()");
  await until("document.querySelector('.xterm') && T.leaves(tiles().tree).length===3");
  await audit('desktop-1366');
  win.setContentSize(1080,660);
  await settle();
  await run("tiles().tree=T.setRatio(tiles().tree,[],(191+GUTTER/2)/hostRect().w);applyTiles()");
  await audit('desktop-1080');
  const visible = await run("(()=>{const r=document.querySelector('#btn-refresh').getBoundingClientRect(),p=document.querySelector('#files-panel').getBoundingClientRect();return r.right<=p.right && r.bottom<=p.bottom && r.width>=24 && r.height>=24})()");
  assert(visible,'Refresh must fit the narrow dock');
  assert(await run("[...document.querySelectorAll('.pane-x,.tree-download')].every(b=>b.offsetWidth>=28 && b.offsetHeight>=28)"));
  await key('E',[command,'shift']);
  await until("document.activeElement.matches('.tree-row')");
  await key('Down'); await key('Enter');
  await until("document.activeElement.getAttribute('aria-label')==='Editing src/migration.test.js'");
  assert.equal(await run("document.querySelectorAll('.doc-src').length"),1);
  await run("document.querySelector('.doc-src').closest('.pane').querySelector('.pane-head').focus()");
  await key('F10',['shift']);
  assert(await run("document.activeElement.matches('#context-menu button')"));
  await key('Escape');
  assert.equal(await active(),'pane-head');
  await run("document.querySelector('#btn-settings').focus()");
  await key('Enter');
  assert.equal(await active(),'btn-settings-close');
  await run("showSettingsSection('behavior'); document.querySelector('#set-reader').click()");
  await until("!document.querySelector('#set-reader').disabled && !!document.querySelector('.xterm-accessibility')");
  await audit('desktop-behavior');
  await key('Escape');
  assert.equal(await active(),'btn-settings');
  await run("document.querySelector('#btn-device').focus()");
  await key('Enter');
  assert.equal(await run("document.activeElement.getAttribute('aria-expanded')"),'true');
  await key('Escape');
  assert.equal(await active(),'btn-device');
  await run("document.querySelector('.divider').focus()");
  const width = () => run("document.querySelector('#files-panel').clientWidth");
  const before = await width();
  await key('Right');
  assert.equal(await width(),before+16);
  await key('Left',['shift']);
  assert.equal(await width(),before+15);
  assert(await run("document.activeElement.matches('[role=separator][aria-orientation=vertical]')"));
  await key('Home');
  assert(await width()<before);
  await key('Right'); await key('Right'); await key('Right');
  win.webContents.setZoomFactor(1.25);
  await settle();
  await audit('desktop-zoom');
  win.webContents.setZoomFactor(1);
  await settle();
  await run("document.querySelector('.doc-src').closest('.pane').querySelector('.pane-head').focus()");
  await key('Enter'); await key('End');
  assert.equal(await run("document.activeElement.textContent"),'close pane');
  await key('Enter');
  await until("!document.querySelector('.doc-src')");
  assert.equal(await run('document.querySelectorAll(".xterm").length'),1);
  assert.deepEqual(issues,[]);
  console.log('Desktop accessibility checks passed.');
};
