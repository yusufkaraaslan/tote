const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const U = require('../src/shared/updates');
const { SelfUpdater, allowedURL, download, replaceAppImage } = require('../src/main/selfUpdate');
const { createGuard } = require('../src/main/updateGuard');
const { signatureInput, signatureFile, projectKey, verifyManifest } = require('../src/main/releaseSignature');
const { publicKey:signingKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength:2048 });
function signed(bytes) {
  return crypto.sign('sha256', signatureInput(bytes), { key:privateKey,
    padding:crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength:crypto.constants.RSA_PSS_SALTLEN_DIGEST });
}
function fixtureDownload(url, options, m) {
  const bytes = Buffer.from(JSON.stringify(m));
  const data = url.endsWith(signatureFile) ? signed(bytes) : url.endsWith('.json') ? bytes : payload;
  return download(url, { ...options, get:async () => Readable.from([data]) });
}
const payload = Buffer.from('fixture executable — never launched');
const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
const manifest = () => ({ updateSchema:1, signed:true, version:'0.6.0', protocol:1, releasePlatforms:['linux','android'], androidVersionCode:12, androidMinSdkVersion:33,
  files:[{name:'Tote-0.6.0-linux-x86_64.AppImage',platform:'linux',size:payload.length,sha256}] });
