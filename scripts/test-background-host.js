const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { LocalHost } = require('../src/main/localHost');
const { Runtime } = require('../src/host/runtime');
const { authorize, endpoint } = require('../src/host/local');
const { plan, setEnabled, enabled } = require('../src/main/hostStartup');
const { installRuntime } = require('../src/main/hostInstall');
const ROOT = path.resolve(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await pause(25); }
  throw Error('Timed out: ' + label);
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-background-'));
  fs.mkdirSync(path.join(dir, 'config'));
  const write = (name, data) => fs.writeFileSync(path.join(dir, 'config', name + '.json'), JSON.stringify(data));
  write('workspaces', { active: 'a', list: ['a', 'b'].map(id => ({ id, name: id, path: path.join(dir, id) })) });
  write('settings', { bridgeDownloads: false, shareDevice: false, keepAwake: false });
  // Use the same real shell as the Windows package smoke test. Disable
  // AutoRun and command echo so only executed output can prove readiness.
  const shell = process.platform === 'win32'
    ? {command:'cmd.exe', args:['/d','/q','/k','echo','TOTE_READY']}
    : {command:'/bin/sh', args:[]};
  write('cli-profiles', [{ id: 'probe', name: 'Shell', ...shell }]);
  return dir;
}

// A random profile can hash to a Windows excluded port or another process's
// listener. Pick a usable test profile before starting the real singleton.
async function hostFixture() {
  for (let attempt = 1; ; attempt++) {
    const dir = fixture();
    try {
      const {address, port} = endpoint(dir);
      await new Promise((resolve, reject) => {
        const probe = net.createServer(socket => socket.destroy());
        probe.once('error', reject);
        probe.listen({host:address, port, exclusive:true}, () => probe.close(resolve));
      });
      return dir;
    } catch (error) {
      fs.rmSync(dir, {recursive:true, force:true});
      if (attempt >= 12 || error.syscall !== 'listen' || !['EACCES', 'EADDRINUSE'].includes(error.code)) throw error;
    }
  }
}

test('local host rejects missing credentials, browsers, wrong tokens and public addresses', () => {
  const token = 'f'.repeat(64), headers = { authorization: 'Bearer ' + token };
  assert.equal(authorize(token, '127.0.0.1', { headers }).ok, true);
  for (const [ip, h] of [['127.0.0.1', {}], ['127.0.0.1', { ...headers, origin: 'http://localhost' }], ['127.0.0.1', { authorization: 'Bearer bad' }], ['100.1.2.3', headers]])
    assert.equal(authorize(token, ip, { headers: h }).ok, false);
});

