#!/usr/bin/env node
// Dependency-free tests for the host/viewer split (devices design, phase 2):
// the host never loads electron, every IPC channel is classified, sessions
// replay correctly to a late viewer, and each viewer keeps its own space.
//
// Run: node scripts/test-devices.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CH = require('../src/host/channels');
const { Sessions } = require('../src/host/sessions');
const { Host } = require('../src/host/host');
const { WorkspaceManager } = require('../src/main/workspace');

// Same awaited describe/test pair as test-watch.js: several cases are async.
let pass = 0, fail = 0;
const groups = [];
const describe = (name, fn) => { groups.push({ name, cases: [] }); fn(); };
const test = (name, fn) => groups[groups.length - 1].cases.push({ name, fn });
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/* ----- fakes ----- */

// A PtyManager stand-in: launch() hands back an id and keeps the callbacks so a
// test can play the pty's part.
function fakePtys() {
  const procs = new Map();
  let next = 1;
  return {
    procs,
    available: () => ({ ok: true }),
    launch(spec, sender, onData, onExit) {
      const id = next++;
      procs.set(id, { spec, onData, onExit, written: [], size: [spec.cols, spec.rows], killed: false });
      return id;
    },
    write(id, d) { procs.get(id).written.push(d); },
    resize(id, c, r) { procs.get(id).size = [c, r]; },
    kill(id) { procs.get(id).killed = true; },
    out(id, d) { procs.get(id).onData(d); },
    exit(id, code) { procs.get(id).onExit(code); },
  };
}

// A viewer that records what it was sent.
function recorder() {
  const got = [];
  return { got, send: (ev, payload) => got.push([ev, payload]),
           data: (sid) => got.filter(([e, p]) => e === 'pty:data' && p.id === sid).map(([, p]) => p.data).join('') };
}

function hostHarness() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-devices-test-'));
  for (const d of ['one', 'two']) {
    fs.mkdirSync(path.join(tmp, d), { recursive: true });
    fs.writeFileSync(path.join(tmp, d, 'only-in-' + d + '.txt'), 'x');
  }
  let ws = { active: 'a', list: [
    { id: 'a', name: 'A', path: path.join(tmp, 'one') },
    { id: 'b', name: 'B', path: path.join(tmp, 'two') },
  ] };
  let views = {};
  const cfg = {
    getWorkspaces: () => JSON.parse(JSON.stringify(ws)),
    saveWorkspaces: (d) => { ws = JSON.parse(JSON.stringify(d)); },
    getSettings: () => ({}),
    getViews: () => views,
    saveViews: (v) => { views = v; },
    getCliProfiles: () => [{ id: 'sh', name: 'Shell', command: '' }],
    saveCliProfiles: () => {},
  };
  const ptys = fakePtys();
  const wm = new WorkspaceManager(cfg);
  wm.watchSpaces = async () => {};          // no chokidar in these cases
  const host = new Host({ cfg, workspace: wm, ptys, platform: { trash: async () => {} } });
  return { host, ptys, wm, tmp, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

/* ----- the host never needs electron ----- */

describe('no electron in the host', () => {
  test('every src/host module loads with electron unresolvable', () => {
    // A child process, so the poisoned resolver cannot leak into this one. The
    // host is what a windowless build would start; one stray require here is
    // the difference between that being a small entry point and a rewrite.
    const files = fs.readdirSync(path.join(ROOT, 'src/host')).filter((f) => f.endsWith('.js'));
    const script = `
      const Module = require('module');
      const orig = Module._resolveFilename;
      Module._resolveFilename = function (req, ...rest) {
        if (req === 'electron') throw new Error('host required electron');
        return orig.call(this, req, ...rest);
      };
      for (const f of ${JSON.stringify(files)}) require(${JSON.stringify(path.join(ROOT, 'src/host'))} + '/' + f);
      process.stdout.write('ok');
    `;
    assert.strictEqual(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }), 'ok');
  });
});