const policy = { current:'0.5.0',latest:'0.6.0',platform:'linux',arch:'x64',protocol:1 };
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'tote-updater-'))), target = path.join(root,'Tote.AppImage');
  fs.writeFileSync(target,'old executable', {mode:0o700});
  const fetch = (url, options) => fixtureDownload(url, options, manifest());
  const updater = new SelfUpdater({dir:path.join(root,'cache'),target,...policy,signingKey,check:async()=>({available:true,latest:'0.6.0'}),fetch});
  return { root,target,updater,close:()=>fs.rmSync(root,{recursive:true,force:true}) };
}
test('manifest pins exact version, protocol, production status, architecture, size and digest', () => {
  assert.equal(U.artifact(manifest(),policy).url,U.RELEASES+'/download/v0.6.0/Tote-0.6.0-linux-x86_64.AppImage');
  for (const change of [{signed:false},{signed:'true'},{updateSchema:0},{protocol:2},{version:'0.7.0'},{releasePlatforms:[]},{files:[]},{files:[...manifest().files,...manifest().files]}])
    assert.throws(()=>U.artifact({...manifest(),...change},policy));
  for (const change of [{size:0},{size:2**31},{size:'42'},{sha256:'g'.repeat(64)},{name:'../../evil.AppImage'}])
    assert.throws(()=>U.artifact({...manifest(),files:[{...manifest().files[0],...change}]},policy));
  for (const change of [{current:'0.6.0'},{current:'0.7.0'},{arch:'arm64'},{platform:'win32'}]) assert.throws(()=>U.artifact(manifest(),{...policy,...change}));
});
test('downloads allow only fixed publisher HTTPS redirects and stop at the declared size', async () => {
  for (const url of ['http://github.com/yusufkaraaslan/tote/releases/download/x','https://github.com/other/repo/releases/download/x','https://evil.invalid/file','https://release-assets.githubusercontent.com.evil.invalid/f','https://u:p@release-assets.githubusercontent.com/f','https://release-assets.githubusercontent.com:444/f']) assert.throws(()=>allowedURL(url));
  allowedURL('https://release-assets.githubusercontent.com/f?token=temporary');
  await assert.rejects(download(U.assetURL('0.6.0','file'),{limit:2,get:async()=>Readable.from([payload])}),/size/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(download(U.assetURL('0.6.0','file'),{limit:100,signal:controller.signal,get:async()=>Readable.from([payload])}),/abort/i);
});
test('download refreshes an earlier cached no-update result', async () => {
  const f = fixture();
  try {
    let latest = '0.5.0';
    f.updater.check = require('../src/main/updates').checker(async () => ({tag_name:'v'+latest,draft:false,prerelease:false}), () => 100);
    assert.equal((await f.updater.check('0.5.0')).available, false);
    latest = '0.6.0';
    assert.equal((await f.updater.start()).phase, 'ready');
  } finally { f.close(); }
});
test('verified download survives restart; install atomically replaces and retains an executable recovery copy', {skip:process.platform!=='linux'}, async () => {
  const f = fixture();
  try {
    assert.equal((await f.updater.start()).phase,'ready');
    f.updater.state = {phase:'idle'};
    assert.equal((await f.updater.restore()).phase,'ready');
    let released = false, launched = false;
    const result = await f.updater.install(async()=>()=>{released=true;},async target=>{assert.equal(target,f.target);launched=true;});
    assert.equal(result.phase,'installed');assert(released && launched);
    assert.deepEqual(fs.readFileSync(f.target),payload); assert.equal(fs.readFileSync(result.backup,'utf8'),'old executable');
    assert(fs.statSync(f.target).mode & 0o100);
  } finally { f.close(); }
});
test('tampering, denied guard, and cancellation never replace the installed app', async () => {
  const f = fixture();
  try {
    await f.updater.start();
    assert.deepEqual(await f.updater.install(async()=>null,()=>assert.fail('must not launch')),{canceled:true});
    fs.writeFileSync(path.join(f.updater.dir,'artifact'),'tampered');
    await assert.rejects(f.updater.install(()=>assert.fail('verify first'),()=>assert.fail()),/size|checksum/);
    assert.equal(fs.readFileSync(f.target,'utf8'),'old executable');
    f.updater.fetch = async (_url,{signal}) => new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('abort')),{once:true}));
    const pending = f.updater.start(); await new Promise(resolve=>setImmediate(resolve));f.updater.cancel();
    await assert.rejects(pending,/canceled/); assert(!fs.existsSync(path.join(f.updater.dir,'partial')));
    assert.equal(fs.readFileSync(f.target,'utf8'),'old executable');
  } finally { f.close(); }
});
test('failed final guard or destination race retains original executable', {skip:process.platform!=='linux'}, async () => {
  const f = fixture();
  try {
    await f.updater.start();
    await assert.rejects(replaceAppImage(f.target,path.join(f.updater.dir,'artifact'),manifest().files[0],()=>{throw Error('window navigated');}),/navigated/);
    assert.equal(fs.readFileSync(f.target,'utf8'),'old executable');
    assert.deepEqual(fs.readdirSync(f.root).sort(),['Tote.AppImage','cache']);
    fs.symlinkSync(f.target,path.join(f.root,'linked.AppImage'));
    await assert.rejects(replaceAppImage(path.join(f.root,'linked.AppImage'),path.join(f.updater.dir,'artifact'),manifest().files[0]),/regular/);
  } finally { f.close(); }
});
function guardFixture(clean = true, timeout = 100) {
  const ipcMain = new EventEmitter(), events = [];
  const windows = [1,2].map(id=>{
    const wc = new EventEmitter();wc.id=id;
    wc.send=(name,data)=>{events.push({id,...data}); if (!data.release && clean !== null) queueMicrotask(()=>ipcMain.emit('updates:guardReply',{sender:wc},data.token,clean || id===1));};
    return {webContents:wc,isDestroyed:()=>false};
  });
  const guard = createGuard({onReply:callback=>ipcMain.on('updates:guardReply',callback),windows:()=>windows,confirm:async()=>true,timeout});
  return {guard,windows,events,ipcMain};
}
test('all viewers must acknowledge clean state; dirty or unresponsive viewers unlock and refuse', async () => {
  for (const clean of [false,null]) {
    const f = guardFixture(clean,10);
    await assert.rejects(f.guard(),/Save documents|did not respond/);
    assert.equal(f.events.filter(e=>e.release).length,2);
  }
  const f = guardFixture(), release = await f.guard();
  release.assert();f.windows[1].webContents.emit('did-start-navigation');assert.throws(release.assert,/windows changed/);release();
  assert.equal(f.events.filter(e=>e.release).length,2);
});
test('explicit host upgrade defers live agents, refuses a late agent and adopts only an idle runtime', async () => {
  const {upgradeHost}=require('../src/main/updates');
  let stops=0, starts=0, confirmations=0;
  const confirm=async()=>{confirmations++;return true;};
  const host={admin:async()=>({version:'0.4.0',terminals:2}),start:async()=>{starts++;return {version:'0.5.0'};}};
  host.withAdmin = action => action({call:(...args) => host.admin(...args)});
  assert.deepEqual(await upgradeHost({host,current:'0.5.0',confirm}),{deferred:true,activeTerminals:2});
  assert.equal(confirmations,0);
  host.admin=async(name,args)=>{
    if(name==='local:status')return {version:'0.4.0',terminals:0};
    assert.equal(args[0].force,false);stops++;throw Error('1 terminals are running');
  };
  await assert.rejects(upgradeHost({host,current:'0.5.0',confirm}),/terminals/);assert.equal(starts,0);
  let status=0;
  host.admin=async(name,args)=>{
    if(name==='local:stop'){assert.equal(args[0].force,false);stops++;return {stopping:true};}
    if(status++===0)return {version:'0.4.0',terminals:0};
    if(status===2)return {stopping:true};
    throw Error('connect ECONNREFUSED');
  };
  assert((await upgradeHost({host,current:'0.5.0',confirm,pause:async()=>{}})).upgraded);
  assert.equal(starts,1);assert.equal(stops,2);
  host.admin=async()=>({version:'0.6.0',terminals:0});
  assert((await upgradeHost({host,current:'0.5.0',confirm})).unchanged);
  assert.equal(starts,1);
});
test('relaunch failure retains installed executable and tells the user where recovery was kept', {skip:process.platform!=='linux'}, async () => {
  const f=fixture();
  try {
    await f.updater.start();
    await assert.rejects(f.updater.install(async()=>()=>{},()=>{throw Error('launcher unavailable');}),/update is installed.*Recovery copy/);
    assert.deepEqual(fs.readFileSync(f.target),payload);
    assert.equal(fs.readFileSync(f.updater.state.backup,'utf8'),'old executable');
  } finally { f.close(); }
});
test('updater selects the exact AppImage architecture names produced by electron-builder', () => {
  const {Arch,getArtifactArchName}=require('builder-util');
  for(const arch of ['x64','arm64']) {
    const name=`Tote-0.6.0-linux-${getArtifactArchName(Arch[arch],'AppImage')}.AppImage`;
    const m=manifest();m.files[0].name=name;
    assert.equal(U.artifact(m,{...policy,arch}).name,name);
  }
});

