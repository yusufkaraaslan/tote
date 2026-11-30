// Keep a packaged host's executable/resources outside the desktop install.
// An installer may replace the UI while the old host still owns live PTYs.
// Never overwrite or garbage-collect a runtime that could still be running.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const disk = process.versions.electron ? require('original-fs') : fs;

async function installRuntime({ dataDir, executable, appPath, packaged, platform = process.platform }) {
  if (!packaged) return { executable, entry: path.join(appPath, 'src/host/daemon.js') };
  const hash = crypto.createHash('sha256');
  // A runtime-only Electron/fuse/signature update can leave app.asar unchanged.
  // Include the executable so a newly signed install cannot reuse a preview's
  // unsigned runtime copy merely because their application code is identical.
  hash.update(platform + ':' + process.arch);
  for (const file of [appPath, executable]) {
    for await (const chunk of disk.createReadStream(file)) hash.update(chunk);
  }
  const id = hash.digest('hex').slice(0, 24);
  const source = platform === 'darwin' ? path.resolve(executable, '../../..') : path.dirname(executable);
  const cache = path.join(dataDir, 'host-runtimes');
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(cache);
  const relative = path.relative(source, root);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) throw Error('Host runtime cache must be outside the app installation');
  const target = path.join(root, id);
  const app = platform === 'darwin' ? path.join(target, 'Tote.app') : path.join(target, 'app');
  if (!fs.existsSync(path.join(target, 'complete'))) {
    const staging = fs.mkdtempSync(path.join(root, '.install-'));
    try {
      const copy = path.join(staging, path.basename(app));
      await disk.promises.cp(source, copy, { recursive: true, dereference: false, verbatimSymlinks: true });
      fs.writeFileSync(path.join(staging, 'complete'), id, { mode: 0o600 });
      fs.renameSync(staging, target);
    } catch (error) { fs.rmSync(staging, { recursive: true, force: true }); throw error; }
  }
  const installedExe = path.join(app, path.relative(source, executable));
  const installedApp = path.join(app, path.relative(source, appPath));
  return { executable: installedExe, entry: path.join(installedApp, 'src/host/daemon.js'), id };
}

// Local viewers can nominate only a completed sibling runtime. Derive both
// launch paths from the running package rather than accepting paths over IPC.
function successorRuntime({ dataDir, executable, entry, id, current, protocol }) {
  const root = path.join(dataDir, 'host-runtimes');
  const [active, ...binary] = path.relative(root, executable).split(path.sep);
  const [source, ...script] = path.relative(root, entry).split(path.sep);
  const runtimeId = /^[a-f0-9]{24}$/;
  if (typeof id !== 'string' || !runtimeId.test(id) || !runtimeId.test(active) || source !== active)
    throw Error('Expected an installed host runtime.');
  const dir = path.join(root, id);
  if (fs.readFileSync(path.join(dir, 'complete'), 'utf8') !== id) throw Error('Incomplete host runtime.');
  const next = { executable:path.join(dir, ...binary), entry:path.join(dir, ...script) };
  fs.accessSync(next.executable, fs.constants.X_OK);
  fs.accessSync(next.entry, fs.constants.R_OK);
  const release = JSON.parse(fs.readFileSync(path.resolve(path.dirname(next.entry), '../../release.json'), 'utf8'));
  if (require('../shared/updates').compare(release.version, current) !== 1 || release.protocol !== protocol)
    throw Error('Expected a newer compatible host runtime.');
  return { ...next, version:release.version };
}
module.exports = { installRuntime, successorRuntime };