/* ----- the channel table ----- */

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const preloadChannels = () =>
  new Set([...[read('src/preload/preload.js'),read('src/preload/providerLinks.js')].join('\n').matchAll(/ipcRenderer\.(?:invoke|send|sendSync|on)\('([^']+)'/g)].map((m) => m[1]));
const mainLiterals = () =>
  new Set([...read('src/main/main.js').matchAll(/(?:ipcMain|electronIPC)\.(?:handle|on)\('([^']+)'/g)].map((m) => m[1]));
const EVENTS = new Set([
  'workspace:pathMention',
  'desktop:chatLinks','document:draftsChanged','inbox:open','viewer:prepareClose','updates:guard','pty:data', 'pty:exit', 'workspace:changed', 'workspaces:changed', 'views:changed',
                        'remote:state', 'workspace:swept', 'download:done', 'win:focus', 'win:key', 'devices:lost', 'devices:back', 'remote:auth']);

describe('channels', () => {
  test('every channel preload uses is classified (or is an event)', () => {
    const missing = [...preloadChannels()].filter((c) => !EVENTS.has(c) && !CH.kindOf(c));
    assert.deepStrictEqual(missing, [], 'unclassified: ' + missing.join(', '));
  });

  test('every classified channel is reachable from preload', () => {
    const pre = preloadChannels();
    const dead = [...CH.HOST, ...CH.VIEWER, ...CH.SPLIT].filter((c) => !pre.has(c));
    assert.deepStrictEqual(dead, [], 'no wrapper for: ' + dead.join(', '));
  });

  test('main.js registers exactly the viewer and split channels by hand', () => {
    const lit = mainLiterals();
    const want = new Set([...CH.VIEWER, ...CH.SPLIT]);
    assert.deepStrictEqual([...lit].filter((c) => !want.has(c)), [], 'host channel handled in main.js');
    assert.deepStrictEqual([...want].filter((c) => !lit.has(c)), [], 'viewer channel with no handler');
  });

  test('the host method table is exactly HOST + HOST_ONLY', () => {
    const h = hostHarness();
    try {
      const have = new Set(Object.keys(h.host.methods));
      const want = new Set([...CH.HOST, ...CH.HOST_ONLY]);
      assert.deepStrictEqual([...have].filter((m) => !want.has(m)), [], 'method with no classification');
      assert.deepStrictEqual([...want].filter((m) => !have.has(m)), [], 'classified but no method');
    } finally { h.cleanup(); }
  });

  test('the three kinds do not overlap', () => {
    for (const c of CH.HOST) assert.ok(!CH.VIEWER.has(c) && !CH.SPLIT.has(c), c);
    for (const c of CH.VIEWER) assert.ok(!CH.SPLIT.has(c), c);
    for (const c of CH.FIRE) assert.ok(CH.HOST.has(c), c + ' is fire-and-forget but not a host channel');
  });

  test('calling something that is not a host method is refused', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v', send: () => {} });
      await assert.rejects(h.host.call('settings:save', 'v', []), /Not a host method/);
      await assert.rejects(h.host.call('constructor', 'v', []), /Not a host method/);
      await assert.rejects(h.host.call('__proto__', 'v', []), /Not a host method/);
      await assert.rejects(h.host.call('toString', 'v', []), /Not a host method/);
    } finally { h.cleanup(); }
  });
});

/* ----- sessions ----- */

function sessions() {
  const ptys = fakePtys();
  const viewers = new Map();
  const S = new Sessions(ptys, (v, ev, p) => viewers.get(v) && viewers.get(v).send(ev, p));
  const add = (id) => { const r = recorder(); viewers.set(id, r); return r; };
  return { ptys, S, add };
}
const SPEC = { file: 'sh', args: [], cwd: '/', cols: 80, rows: 24 };

describe('sessions', () => {
  test('the creating viewer gets output from the first byte', async () => {
    const { ptys, S, add } = sessions();
    const a = add('a');
    S.spawn({ sid: 's1', meta: { wsId: 'x' }, spec: SPEC, viewerId: 'a' });
    ptys.out(1, 'hello');
    await tick();
    assert.strictEqual(a.data('s1'), 'hello');
  });

  test('a late viewer gets the screen first, then live output, nothing twice', async () => {
    const { ptys, S, add } = sessions();
    add('a');
    const b = add('b');
    S.spawn({ sid: 's1', meta: {}, spec: SPEC, viewerId: 'a' });
    ptys.out(1, 'early line\r\n');
    S.attach('s1', 'b');
    ptys.out(1, 'during replay\r\n');       // arrives before the snapshot is taken
    await tick();
    ptys.out(1, 'after\r\n');
    await tick();
    const got = b.got.filter(([e]) => e === 'pty:data').map(([, p]) => p);
    assert.ok(got[0].replay, 'first thing sent is the replay');
    assert.ok(got[0].data.includes('early line'), 'replay misses earlier output');
    const all = got.map((p) => p.data).join('');
    assert.strictEqual(all.split('during replay').length - 1, 1, 'queued output lost or duplicated');
    assert.ok(all.indexOf('after') > all.indexOf('during replay'), 'order broken');
  });

  test('re-attaching (a reloaded window) replays again', async () => {
    const { ptys, S, add } = sessions();
    const a = add('a');
    S.spawn({ sid: 's1', meta: {}, spec: SPEC, viewerId: 'a' });
    ptys.out(1, 'kept');
    S.attach('s1', 'a');
    await tick();
    const replays = a.got.filter(([e, p]) => e === 'pty:data' && p.replay);
    assert.strictEqual(replays.length, 1);
    assert.ok(replays[0][1].data.includes('kept'));
  });

  test('a dead session stays listed and replays its last screen, then the exit', async () => {
    const { ptys, S, add } = sessions();
    add('a');
    S.spawn({ sid: 's1', meta: {}, spec: SPEC, viewerId: 'a' });
    ptys.out(1, 'why it died');
    ptys.exit(1, 3);
    assert.strictEqual(S.get('s1').alive, false);
    const b = add('b');
    S.attach('s1', 'b');
    await tick();
    const evs = b.got.map(([e]) => e);
    assert.deepStrictEqual(evs, ['pty:data', 'pty:exit']);
    assert.ok(b.got[0][1].data.includes('why it died'));
    assert.strictEqual(b.got[1][1].exitCode, 3);
  });

  test('kill tells every subscriber and forgets the session', () => {
    const { ptys, S, add } = sessions();
    const a = add('a'), b = add('b');
    S.spawn({ sid: 's1', meta: {}, spec: SPEC, viewerId: 'a' });
    S.attach('s1', 'b');
    S.kill('s1');
    assert.ok(ptys.procs.get(1).killed);
    assert.ok(a.got.some(([e]) => e === 'pty:exit'));
    assert.strictEqual(S.get('s1'), null);
    ptys.out(1, 'late');                     // a straggler after the kill goes nowhere
    assert.ok(!a.data('s1').includes('late'));
  });

  test('a bulk stop checks every session, observer and confirmed run before killing any', () => {
    const { S, add } = sessions();
    add('a');
    const spawn = sid => S.spawn({sid, meta:{wsId:'x'}, spec:SPEC, viewerId:'a'});
    spawn('first'); spawn('second');
    const items = S.list();
    S.setAccess('second', 'a', 'observe');
    assert.throws(() => S.stop(items, 'a'), /read-only/);
    assert(S.get('first').alive);
    S.setAccess('second', 'a', 'control');
    S.kill('second');
    spawn('second');
    assert.throws(() => S.stop(items, 'a'), /changed/);
    assert.throws(() => S.checkWorkspaceRuns('x', items.map(i => i.runId)), /changed/);
    assert.equal(S.list().length, 2);
    assert.deepEqual(S.stop(S.list(), 'a'), {stopped:2});
    assert.equal(S.list().length, 0);
  });

  test('ids are checked: no junk, no duplicates', () => {
    const { S } = sessions();
    assert.throws(() => S.spawn({ sid: '../x', meta: {}, spec: SPEC }), /Bad session id/);
    assert.throws(() => S.spawn({ sid: '', meta: {}, spec: SPEC }), /Bad session id/);
    S.spawn({ sid: 'ok_1', meta: {}, spec: SPEC });
    assert.throws(() => S.spawn({ sid: 'ok_1', meta: {}, spec: SPEC }), /already exists/);
  });

  test('resize moves the pty and the mirror together', async () => {
    const { ptys, S } = sessions();
    S.spawn({ sid: 's1', meta: {}, spec: SPEC });
    S.resize('s1', 120, 40);
    await tick();
    assert.deepStrictEqual(ptys.procs.get(1).size, [120, 40]);
    assert.strictEqual(S.get('s1').cols, 120);
    S.resize('s1', 0, 40);                   // nonsense is ignored
    assert.strictEqual(S.get('s1').cols, 120);
  });
});

describe('terminal reports', () => {
  const { isTermReport } = require('../src/renderer/termreports');
  test('replies to the program\'s queries are recognised', () => {
    for (const r of ['\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[0n', '\x1b[?12;2$y',
                     '\x1b[2;1$y', '\x1b]11;rgb:0a0a/0d0d/1313\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\',
                     '\x1bP1$r0m\x1b\\', '\x1b[8;24;80t']) {
      assert.ok(isTermReport(r), JSON.stringify(r));
    }
  });

  test('keystrokes are never mistaken for one', () => {
    for (const k of ['a', 'hello', '\r', '\n', '\x1b', '\x1b[A', '\x1b[1;3A', '\x1b[1;4B', '\x1b[H',
                     '\x1b[3~', '\x1b[200~pasted\x1b[201~', '\x1bOP', '\x1b[I', '\x1b[O', '\x1b[Z', 'c', '$y']) {
      assert.ok(!isTermReport(k), JSON.stringify(k));
    }
  });

  test('the host mirror answers a query once, whoever is watching', async () => {
    // Two viewers subscribed; the program asks for device attributes. Exactly
    // one reply reaches the pty, and it comes from the host.
    const { ptys, S, add } = sessions();
    add('a'); add('b');
    S.spawn({ sid: 's1', meta: {}, spec: SPEC, viewerId: 'a' });
    S.attach('s1', 'b');
    ptys.out(1, '\x1b[c');
    await tick(50);
    const replies = ptys.procs.get(1).written.filter((w) => isTermReport(w));
    assert.strictEqual(replies.length, 1, JSON.stringify(ptys.procs.get(1).written));
  });
});

/* ----- viewers ----- */

describe('viewers', () => {
  test('two viewers, two spaces: each reads its own', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v1', send: () => {} });
      h.host.addViewer({ id: 'v2', send: () => {} });
      await h.host.call('workspaces:setActive', 'v2', ['b']);
      const names = async (v) => (await h.host.call('workspace:tree', v, []))
        .map((n) => n.name).filter((n) => n !== 'inbox');
      assert.deepStrictEqual(await names('v1'), ['only-in-one.txt']);
      assert.deepStrictEqual(await names('v2'), ['only-in-two.txt']);
      assert.strictEqual((await h.host.call('workspaces:list', 'v1', [])).active, 'a');
      assert.strictEqual((await h.host.call('workspaces:list', 'v2', [])).active, 'b');
    } finally { h.cleanup(); }
  });

  test('a new terminal starts in the CALLING viewer\'s space', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v1', send: () => {} });
      h.host.addViewer({ id: 'v2', send: () => {} });
      await h.host.call('workspaces:setActive', 'v2', ['b']);
      await h.host.call('pty:spawn', 'v2', [{ sid: 's1', profileId: 'sh', cols: 80, rows: 24 }]);
      assert.strictEqual(h.ptys.procs.get(1).spec.cwd, path.join(h.tmp, 'two'));
      assert.strictEqual(h.host.sessions.get('s1').wsId, 'b');
    } finally { h.cleanup(); }
  });

  test('read-only survives reattach, rejects PTY changes, and releases control on disconnect', async () => {
    const h = hostHarness();
    try {
      const desktop = recorder(), phone = recorder();
      h.host.addViewer({ id: 'desktop', send: desktop.send });
      h.host.addViewer({ id: 'phone', send: phone.send });
      const call = (viewer, method, ...args) => h.host.call(method, viewer, args);
      const id = 'shared';
      await call('desktop', 'pty:spawn', { sid: id, profileId: 'sh', cols: 80, rows: 24 });
      await call('phone', 'pty:attach', id, { readOnly: true });
      await tick();
      const latest = v => v.got.filter(([event]) => event === 'pty:data').at(-1)[1];
      assert.equal(latest(phone).readOnly, true);
      assert.equal(latest(phone).controller, 'another-viewer');
      for (const method of ['pty:write', 'pty:resize', 'pty:kill']) {
        await assert.rejects(call('phone', method, { id, data: 'ignored', cols: 40, rows: 10 }), /read-only/);
      }
      await assert.rejects(call('phone', 'workspaces:remove', h.host.sessions.get(id).wsId), /read-only/);
      await call('phone', 'pty:detach', { id });
      await call('phone', 'pty:attach', id);
      await assert.rejects(call('phone', 'pty:write', { id, data: 'ignored again' }), /read-only/);
      await tick();
      h.ptys.out(1, 'live output');
      await tick();
      assert(phone.data(id).includes('live output'));
      await Promise.all([call('desktop', 'pty:resize', { id, cols: 90, rows: 30 }),
        call('phone', 'pty:access', { id, mode: 'control' })]);
      await tick();
      assert.equal(latest(desktop).controller, 'another-viewer');
      assert.equal(latest(phone).controller, 'this-viewer');
      await call('phone', 'pty:write', { id, data: 'one command' });
      assert.deepEqual(h.ptys.procs.get(1).written, ['one command']);
      h.host.removeViewer('phone');
      assert.equal(latest(desktop).controller, 'unclaimed');
      h.host.addViewer({ id: 'reconnected', send: phone.send });
      await call('reconnected', 'pty:attach', id, { readOnly: true });
      await assert.rejects(call('reconnected', 'pty:kill', { id }), /read-only/);
    } finally { h.cleanup(); }
  });

  test('a request survives a reply, reconnect and stale acknowledgment without replay, resize or respawn', async () => {
    const h = hostHarness();
    const viewer = id => h.host.addViewer({id,send() {}});
    const call = (name,id,...args) => h.host.call(name,id,args);
    try {
      viewer('desk'); viewer('phone');
      const {runId} = await call('pty:spawn','desk',{sid:'agent',profileId:'sh',cols:132,rows:32});
      const meta = h.host.sessions.map.get('agent').meta;
      const report = event => require('../src/host/signals').observe(meta,event);
      const row = async () => (await call('ops:snapshot','desk')).sessions[0];
      h.ptys.out(1,'permission_prompt and task complete are plain output');
      assert.equal((await row()).attention,null);
      report('reply');
      const first = (await row()).attention.id;
      await call('pty:attach','phone','agent');
      const request = {id:'agent',wsId:'a',runId,attentionId:first,inputId:'input_00000001',data:'Keep saves working.\r'};
      assert((await call('pty:submit','phone',request)).accepted);
      assert((await row()).attention.sentAt);
      h.host.removeViewer('phone');
      viewer('back');
      await call('pty:attach','back','agent');
      await assert.rejects(call('pty:submit','back',request), /already submitted/);
      assert.equal((await row()).attention.id,first);
      assert.equal(h.ptys.procs.size,1);
      assert.equal(meta.cols,132);
      assert.deepEqual(h.ptys.procs.get(1).written,[request.data]);
      report('working'); assert.equal((await row()).attention,null);
      report('review');
      await assert.rejects(call('ops:action','back',{...request,type:'acknowledge'}),/request changed/);
      await assert.rejects(call('pty:submit','back',{...request,inputId:'input_00000002'}),/request changed/);
      await assert.rejects(call('pty:submit','back',{...request,runId:'new',inputId:'input_00000003'}),/terminal changed/);
      const current = await row();
      assert(!JSON.stringify(current).includes('Keep saves'));
      assert(!Object.hasOwn(current,'cwd'));
      await call('ops:action','desk',{...request,type:'acknowledge',attentionId:current.attention.id});
      assert.equal((await row()).attention,null);
      await call('pty:access','back',{id:'agent',mode:'observe'});
      await assert.rejects(call('ops:action','back',{...request,type:'mark'}),/read-only/);
      await assert.rejects(call('pty:submit','back',{...request,attentionId:null}),/read-only/);
      assert.equal(h.ptys.procs.get(1).written.length,1);
    } finally { h.cleanup(); }
  });

  test('a permission menu requires an explicit one-use choice on the same live screen', async () => {
    const h = hostHarness();
    const call = (id,m,...args)=>h.host.call(m,id,args);
    try {
      for (const id of ['desk','phone','other']) h.host.addViewer({id,send() {}});
      const {runId} = await call('desk','pty:spawn',{sid:'agent',profileId:'sh',cols:100,rows:30});
      const session = h.host.sessions.map.get('agent');
      const report = event=>require('../src/host/signals').observe(session.meta,event);
      report('permission');
      h.ptys.out(1,'Create sample.txt?\r\n> Yes\r\n  No');
      await call('phone','pty:attach','agent');
      await call('other','pty:attach','agent');
      await new Promise(resolve=>session.mirror.write('',resolve));
      const req = () => ({id:'agent',wsId:'a',runId,permissionId:session.meta.permission.id,
        attentionId:session.meta.attention?.id ?? null,inputId:require('node:crypto').randomUUID()});
      const review = ()=>call('phone','pty:choice',req());
      const choose = (ticket,who='phone',data='\r')=>call(who,'pty:submit',{...req(),choiceToken:ticket.token,data});
      await assert.rejects(call('phone','pty:submit',{...req(),data:'Wait\r'}),/permission menu/);
      await assert.rejects(call('phone','pty:write',{...req(),data:'\r'}),/permission menu/);
      await assert.rejects(call('phone','pty:write',{id:'agent',data:'Wait\r'}),/permission menu/);
      await assert.rejects(call('phone','pty:write',{...req(),permissionId:null,data:'\r'}),/changed/);
      const ticket = await review();
      assert.match(ticket.screen,/Create sample.txt/);
      await assert.rejects(choose(ticket,'other'),/permission menu/);
      await assert.rejects(choose(ticket,'phone','Y\r'),/permission menu/);
      h.ptys.out(1,'\r\nThe selected option changed.');
      await assert.rejects(choose(ticket),/permission menu/);
      const moved = await review();
      await call('desk','pty:write',{id:'agent',data:'\x1b[B'});
      await assert.rejects(choose(moved),/permission menu/);
      const expired = await review();
      session.choices.get('phone').expires = 0;
      await assert.rejects(choose(expired),/permission menu/);
      const changed = await review();
      report('permission');
      await assert.rejects(choose(changed),/permission menu/);
      await call('phone','ops:action',{...req(),type:'acknowledge'});
      await assert.rejects(call('phone','pty:submit',{...req(),data:'Wait\r'}),/permission menu/);
      const detached = await review();
      await call('phone','pty:detach',{id:'agent'});
      await call('phone','pty:attach','agent');
      await assert.rejects(choose(detached),/permission menu/);
      const prior = await review();
      const pending = choose(prior);
      h.host.viewers.get('phone').wsId='b';
      await assert.rejects(pending,/terminal changed/);
      await assert.rejects(review(),/changed/);
      h.host.viewers.get('phone').wsId='a';
      const current = await review();
      assert.equal((await choose(current)).accepted,true);
      await assert.rejects(choose(current),/permission menu/);
      const waiting = await review();
      assert.equal(waiting.sent,true);
      await assert.rejects(choose(waiting),/permission menu/);
      h.ptys.out(1,'\r\nPermission declined.');
      const resume = ticket=>call('phone','pty:choice',{...req(),resumeToken:ticket.token});
      await assert.rejects(resume(waiting),/changed/);
      assert.deepEqual(await resume(await review()),{resumed:true});
      assert.equal(session.meta.permission,undefined);
      await assert.rejects(call('phone','pty:choice',{id:'agent',runId,wsId:'a',permissionId:'invalid'}),/changed/);
      assert.deepEqual(h.ptys.procs.get(1).written,['\x1b[B','\r']);
      report('review');
      await assert.rejects(call('phone','pty:write',{id:'agent',data:'\r',runId:'retired'}),/changed/);
      assert.equal(session.meta.permission,undefined);
    } finally { h.cleanup(); }
  });

  test('refused workspace removal or registry failure leaves shell sessions untouched', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({id:'a', send() {}});
      const call = (method, ...args) => h.host.call(method, 'a', args);
      await call('pty:spawn', { sid:'keep', profileId:'sh', cols:80, rows:24 });
      const persist = h.wm.cfg.saveWorkspaces;
      h.wm.cfg.saveWorkspaces = () => { throw Error('registry full'); };
      await assert.rejects(call('workspaces:remove','a'), /registry full/);
      h.wm.cfg.saveWorkspaces = persist;
      await call('workspaces:remove','b');
      await assert.rejects(call('workspaces:remove','a'), /at least one/);
      assert.equal(h.ptys.procs.get(1).killed, false);
      assert.equal(h.host.sessions.get('keep').alive, true);
      assert.equal(h.host.ctx('a').wsId, 'a');
    } finally { h.cleanup(); }
  });

  test('checked saves reject stale disk, wrong workspace, path, root and unintended recreation', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({id:'a',send() {}}); h.host.addViewer({id:'b',send() {}});
      const call = (method,...args) => h.host.call(method, 'a', args);
      const rel = 'only-in-one.txt', abs = path.join(h.tmp,'one',rel);
      const read = () => call('workspace:readDoc',rel);
      const save = (base,text='mine',options={}) => call('workspace:saveDoc',{path:rel,base,text,...options});
      const {base} = await read();
      assert.ok(base?.target && base.revision);
      fs.writeFileSync(abs,'y'); // equal length, even if mtime has not advanced
      assert.equal((await save(base)).reason, 'changed');
      assert.equal(fs.readFileSync(abs,'utf8'),'y');
      const fresh = (await read()).base;
      const success = await save(fresh);
      assert.equal(success.ok,true);
      assert.deepEqual(success.base, (await read()).base);
      assert.equal((await save(fresh)).reason,'changed');
      assert.equal((await save(success.base,'bad',{path:'other.txt'})).reason,'target');
      fs.unlinkSync(abs);
      assert.equal((await save(success.base)).reason,'missing');
      assert(!fs.existsSync(abs));
      const restored = await save(success.base,'mine',{recreate:true});
      assert.ok(restored.ok);
      assert.equal((await save(success.base,'bad',{recreate:true})).reason, 'changed');
      await call('workspaces:setActive','b');
      assert.equal((await save(restored.base)).reason, 'target');
      await call('workspaces:setActive','a');
      const other = path.join(h.tmp,'two');
      fs.writeFileSync(path.join(other,rel),'mine');
      await h.host.call('workspaces:setPathTo','b',['a',other]);
      assert.equal((await save(restored.base,'bad')).reason, 'target');
      assert.equal(fs.readFileSync(path.join(other,rel),'utf8'),'mine');
      await h.host.call('workspaces:setPathTo','b',['a',path.dirname(abs)]);
      assert.equal((await save(restored.base,'bad')).reason, 'target');
      assert.equal(fs.readFileSync(abs,'utf8'),'mine');
    } finally { h.cleanup(); }
  });

  test('removing a space another viewer is in moves that viewer and tells everyone', async () => {
    const h = hostHarness();
    try {
      const r1 = recorder(), r2 = recorder();
      h.host.addViewer({ id: 'v1', send: r1.send });
      h.host.addViewer({ id: 'v2', send: r2.send });
      await h.host.call('workspaces:setActive', 'v2', ['b']);
      await h.host.call('pty:spawn', 'v2', [{ sid: 's1', profileId: 'sh', cols: 80, rows: 24 }]);
      await h.host.call('workspaces:remove', 'v1', ['b']);
      assert.strictEqual((await h.host.call('workspaces:list', 'v2', [])).active, 'a');
      assert.ok(r2.got.some(([e]) => e === 'workspaces:changed'));
      assert.ok(h.ptys.procs.get(1).killed, 'the removed space\'s terminal still runs');
    } finally { h.cleanup(); }
  });

  test('a views save reaches every OTHER viewer', async () => {
    const h = hostHarness();
    try {
      const r1 = recorder(), r2 = recorder();
      h.host.addViewer({ id: 'v1', send: r1.send });
      h.host.addViewer({ id: 'v2', send: r2.send });
      await h.host.call('views:get', 'v1', []);
      await h.host.call('views:save', 'v1', [{ a: { tabs: [] } }]);
      assert.ok(!r1.got.some(([e]) => e === 'views:changed'), 'echoed back to the saver');
      assert.deepStrictEqual(r2.got.find(([e]) => e === 'views:changed')[1], { a: { tabs: [] } });
    } finally { h.cleanup(); }
  });

  test('a closing viewer stops receiving its terminals\' output', async () => {
    const h = hostHarness();
    try {
      const r1 = recorder();
      h.host.addViewer({ id: 'v1', send: r1.send });
      await h.host.call('pty:spawn', 'v1', [{ sid: 's1', profileId: 'sh', cols: 80, rows: 24 }]);
      h.host.removeViewer('v1');
      h.ptys.out(1, 'nobody home');
      assert.ok(!r1.data('s1').includes('nobody home'));
      assert.ok(h.host.sessions.get('s1').alive, 'closing a window must not kill its agents');
    } finally { h.cleanup(); }
  });

  test('watchers follow the set of viewed spaces', async () => {
    const h = hostHarness();
    try {
      const calls = [];
      h.wm.watchSpaces = async (ids) => { calls.push([...new Set(ids)].sort()); };
      h.host.addViewer({ id: 'v1', send: () => {} });
      h.host.addViewer({ id: 'v2', send: () => {} });
      await h.host.call('workspaces:setActive', 'v2', ['b']);
      h.host.removeViewer('v2');
      assert.deepStrictEqual(calls.at(-2), ['a', 'b']);
      assert.deepStrictEqual(calls.at(-1), ['a']);
    } finally { h.cleanup(); }
  });
});

