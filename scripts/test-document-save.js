const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const Documents = require('../src/host/documents');
const ssh = require('../src/main/sshfix');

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
    return execFileSync('sh',['-c',cmd],{input,stdio:'pipe'});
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
  assert.throws(() => execFileSync('sh',['-c',cmd],{input:'test',stdio:'pipe'}),/escapes workspace/);
  assert(!fs.existsSync(path.join(dir,'note')));
});