test('automatic checks stage once and apply offline on the next launch of the same AppImage', {skip:process.platform!=='linux'}, async () => {
  const f = fixture();
  const launch = target => assert.equal(target, f.target);
  try {
    let fetches = 0;
    const fetch = f.updater.fetch;
    f.updater.fetch = (...args) => { fetches++; return fetch(...args); };
    await f.updater.checkAutomatically();
    await f.updater.checkAutomatically();
    assert.equal(fetches, 3, 'one manifest, one signature and one package');
    assert.equal(f.updater.status().phase, 'ready');
    assert.equal(fs.readFileSync(f.target, 'utf8'), 'old executable');

    const reopen = target => new SelfUpdater({ ...policy, signingKey, target, dir:f.updater.dir,
      check:() => assert.fail('next-launch install must work offline') });
    const other = path.join(f.root, 'other.AppImage');
    fs.copyFileSync(f.target, other);
    assert.equal(await reopen(other).installOnLaunch(launch), false);
    assert.equal(await reopen(f.target).installOnLaunch(launch), true);
    assert.deepEqual(fs.readFileSync(f.target), payload);
    const installed = reopen(f.target);
    installed.current = manifest().version;
    assert.equal(await installed.installOnLaunch(launch), false, 'no relaunch loop');
    const backupDir = fs.readdirSync(f.root).find(name => name.startsWith('.tote-update-'));
    const backup = reopen(path.join(f.root, backupDir, 'previous.AppImage'));
    await backup.checkAutomatically();
    assert.equal(backup.automatic(), false);
  } finally { f.close(); }
});