/* ----- phase 3: protocol, tailscale, the wire ----- */

const P = require('../src/host/protocol');
const TS = require('../src/host/tailscale');
const { DeviceServer } = require('../src/host/server');
const { DeviceClient } = require('../src/main/devices');

describe('protocol', () => {
  test('well-formed frames decode, malformed ones are errors not exceptions', () => {
    assert.deepStrictEqual(P.decode('{"t":"call","id":1,"m":"workspace:tree"}').msg.a, []);
    assert.ok(P.decode('{"t":"hello","v":1}').msg);
    assert.ok(P.decode('{"t":"ev","e":"pty:data","p":{}}').msg);
    for (const bad of ['nope', '[]', 'null', '{"t":"call","m":"x"}', '{"t":"call","id":1}',
                       '{"t":"call","id":1,"m":"x","a":"str"}', '{"t":"hello"}', '{"t":"zap"}', '{"t":"ev"}']) {
      assert.ok(P.decode(bad).error, 'accepted ' + bad);
    }
  });

  test('a version mismatch is a readable reason', () => {
    assert.strictEqual(P.checkHello(P.hello('viewer', 'x')), null);
    assert.match(P.checkHello({ t: 'hello', v: P.VERSION + 1 }), /update Tote/);
    assert.match(P.checkHello({ t: 'call' }), /expected hello/);
  });

  test('another device can call host methods and nothing else', () => {
    assert.ok(P.allowedRemote('workspace:tree'));
    assert.ok(P.allowedRemote('workspaces:discardConfirmed'));     // second half of a split
    for (const no of ['settings:save', 'apps:launch', 'pty:run', 'setup:fixNpmPrefix', 'app:openExternal',
                      'devices:view', 'workspaces:add', 'constructor', '__proto__', 42, null]) {
      assert.ok(!P.allowedRemote(no), String(no));
    }
  });
});

