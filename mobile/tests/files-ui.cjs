const assert = require('node:assert/strict');

module.exports = async function testFiles({win,run,until}) {
  const el = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const click = async selector => {
    await until(el(selector)+' && !'+el(selector)+'.disabled');
    await run(el(selector)+'.click()');
  };
  const branch = path => '[data-path="'+path+'"]';
  const download = path => branch(path)+' .file-download';
  const treeCalls = 'testCalls.filter(c=>c.m==="workspace:tree")';
  const transfers = 'testCalls.filter(c=>c.m==="workspace:transfer").map(c=>c.a[0])';
  const done = 'testState.fileSave?.some(req=>req.op==="finish")';
  const selectFile = async () => {
    const finished = await run(transfers+'.filter(r=>r.op==="finish").length');
    await run(`(() => {
      const click=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function() {
        HTMLInputElement.prototype.click=click;
        const data=new DataTransfer(); data.items.add(new File([new Uint8Array([255,0])],'audio.bin'));
        this.files=data.files;this.dispatchEvent(new Event('change'));
      };
    })()`);
    await click('#choose-upload');
    await until(transfers+'.filter(r=>r.op==="finish").length>'+finished+
      ' && !document.querySelector("#upload-dialog").open && document.querySelector("#file-progress").hidden');
  };

  await click('#files');
  await until(el('#file-content .file')+'!==null');
  assert.equal(await run(treeCalls+'.length'),1,'opening Files requests only the root');
  assert.deepEqual(await run(treeCalls+'[0].a[0]'),{wsId:'work',directory:'',cursor:null,foldersOnly:false});
  assert.equal(await run(el('#file-content')+'.textContent.includes("Upload")'),false,'upload is separate from the tree');
  const oldSize=win.getSize();
  win.setSize(320,640);
  const checkWidth = () => run('["file-content","file-list","file-view"].every(id=>document.getElementById(id).scrollWidth<=document.getElementById(id).clientWidth)');
  await run(el('#file-content')+'.scrollTop='+el('#file-content')+'.scrollHeight');
  await until('document.querySelector("#file-content").scrollTop>0');
  assert(await run(`(() => {
    const content = document.querySelector('#file-content').getBoundingClientRect();
    const upload = document.querySelector('#upload-root').getBoundingClientRect();
    const last = document.querySelector('[data-path="file-29.dat"] .file-download').getBoundingClientRect();
    return upload.bottom<=content.top && upload.top>=0 && last.bottom<=content.bottom && last.width>=44 && last.height>=44;
  })()`),'last file and upload both reachable');
  const position = await run(el('#file-content')+'.scrollTop');
  await click(branch('file-29.dat')+' .file');
  await until(el('#file-preview pre')+'!==null');
  assert.match(await run(el('#file-preview pre')+'.textContent'),/<script>untrusted/);
  assert.equal(await run('!!document.querySelector("#file-content script")'),false);
  await click('#file-preview button');
  await until(done);
  assert.equal(await run("testState.fileSave.find(req=>req.op==='write').b64"),'/wA=');
  await run('window.backButton()');
  assert.equal(await run(el('#file-content')+'.scrollTop'),position);
  assert.equal(await run(treeCalls+'.length'),1,'returning from a preview keeps the list');
  await run(el('#file-content')+'.scrollTop=0');
  await click('#upload-root');
  await until(el('#upload-folders .folder')+'!==null');
  assert.equal(await run(el('#upload-target')+'.textContent'),'Work');
  assert.equal(await run(el('#upload-folders')+'.textContent.includes("notes.md")'),false);
  await run('window.backButton()');
  assert.equal(await run(el('#upload-dialog')+'.open'),false);
  assert.equal(await run(transfers+'.some(x=>x.op==="upload")'),false);
  await click('#upload-root');
  await selectFile();
  await until(transfers+'.some(c=>c.op==="write" && c.b64==="/wA=")');
  assert(await run(transfers+'.some(c=>c.op==="upload" && c.wsId==="work" && c.path==="audio.bin")'));
  await click('#upload-root');
  await click('#upload-folders .folder');
  await until(el('#upload-target')+'.textContent==="Work / Builds"');
  await click('#upload-parent');
  await until(el('#upload-target')+'.textContent==="Work"');
  await click('#upload-folders .folder');
  await click('#upload-folders .folder');
  await until(el('#upload-target')+'.textContent==="Work / Builds/Android"');
  await selectFile();
  await until(transfers+'.some(c=>c.op==="upload" && c.path==="Builds/Android/audio.bin")');
  await until(el(branch('Builds/Android/.hidden'))+'!==null');
  assert.equal(await run(el(branch('Builds/Android')+' .folder')+'.getAttribute("aria-expanded")'),'true');

  let path='Builds/Android';
  for (const name of ['dist','one','two','three','four','five']) {
    path+='/'+name;
    await click(branch(path)+' .folder');
  }
  const apk=path+'/'+'a'.repeat(90)+'.apk';
  await until(el(download(apk))+'!==null');
  assert(await checkWidth(),'deep rows and long file names fit a narrow screen');
  assert(await run(el(download(apk))+'.getBoundingClientRect().right<=innerWidth'));
  await run('testState.fileSave=[]');
  await click(download(apk));
  await until(done);
  assert.equal(await run(transfers+'.filter(r=>r.op==="download").at(-1).path'),apk);
  await click(branch(apk)+' .file');
  await click('#file-back');
  assert.equal(await run(el(download(apk))+'.isConnected'),true);
  await run('testState.fileSave=[]');
  await click(download('Builds'));
  await click('#cancel-folder');
  assert.equal(await run('testState.fileSave.length'),0);
  await click(download('Builds/Android'));
  await click('#save-folder');
  await until(done);
  assert.equal(await run('testState.fileSave[0].name'),'Android.zip');
  assert(await run('testState.fileSave[0].archive'));
  assert(await run('testState.fileSave.some(r=>r.op==="entry" && r.directory && r.path==="Android/empty")'));
  assert(await run('testState.fileSave.some(r=>r.op==="entry" && r.path==="Android/.hidden")'));
  assert.equal(await run('testState.fileSave.filter(r=>r.op==="write").length'),2);

  await run('testState.holdFolder=true');
  await click(branch('Waiting')+' .folder');
  await until('!!testState.finishFolder');
  await click(branch('Waiting')+' .folder');
  await run('testState.holdFolder=false; testState.finishFolder()');
  await click(branch('Waiting')+' .folder');
  await click('#file-list .folder-more');
  await until(el(branch('Waiting/page-2.md'))+'!==null');
  assert(!await run(el(branch('Waiting/late.txt'))));
  await run('window.appStateChange({isActive:false});window.appStateChange({isActive:true})');
  await until(el(branch('Waiting/page-2.md'))+'!==null && '+el(download(apk))+'!==null');

  await run('testState.legacyTree=true;testState.fileSave=[]');
  await click('#refresh-files');
  await until('!document.querySelector("#limited-tree").hidden');
  assert.equal(await run('!!'+el(download('Builds'))),false,'an old host cannot guarantee a complete ZIP');
  assert(await run('!!'+el(download('notes.md'))));
  await click('#download-path');
  await run('document.querySelector("#path-value").value="../file";document.querySelector("#path-form").requestSubmit()');
  assert(await run(el('#path-dialog')+'.open'));
  assert.equal(await run('testState.fileSave.length'),0);
  await run('document.querySelector("#path-value").value="dist/test.apk";document.querySelector("#path-form").requestSubmit()');
  await until(done);
  assert.equal(await run(transfers+'.filter(r=>r.op==="download").at(-1).path'),'dist/test.apk');
  win.setSize(...oldSize);
};