test('automatic checks recover from offline and damaged staging without touching the installed executable', async () => {
  const f = fixture();
  try {
    const check = f.updater.check;
    f.updater.check = async () => { throw Error('offline'); };
    await f.updater.checkAutomatically();
    assert.equal(f.updater.status().message, 'offline');
    f.updater.check = check;
    await f.updater.checkAutomatically();
    fs.writeFileSync(path.join(f.updater.dir,'artifact'), 'broken');
    await assert.rejects(f.updater.installOnLaunch(() => assert.fail()), /size|checksum/);
    assert.equal(fs.readFileSync(f.target,'utf8'), 'old executable');
    f.updater.target = null;
    f.updater.check = () => assert.fail('unsupported package must not poll');
    await f.updater.checkAutomatically();
    assert.equal(await f.updater.installOnLaunch(() => assert.fail()), false);
  } finally { f.close(); }
});

test('new host owns a queued upgrade with live sessions and a stopped host stays stopped', async () => {
  const { upgradeHost } = require('../src/main/updates');
  const calls = [];
  const status = { version:'0.5.12', terminals:3, idleUpgrade:true };
  const host = {admin:async (name, args) => {
    calls.push([name, args]);
    if (name === 'local:status') return status;
    assert.equal(name, 'local:queueUpgrade');
    return {queued:true};
  }};
  const options = {host, current:'0.5.13', runtimeId:'d'.repeat(24), confirm:() => assert.fail()};
  host.withAdmin = action => action({call:(...args) => host.admin(...args)});
  assert.deepEqual(await upgradeHost(options), {queued:true});
  assert.deepEqual(calls.pop(), ['local:queueUpgrade', [options.runtimeId]]);
  status.stopping = true;
  assert.deepEqual(await upgradeHost(options), {unchanged:true});
});

test('daily app checks survive restarts, catch up after sleep, and reschedule when changed', t => {
  const { UpdateSchedule } = require('../src/main/updateSchedule');
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 * hour });
  let preference = { intervalHours: 6, lastCheckedAt: 0 }, checks = 0;
  const store = { read: () => preference, write: (_, value) => { preference = value; } };
  const schedule = () => new UpdateSchedule(store, async () => { checks++; });
  let updater = schedule();
  updater.start();
  assert.equal(checks, 1);
  updater.setIntervalHours(24);
  assert.throws(() => updater.setIntervalHours('24'));
  t.mock.timers.tick(10 * hour);
  updater.stop();
  updater = schedule();
  updater.start();
  assert.equal(checks, 1);
  t.mock.timers.tick(14 * hour);
  assert.equal(checks, 2);
  t.mock.timers.setTime(Date.now() + 49 * hour);
  updater.refresh();
  updater.refresh();
  assert.equal(checks, 3);
  t.mock.timers.tick(7 * hour);
  updater.setIntervalHours(6);
  assert.equal(checks, 4);
  t.mock.timers.tick(6 * hour);
  assert.equal(checks, 5);
  updater.stop();
  updater = schedule();
  updater.start();
  assert.equal(checks, 6, 'six-hour schedule still checks on startup');
  updater.setIntervalHours(24);
  t.mock.timers.setTime(Date.now() - hour);
  updater.refresh();
  assert.equal(checks, 7, 'a backwards clock does not postpone updates');
  updater.stop();
  t.mock.timers.tick(50 * hour);
  assert.equal(checks, 7);
});