// Shaped like `tailscale status --json` / `whois --json`, with made-up people.
const OWNER = 1111, OTHER = 2222;
const STATUS = {
  BackendState: 'Running',
  Self: { HostName: "me's laptop", DNSName: 'laptop.tail0.ts.net.', OS: 'macOS', UserID: OWNER, Online: true,
          TailscaleIPs: ['100.64.0.1', 'fd7a::1'] },
  Peer: {
    a: { HostName: 'desk', DNSName: 'desk.tail0.ts.net.', OS: 'linux', UserID: OWNER, Online: true, TailscaleIPs: ['100.64.0.2'] },
    b: { HostName: 'box', DNSName: 'box.tail0.ts.net.', OS: 'linux', UserID: OWNER, Online: false, TailscaleIPs: ['100.64.0.3'] },
    c: { HostName: 'friend', DNSName: 'friend.tail0.ts.net.', OS: 'linux', UserID: OTHER, Online: true, TailscaleIPs: ['100.64.0.4'] },
    d: { HostName: 'shared', DNSName: 'shared.other.ts.net.', OS: 'linux', UserID: OWNER, Online: true, TailscaleIPs: ['100.64.0.5'], ShareeNode: true },
  },
  User: { [OWNER]: { ID: OWNER, LoginName: 'me@example.com' } },
};
const whois = (user, extra = {}) => ({
  Node: { Name: 'desk.tail0.ts.net.', ComputedName: 'desk', User: user, Sharer: null, ...extra },
  UserProfile: { ID: user, LoginName: user === OWNER ? 'me@example.com' : 'them@example.com' },
});

