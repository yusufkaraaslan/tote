const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const {changes,patch,cleanPath} = require('../src/host/changes');
const {ConfigStore} = require('../src/main/config');
const {WorkspaceManager} = require('../src/main/workspace');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-review-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const root = path.join(dir,'project'), folder = path.join(root,'the folder');
  fs.mkdirSync(folder,{recursive:true});
  const cfg = new ConfigStore({getPath:()=>dir});
  cfg.saveWorkspaces({active:'code',list:[{id:'code',name:'Code',path:folder}]});
  const ws = new WorkspaceManager(cfg).scoped('code');
  const git = (...args)=>execFileSync('git',[
    '-c','user.name=Fixture','-c','user.email=fixture@example.org','-c','core.autocrlf=false',...args,
  ],{cwd:root,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  const write = (name,value)=>fs.writeFileSync(path.join(folder,name),value);
  const list = ()=>changes(ws,{wsId:'code',type:'list'});
  const diff = item=>changes(ws,{wsId:'code',type:'diff',...item});
  return {dir,root,folder,cfg,ws,git,write,list,diff};
}
test('nested workspace review separates index, saved bytes, deletions and untracked files with literal names',async t=>{
  const {root,folder,git,write,list,diff} = fixture(t);
  const file = '-[prototype] ü.js';
  write(file,'first\noriginal\nlast\n');
  write('deleted.txt','important'); write('.gitignore','*.ignored\n');
  write('staged-delete.md','lost'); write('same.txt','preserved');
  fs.writeFileSync(path.join(root,'unrelated'),'other workspace');
  git('add','-A'); git('commit','-qm','fixture');
  assert.deepEqual((await list()).rows,[]);
  write(file,'first\nstaged\nlast\n');
  git('rm','-q','the folder/staged-delete.md');
  git('add','the folder/'+file);
  write(file,'first\nwork in progress\nlast\n');
  fs.unlinkSync(path.join(folder,'deleted.txt'));
  fs.writeFileSync(path.join(root,'unrelated'),'unrelated change');
  write('new notes.md','hello'); write('build.ignored','ignored'); write('binary.dat',Buffer.from([0,3,4]));
  const index = path.join(root,'.git/index');
  const before = fs.readFileSync(index);
  const result = await list();
  const row = (name,scope)=>result.rows.find(r=>r.path===name && r.scope===scope);
  assert(!result.partial);
  assert.equal(result.rows.length,6);
  assert.equal(row('new notes.md','untracked').code,'added');
  assert.equal(row('deleted.txt','working').code,'deleted');
  assert.equal(row('staged-delete.md','staged').code,'deleted');
  assert.equal((await diff(row('deleted.txt','working'))).deleted,1);
  assert.equal((await diff(row('new notes.md','untracked'))).added,1);
  assert.match((await diff(row('binary.dat','untracked'))).message,/Binary/);
  const staged = await diff(row(file,'staged')), working = await diff(row(file,'working'));
  assert.deepEqual(staged.hunks[0].lines,[' first','-original','+staged',' last']);
  assert.deepEqual(working.hunks[0].lines,[' first','-staged','+work in progress',' last']);
  assert.deepEqual(fs.readFileSync(index),before);
  write(file,'changed since selection');
  await assert.rejects(diff(row(file,'working')),/Refresh/);
  await assert.rejects(diff({...row(file,'staged'),path:'../unrelated'}),/Invalid/);
  await assert.rejects(diff({...row(file,'staged'),wsId:'elsewhere'}),/workspace changed/);
});

test('unborn branch, new and empty files, no ambient Git directories and unsupported text',async t=>{
  const {folder,git,write,list,diff} = fixture(t);
  write('empty',''); write('new.txt','first');
  git('add','-A');
  write('new.txt','newer');
  const old = process.env.GIT_DIR;
  process.env.GIT_DIR = folder;
  try {
    const result = await list();
    assert.equal(result.commit,'');
    assert.equal(result.rows.length,3);
    assert.match((await diff(result.rows.find(r=>r.path==='empty'))).message,/empty/);
    assert.equal((await diff(result.rows.find(r=>r.scope==='working'))).deleted,1);
  } finally { if (old === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR=old; }
  for (const file of ['..','a/../file','/file','.git/config','a/.git/config','']) assert(!cleanPath(file));
  assert.match(patch(Buffer.from([255]),Buffer.from('new')).message,/encoding/);
  assert.match(patch(null,Buffer.from('large')).message,/large/);
});

test('review never follows an external symlink or invokes repository filters', {skip:process.platform==='win32'}, async t=>{
  const {root,folder,git,write,list,diff} = fixture(t);
  write('test\nline.txt','before');
  write('.gitattributes','*.txt filter=example diff=example\n');
  git('add','-A');git('commit','-qm','fixture');
  git('config','filter.example.clean','touch side-effect; cat');
  git('config','diff.example.command','touch side-effect');
  git('config','core.fsmonitor','touch side-effect');
  write('test\nline.txt','after');
  const outside = path.join(root,'parent.js');
  fs.writeFileSync(outside,'outside text');
  fs.symlinkSync(outside,path.join(folder,'external.js'));
  const {rows} = await list();
  assert.equal(rows.length,2);
  assert.match((await diff(rows.find(r=>r.path==='external.js'))).message,/link/);
  assert.equal((await diff(rows.find(r=>r.path.includes('\n')))).added,1);
  assert(!fs.existsSync(path.join(root,'side-effect')));
  assert(!fs.existsSync(path.join(folder,'side-effect')));
});

test('direct SSH uses bounded, literal Git queries and one batch for working files', {skip:process.platform==='win32'}, async t=>{
  const {RemoteFs} = require('../src/main/remote');
  const {root,folder,git,write} = fixture(t);
  const base = path.join(folder,"Jane's $code (v1)");
  fs.mkdirSync(base);
  const exec = [], hooks = [];
  const conn = {root:base,host:'fixture',run:async (command,{input,retry})=>{
    exec.push({command,input,retry});
    if (hooks[0]?.(input)) hooks.shift();
    return execFileSync('sh',['-c',command],{input,stdio:'pipe',maxBuffer:1024*1024,
      env:{...process.env,GIT_DIR:folder,GIT_WORK_TREE:root}});
  }};
  const files = new RemoteFs(conn,{ignore:[],meta:{}});
  const ws = {backend:()=>files,active:()=>({id:'ssh',host:conn.host,path:base})};
  const list = ()=>changes(ws,{type:'list',wsId:'ssh'});
  const diff = row=>changes(ws,{type:'diff',wsId:'ssh',...row});
  const name = "quote '$x\n-- ⛄.txt";
  const rel = child=>path.relative(folder,path.join(base,child));
  write(rel(name),'first\n'); write(rel('same'),'unchanged\n');
  write(rel('.gitattributes'),'*.txt filter=example diff=example\n');
  write(rel('removed'),'remove\n');
  assert.equal((await list()).rows.length,4,'before the first commit');
  git('add','-A'); git('commit','-qm','first');
  write(rel(name),'staged\n');
  git('add','-A');
  write(rel(name),'last\n');
  write(rel('same'),'unchanged\n');
  fs.unlinkSync(path.join(base,'removed'));
  for (let n=0;n<80;n++) write(rel('new '+n),'hello\n');
  git('config','filter.example.clean','touch side-effect; cat');
  git('config','diff.example.command','touch side-effect');
  git('config','core.fsmonitor','touch side-effect');
  fs.symlinkSync(path.join(folder,'outside'),path.join(base,'link'));
  write('outside','outside the workspace');
  const index=fs.readFileSync(path.join(root,'.git/index'));
  exec.length=0;
  const result = await list(), row = (scope,file=name)=>result.rows.find(r=>r.scope===scope && r.path===file);
  assert.equal(exec.length,5,'constant SSH channel count independent of the number of files');
  assert(exec.every(op=>op.retry===false));
  assert.equal(exec.filter(op=>op.input).length,1);
  assert.equal(result.rows.length,84);
  assert(!result.rows.some(r=>r.path==='same' || r.path.includes('outside')));
  assert.deepEqual((await diff(row('staged'))).hunks[0].lines,['-first','+staged']);
  assert.deepEqual((await diff(row('working'))).hunks[0].lines,['-staged','+last']);
  assert.equal((await diff(row('untracked','new 4'))).added,1);
  assert.equal((await diff(row('working','removed'))).deleted,1);
  assert.match((await diff(row('untracked','link'))).message,/link/);
  assert(!fs.existsSync(path.join(root,'side-effect')));
  assert(!fs.existsSync(path.join(base,'side-effect')));
  assert.deepEqual(fs.readFileSync(path.join(root,'.git/index')),index);
  hooks.push(input=>{
    if (!input || !JSON.parse(input).read) return false;
    write(rel(name),'different content');
    return true;
  });
  await assert.rejects(diff(row('working')),/Refresh/);
  await assert.rejects(diff({...row('working'),path:'../outside'}),/Invalid/);
  fs.symlinkSync(folder,path.join(base,'intermediate'));
  const stat = JSON.parse(await files.reviewFiles({entries:[['intermediate/outside',null]]}));
  assert.equal(stat[0][0],'unavailable','do not follow an intermediate link');
  await assert.rejects(files.reviewFiles({read:'../outside',stamp:[]}),/escapes/);
});

test('exact staged rename pairs both literal paths and revalidates the source before showing the result',async t=>{
  const {git,write,list,diff} = fixture(t);
  write('before.js','same text\n');
  git('add','-A'); git('commit','-qm','base');
  git('mv','the folder/before.js','the folder/after.js');
  write('after.js','editing\n');
  const {rows} = await list();
  assert.equal(rows.length,2);
  const rename = rows.find(r=>r.code==='renamed');
  assert.equal(rename.from,'before.js');
  assert.equal(rename.path,'after.js');
  assert(!rename.object && !rename.before && !rename.after);
  assert.match((await diff(rename)).message,/identical/);
  assert.equal((await diff(rows.find(r=>r.scope==='working'))).added,1);
  await assert.rejects(diff({...rename,from:'../outside'}),/Invalid/);
  git('reset','-q','HEAD','--','the folder/before.js');
  await assert.rejects(diff(rename),/Refresh/);
  assert.equal((await list()).rows.filter(r=>r.code==='renamed').length,0);
});
