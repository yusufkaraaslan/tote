const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const Documents = require('../src/host/documents');
const ssh = require('../src/main/sshfix');

// A rejected path exits before reading stdin. A pipe can then yield EPIPE
// instead of the shell's diagnostic, so use a regular file for test input.
function shell(dir, cmd, input) {
  const options = {stdio:['ignore','pipe','pipe'], timeout:3000};
  if (input == null) return execFileSync('sh',['-c',cmd],options);
  const file = path.join(dir,'stdin');
  fs.writeFileSync(file,input);
  const fd = fs.openSync(file,'r');
  try {
    options.stdio[0] = fd;
    return execFileSync('sh',['-c',cmd],options);
  } finally { fs.closeSync(fd); }
}

test('SSH save runs with quoted names, concurrent viewers, deletion and a sibling symlink', {skip:process.platform === 'win32'}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tote's folder-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const root = path.join(dir,'workspace');
  fs.mkdirSync(root);
  const name = "my 'draft' $1.txt", where = path.join(root,name);
  fs.writeFileSync(where,'before',{mode:0o700});
  let hold;
  const conn = {host:'test', run:async (cmd, {input,retry}) => {
    assert.strictEqual(retry,false);
    if (hold) await hold;
    return shell(dir,cmd,input);
  }};
  const ws = {backend:() => ({conn,root,resolveSafe:rel => ssh.remoteResolve(root,rel)}),
    active:() => ({host:conn.host,id:'a'}), readDoc:rel => ({text:fs.readFileSync(path.join(root,rel),'utf8')})};
  const {base} = await Documents.read(ws,name);
  const save = (base, text, recreate = false) => Documents.save(ws,{path:name,base,text,recreate});
  let release;
  hold = new Promise(resolve => {release = resolve;});
  const first = save(base,'changed');
  await assert.rejects(save(base,'stale'), /Another viewer/);
  release();
  const result = await first;
  assert(result.ok);
  assert(fs.statSync(where).mode & 0o100);
  assert.equal((await save(base,'stale')).reason,'changed');
  assert.equal(fs.readFileSync(where,'utf8'),'changed');
  fs.unlinkSync(where);
  assert.equal((await save(result.base,'stale')).reason,'missing');
  assert((await save(result.base,'recreated',true)).ok);
  assert.equal((await save(result.base,'no',true)).reason,'changed');
  assert.deepEqual(fs.readdirSync(root), [name]);
  fs.symlinkSync(dir,path.join(root,'escape'));
  const cmd = ssh.saveDocumentCommand(root,path.join(root,'escape','note'),base.revision,true,'t');
  assert.throws(() => shell(dir,cmd,'test'),/escapes workspace/);
  assert(!fs.existsSync(path.join(dir,'note')));
});

test('remote file operations stay in their physical workspace and preserve existing files', {skip:process.platform==='win32'},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"tote's ssh checks-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'root'), other=path.join(dir,'other');
  fs.mkdirSync(root); fs.mkdirSync(other);
  const conn={root,host:'fixture',cacheDir:path.join(dir,'cache'),
    async run(command,options={}) {
      const input=options.inputFile ? fs.readFileSync(options.inputFile) : options.input;
      try { return shell(dir,command,input); }
      catch (error) { throw Error(error.stderr?.toString() || 'Remote command failed'); }
    },
    async text(command,options){return (await this.run(command,options)).toString();}};
  const {RemoteFs} = require('../src/main/remote');
  const backend=new RemoteFs(conn,{ignore:[],meta:{MAX_READ_BYTES:4000,extOf:path.extname,docKind:()=>'text'}});
  const file = "source folder/test's note.txt";
  await backend.createFile(file);
  await backend.writeText(file,'hello');
  await assert.rejects(backend.createFile(file),/Already exists/);
  assert.equal(await backend.readText(file),'hello');
  await backend.rename(file,'other folder/note.txt');
  await backend.createFile('destination');
  await assert.rejects(backend.rename('other folder/note.txt','destination'),/Destination exists/);
  await backend.trash('other folder/note.txt');
  const saved=fs.readdirSync(path.join(root,'.tote-trash'));
  assert.equal(saved.length,1);
  assert.equal(fs.readFileSync(path.join(root,'.tote-trash',saved[0]),'utf8'),'hello');
  const source=path.join(other,'notes.txt');
  fs.writeFileSync(source,'untouched');
  const first=await backend.ingest(source,'qa');
  const second=await backend.ingest(source,'qa');
  assert.equal(path.basename(first),'notes.txt');
  assert.equal(path.basename(second),'notes (1).txt');
  await assert.rejects(backend.ingest(source,'../wrong'),/Invalid download/);
  fs.symlinkSync(other,path.join(root,'link'));
  fs.symlinkSync(source,path.join(root,'linked.txt'));
  for (const name of ['link/notes.txt','linked.txt']) {
    await assert.rejects(backend.readText(name),/link/);
    await assert.rejects(backend.readDoc(name),/link/);
    await assert.rejects(backend.cache(name),/link/);
    await assert.rejects(backend.writeText(name,'change'),/link/);
  }
  await assert.rejects(backend.rename('destination','link/name'),/escapes/);
  await assert.rejects(backend.createFile('link/a/file'),/escapes/);
  await assert.rejects(backend.createFolder('link/nowhere'),/escapes/);
  await assert.rejects(backend.trash('.'),/inside the workspace/);
  fs.symlinkSync(other,path.join(root,'inbox','alias'));
  await assert.rejects(backend.ingest(source,'alias'),/escapes/);
  assert.deepEqual(fs.readdirSync(other),['notes.txt']);
  assert.equal(fs.readFileSync(source,'utf8'),'untouched');
});