describe('tailscale', () => {
  test('status: self, peers, and which of them are ours', () => {
    const st = TS.parseStatus(JSON.stringify(STATUS));
    assert.strictEqual(st.owner, OWNER);
    assert.strictEqual(st.self.name, 'laptop');
    assert.strictEqual(st.self.ip4, '100.64.0.1');
    const by = Object.fromEntries(st.peers.map((p) => [p.name, p]));
    assert.ok(by.desk.ours && by.desk.online);
    assert.ok(by.box.ours && !by.box.online);
    assert.ok(!by.friend.ours, 'another owner counted as ours');
    assert.ok(!by.shared.ours, 'a shared-in node counted as ours');
  });

  test('status without Self (logged out) says so', () => {
    assert.throws(() => TS.parseStatus({ BackendState: 'NeedsLogin' }), /logged in/);
  });

  test('authorize: our own device is let in, by name', () => {
    assert.deepStrictEqual(TS.authorize(OWNER, whois(OWNER)), { ok: true, name: 'desk' });
  });

  test('authorize: someone else, a shared-in node, or an unknown address is not', () => {
    assert.ok(!TS.authorize(OWNER, whois(OTHER)).ok);
    assert.ok(!TS.authorize(OWNER, whois(OWNER, { Sharer: OTHER })).ok);
    assert.ok(!TS.authorize(OWNER, whois(OWNER, { User: OTHER })).ok, 'node owner and profile disagree');
    assert.ok(!TS.authorize(OWNER, {}).ok);
    assert.ok(!TS.authorize(null, whois(OWNER)).ok);
  });

  test('a v4-mapped socket address is unwrapped for whois', () => {
    assert.strictEqual(TS.peerIp('::ffff:100.64.0.2'), '100.64.0.2');
    assert.strictEqual(TS.peerIp('100.64.0.2'), '100.64.0.2');
  });
});

// The real server and the real client, over loopback, with the authorizer
// injected -- everything but `tailscale whois` itself.
async function wire({ authorize = async () => ({ ok: true, name: 'test' }) } = {}) {
  const h = hostHarness();
  const server = new DeviceServer({ host: h.host, device: 'host-box', tote: '9.9.9', authorize });
  const addr = await server.start({ bind: '127.0.0.1', port: 0 });
  const port = Number(addr.split(':').pop());
  const events = [];
  const client = new DeviceClient({ address: '127.0.0.1', port, device: 'viewer-box',
    onEvent: (e, p) => events.push([e, p]) });
  return { h, server, client, port, events,
    done: async () => { client.close(); await server.stop(); h.cleanup(); } };
}

