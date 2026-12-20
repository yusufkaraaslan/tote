const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {pathToFileURL} = require('node:url');
const {Terminal} = require('@xterm/headless');
const {candidate,matches} = require('../src/shared/pathLinks');
const {links} = require('../src/renderer/termPaths');
const {revealMention} = require('../src/main/revealMention');
const {WorkspaceManager} = require('../src/main/workspace');

test('quoted paths, source positions and folders are distinct from web links', () => {
  const text = 'Check (`src/main/app.js:10:5`), "./work files/items/" and README.md#L4-L6.';
  const found = matches(text);
  assert.deepEqual(found.map(m=>m.path),['src/main/app.js','./work files/items/','README.md']);
  assert.equal(text.slice(found[0].start,found[0].end),'src/main/app.js:10:5');
  assert.equal(candidate('C:\\work\\app.js:42'),'C:\\work\\app.js');
  assert.equal(candidate('~/work/çalışma/'),'~/work/çalışma/');
  assert.deepEqual(matches('https://example.org/path/a.js mailto:test@site.org ssh://host/file 1/2 //server/share'),[]);
  assert.deepEqual(matches('a/'.repeat(9000)),[]);
  assert.equal(candidate('src/one\ntwo'),undefined);
});

test('soft wraps and wide terminal cells retain the clicked path and position',async () => {
  const term = new Terminal({cols:12,rows:8,allowProposedApi:true});
  try {
    const file = 'src/long-name/example.js';
    await new Promise(done=>term.write('界 \x1b[32m'+file+'\x1b[0m',done));
    for (const row of [1,2,3]) assert.deepEqual(links(term.buffer.active,row,term.cols),[{
      text:file,range:{start:{x:4,y:1},end:{x:3,y:3}},
    }]);
    assert.deepEqual(links(term.buffer.active,4,term.cols),[]);
  } finally { term.dispose(); }
});

test('only existing items in the original local workspace reach the file manager',async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'tote-mentions-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root = path.join(base,'project'), directory = path.join(root,'My files');
  fs.mkdirSync(directory,{recursive:true});
  const file = path.join(directory,'run.sh');
  fs.writeFileSync(file,'', {mode:0o755});
  const space = {id:'work',path:root};
  const ws = new WorkspaceManager({getWorkspaces:()=>({active:space.id,list:[space]})});
  const shown = [], opened = [];
  const options = {space:()=>({space,root}),resolve:name=>ws.resolveSafe(name),
    shell:{showItemInFolder:name=>shown.push(name),openPath:name=>{opened.push(path.resolve(name));return '';}}};
  const reveal = raw=>revealMention(raw,'work',options);
  await reveal(pathToFileURL(file).href+'#L17');
  await reveal(file+':9:2');
  await reveal('My files/');
  for (const name of ['../project-other/run.sh','file://other-host/share','file:///bad%00','missing.js',
    'https://site/file','javascript:alert(1)','src/a\0b','//server/share']) await assert.rejects(reveal(name));
  fs.symlinkSync(base,path.join(root,'outside'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(reveal('outside/'));
  await assert.rejects(revealMention(file,'inactive',options));
  await assert.rejects(revealMention(file,'work',{...options,space:()=>({space:{...space,host:'peer'},root})}));
  let checks = 0;
  await assert.rejects(revealMention(file,'work',{...options,space:()=>({space,root:checks++ ? base : root})}));
  assert.deepEqual(shown,[file,file]);
  assert.deepEqual(opened,[directory]);
});
