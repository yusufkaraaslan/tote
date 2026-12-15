// Viewer-only updater. Never stops or replaces the independently copied host.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const U = require('../shared/updates');
const { checker } = require('./updates');
const { projectKey, manifestLimit, signatureLimit, signatureFile, verifyManifest } = require('./releaseSignature');

function allowedURL(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash ||
      !(u.hostname === 'release-assets.githubusercontent.com' ||
        (u.hostname === 'github.com' && u.pathname.startsWith('/yusufkaraaslan/tote/releases/download/'))))
    throw Error('Update redirect left the release publisher.');
  return u;
}
async function response(url, signal, redirects = 0, request = https.get) {
  allowedURL(url);
  return new Promise((resolve, reject) => {
    const req = request(url, { signal, headers: { 'User-Agent':'Tote-updater', 'Accept-Encoding':'identity' } }, res => {
      if ([301,302,303,307,308].includes(res.statusCode)) {
        res.resume();
        if (redirects >= 3 || !res.headers.location) return reject(Error('Too many update redirects.'));
        try { resolve(response(new URL(res.headers.location, url).href, signal, redirects + 1, request)); }
        catch (error) { reject(error); }
      } else if (res.statusCode !== 200 || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.resume(); reject(Error('Update download is unavailable. Try again later.'));
      } else resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(Error('Update download stalled.')));
    req.on('error', reject);
  });
}
async function download(url, { file, limit, signal, progress = () => {}, get = response }) {
  const res = await get(url, signal);
  let size = 0;
  const hash = crypto.createHash('sha256'), chunks = [];
  const meter = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length;
    if (size > limit) return callback(Error('Update exceeds its declared size.'));
    hash.update(chunk); progress(size); callback(null, chunk);
  } });
  if (file) await pipeline(res, meter, fs.createWriteStream(file, { flags:'wx', mode:0o600 }), { signal });
  else {
    await pipeline(res, meter, async source => { for await (const chunk of source) chunks.push(chunk); }, { signal });
  }
  return { size, sha256:hash.digest('hex'), bytes:file ? undefined : Buffer.concat(chunks) };
}
async function verify(file, artifact) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size !== artifact.size) throw Error('Update size changed. Download again.');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== artifact.sha256) throw Error('Update checksum failed. Download again.');
}
function appImageTarget(file) {
  if (!file || !path.isAbsolute(file)) throw Error('In-app installation currently supports Linux AppImage. Use the release page or your Linux package manager for this installation.');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || fs.realpathSync(file) !== path.resolve(file) || stat.nlink !== 1) throw Error('The AppImage must be a regular file, without links.');
  fs.accessSync(file, fs.constants.W_OK);
  fs.accessSync(path.dirname(file), fs.constants.W_OK);
  return stat;
}
// Electron's relaunch helper can disappear with the old AppImage mount.
// A system shell survives the unmount and waits for the viewer's pipe to
// close at exit. The executable and arguments are passed verbatim as argv.
async function relaunchAppImage(target, args) {
  const child = require('node:child_process').spawn('/bin/sh',
    ['-c', 'read -r ignored; exec "$@" </dev/null', 'tote-update', target, ...args],
    { detached:true, stdio:['pipe', 'ignore', 'ignore'] });
  await require('node:events').once(child, 'spawn');
  child.unref();
}
// Atomic replacement on the destination filesystem. The prior executable is
// retained in an exclusive recovery directory; no old backup is overwritten.
async function replaceAppImage(target, staged, artifact, assertGuard = () => {}) {
  const original = appImageTarget(target);
  await verify(staged, artifact);
  const dir = fs.mkdtempSync(path.join(path.dirname(target), '.tote-update-'));
  fs.chmodSync(dir, 0o700);
  const next = path.join(dir, 'next.AppImage'), backup = path.join(dir, 'previous.AppImage');
  let replaced = false;
  try {
    await fs.promises.copyFile(staged, next, fs.constants.COPYFILE_EXCL);
    await verify(next, artifact);
    fs.chmodSync(next, original.mode & 0o777 | 0o100);
    const fd = fs.openSync(next, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    await fs.promises.copyFile(target, backup, fs.constants.COPYFILE_EXCL);
    const old = fs.openSync(backup, 'r'); try { fs.fsyncSync(old); } finally { fs.closeSync(old); }
    const recovery = fs.openSync(dir, 'r'); try { fs.fsyncSync(recovery); } finally { fs.closeSync(recovery); }
    const current = appImageTarget(target);
    if (current.ino !== original.ino || current.dev !== original.dev || current.size !== original.size || current.mtimeMs !== original.mtimeMs)
      throw Error('The installed AppImage changed. Restart Tote and check again.');
    assertGuard();
    fs.renameSync(next, target); replaced = true;
    const parent = fs.openSync(path.dirname(target), 'r'); try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    return { backup };
  } finally {
    // Once replaced, keep recovery even if directory fsync failed.
    if (!replaced) fs.rmSync(dir, { recursive:true, force:true });
  }
}
class SelfUpdater {
  constructor({ dir, current, protocol, arch = process.arch, platform = 'linux', installMac, target, check = checker(), fetch = download, signingKey = projectKey }) {
    this.signingKey = signingKey;
    Object.assign(this, { dir, current, protocol, arch, platform, installMac, target, check, fetch });
    this.state = { phase:'idle' }; this.busy = false;
  }
  support() {
    if (this.platform === 'darwin') {
      return this.target && U.macArchiveName(this.current, this.arch) ? { supported:true }
        : { supported:false, reason:'In-app updates require the signed Mac release in an Applications folder.' };
    }
    try { appImageTarget(this.target); return { supported:true }; }
    catch (error) { return { supported:false, reason:error.message }; }
  }
  status() {
    const support = this.support();
    return { ...this.state, ...support, automatic:this.automatic(support) };
  }
  automatic(support = this.support()) {
    return this.platform === 'linux' && support.supported && !path.basename(path.dirname(this.target)).startsWith('.tote-update-');
  }
  async metadata() {
    const metadata = path.join(this.dir,'manifest.json');
    const stat = await fs.promises.lstat(metadata);
    if (!stat.isFile() || stat.size > 100 * 1024) throw Error('Invalid saved update metadata.');
    const saved = JSON.parse(await fs.promises.readFile(metadata, 'utf8'));
    // A preview, a legacy unsigned cache or an edited manifest is never enough
    // to launch a package, even if its local checksum was changed to match.
    const decode = value => {
      if (typeof value === 'string') {
        const bytes = Buffer.from(value, 'base64');
        if (bytes.toString('base64') === value) return bytes;
      }
      throw Error('Update signature missing or damaged. Download again.');
    };
    const m = verifyManifest(decode(saved.manifest), decode(saved.signature), this.signingKey);
    const a = U.artifact(m, { current:this.current, latest:m.version, platform:this.platform, arch:this.arch, protocol:this.protocol });
    return { manifest:{ ...m, downloadedFor:saved.downloadedFor }, artifact:a };
  }
  async prepared() {
    const saved = await this.metadata();
    await verify(path.join(this.dir,'artifact'), saved.artifact);
    return saved;
  }
  async restore() {
    if (this.busy) return this.status();
    const previous = this.state;
    try { const p = await this.prepared(); if (!this.busy && this.state === previous) this.state = { phase:'ready', version:p.manifest.version }; }
    catch { if (!this.busy && this.state === previous && this.state.phase === 'ready') this.state = { phase:'idle' }; }
    return this.status();
  }
  // Only a download staged by this installation can trigger an unattended
  // relaunch. The next check can refresh a legacy or damaged download.
  async installOnLaunch(relaunch) {
    if (!this.automatic()) return false;
    const matches = m => m.downloadedFor?.target === this.target && m.downloadedFor.version === this.current;
    let saved;
    try { saved = await this.metadata(); } catch { return false; }
    if (!matches(saved.manifest)) return false;
    const result = await this.install(m => matches(m) ? () => {} : null, relaunch);
    return result.phase === 'installed';
  }
  async checkAutomatically() {
    if (!this.automatic() || this.busy || ['ready','installed'].includes(this.state.phase)) return;
    const previous = this.state;
    try {
      const release = await this.check(this.current, { fresh:true });
      if (this.busy || this.state !== previous) return;
      if (release.available) await this.start(release);
      else this.state = { phase:'idle' };
    } catch (error) {
      if (this.state === previous) this.state = { phase:'error', message:error.message };
    }
  }
  async start(release) {
    if (this.busy) throw Error('An update operation is already running.');
    if (!this.support().supported) throw Error(this.support().reason);
    this.busy = true; this.abort = new AbortController();
    const signal = this.abort.signal;
    const timer = setTimeout(() => this.abort.abort(), 15*60*1000);
    this.state = { phase:'downloading', received:0, total:0 };
    const partial = path.join(this.dir,'partial');
    try {
      fs.mkdirSync(this.dir, { recursive:true, mode:0o700 });
      for (const name of ['partial','manifest.json','manifest.tmp','artifact']) fs.rmSync(path.join(this.dir,name), { force:true });
      const r = release || await this.check(this.current, { fresh: true });
      if (!r.available) throw Error('No newer stable release is available.');
      const raw = await this.fetch(U.assetURL(r.latest,'release-manifest.json'), { limit:manifestLimit, signal });
      const proof = await this.fetch(U.assetURL(r.latest,signatureFile), { limit:signatureLimit, signal });
      const m = verifyManifest(raw.bytes, proof.bytes, this.signingKey);
      const a = U.artifact(m, { current:this.current, latest:r.latest, platform:this.platform, arch:this.arch, protocol:this.protocol });
      this.state.version = m.version; this.state.total = a.size;
      const actual = await this.fetch(a.url, { file:partial, limit:a.size, signal, progress:received => { this.state.received = received; } });
      if (actual.size !== a.size || actual.sha256 !== a.sha256) throw Error('Update checksum or size failed. Download again.');
      signal.throwIfAborted();
      fs.renameSync(partial, path.join(this.dir,'artifact'));
      const downloadedFor = { target:this.target, version:this.current };
      const saved = { manifest:raw.bytes.toString('base64'), signature:proof.bytes.toString('base64'), downloadedFor };
      fs.writeFileSync(path.join(this.dir,'manifest.tmp'), JSON.stringify(saved), { flag:'wx', mode:0o600 });
      fs.renameSync(path.join(this.dir,'manifest.tmp'), path.join(this.dir,'manifest.json'));
      this.state = { phase:'ready', version:m.version };
      return this.status();
    } catch (error) {
      this.state = { phase:'error', message:signal.aborted ? 'Download canceled. You can try again.' : error.message };
      throw Error(this.state.message);
    } finally { clearTimeout(timer); fs.rmSync(partial,{force:true}); this.busy = false; this.abort = null; }
  }
  cancel() { this.abort?.abort(); }
  async install(guard, relaunch) {
    if (this.busy) throw Error('An update operation is already running.');
    this.busy = true;
    let unlock;
    try {
      const support = this.support();
      if (!support.supported) throw Error(support.reason);
      const { manifest, artifact } = await this.prepared();
      unlock = await guard(manifest);
      if (!unlock) return { canceled:true };
      if (this.platform === 'darwin') {
        await this.installMac(path.join(this.dir, 'artifact'), artifact, unlock.assert);
        return { phase:'installed', version:manifest.version };
      }
      const result = await replaceAppImage(this.target, path.join(this.dir,'artifact'), artifact, unlock.assert);
      this.state = { phase:'installed', version:manifest.version, backup:result.backup };
      try { await relaunch(this.target); }
      catch { throw Error('The update is installed, but Tote could not reopen. Launch the AppImage manually. Recovery copy: ' + result.backup); }
      return this.status();
    } finally { unlock?.(); this.busy = false; }
  }
}
module.exports = { allowedURL, response, download, verify, appImageTarget, replaceAppImage, relaunchAppImage, SelfUpdater };