describe('the wire', () => {
  test('connect, then a host call returns that host\'s answer', async () => {
    const w = await wire();
    try {
      const hello = await w.client.connect();
      assert.strictEqual(hello.device, 'host-box');
      assert.strictEqual(hello.tote, '9.9.9');
      const names = (await w.client.call('workspace:tree', [])).map((n) => n.name);
      assert.ok(names.includes('only-in-one.txt'), names.join(','));
    } finally { await w.done(); }
  });

  test('a remote viewer has its own space on the host', async () => {
    const w = await wire();
    try {
      w.h.host.addViewer({ id: 'local', send: () => {} });
      await w.client.connect();
      await w.client.call('workspaces:setActive', ['b']);
      assert.strictEqual((await w.client.call('workspaces:list', [])).active, 'b');
      assert.strictEqual(w.h.host.viewers.get('local').wsId, 'a', 'the remote moved the local window');
    } finally { await w.done(); }
  });

  test('terminal output streams to the remote viewer as events', async () => {
    const w = await wire();
    try {
      await w.client.connect();
      await w.client.call('pty:spawn', [{ sid: 'rs1', profileId: 'sh', cols: 80, rows: 24 }]);
      w.h.ptys.out(1, 'over the wire');
      await tick(50);
      const data = w.events.filter(([e]) => e === 'pty:data').map(([, p]) => p.data).join('');
      assert.ok(data.includes('over the wire'));
    } finally { await w.done(); }
  });

  test('viewer-side channels are refused over the wire', async () => {
    const w = await wire();
    try {
      await w.client.connect();
      await assert.rejects(w.client.call('settings:save', [{}]), /Not callable from another device/);
      await assert.rejects(w.client.call('apps:launch', ['x']), /Not callable from another device/);
      await assert.rejects(w.client.call('local:webSource', []), /Not callable from another device/);
      await assert.rejects(w.client.call('local:webReply', [{}]), /Not callable from another device/);
    } finally { await w.done(); }
  });

  test('an unauthorized caller never gets past the upgrade', async () => {
    const w = await wire({ authorize: async () => ({ ok: false, reason: 'owned by someone else' }) });
    try {
      await assert.rejects(w.client.connect(), /refused by that device/);
      assert.strictEqual(w.h.host.viewers.size, 0);
    } finally { await w.done(); }
  });

  test('a probe is answered and never becomes a viewer', async () => {
    const w = await wire();
    try {
      const probe = new DeviceClient({ address: '127.0.0.1', port: w.port, device: 'x', role: 'probe' });
      const hello = await probe.connect();
      assert.strictEqual(hello.device, 'host-box');
      await tick(50);
      assert.strictEqual(w.h.host.viewers.size, 0);
      probe.close();
    } finally { await w.done(); }
  });

  test('a peer on another protocol version is told why', async () => {
    const w = await wire();
    try {
      const WebSocket = require('ws');
      const ws = new WebSocket('ws://127.0.0.1:' + w.port);
      const reply = await new Promise((resolve) => {
        ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', v: P.VERSION + 7, role: 'viewer' })));
        ws.on('message', (m) => resolve(JSON.parse(String(m))));
      });
      assert.match(reply.error, /update Tote/);
      assert.strictEqual(w.h.host.viewers.size, 0);
      ws.close();
    } finally { await w.done(); }
  });

  test('a dropped connection removes its viewer but not its terminals', async () => {
    const w = await wire();
    try {
      await w.client.connect();
      await w.client.call('pty:spawn', [{ sid: 'rs2', profileId: 'sh', cols: 80, rows: 24 }]);
      assert.strictEqual(w.h.host.viewers.size, 1);
      w.client.close();
      await tick(100);
      assert.strictEqual(w.h.host.viewers.size, 0);
      assert.ok(w.h.host.sessions.get('rs2').alive, 'the agent died with the connection');
    } finally { await w.done(); }
  });
});

/* ----- phase 4: transfers, login pages, typed paths, keep-awake ----- */