test('host owns a singleton endpoint and refuses unauthenticated or remote administrative methods', { timeout: 15000 }, async () => {
  const dir = await hostFixture(), runtime = new Runtime(dir), host = new LocalHost(dir);
  try {
    await runtime.start();
    await assert.rejects(new Runtime(dir).start(), /EADDRINUSE/);
    const bad = host.client({ headers: {} });
    try { await assert.rejects(bad.connect(), /refused/); } finally { bad.close(); }
    const browser = host.client({ headers: { Authorization: 'Bearer ' + host.endpoint.token, Origin: 'http://localhost' } });
    try { await assert.rejects(browser.connect(), /refused/); } finally { browser.close(); }
    const { DeviceServer } = require('../src/host/server');
    const { DeviceClient } = require('../src/main/devices');
    const server = new DeviceServer({ host: runtime.host, device: 'remote', tote: '0.5.0', authorize: async () => ({ ok: true, name: 'local' }) });
    await server.start({ bind: '127.0.0.1', port: 0 });
    const remote = new DeviceClient({ address: '127.0.0.1', port: Number(server.address.split(':').pop()), device: 'test' });
    try {
      await remote.connect();
      await host.addViewer({ id: 'local', servesWeb:true, send(event, request) {
        if (event === 'web:request') host.call('local:webReply','local', [{id:request.id, result:request.providerId}]);
      } });
      assert.equal(runtime.host.viewers.size, 2, 'local and tailnet viewer IDs must never collide');
      const catalog = await remote.call('web:providers', []);
      assert(catalog.some(p => p.id === 'dsh-local' && !p.url && !p.local));
      assert.equal(await remote.call('web:open', [{ wsId:'a', providerId:'dsh-local' }]), 'dsh-local');
      await assert.rejects(remote.call('local:stop', [{ force: true }]), /Not callable/);
      await assert.rejects(remote.call('local:queueUpgrade', ['a'.repeat(24)]), /Not callable/);
      await assert.rejects(remote.call('local:settings', [{}]), /Not callable/);
    } finally { remote.close(); await server.stop(); }
  } finally { host.close(); await runtime.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('local viewers attach while optional sharing setup is still pending', { timeout: 10000 }, async () => {
  const dir = await hostFixture(), runtime = new Runtime(dir), host = new LocalHost(dir);
  let release, entered = false;
  const pending = new Promise(resolve => { release = resolve; });
  runtime.applySettings = () => { entered = true; return pending; };
  const starting = runtime.start();
  try {
    await until(() => entered, 'sharing setup');
    assert.equal((await host.start()).pid, process.pid, 'desktop attaches to the initializing host');
    await host.addViewer({ id: 'early', send() {} });
    assert.equal((await host.call('workspaces:list', 'early')).active, 'a');
  } finally {
    release(); await starting;
    host.close(); await runtime.stop(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sharing recovers when Tailscale becomes ready and disabling sharing cancels retries', async t => {
  const dir = await hostFixture(), runtime = new Runtime(dir);
  const TS = require('../src/host/tailscale');
  const { DeviceServer } = require('../src/host/server');
  try {
    await runtime.start();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let ready = false;
    const ip = t.mock.method(TS, 'ip4', async () => {
      if (!ready) throw Error('no Tailscale IPv4 address');
      return '100.64.0.42';
    });
    const listen = t.mock.method(DeviceServer.prototype, 'start', async function ({ bind, port }) {
      this.address = bind + ':' + port;
    });
    const settings = runtime.localMethods()['local:settings'];
    const setSharing = enabled => settings(null, { ...runtime.cfg.getSettings(), shareDevice: enabled });
    const tick = async () => { t.mock.timers.tick(15000); await runtime.settingsQueue; };
    await setSharing(true);
    assert.match(runtime.shareError, /no Tailscale IPv4/);
    await tick();
    assert.equal(ip.mock.callCount(), 2);
    ready = true;
    await tick();
    assert.equal(runtime.sharing.address, '100.64.0.42:47821');
    assert.equal(runtime.shareError, null);
    await tick();
    assert.equal(ip.mock.callCount(), 3);
    assert.equal(listen.mock.callCount(), 1);

    await setSharing(false);
    ready = false;
    await setSharing(true);
    await setSharing(false);
    ready = true;
    await tick();
    assert.equal(ip.mock.callCount(), 4);
    assert.equal(runtime.sharing, null);
    assert.equal(runtime.shareError, null);
  } finally {
    t.mock.timers.reset();
    await runtime.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real PTY survives its starting process exiting and reconnect preserves shell state without replaying input', { timeout: 45000 }, async () => {
  const dir = await hostFixture(), host = new LocalHost(dir);
  let child;
  const marker = 'm' + Date.now();
  try {
    const script = `const {LocalHost}=require(${JSON.stringify(path.join(ROOT, 'src/main/localHost'))});
      (async()=>{const h=new LocalHost(${JSON.stringify(dir)}); await h.start();
      let received='';
      await h.addViewer({id:'first',send(event,payload){if(event==='pty:data'){received+=payload.data;h.ack('first',payload.delivery);}}});
      await h.call('pty:spawn','first',[{sid:'survivor',profileId:'probe',cols:91,rows:27}]);
      // ConPTY can be created before the shell accepts interactive input.
      if(process.platform==='win32'){
        const ready=Date.now()+10000;
        while(!received.includes('TOTE_READY')&&Date.now()<ready)await new Promise(r=>setTimeout(r,25));
        if(!received.includes('TOTE_READY'))throw Error('Shell startup marker did not appear');
      }
      await h.call('pty:write','first',[{id:'survivor',data:${JSON.stringify(process.platform === 'win32' ? `set TOTE_MARKER=${marker}\recho BEFORE-%TOTE_MARKER%\r` : `TOTE_MARKER='${marker}'; printf '\\nBEFORE-%s\\n' "$TOTE_MARKER"\r`)}}]);
      const deadline=Date.now()+15000;
      while(!received.includes(${JSON.stringify('BEFORE-' + marker)})&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
      if(!received.includes(${JSON.stringify('BEFORE-' + marker)}))throw Error('Shell did not establish fixture state');
      process.stdout.write('started\\n'); setInterval(()=>{},1000);})().catch(e=>{console.error(e);process.exit(1);});`;
    child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { errors += b; });
    // Accepted input is not proof that the shell has executed it. Establish the
    // state first, including cold shell startup, before killing its owner.
    await until(() => { if (child.exitCode !== null) throw Error(errors); return output.includes('started'); }, 'starting process', 30000);
    const status = await host.admin('local:status');
    child.kill('SIGKILL'); await new Promise(resolve => child.once('close', resolve)); child = null;
    assert.equal((await host.start()).pid, status.pid, 'reopen attaches to the same host');
    let received = '';
    await host.addViewer({ id: 'reopened', send(event, payload) {
      if (event === 'pty:data') { received += payload.data; host.ack('reopened', payload.delivery); }
    } });
    const attached = await host.call('pty:attach', 'reopened', ['survivor']);
    assert.equal(attached.alive, true); assert.equal(attached.cols, 91); assert.equal(attached.rows, 27);
    const query = process.platform === 'win32' ? "echo ALIVE-%TOTE_MARKER%\r" : "printf '\\nALIVE-%s\\n' \"$TOTE_MARKER\"\r";
    await host.call('pty:write', 'reopened', [{ id: 'survivor', data: query }]);
    await until(() => received.includes('ALIVE-' + marker), 'preserved environment');
    await assert.rejects(host.admin('local:stop'), /terminals are running/);
    await host.call('workspaces:setActive', 'reopened', ['b']);
    await host.addViewer({ id: 'second', send() {} });
    await host.call('workspaces:setActive', 'second', ['a']);
    assert.equal((await host.call('workspaces:list', 'reopened')).active, 'b');
    assert.equal((await host.call('workspaces:list', 'second')).active, 'a');
    // Drop a transport; the host process stays alive and the viewer returns to
    // its space. Input attempted while disconnected is refused, not queued.
    host.viewers.get('reopened').client.close();
    await assert.rejects(host.call('pty:write', 'reopened', [{ id: 'survivor', data: 'must not be sent' }]), /disconnected/);
    await until(() => host.viewers.get('reopened').up, 'automatic viewer reconnect');
    assert.equal((await host.call('workspaces:list', 'reopened')).active, 'b');
    assert.equal((await host.admin('local:status')).pid, status.pid);
    await host.admin('local:stop', [{ force: true }]);
    await until(async () => { try { await host.admin('local:status'); return false; } catch { return true; } }, 'explicit host stop');
  } finally {
    child?.kill('SIGKILL');
    await host.admin('local:stop', [{ force: true }]).catch(() => {});
    host.close();
    // Windows can retain the shell's working-directory handle briefly after
    // shutdown. Retry transient cleanup locks, but still fail if they persist.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('startup registration is opt-in and quotes platform paths without shell expansion', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-startup-'));
  const options = { executable: '/apps/Tote $name', entry: '/app/a&b.js', dataDir: '/home/a%test', home: dir, platform: 'linux', configHome: path.join(dir, 'config') };
  try {
    assert.equal(enabled(options), false);
    assert.equal(setEnabled(true, options), true);
    assert.match(fs.readFileSync(plan(options).file, 'utf8'), /\\\$name/);
    assert.equal(setEnabled(false, options), false);
    assert.match(plan({ ...options, platform: 'darwin' }).content, /a&amp;b.js/);
    const win = plan({ ...options, platform: 'win32' });
    assert(path.win32.isAbsolute(win.shell), 'login shortcut must target the actual PowerShell executable');
    assert.match(Buffer.from(win.command.split(' ').pop(), 'base64').toString('utf16le'), /& '\/apps\/Tote \$name'/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Windows shortcut creation reports a failed native write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-shortcut-'));
  const options = { platform:'win32', executable:process.execPath, entry:'entry.js', dataDir:dir, appData:dir,
    shortcuts:{writeShortcutLink:()=>false} };
  try {
    assert.throws(() => setEnabled(true,options), /Could not save/);
    assert.equal(enabled(options),false);
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});

test('Windows startup uses the complete command and rejects partial or mismatched shortcut data', () => {
  const { shortcutArgs } = require('../src/main/hostStartup');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-shortcut-'));
  const file = path.join(dir,'test.lnk');
  const args = '-EncodedCommand ' + 'A'.repeat(1024);
  const field = text => {
    const size = Buffer.alloc(2); size.writeUInt16LE(text.length);
    return Buffer.concat([size,Buffer.from(text,'utf16le')]);
  };
  const header = Buffer.alloc(0x4c), info = Buffer.alloc(0x1c);
  header.writeUInt32LE(header.length);
  header.writeUInt32LE(0xbf,0x14);
  info.writeUInt32LE(info.length);
  const bytes = Buffer.concat([header, Buffer.from([2,0,0,0]), info,
    field('Tote'),field('relative'),field('working'),field(args)]);
  try {
    fs.writeFileSync(file,bytes);
    assert.equal(shortcutArgs(file,args),args);
    assert.equal(shortcutArgs(file,args.slice(0,259)),args);
    assert.equal(shortcutArgs(file,args.slice(0,258)),null);
    assert.equal(shortcutArgs(file,'B'.repeat(259)),null);
    for (const length of [0,76,77,81,108,bytes.length-1]) {
      fs.writeFileSync(file,bytes.subarray(0,length));
      assert.equal(shortcutArgs(file,args.slice(0,259)),null);
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('Windows startup shortcut round-trips its target and arguments', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-shortcut-'));
  const env = { ...process.env, TOTE_SHORTCUT_FIXTURE:dir };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    require('node:child_process').execFileSync(require('electron'),
      [path.join(__dirname,'windows-shortcut-fixture.js'), '--user-data-dir=' + path.join(dir,'viewer')],
      { env, timeout:60000, windowsHide:true, stdio:'inherit' });
    assert.equal(fs.readFileSync(path.join(dir,'verified'),'utf8'),'ok');
  } finally { await fs.promises.rm(dir, { recursive:true, force:true, maxRetries:10, retryDelay:100 }); }
});

test('downloads stay pinned across workspace changes and missing destinations keep staged files', { timeout: 10000 }, async () => {
  const dir = await hostFixture(), runtime = new Runtime(dir), host = new LocalHost(dir);
  try {
    await runtime.start(); await host.addViewer({ id: 'viewer', send() {} });
    await host.call('local:focus', 'viewer');
    const destination = await host.call('local:download', 'viewer');
    await host.call('workspaces:setActive', 'viewer', ['b']);
    assert.equal(runtime.host.viewers.get(runtime.focusedViewer).wsId, 'b');
    const stage = path.join(dir, 'host-downloads'); fs.mkdirSync(stage);
    const file = path.join(stage, 'result.txt'); fs.writeFileSync(file, 'result');
    const landed = await host.admin('local:ingest', [{ wsId: destination.wsId, file, providerId: 'fixture' }]);
    assert.equal(landed.workspace, 'a');
    assert.equal(fs.readFileSync(path.join(dir, 'a/inbox/fixture/result.txt'), 'utf8'), 'result');
    assert.equal(fs.existsSync(file), false);
    fs.writeFileSync(file, 'second download');
    const duplicate = await host.admin('local:ingest', [{ wsId: 'a', file, providerId: 'fixture' }]);
    assert.match(duplicate.path, /result \(1\)\.txt$/);
    assert.equal(fs.readFileSync(landed.path, 'utf8'), 'result', 'downloads must not overwrite an earlier result');
    const outside = path.join(dir, 'outside.txt'); fs.writeFileSync(outside, 'untouched');
    await assert.rejects(host.admin('local:ingest', [{ wsId: 'a', file: outside, providerId: 'fixture' }]), /outside staging/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
    fs.writeFileSync(file, 'keep this');
    await host.call('workspaces:remove', 'viewer', ['a']);
    await assert.rejects(host.admin('local:ingest', [{ wsId: 'a', file, providerId: 'fixture' }]), /workspace was removed/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'keep this');
    await host.call('workspace:createFile', 'viewer', ['trash-me.txt']);
    await host.call('workspace:trash', 'viewer', ['trash-me.txt']);
    assert(fs.readdirSync(path.join(dir, 'b/.tote-trash')).some(name => name.endsWith('-trash-me.txt')));
    await assert.rejects(host.call('workspace:trash', 'viewer', ['']), /workspace root/);
    host.removeViewer('viewer');
    await until(() => !runtime.host.viewers.has(runtime.focusedViewer), 'viewer detach');
    assert.equal(runtime.focusedSpace, 'b', 'native downloads retain the last focused space after a window closes');
  } finally { host.close(); await runtime.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('packaged runtime is copied once and remains available after replacing desktop files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-runtime-copy-'));
  const source = path.join(dir, 'desktop'), dataDir = path.join(dir, 'profile');
  fs.mkdirSync(path.join(source, 'resources'), { recursive: true });
  const executable = path.join(source, 'tote'), appPath = path.join(source, 'resources/app.asar');
  fs.writeFileSync(executable, 'runtime'); fs.writeFileSync(appPath, 'old code');
  try {
    const options = { executable, appPath, dataDir, packaged: true, platform: 'linux' };
    const first = await installRuntime(options);
    assert.equal(fs.readFileSync(first.executable, 'utf8'), 'runtime');
    assert.deepEqual(await installRuntime(options), first);
    fs.writeFileSync(executable, 'new signed runtime');
    const runtimeOnly = await installRuntime(options);
    assert.notEqual(runtimeOnly.executable, first.executable, 'runtime or signature changes must not reuse an older copy');
    assert.equal(fs.readFileSync(first.executable, 'utf8'), 'runtime');
    fs.writeFileSync(appPath, 'new code');
    const second = await installRuntime(options);
    assert.notEqual(second.entry, first.entry);
    fs.rmSync(source, { recursive: true });
    assert.equal(fs.readFileSync(first.entry.split(path.sep + 'src' + path.sep)[0], 'utf8'), 'old code');
    assert.equal(fs.readFileSync(second.entry.split(path.sep + 'src' + path.sep)[0], 'utf8'), 'new code');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('only a completed newer compatible sibling runtime can be queued', () => {
  const { successorRuntime } = require('../src/main/hostInstall');
  const dataDir = fixture();
  const active = 'a'.repeat(24), id = 'b'.repeat(24);
  const cache = path.join(dataDir,'host-runtimes');
  const files = runtime => ({
    executable:path.join(cache, runtime, 'app', 'tote'),
    entry:path.join(cache, runtime, 'app', 'resources', 'app.asar', 'src', 'host', 'daemon.js'),
  });
  const options = {dataDir, ...files(active), current:'0.5.12', protocol:1, id};
  try {
    const next = files(id);
    fs.mkdirSync(path.dirname(next.entry), {recursive:true});
    fs.writeFileSync(next.executable, '', {mode:0o700});
    fs.writeFileSync(next.entry, '');
    const release = path.resolve(path.dirname(next.entry),'../../release.json');
    fs.writeFileSync(release, JSON.stringify({version:'0.5.13',protocol:1}));
    assert.throws(() => successorRuntime(options), /complete/);
    fs.writeFileSync(path.join(cache,id,'complete'),id);
    assert.deepEqual(successorRuntime(options), {...next,version:'0.5.13'});
    assert.throws(() => successorRuntime({...options,id:'../other'}), /installed/);
    for (const change of [{version:'0.5.12',protocol:1},{version:'0.5.11',protocol:1},{version:'0.5.13',protocol:2}]) {
      fs.writeFileSync(release, JSON.stringify(change));
      assert.throws(() => successorRuntime(options), /newer compatible/);
    }
  } finally { fs.rmSync(dataDir,{recursive:true,force:true}); }
});

test('queued host handoff waits for the last PTY and finishes with its viewer closed', {timeout:30000}, async () => {
  const dir = await hostFixture();
  const runtime = new Runtime(dir), host = new LocalHost(dir);
  try {
    await runtime.start();
    runtime.successor = { executable:process.execPath, entry:path.join(ROOT,'src/host/daemon.js') };
    await host.addViewer({id:'test', send(event,payload) {
      if (event === 'pty:data') host.ack('test',payload.delivery);
    }});
    await host.call('pty:spawn','test',[{sid:'working', profileId:'probe', cols:80, rows:24}]);
    await runtime.adoptWhenIdle();
    assert.equal(runtime.stopping,false);
    host.removeViewer('test');
    await runtime.adoptWhenIdle();
    assert.equal(runtime.stopping,false,'closing a viewer leaves its terminal alive');
    runtime.host.sessions.kill('working');
    await runtime.adoptWhenIdle();
    const next = await host.admin('local:status');
    assert.notEqual(next.pid,process.pid);
    assert.equal(next.terminals,0);
  } finally {
    await runtime.stop();
    await host.admin('local:stop',[{force:true}]).catch(()=>{});
    host.close();
    await pause(250);
    await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});

test('sign-in updates follow the installed runtime while respecting disabled and other-profile entries', () => {
  const dir = fixture();
  const options = id => {
    const tree = path.posix.join('/tote/profile', 'host-runtimes', id.repeat(24), 'app');
    return {executable:path.posix.join(tree,'tote'),entry:path.posix.join(tree,'src/host/daemon.js'),
      dataDir:dir, platform:'linux',configHome:dir};
  };
  const { refreshEnabled } = require('../src/main/hostStartup');
  const old = options('a'), next = options('b');
  try {
    refreshEnabled(next);
    assert(!enabled(next));
    setEnabled(true,old);
    refreshEnabled({...next,dataDir:path.join(dir,'other')});
    assert.equal(fs.readFileSync(plan(old).file,'utf8'),plan(old).content);
    refreshEnabled(next);
    assert.equal(fs.readFileSync(plan(next).file,'utf8'),plan(next).content);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
