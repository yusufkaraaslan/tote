const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function workspaceControls({win,run,until}) {
  async function shot(name) {
    if (!process.env.TOTE_UI_EVIDENCE) return;
    await new Promise(r=>setTimeout(r,180));
    fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,'phone-'+name+'.png'),(await win.webContents.capturePage()).toPNG());
  }
  const click = selector => run(`document.querySelector('${selector}').click()`);
  const tools = () => run("[...document.querySelectorAll('#tool-actions button')].filter(b=>b.offsetWidth).map(b=>b.id)");
  const search = text => run(`document.querySelector('#tool-query').value=${JSON.stringify(text)};document.querySelector('#tool-query').dispatchEvent(new Event('input'))`);
  const keyTargets = () => run(`[...document.querySelectorAll('#keys [data-key]')].filter(b=>{
    const r = b.getBoundingClientRect();
    return r.width>=48 && r.height>=48 && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
      document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b;
  }).map(b=>b.dataset.key)`);
  const keyRowFits = () => run("document.querySelector('#keys').scrollWidth<=document.querySelector('#keys').clientWidth");
  async function panel() {
    // Focus events for IME transitions require an active BrowserWindow.
    win.show();
    win.focus();
    await until('document.hasFocus()');
    await click('#more');
    assert.deepEqual(await tools(), ['open-inbox','tasks','sessions','find','files','changes','open-web','refresh']);
    await shot('work-tools');
    await require('../../scripts/audit-operations-ui')(run,'phone workspace tools');
    await click('[data-section=terminal]');
    assert((await tools()).includes('fit') && !(await tools()).includes('files'));
    assert(await run("document.querySelector('#codex-keys').offsetHeight>0"));
    await shot('terminal-tools');
    await click('[data-section=phone]');
    assert.deepEqual(await tools(), ['open-drafts','open-alerts','open-updates','open-diagnostics']);
    await search('RESIZE');
    assert.deepEqual(await tools(), ['fit'], 'tool lookup includes other categories');
    const lists = await run("testCalls.filter(c=>c.m==='pty:list').length");
    await run("document.querySelector('#tool-query').focus();testState.activeSocket.onmessage({data:JSON.stringify({t:'ev',e:'views:changed',p:{}})})");
    await until("testCalls.filter(c=>c.m==='pty:list').length>"+lists+" && document.querySelector('#workspace').dataset.ready==='true'");
    assert(await run("document.activeElement.id==='tool-query' && document.querySelector('#tool-query').value==='RESIZE'"));
    await search('no such action');
    assert(await run("document.querySelector('#no-tools').offsetHeight>0"));
    await click('#clear-tool-query');
    assert((await tools()).includes('open-drafts'));
    await search('wrap');
    await click('#reading-mode');
    assert(await run("document.querySelector('#workspace-tools').hidden && document.querySelector('#terminal-text').hidden"));
    await click('#reading-mode');
    await click('#more');
    assert(await run("!document.querySelector('#tool-query').value && document.querySelector('#files').offsetWidth>0"));
    await search('Shıft+Up');
    assert.deepEqual(await tools(), ['open-keys']);
    await search('Codex');
    assert.deepEqual(await tools(), ['open-keys']);
    await click('#open-keys');
    assert(await run("!document.querySelector('#workspace-tools').open && !document.querySelector('#keys').hidden"));
    await run('backButton()');
    await click('#terminal-text');
    assert.equal(await run('document.activeElement.id'),'draft','wrapped output opens the message box');
    await run("document.activeElement.blur()");
  }
  async function keys() {
    assert.equal((await keyTargets()).length,14,'all shortcuts fit the default phone');
    assert(await keyRowFits());
    await shot('keys');
    for (const width of [320,360,412]) {
      win.setContentSize(width,640);
      await until('innerWidth==='+width);
      assert.equal((await keyTargets()).length,14,'visible shortcuts at width '+width);
      assert(await keyRowFits());
      if (width===320) await shot('keys-narrow');
    }
  }
  async function compact() {
    const visible = await keyTargets();
    for (const key of ['alt-up','shift-up','up','down','enter']) assert(visible.includes(key),key+' fits above keyboard');
    assert(await keyRowFits());
    await shot('keys-compact');
    await click('#all-keys');
    assert.equal((await keyTargets()).length,14);
    await run('backButton()');
    assert(await run("!document.querySelector('#keys').hidden && document.querySelector('#all-keys').getAttribute('aria-expanded')==='false'"));
  }
  async function landscape() {
    const visible = await keyTargets();
    assert(visible.includes('alt-up') && visible.includes('shift-up'));
    await click('#all-keys');
    assert(await run("document.querySelector('#keys').classList.contains('expanded')"));
    await run("document.querySelector('#draft').focus()");
    assert(await run(`(()=>{
      const r=document.querySelector('#draft').getBoundingClientRect();
      return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id==='draft';
    })()`),'returning to typing uncovers the draft');
    await run("document.activeElement.blur()");
  }
  async function grid() {
    const draft = await run("document.querySelector('#draft').value");
    await click('.xterm-screen');
    assert.equal(await run('document.activeElement.id'),'draft','grid focuses the message box');
    await run(`(()=>{
      const helper=document.querySelector('.xterm-helper-textarea');
      helper.focus();
      helper.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));
      helper.dispatchEvent(new InputEvent('input',{data:'ş',inputType:'insertText',bubbles:true}));
      helper.dispatchEvent(new CompositionEvent('compositionend',{data:'ş',bubbles:true}));
      const clipboardData=new DataTransfer();
      clipboardData.setData('text/plain','pasted');
      helper.dispatchEvent(new ClipboardEvent('paste',{clipboardData,cancelable:true,bubbles:true}));
    })()`);
    assert.equal(await run("document.activeElement.id"),'draft');
    assert.equal(await run("document.querySelector('#draft').value"),draft);
    await run("document.querySelector('#draft').select()");
    await win.webContents.insertText('Ş ı');
    await until("document.querySelector('#draft').value==='Ş ı'");
    await run("document.querySelector('#draft').value='';document.querySelector('#draft').dispatchEvent(new Event('input'));document.activeElement.blur()");
  }
  async function restricted() {
    await click('#more');
    await search('resize');
    assert.deepEqual(await tools(), [],'tool lookup never exposes controls hidden by the host role');
    await search('Shift');
    assert.deepEqual(await tools(), []);
    await run('backButton()');
  }
  return {panel,keys,compact,landscape,grid,restricted};
};
