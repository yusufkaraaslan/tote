const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const sleep = ms => new Promise(r => setTimeout(r,ms));

async function answerFromPhone({ folder, primary, studio, changeMenu }) {
  const { buildPhone } = await import('./fixture.mjs');
  await buildPhone(folder, { '100.64.1.2':primary.wss.address().port, '100.64.1.3':studio.wss.address().port });
  const win = new BrowserWindow({ width:390, height:844, useContentSize:true, autoHideMenuBar:true, show:false,
    webPreferences:{ partition:'phone-test', sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false } });
  const run = expr => win.webContents.executeJavaScript(expr,true);
  const sent = [], errors = [];
  const record = socket => socket.on('message', raw => {
    const data = JSON.parse(raw);
    if (data.t === 'call' || data.t === 'ack') sent.push(data);
  });
  studio.wss.on('connection',record);
  win.webContents.on('console-message',({message})=>{if (/Uncaught|ReferenceError|TypeError/.test(message)) errors.push(message);});
  async function until(expr) {
    for (let i=0; i<240; i++) {
      if (await run(expr)) return;
      await sleep(35);
    }
    const status = await run("['inbox-warning','connection-banner','empty','request-status'].map(id=>document.getElementById(id).textContent)");
    throw Error('Phone timed out '+expr+' '+JSON.stringify({status,errors}));
  }
  async function capture(name) {
    await require('../../scripts/audit-operations-ui')(run,name);
    if (!process.env.TOTE_UI_EVIDENCE) return;
    win.showInactive();
    await sleep(180);
    await fs.writeFile(path.join(process.env.TOTE_UI_EVIDENCE,name+'.png'),(await win.webContents.capturePage()).toPNG());
  }
  const draft = text => run("document.querySelector('#draft').value="+JSON.stringify(text)+";document.querySelector('#draft').dispatchEvent(new Event('input'))");
  const ready = "document.querySelector('#workspace').dataset.ready==='true' && document.querySelector('#workspace').dataset.group==='group1'";
  try {
    await win.loadFile(path.join(folder,'index.html'));
    await until("document.querySelectorAll('#inbox-attention button').length===1 && document.querySelectorAll('#inbox-sessions button').length===4");
    if (changeMenu) {
      assert.match(await run("document.querySelector('#inbox-attention').textContent"),/Save migrationPermission requested/);
      await run("document.querySelector('#inbox-attention button').click()");
      await until(ready+" && !document.getElementById('choice-review').disabled && document.getElementById('choice-review').offsetHeight");
      await until("document.getElementById('terminal-text').textContent.includes('migration.test.js')");
      assert(await run("document.getElementById('send').disabled && !document.getElementById('composer').offsetHeight"));
      await capture('handoff-phone-menu');
      const open = () => run("document.getElementById('choice-review').click()");
      const choose = () => run("document.getElementById('choice-send').click();document.getElementById('choice-send').click()");
      await open();
      await until("document.getElementById('choice-screen').textContent.includes('❯ 1. Yes')");
      await changeMenu();
      await choose();
      await until("!document.getElementById('choice-review').disabled && document.getElementById('notice').textContent.includes('Review the current permission')");
      await open();
      await until("document.getElementById('choice-dialog').open && document.getElementById('choice-screen').textContent.includes('❯ 2. No')");
      await capture('handoff-phone-choice');
      await choose();
      await until("document.getElementById('choice-review').textContent==='Check status' && !document.getElementById('choice-review').disabled");
      assert.deepEqual(sent.filter(m=>m.m==='pty:submit').map(m=>m.a[0].data),['\r','\r']);
      assert(!sent.some(m=>['pty:write','pty:resize','pty:spawn','views:save','views:patch'].includes(m.m)));
      assert.deepEqual(errors,[]);
      return;
    }
    assert.match(await run("document.querySelector('#inbox-attention').textContent"),/Save migrationNeeds replyGame prototype · Studio PC/);
    await capture('handoff-phone-inbox');
    await run("document.querySelector('#inbox-attention button').click()");
    await until(ready);
    await until("document.querySelector('#terminal-text').textContent.includes('older saves')");
    assert.equal(primary.seq,0,'other computer was probed only');
    assert.equal(studio.seq,1,'one selection created one viewer');
    assert.equal(await run("document.getElementById('device-label').textContent"),'Needs reply · Studio PC');
    await draft('Support old saves.');
    await capture('handoff-phone-reply');
    await run("document.querySelector('#send').click();document.querySelector('#send').click()");
    await until("document.querySelector('#draft').value==='' && document.querySelector('#request-status').textContent.includes('Awaiting confirmation')");
    const next = 'Unsent follow-up for migration tests.';
    await draft(next);
    const live = [...studio.wss.clients].filter(ws=>ws.readyState===1);
    assert.equal(live.length,1);
    live[0].terminate();
    await until("!document.querySelector('#connection-banner').hidden && document.querySelector('#send').disabled");
    await until(ready+" && document.querySelector('#connection-banner').hidden");
    await until("document.querySelector('#terminal-text').textContent.includes('older saves')");
    assert.equal(await run("document.querySelector('#draft').value"),next);
    assert.match(await run("document.querySelector('#request-status').textContent"),/Awaiting confirmation/);
    assert.equal(await run("document.getElementById('device-label').textContent"),'Awaiting agent · Studio PC');
    await capture('handoff-phone-reconnected');
    await run("document.querySelector('#more').click();document.querySelector('#name-session').click()");
    await until("!!document.querySelector('.session-name[open] input')");
    await run("document.querySelector('.session-name input').value='Save file QA'");
    win.setContentSize(360,316);
    await until("innerWidth===360 && innerHeight===316");
    const nameFits = "['.session-name input','.session-name button.primary'].every(q=>{const el=document.querySelector(q), r=el.getBoundingClientRect(), frame=el.closest('dialog').getBoundingClientRect();return r.top>=frame.top && r.bottom<=frame.bottom && r.left>=frame.left && r.right<=frame.right && r.height>=48;})";
    assert(await run(nameFits),'keep both input and Save name visible above the keyboard');
    await capture('handoff-phone-name');
    win.setContentSize(639,97);
    await until("innerWidth===639 && innerHeight===97");
    assert(await run(nameFits),'keep session naming reachable with a landscape keyboard');
    win.setContentSize(390,844);
    await until("innerHeight===844");
    await run("document.querySelector('.session-name .primary').click()");
    await until("!document.querySelector('.session-name[open]') && document.querySelector('#pane-label').textContent==='Save file QA'");
    assert.equal(await run("document.querySelector('#draft').value"),next);
    assert.equal(studio.seq,2,'unexpected replacement viewer');
    assert.equal(sent.filter(m=>m.m==='pty:attach').length,2);
    assert(sent.filter(m=>m.t==='ack').length>=2,'each replay needs an acknowledged frame');
    assert(!sent.some(m=>['pty:write','pty:resize','pty:spawn','views:save','views:patch'].includes(m.m)));
    const submits = sent.filter(m=>m.m==='pty:submit');
    assert.equal(submits.length,1);
    assert.deepEqual(errors,[]);
    return submits[0].a[0];
  } finally {
    studio.wss.off('connection',record);
    win.destroy();
  }
}

module.exports = { answerFromPhone };