test('Mac uses a matching release ZIP and hands only the reverified local file to the native installer', async () => {
  const f = fixture(), updater = f.updater;
  const mac = manifest();
  mac.releasePlatforms.push('darwin');
  for (const arch of ['arm64','x64']) {
    mac.files.push({ name:U.macArchiveName(mac.version,arch), platform:'darwin', size:payload.length, sha256 });
  }
  try {
    updater.platform = 'darwin';
    updater.target = path.join(f.root,'Applications','Tote.app');
    assert.equal(updater.automatic(), false);
    for (const arch of ['arm64','x64']) {
      updater.arch = arch;
      updater.fetch = (url, options) => {
        const metadata = url.endsWith('release-manifest.json') || url.endsWith(signatureFile);
        if (!metadata) assert.equal(url,U.assetURL(mac.version,U.macArchiveName(mac.version,arch)));
        return fixtureDownload(url, options, mac);
      };
      await updater.start();
      updater.state = { phase:'idle' };
      assert.equal((await updater.restore()).phase,'ready');
      assert.deepEqual(await updater.install(async()=>null),{canceled:true});
      updater.installMac = async (file, artifact, assertGuard) => {
        const native = new EventEmitter(), app = new EventEmitter();
        native.setFeedURL = ({url}) => {
          const feed = JSON.parse(fs.readFileSync(new URL(url),'utf8'));
          assert.deepEqual(fs.readFileSync(new URL(feed.url)),payload);
          assert.equal(feed.sha256,sha256);
          assert.equal(feed.size,payload.length);
        };
        native.checkForUpdates = () => native.emit('update-downloaded');
        native.quitAndInstall = () => app.emit('quit');
        await require('../src/main/macUpdate').installMacUpdate({file,artifact,assertGuard,app,native});
      };
      let checks = 0;
      const unlock = () => {};
      unlock.assert = () => { checks++; };
      assert.equal((await updater.install(async()=>unlock)).phase,'installed');
      assert.equal(checks,2);
      fs.writeFileSync(path.join(updater.dir,'artifact'),'damaged');
      await assert.rejects(updater.install(()=>assert.fail()),/size|checksum/);
    }
    updater.target = null;
    assert.equal(updater.support().supported,false);
    assert.throws(()=>U.artifact(mac,{...policy,platform:'darwin',arch:'ia32'}));
  } finally { f.close(); }
});

test('a native Mac signature failure allows a retry and a changed window blocks immediate relaunch', async () => {
  const f = fixture(), native = new EventEmitter(), app = new EventEmitter();
  try {
    const options = {file:f.target,artifact:manifest().files[0],native,app,assertGuard:()=>{}};
    const install = () => require('../src/main/macUpdate').installMacUpdate(options);
    native.setFeedURL = () => {};
    native.quitAndInstall = () => assert.fail('must keep the viewer open');
    native.checkForUpdates = () => native.emit('error',Error('Invalid signature'));
    await assert.rejects(install(),/Invalid signature/);
    let checks = 0;
    options.assertGuard = () => { if (++checks === 2) throw Error('window changed'); };
    native.checkForUpdates = () => native.emit('update-downloaded');
    await assert.rejects(install(),/window changed/);
    assert.equal(native.listenerCount('error'),0);
    assert.equal(app.listenerCount('quit'),0);
  } finally { f.close(); }
});

test('the pinned key, exact manifest bytes and signing context are required before downloading a package', async t => {
  const f = fixture();
  t.after(f.close);
  const fetch = f.updater.fetch;
  const bytes = Buffer.from(JSON.stringify(manifest()));
  const proof = signed(bytes);
  assert.equal(projectKey.asymmetricKeyType, 'rsa');
  assert(projectKey.asymmetricKeyDetails.modulusLength >= 3072);
  assert.throws(() => verifyManifest(bytes, proof), /signature/);
  assert.throws(() => verifyManifest(Buffer.concat([bytes,Buffer.from('\n')]), proof, signingKey), /signature/);
  assert.throws(() => verifyManifest(bytes, crypto.sign('sha256', bytes, { key:privateKey,
    padding:crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength:crypto.constants.RSA_PSS_SALTLEN_DIGEST }), signingKey), /signature/);

  for (const fault of ['truncated','oversized','missing','different manifest','wrong publisher']) {
    const urls = [];
    f.updater.signingKey = fault === 'wrong publisher' ? projectKey : signingKey;
    f.updater.fetch = async (url, options) => {
      urls.push(url);
      if (!url.endsWith(signatureFile)) return fetch(url, options);
      if (fault === 'missing') throw Error('missing signature');
      if (fault === 'different manifest') return fixtureDownload(url, options, { ...manifest(), extra:true });
      if (fault === 'oversized') return download(url, { ...options, get:async () => Readable.from([Buffer.alloc(1025)]) });
      return { bytes:fault === 'truncated' ? proof.subarray(1) : proof };
    };
    await assert.rejects(f.updater.start(), /signature|size/);
    assert.deepEqual(urls, ['release-manifest.json',signatureFile].map(name => U.assetURL('0.6.0',name)));
    assert(!fs.existsSync(path.join(f.updater.dir, 'artifact')));
  }
});

