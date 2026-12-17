const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
module.exports = async function incoming({win,run,until}) {
  const node=id=>'document.getElementById('+JSON.stringify('incoming'+(id ? '-'+id : ''))+')';
  const click=id=>run(node(id)+'.click()');
  const shares='testCalls.filter(c=>c.m==="workspace:transfer" && c.a[0].op==="upload" && c.a[0].expected)';
  const count = async()=>run(shares+'.length');
  const before = await count(), initial = await run('testState.ws');
  async function choose() {
    await run('testShare()');
    await until(node('')+'.open && '+node('computer')+'.options.length>1 && !'+node('computer')+'.disabled');
    assert.equal(await run(node('send')+'.disabled'),true);
    await run(`${node('computer')}.selectedIndex=1;${node('computer')}.dispatchEvent(new Event("change"))`);
    await until('!'+node('space')+'.disabled');
    assert.equal(await run(node('send')+'.disabled'),true);
    await run(`${node('space')}.value='second';${node('space')}.dispatchEvent(new Event("change"))`);
    await until('!'+node('send')+'.disabled');
  }
  await run('testState.legacyShare=true;testShare()');
  await until(node('')+'.open && '+node('computer')+'.options.length>1 && !'+node('computer')+'.disabled');
  await run(`${node('computer')}.selectedIndex=1;${node('computer')}.dispatchEvent(new Event("change"))`);
  await until(node('status')+'.textContent.includes("updated background host")');
  assert.ok(await run(node('send')+'.disabled'));
  await click('cancel');
  await run('testState.legacyShare=false');
  await choose();
  await require('../../scripts/audit-operations-ui')(run,'Incoming files');
  if (process.env.TOTE_UI_EVIDENCE) {
    win.showInactive();
    await new Promise(r=>setTimeout(r,180));
    fs.writeFileSync(path.join(process.env.TOTE_UI_EVIDENCE,'phone-share.png'),(await win.webContents.capturePage()).toPNG());
    win.hide();
  }
  await run("const fShare=document.querySelector('#incoming-files input:not([type=checkbox])');fShare.value='../bad';fShare.dispatchEvent(new Event('input'))");
  assert.ok(await run(node('send')+'.disabled'));
  await click('cancel');
  assert.equal(await count(),before);
  assert.equal(await run('testState.shareCalls.some(r=>r.op==="open")'),false);
  await choose();
  await click('send');
  await until('!'+node('')+'.open');
  assert.equal(await count(),before+2);
  assert.deepEqual(await run(shares+'.slice(-2).map(c=>[c.a[0].wsId,c.a[0].path,c.a[0].size])'),
    [['second','inbox/Brief.pdf',2],['second','inbox/Photo.png',2]]);
  for (const [flag,reason] of [['collision','already exists'],['interruptShare','before sharing again']]) {
    const start = await count();
    await run('testState.'+flag+'=true');
    await choose();
    await click('send');
    await until(node('send')+'.hidden && '+node('status')+'.textContent.includes('+JSON.stringify(reason)+')');
    assert.equal(await count(),start+1,'no retry on '+flag);
    await click('cancel');
    await run('testState.'+flag+'=false');
  }
  assert.equal(await run('testState.ws'),initial);
  assert.equal(await run("document.querySelector('#draft').value"),'offline draft');
};