describe('transfers', () => {
  test('a phone browses one complete folder at a time, including deep and generated files', async () => {
    const w = await wire();
    const list = (directory, options = {}) => w.client.call('workspace:tree', [{wsId:'a',directory,...options}]);
    try {
      await w.client.connect();
      const root = path.join(w.h.tmp,'one');
      const deep = 'dist/Builds/android/one/two/three/four/five';
      const dir = path.join(root,deep);
      fs.mkdirSync(dir,{recursive:true});
      fs.mkdirSync(path.join(dir,'.godot'));
      fs.writeFileSync(path.join(dir,'game.apk'),'apk');
      fs.writeFileSync(path.join(dir,'.tote-transfer-12345678-1234-1234-1234-123456789abc'),'stage');
      const original = await w.client.call('workspace:tree', []);
      assert(!original.some(n => n.name === 'dist'), 'the desktop tree still prunes generated output');
      const first = await list('');
      assert.deepStrictEqual(first.entries.find(n => n.name === 'dist'), {name:'dist',type:'dir'});
      assert.deepStrictEqual((await list(deep)).entries, [{name:'.godot',type:'dir'},{name:'game.apk',type:'file'}]);
      assert.deepStrictEqual((await list(deep,{foldersOnly:true})).entries, [{name:'.godot',type:'dir'}]);
      assert.deepStrictEqual((await list(deep+'/.godot')).entries, []);
      for (const bad of ['../two', '/tmp', 'a/../b', 'C:/Other', 'x\\y', null]) {
        await assert.rejects(list(bad), /Invalid workspace path/);
      }
      if (process.platform !== 'win32') {
        fs.symlinkSync(path.join(w.h.tmp,'two'),path.join(root,'linked'));
        assert(!(await list('')).entries.some(n => n.name === 'linked'));
        await assert.rejects(list('linked'), /escapes/);
      }
      await w.client.call('workspaces:setActive',['b']);
      await assert.rejects(list(''), /workspace changed/i);
    } finally { await w.done(); }
  });

  test('directory pages are bounded, complete and detect a changed listing', async () => {
    const h = hostHarness();
    h.host.addViewer({id:'v',send(){}});
    const list = cursor => h.host.call('workspace:tree','v',[{wsId:'a',directory:'big',cursor}]);
    try {
      const dir = path.join(h.tmp,'one','big');
      fs.mkdirSync(dir);
      const names = Array.from({length:520},(_,i) => 'asset-'+String(i).padStart(3,'0')+'.jpg');
      for (const name of names) fs.writeFileSync(path.join(dir,name),'');
      const page = await list();
      assert(page.entries.length <= 256 && page.next);
      const all = [...page.entries];
      let cursor = page.next;
      while (cursor) {
        const more = await list(cursor);
        all.push(...more.entries); cursor = more.next;
      }
      assert.deepStrictEqual(all.map(n => n.name), names);
      await assert.rejects(list({offset:-1}), /Invalid/);
      fs.writeFileSync(path.join(dir,'another'),'');
      await assert.rejects(list(page.next), /changed/i);
    } finally { h.cleanup(); }
  });

  test('SSH folder listings handle quoted names, stay inside the root and do not recurse', async () => {
    if (process.platform === 'win32') return;
    const h = hostHarness(), {RemoteFs} = require('../src/main/remote');
    const root = path.join(h.tmp,'one'), directory = "Build's $(ignored)";
    const conn = {root,text:async command => execFileSync('sh',['-c',command],{encoding:'utf8',stdio:'pipe'})};
    const ws = h.wm.scoped('a');
    ws.backend = () => new RemoteFs(conn,{});
    try {
      const dir = path.join(root,directory);
      fs.mkdirSync(path.join(dir,'dist'),{recursive:true});
      fs.writeFileSync(path.join(dir,'dist','sub'),'');
      fs.writeFileSync(path.join(dir,"a 'build'.apk"),'');
      fs.symlinkSync(path.join(h.tmp,'two'),path.join(dir,'link'));
      assert.deepStrictEqual((await ws.listDirectory({directory})).entries,
        [{name:'dist',type:'dir'},{name:"a 'build'.apk",type:'file'}]);
      await assert.rejects(ws.listDirectory({directory:directory+'/link'}), /escapes/);
    } finally { h.cleanup(); }
  });

  test('binary transfers round-trip over the device socket and stay in the chosen folder', async () => {
    const w = await wire();
    const { chunkBytes } = require('../src/shared/fileTransfer');
    const data = require('node:crypto').randomBytes(chunkBytes + 127);
    const call = req => w.client.call('workspace:transfer', [req]);
    try {
      await w.client.connect();
      const rel = "Media/a clip's audio.bin", folder = path.join(w.h.tmp,'one','Media');
      fs.mkdirSync(folder);
      const upload = await call({op:'upload',wsId:'a',path:rel,size:data.length});
      await call({op:'write',token:upload.token,offset:0,b64:data.subarray(0,chunkBytes).toString('base64')});
      assert(!fs.existsSync(path.join(folder,path.basename(rel))));
      await w.client.call('workspaces:setActive',['b']);
      await call({op:'write',token:upload.token,offset:chunkBytes,b64:data.subarray(chunkBytes).toString('base64')});
      await call({op:'finish',token:upload.token,offset:data.length});
      assert.deepEqual(fs.readdirSync(folder),[path.basename(rel)]);
      await assert.rejects(call({op:'download',wsId:'a',path:rel}),/workspace changed/);
      await w.client.call('workspaces:setActive',['a']);
      await assert.rejects(call({op:'upload',wsId:'a',path:rel,size:0}),/already exists/);
      const {token,size} = await call({op:'download',wsId:'a',path:rel});
      const {DownloadFiles} = require('../src/main/saveTransfer');
      const sink = new DownloadFiles(), target = path.join(w.h.tmp,'saved.bin');
      const {id} = await sink.call('desktop',{op:'open',name:'saved.bin',size},async () => target);
      for (let offset = 0; offset < size; offset += chunkBytes) {
        const b64 = await call({op:'read',token,offset});
        await sink.call('desktop',{op:'write',id,offset,b64});
      }
      await call({op:'finish',token,offset:size});
      await sink.call('desktop',{op:'finish',id});
      assert.deepEqual(fs.readFileSync(target),data);
    } finally { await w.done(); }
  });

  test('a save picker from a closed renderer cannot cancel its replacement download', async () => {
    const { DownloadFiles } = require('../src/main/saveTransfer');
    const sink = new DownloadFiles(), h = hostHarness();
    const req = {op:'open',name:'empty.bin',size:0};
    let dismiss;
    try {
      const old = sink.call('desktop',req,() => new Promise(resolve => { dismiss = resolve; }));
      sink.close('desktop');
      const target = path.join(h.tmp,'empty.bin');
      const {id} = await sink.call('desktop',req,async () => target);
      dismiss(null);
      assert.deepEqual(await old,{});
      assert.deepEqual(await sink.call('desktop',{op:'finish',id}),{saved:true});
      assert.equal(fs.statSync(target).size,0);
    } finally { sink.close('desktop'); h.cleanup(); }
  });

  test('a share viewer selects only its own inbox and checks the reviewed folder before opening it', async () => {
    const h = hostHarness();
    for (const id of ['phone','share']) h.host.addViewer({id,send(){}});
    const call = (method,...args) => h.host.call(method,'share',args);
    try {
      const expected = (await call('workspaces:list')).list.find(w=>w.id==='b');
      await call('workspaces:setActive','b',{forUpload:true});
      assert.equal((await call('workspaces:list')).active,'b');
      assert.equal((await h.host.call('workspaces:list','phone',[])).active,'a');
      assert.equal(h.wm.activeId(),'a');
      const upload = {op:'upload',wsId:'b',path:'inbox/hello.txt',size:0,expected};
      const {token} = await call('workspace:transfer',upload);
      await call('workspace:transfer',{op:'finish',token,offset:0});
      assert.equal(fs.statSync(path.join(h.tmp,'two','inbox','hello.txt')).size,0);
      assert.equal(fs.existsSync(path.join(h.tmp,'one','inbox','hello.txt')),false);
      const other = path.join(h.tmp,'new-root');
      fs.mkdirSync(other);
      await h.host.call('workspaces:setPathTo','phone',['b',other]);
      await assert.rejects(call('workspace:transfer',upload),/folder changed/);
      assert.equal(fs.existsSync(path.join(other,'inbox','hello.txt')),false);
    } finally { h.cleanup(); }
  });

  test('incomplete transfers, changed files and competing destinations fail cleanly', async () => {
    const h = hostHarness(), root = path.join(h.tmp,'one');
    for (const id of ['v','other']) h.host.addViewer({id,send(){}});
    const call = (req,id='v') => h.host.call('workspace:transfer',id,[req]);
    const upload = {op:'upload',wsId:'a',path:'empty.bin',size:0};
    try {
      await assert.rejects(call({...upload,path:'../outside'}),/Invalid workspace path/);
      await assert.rejects(call({...upload,size:2**31+1}),/2 GiB/);
      const {token} = await call(upload);
      await assert.rejects(call({op:'abort',token},'other'),/expired/);
      const other = await call(upload,'other');
      await call({op:'finish',token,offset:0});
      await assert.rejects(call({op:'finish',token:other.token,offset:0},'other'),/EEXIST/);
      assert.equal(fs.statSync(path.join(root,'empty.bin')).size,0);
      const partial = await call({...upload,path:'interrupted',size:5});
      await assert.rejects(call({op:'write',token:partial.token,offset:0,b64:'AA=='}),/chunk/);
      const cancel = await call({...upload,path:'canceled'});
      await call({op:'abort',token:cancel.token});
      const read = await call({op:'download',wsId:'a',path:'only-in-one.txt'});
      fs.appendFileSync(path.join(root,'only-in-one.txt'),'changed');
      await assert.rejects(call({op:'read',token:read.token,offset:0}),/changed/);
      await call({...upload,path:'abandoned'});
      h.host.removeViewer('v');
      assert.deepEqual(fs.readdirSync(root).sort(),['empty.bin','inbox','only-in-one.txt']);
    } finally { h.cleanup(); }
  });

  test('SSH workspace transfers use bounded reads and exclusive publication', async () => {
    if (process.platform === 'win32') return;
    const h = hostHarness(), S = require('../src/main/sshfix');
    const root = path.join(h.tmp,'one');
    const conn = {root, run:async (command, options) => execFileSync('sh',['-c',command],{
      input:options.input,stdio:['pipe','pipe','pipe'],maxBuffer:1024*1024})};
    const realScoped = h.wm.scoped.bind(h.wm);
    h.wm.scoped = id => Object.assign(realScoped(id),{backend:()=>({conn,resolveSafe:rel=>S.remoteResolve(root,rel)})});
    h.host.addViewer({id:'v',send(){}});
    const call = req => h.host.call('workspace:transfer','v',[req]);
    try {
      fs.rmdirSync(path.join(root, 'inbox'));
      const drop = await call({op:'upload', wsId:'a', path:'inbox/picture.png', size:0, inboxDrop:true});
      assert.equal(drop.absolutePath, path.join(root, 'inbox', 'picture.png'));
      await call({op:'finish', token:drop.token, offset:0});
      assert.equal(fs.statSync(drop.absolutePath).size, 0);

      const rel = "subdir/recording '1'.bin";
      fs.mkdirSync(path.join(root,'subdir'));
      const base = {wsId:'a',path:rel,size:2};
      const {token} = await call({...base,op:'upload'});
      await call({op:'write',token,offset:0,b64:'/wA='});
      await call({op:'finish',token,offset:2});
      assert.deepEqual(fs.readdirSync(path.join(root,'subdir')),["recording '1'.bin"]);
      const down = await call({...base,op:'download'});
      assert.equal(await call({op:'read',token:down.token,offset:0}),'/wA=');
      await call({op:'finish',token:down.token,offset:2});
      fs.symlinkSync(path.join(h.tmp,'two'), path.join(root,'linked'));
      await assert.rejects(call({...base,op:'upload',path:'linked/test.bin'}),/escapes/);
      await assert.rejects(call({...base,op:'upload'}),/exists/);
    } finally { h.cleanup(); }
  });

  test('readChunk walks a file in slices and says when it is done', async () => {
    const h = hostHarness();
    try {
      const big = Buffer.alloc(5 * 1024 * 1024 + 7, 0x41);
      fs.writeFileSync(path.join(h.tmp, 'one', 'big.pdf'), big);
      h.host.addViewer({ id: 'v', send: () => {} });
      const parts = [];
      for (let off = 0; ;) {
        const c = await h.host.call('workspace:readChunk', 'v', ['big.pdf', off]);
        const b = Buffer.from(c.b64, 'base64');
        parts.push(b);
        off += b.length;
        assert.strictEqual(c.size, big.length);
        if (c.eof) break;
      }
      assert.ok(parts.length >= 2, 'one slice for a 5 MB file');
      assert.ok(Buffer.concat(parts).equals(big));
    } finally { h.cleanup(); }
  });

  test('readChunk stays inside the space', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v', send: () => {} });
      await assert.rejects(h.host.call('workspace:readChunk', 'v', ['../two/only-in-two.txt', 0]), /escapes/);
    } finally { h.cleanup(); }
  });

  test('an upload lands in the inbox of the space it was started for', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v', send: () => {} });          // the viewer itself is in space a
      const chunk = (b64, final) => h.host.call('workspace:upload', 'v',
        [{ id: 'up123456', wsId: 'b', name: 'report (1).pdf', providerId: 'claude', b64, final }]);
      await chunk(Buffer.from('hello ').toString('base64'), false);
      const res = await chunk(Buffer.from('world').toString('base64'), true);
      assert.strictEqual(res.workspace, 'B');
      assert.strictEqual(res.path, path.join(h.tmp, 'two', 'inbox', 'claude', 'report (1).pdf'));
      assert.strictEqual(fs.readFileSync(res.path, 'utf8'), 'hello world');
      assert.strictEqual(h.host.uploads.size, 0, 'staging left behind');
    } finally { h.cleanup(); }
  });

  test('provider downloads pin the workspace and viewer and preserve duplicate filenames', async () => {
    const h = hostHarness();
    try {
      for (const id of ['first','second']) h.host.addViewer({id,send:()=>{}});
      const part = (viewer,data,final,other={}) => h.host.call('workspace:upload',viewer,[{
        id:'same-id',name:'report.pdf',providerId:'chat',wsId:'b',b64:Buffer.from(data).toString('base64'),final,...other}]);
      await part('first','from A',false);
      const other = await part('second','from B',true);
      const second = await part('first','!',true,{offset:6});
      assert.strictEqual(path.basename(other.path),'report.pdf');
      assert.strictEqual(path.basename(second.path),'report (1).pdf');
      assert.strictEqual(fs.readFileSync(other.path,'utf8'),'from B');
      assert.strictEqual(fs.readFileSync(second.path,'utf8'),'from A!');
      await assert.rejects(part('second','duplicate',true,{offset:6}),/interrupted/);
      await assert.rejects(part('second','test',true,{providerId:'../alias'}),/download name/);
      await part('first','started',false);
      h.host.removeViewer('first');
      assert.strictEqual(h.host.uploads.size,0);
      await part('second','start',false);
      const data = h.wm.cfg.getWorkspaces();
      data.list[1].rootVersion = 'reconfigured';
      h.wm.cfg.saveWorkspaces(data);
      await assert.rejects(part('second','stop',true),/removed or changed/);
      data.list.pop(); h.wm.cfg.saveWorkspaces(data);
      await assert.rejects(part('second','stop',true),/removed or changed/);
      assert.strictEqual(h.host.uploads.size,0);
      assert.deepStrictEqual(fs.readdirSync(path.join(h.tmp,'one','inbox')),[]);
      if (process.platform!=='win32') {
        fs.symlinkSync(path.join(h.tmp,'two'),path.join(h.tmp,'one','inbox','chat'));
        await assert.rejects(part('second','test',true,{wsId:'a'}),/escapes/);
      }
    } finally { h.cleanup(); }
  });

  test('an upload cannot name its way out of the inbox', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v', send: () => {} });
      const res = await h.host.call('workspace:upload', 'v',
        [{ id: 'up654321', wsId: 'a', name: '../../../etc/evil', b64: '', final: true }]);
      assert.strictEqual(path.basename(res.path), 'evil');
      assert.ok(res.path.startsWith(path.join(h.tmp, 'one', 'inbox')), res.path);
      await assert.rejects(h.host.call('workspace:upload', 'v', [{ id: '../x', name: 'a', final: true }]), /Bad upload id/);
    } finally { h.cleanup(); }
  });
});