test('offline install rejects unsigned legacy data and a replaced cache, including a replacement digest', async t => {
  const f = fixture();
  t.after(f.close);
  await f.updater.start();
  const metadata = path.join(f.updater.dir, 'manifest.json');
  const saved = JSON.parse(fs.readFileSync(metadata,'utf8'));
  const replacement = Buffer.from('different package');
  const modified = manifest();
  modified.files[0].sha256 = crypto.createHash('sha256').update(replacement).digest('hex');
  modified.files[0].size = replacement.length;
  fs.writeFileSync(path.join(f.updater.dir, 'artifact'), replacement);
  for (const value of [{ ...modified, downloadedFor:saved.downloadedFor },
    { ...saved, signature:'' }, { ...saved, manifest:Buffer.from(JSON.stringify(modified)).toString('base64') }]) {
    fs.writeFileSync(metadata, JSON.stringify(value));
    assert.equal(await f.updater.installOnLaunch(() => assert.fail('unsafe relaunch')), false);
    assert.equal((await f.updater.restore()).phase,'idle');
    await assert.rejects(f.updater.install(() => assert.fail('must verify first')), /signature/);
    assert.equal(fs.readFileSync(f.target, 'utf8'), 'old executable');
  }
});

test('assembly signs only production artifacts with the expected project identity', { skip:process.platform !== 'linux' }, t => {
  const { execFileSync } = require('node:child_process');
  const { signManifest, checkFiles } = require('./sign-release-manifest');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-disposable-key-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const openssl = args => execFileSync('openssl', args, { cwd:root, stdio:'pipe' });
  openssl(['req','-x509','-newkey','rsa:2048','-noenc','-days','1','-subj','/CN=Tote disposable fixture',
    '-keyout','fixture.key','-out','fixture.crt']);
  const password = crypto.randomUUID();
  const key = new crypto.X509Certificate(fs.readFileSync(path.join(root,'fixture.crt'))).publicKey;
  const m = manifest();
  const bytes = Buffer.from(JSON.stringify(m));
  const release = { ...m };
  const file = path.join(root, m.files[0].name);
  const checksums = path.join(root, 'SHA256SUMS');
  fs.writeFileSync(file, payload);
  fs.writeFileSync(checksums, `${sha256}  ${m.files[0].name}\n`);
  checkFiles(root, m);
  fs.writeFileSync(checksums, 'unexpected');
  assert.throws(() => checkFiles(root, m), /Checksums differ/);
  fs.writeFileSync(file, Buffer.alloc(payload.length));
  assert.throws(() => checkFiles(root, m), /Package differs/);
  for (const args of [[], ['-keypbe','PBE-SHA1-3DES','-certpbe','PBE-SHA1-3DES','-macalg','sha1']]) {
    const pkcs12 = openssl(['pkcs12','-export','-inkey','fixture.key','-in','fixture.crt','-passout','pass:'+password,...args]);
    const options = { key, pkcs12, password, release };
    assert.deepEqual(verifyManifest(bytes, signManifest(bytes, options), key), m);
    assert.throws(() => signManifest(bytes, { ...options,key:projectKey }), /signature/);
    assert.throws(() => signManifest(bytes, { ...options,password:'incorrect' }),
      error => /signing failed/.test(error.message) && !error.message.includes(password));
    assert.throws(() => signManifest(Buffer.from(JSON.stringify({ ...m, signed:false })), options), /unexpected/);
    assert.throws(() => signManifest(Buffer.from(JSON.stringify({ ...m, files:[] })), options), /package/);
  }
});
