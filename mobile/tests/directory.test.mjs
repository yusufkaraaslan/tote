import test from 'node:test';
import assert from 'node:assert/strict';
import { directorySource } from '../src/directory.js';

test('listing is lazy, requests are scoped and an archive includes all pages and empty folders', async () => {
  const calls = [];
  const source = directorySource({async call(method,[request]) {
    assert.equal(method,'workspace:tree');
    assert.equal(request.wsId,'workspace');
    calls.push(request);
    if (request.directory.endsWith('/empty')) return {entries:[]};
    if (request.cursor) return {entries:[{type:'file',name:'a.zip'}]};
    return {entries:[{type:'dir',name:'empty'}],next:{offset:1,revision:'same'}};
  }},'workspace');
  const folder = 'a/b/c/d/e/f/g/h/Builds';
  const archive = source.archive(folder);
  assert.equal(calls.length,0);
  const result = [];
  for await (const item of archive) result.push([item.type,item.name,item.path]);
  assert.deepEqual(result,[
    ['dir','Builds',folder],['dir','Builds/empty',folder+'/empty'],['file','Builds/a.zip',folder+'/a.zip'],
  ]);
  assert.deepEqual(calls.map(c => [c.directory,c.cursor?.offset]),[[folder,undefined],[folder+'/empty',undefined],[folder,1]]);
  assert.equal(source.limited,false);
});

test('a legacy tree stays browsable without pretending that an archive would be complete',async () => {
  let calls = 0;
  const source = directorySource({async call() {
    calls++;
    return [{name:'notes.md',type:'file'}, {name:'Builds',type:'dir',children:[{name:'a.apk',type:'file'}]}];
  }},'workspace');
  assert.deepEqual((await source.page('',null,true)).entries,[{name:'Builds',type:'dir',path:'Builds'}]);
  assert.equal(source.limited,true);
  assert.equal((await source.page('Builds')).entries[0].path,'Builds/a.apk');
  await assert.rejects(source.archive('Builds').next(), /Update Tote/);
  assert.equal(calls,1);
});

test('an invalid path or non-advancing cursor fails before it can select an unrelated file',async () => {
  for (const item of [{name:'../a',type:'file'},{name:'..',type:'dir'},{name:'a',type:'link'}]) {
    const source = directorySource({call:async () => ({entries:[item]})},'workspace');
    await assert.rejects(source.page(''), /Invalid/);
  }
  const source = directorySource({call:async () => ({entries:[],next:{offset:0}})},'workspace');
  await assert.rejects(source.page(''), /Invalid/);
  await assert.rejects(source.archive('a/../file').next(), /Invalid/);
});

test('canceling or failing a member aborts the transfer and discards the partial ZIP', async () => {
  const { default: FileTransfer } = await import('../../src/shared/fileTransfer.js');
  for (const failure of ['cancel','read','stage']) {
    const host = [], phone = [], messages = [];
    const source = directorySource({call:async () => ({entries:[{type:'file',name:'sample.bin'}]})},'work');
    const transfers = FileTransfer.actions({
      scope:() => ({wsId:'work',connect:async () => async request => {
        host.push(request);
        if (request.op === 'download') return {token:'file',size:1};
        if (request.op === 'read') {
          if (failure === 'read') throw Error('File changed');
          if (failure === 'cancel') transfers.cancel();
          return 'AQ==';
        }
      }}),
      save:async request => {
        phone.push(request);
        if (request.op === 'open') return {id:'staging'};
        if (request.op === 'write' && failure === 'stage') throw Error('Storage full');
      },
      notify:text => messages.push(text),status() {},
    });
    await transfers.download('Builds',source.archive('Builds'));
    assert.deepEqual(host.map(r=>r.op),['download','read','abort']);
    assert.equal(host[0].wsId,'work');
    assert.equal(host[0].path,'Builds/sample.bin');
    assert.equal(host.at(-1).token,'file');
    assert.deepEqual(phone.at(-1),{op:'abort',id:'staging'});
    assert.equal(phone.some(r=>r.op==='finish'),false);
    assert.deepEqual(messages,[{cancel:'Transfer canceled',read:'File changed',stage:'Storage full'}[failure]]);
  }
});