describe('login pages and device settings', () => {
  test('a remote space login page goes to the viewer that clicked connect, only', () => {
    const h = hostHarness();
    try {
      const r1 = recorder(), r2 = recorder();
      h.host.addViewer({ id: 'v1', send: r1.send });
      h.host.addViewer({ id: 'v2', send: r2.send });
      h.host.authUrl('https://login.example/a/xyz', { viewerId: 'v2', wsId: 'b' });
      assert.ok(!r1.got.some(([e]) => e === 'remote:auth'));
      assert.deepStrictEqual(r2.got.find(([e]) => e === 'remote:auth')[1], { id: 'b', url: 'https://login.example/a/xyz' });
      h.host.authUrl('https://login.example/b', null);          // a silent reconnect opens nothing
      assert.strictEqual(r1.got.length + r2.got.length, 1);
    } finally { h.cleanup(); }
  });

  test('keep-awake is set on the host and applied there', async () => {
    const h = hostHarness();
    try {
      let saved = {}, applied = 0;
      h.host.cfg.getSettings = () => saved;
      h.host.cfg.saveSettings = (x) => { saved = x; };
      h.host.platform.applyKeepAwake = () => { applied++; };
      h.host.addViewer({ id: 'v', send: () => {} });
      await h.host.call('device:setKeepAwake', 'v', [true]);
      assert.strictEqual(saved.keepAwake, true);
      assert.strictEqual(applied, 1);
      assert.deepStrictEqual(await h.host.call('device:settings', 'v', []), { keepAwake: true });
    } finally { h.cleanup(); }
  });

  test('a typed folder must be absolute, and ~ is the host\'s home', async () => {
    const h = hostHarness();
    try {
      h.host.addViewer({ id: 'v', send: () => {} });
      await assert.rejects(h.host.call('workspaces:addLocal', 'v', ['rel', 'some/relative']), /absolute path/);
      const where = path.join(h.tmp, 'typed');
      const st = await h.host.call('workspaces:addLocal', 'v', ['Typed', where]);
      assert.strictEqual(st.list.find((w) => w.name === 'Typed').path, where);
      assert.ok(fs.existsSync(path.join(where, 'inbox')));
      assert.strictEqual(require('../src/main/workspace').expandTilde('~/x'), path.join(os.homedir(), 'x'));
    } finally { h.cleanup(); }
  });
});

(async () => {
  for (const g of groups) {
    console.log('\n' + g.name);
    for (const c of g.cases) {
      try { await c.fn(); pass++; console.log('  \x1b[32m✓\x1b[0m ' + c.name); }
      catch (e) { fail++; console.log('  \x1b[31m✗\x1b[0m ' + c.name + '\n      ' + e.message); }
    }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
