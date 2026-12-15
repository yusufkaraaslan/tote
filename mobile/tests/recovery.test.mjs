import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecovery, DAY} from '../src/draftRecovery.js';
const key = JSON.stringify(['desk','studio','shell']);
function harness() {
  const errors = [];
  let data = {revision:''}, time = 123456789;
  const storage = {
    loadDrafts:async () => data,
    saveDrafts:async ({revision,value}) => {
      assert.equal(revision,data.revision);
      return data = {value,revision:crypto.randomUUID()};
    },
    clearDrafts:async () => { data = {revision:''}; },
  };
  return {
    errors, read:() => data, tick:ms => {time += ms;}, storage,
    start:async () => {
      const journal = createRecovery(storage,{now:() => time, notice:message => errors.push(message)});
      await journal.init();
      return journal;
    },
  };
}
test('edits stay in memory unless enabled and recovered messages require deliberate review', async () => {
  const f = harness(), journal = await f.start();
  journal.edit(key, 'question', {run:'one'});
  await journal.flush();
  assert.equal(f.read().value,undefined);
  await journal.setEnabled(true);
  const reopened = await f.start();
  assert.equal(reopened.active(key),undefined);
  assert.equal(reopened.recovered()[0].text,'question');
  reopened.edit(key, 'newer', {run:'one',uncertain:true});
  await reopened.discard(reopened.recovered()[0].id);
  const after = await f.start();
  assert.equal(after.recovered().length,1);
  assert.equal(after.recovered()[0].uncertain,true);
  await after.removeDevice('desk');
  assert.equal((await f.start()).recovered().length,0);
  await after.setEnabled(false);
  assert.equal(f.read().revision,'');
  assert.deepEqual(f.errors,[]);
});
test('a day expires protected copies and an acknowledged send removes its copy', async () => {
  const f = harness(), journal = await f.start();
  await journal.setEnabled(true);
  journal.edit(key,'first');
  await journal.flush();
  journal.edit(key,'');
  await journal.flush();
  assert.equal((await f.start()).recovered().length,0);
  journal.edit(key,'second');
  await journal.flush();
  f.tick(DAY+1);
  const old = await f.start();
  assert.equal(old.recovered().length,0);
  assert.equal(f.read().value,'[]');
});
test('refuse corrupted, oversized or unavailable protected storage without silently resetting', async () => {
  const f = harness(), journal = await f.start();
  journal.edit(key,'x'.repeat(1048576));
  await assert.rejects(journal.setEnabled(true), /full/);
  assert.equal(journal.status().enabled,false);
  f.storage.loadDrafts = async () => ({value:'{',revision:'broken'});
  const broken = await f.start();
  assert(broken.status().broken);
  await assert.rejects(broken.setEnabled(true),/Reset/);
  await broken.setEnabled(false);
  assert(!broken.status().broken);
});
