const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {ConfigStore} = require('../src/main/config');
const {WorkspaceManager} = require('../src/main/workspace');
const {WorkspaceSearch} = require('../src/host/search');
const {query,find} = require('../src/shared/search');

function testSpace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-find-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const folder = path.join(dir,'code');
  fs.mkdirSync(folder);
  const cfg = new ConfigStore({getPath:()=>dir});
  cfg.saveWorkspaces({active:'code',list:[{id:'code',name:'Project',path:folder}]});
  const ws = new WorkspaceManager(cfg).scoped('code');
  const search = new WorkspaceSearch();
  const ctx = {wsId:'code',viewer:{id:'v1',wsId:'code'}};
  const run = (request={},viewer=ctx)=>search.call(viewer,ws,{id:'search-1',text:'marker',wsId:'code',...request});
  function write(name,text='marker') {
    const file = path.join(folder,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,text);
  }
  return {dir,folder,cfg,ws,search,ctx,run,write};
}
test('Unicode searches preserve the exact original characters and UTF-16 offsets',()=>{
  const str = '🎉\nJosé e\u0301 ✨ ΗΧΟΣ Straße\nｎｅｘｔ';
  for (const [term,expected] of [['Jose','José'],['ηχος','ΗΧΟΣ'],['STRASSE','Straße'],['next','ｎｅｘｔ'],['🎉','🎉']]) {
    const hits = find(str,term);
    assert.equal(hits.length,1);
    assert.equal(str.slice(...hits[0]),expected);
  }
  assert.deepEqual(find('ßß','s'),[[0,1],[1,2]]);
  assert.deepEqual(find('x'.repeat(3000),'x',3),[[0,1],[1,2],[2,3]]);
  assert(query('ISTANBUL José')('JOSE\u0301','İstanbul'));
  assert.deepEqual(find('AB\nCD','B\nC'),[]);
});
test('only requested text is searched, with generated dirs, symlinks and binary excluded',async t=>{
  const {folder,run,write} = testSpace(t);
  write('Über/Ábc.md','abc\nAn explicit marker\nend');
  write('Library/real.js');
  for (const name of ['game/Assets/n.txt','game/ProjectSettings/c.txt']) write(name,'');
  for (const name of ['game/Library/m.txt','node_modules/x.js','.git/foo.js','x.png','../outside.txt']) write(name);
  write('binary.txt','marker\0');
  write('huge.txt','marker'.repeat(50000));
  if (process.platform !== 'win32') fs.symlinkSync('..',path.join(folder,'cycle'));
  assert.deepEqual((await run()).files,[]);
  const matches = await run({contents:true});
  assert(matches.partial);
  assert.deepEqual(matches.files.map(f=>f.path).sort(),['Library/real.js','Über/Ábc.md']);
  assert.equal(matches.files.find(f=>f.path.endsWith('.md')).line,2);
  assert.deepEqual((await run({text:'uber abc'})).files,[{path:'Über/Ábc.md',kind:'md'}]);
  await assert.rejects(run({wsId:'unknown'}));
  await assert.rejects(run({text:'x'.repeat(201)}));
  await assert.rejects(run({id:12}));
  await assert.rejects(run({contents:'yes'}));
});
test('bounded result count, per-viewer cancellation and stale workspaces',async t=>{
  const {run,search,ctx,write,cfg,dir} = testSpace(t);
  for (let i=0;i<270;i++) write('marker-'+i+'.txt');
  const first = run(), second = run({id:'new-query'});
  assert((await first).canceled);
  const limited = await second;
  assert(limited.partial);
  assert.equal(limited.files.length,80);
  const old = run();
  const distinct = run({}, {viewer:{id:'another',wsId:'code'},wsId:'code'});
  await run({cancel:true});
  assert((await old).canceled);
  assert.equal((await distinct).files.length,80);
  const pending = run();
  ctx.viewer.wsId = 'other';
  assert((await pending).canceled);
  assert.equal(search.jobs.size,0);
  ctx.viewer.wsId = 'code';
  const moved = run();
  cfg.saveWorkspaces({active:'code',list:[{id:'code',name:'Code',path:dir}]});
  await assert.rejects(moved,/Workspace changed/);
});
test('SSH spaces walk saved names, skip ignored branches and stop after an in-flight listing',async t=>{
  const {ws,run,ctx,search} = testSpace(t);
  let release;
  const waiting = new Promise(resolve=>{release=resolve;});
  const calls = [];
  const remote = {root:'/project',ignore:['.git'],listDirectory:async rel=>{
    calls.push(rel);
    if (rel === '') {
      await waiting;
      return ['sub','.git'].map(name=>({name,type:'dir'}));
    }
    return [{name:'marker.txt',type:'file'}];
  }};
  ws.active = ()=>({host:'remote',id:'code'});
  ws.backend = ()=>remote;
  ws.scoped = ()=>ws;
  const pending=run();
  search.cancel(ctx.viewer.id);
  release();
  assert((await pending).canceled);
  assert.deepEqual(calls,['']);
  const result = await run({contents:true});
  assert(result.namesOnly);
  assert.deepEqual(result.files.map(f=>f.path),['sub/marker.txt']);
  assert.deepEqual(calls,['','','sub']);
});
