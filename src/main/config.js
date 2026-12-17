// Config store: seeds defaults into userData on first run, so users can
// edit providers / CLI profiles / workspaces / apps without touching source.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { isDeepStrictEqual } = require('util');

const DEFAULTS_DIR = path.join(__dirname, '..', '..', 'config');
const FILES = ['providers.json', 'cli-profiles.json', 'workspaces.json', 'apps.json', 'settings.json', 'views.json', 'update-schedule.json', 'device-access.json', 'tasks.json', 'document-drafts.json',
  'session-recovery.json', 'desktop-session.json', 'workspace-templates.json'];

// A sibling rename is the commit point. Never truncate the destination, even
// when replacing a backup. Windows cannot fsync directories through Node.
function replaceJson(file, text, io) {
  const temp = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = io.openSync(temp, 'wx', 0o600);
    io.writeFileSync(fd, text, 'utf8');
    io.fsyncSync(fd);
    io.closeSync(fd);
    fd = undefined;
    io.renameSync(temp, file);
    if (process.platform !== 'win32') {
      const dir = io.openSync(path.dirname(file), 'r');
      try { io.fsyncSync(dir); }
      catch (e) { if (!['EINVAL', 'ENOTSUP'].includes(e.code)) throw e; }
      finally { io.closeSync(dir); }
    }
  } finally {
    if (fd !== undefined) io.closeSync(fd);
    try { io.unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function validData(name, data) {
  if (name === 'providers.json' || name === 'cli-profiles.json') return Array.isArray(data);
  if (!record(data)) return false;
  if (name === 'apps.json' || name === 'workspaces.json') return Array.isArray(data.list);
  if (name === 'update-schedule.json') return [6, 24].includes(data.intervalHours) && Number.isSafeInteger(data.lastCheckedAt) && data.lastCheckedAt >= 0;
  if (name === 'document-drafts.json') return require('./documentVault').valid(data);
  if (name === 'session-recovery.json') return require('../host/sessionData').valid(data);
  if (name === 'desktop-session.json') return require('./desktopSession').valid(data);
  if (name === 'workspace-templates.json') return require('./templateLibrary').valid(data);
  if (name === 'tasks.json') return require('../host/taskData').valid(data);
  if (name === 'device-access.json') return require('../host/access').valid(data);
  if (name === 'views.json') return Object.values(data).every(record);
  return true;
}

function inspect(file, io, name) {
  let text;
  try { text = io.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { missing: true };
    throw e; // Permission and device failures must never become empty config.
  }
  try {
    const data = JSON.parse(text);
    return validData(name, data) ? { text, data } : { text, invalid: true };
  }
  catch (e) { return { text, invalid: true }; }
}

class ConfigStore {
  constructor(app, { io = fs, onRecovery = (event) => console.warn('Recovered Tote configuration:', event) } = {}) {
    this.io = io;
    this.onRecovery = onRecovery;
    this.dir = path.join(app.getPath('userData'), 'config');
    io.mkdirSync(this.dir, { recursive: true });
    for (const name of FILES) {
      const target = path.join(this.dir, name);
      // Only seed a new file when neither version exists. A missing primary
      // with an existing backup is recovery, including an interrupted seed.
      const primary = inspect(target, io, name);
      if (primary.missing && inspect(target + '.bak', io, name).missing) {
        const text = io.readFileSync(path.join(DEFAULTS_DIR, name), 'utf8');
        JSON.parse(text);
        replaceJson(target + '.bak', text, io);
        replaceJson(target, text, io);
      } else {
        this.read(name); // Validate every file before consumers start.
      }
    }
  }

  getDir() {
    return this.dir;
  }

  read(name) {
    const file = path.join(this.dir, name);
    const current = inspect(file, this.io, name);
    if (!current.missing && !current.invalid) {
      const backup = inspect(file + '.bak', this.io, name);
      if (backup.missing || backup.invalid) {
        if (backup.invalid) this.preserve(file + '.bak');
        replaceJson(file + '.bak', current.text, this.io);
      }
      return current.data;
    }
    const backup = inspect(file + '.bak', this.io, name);
    if (backup.missing || backup.invalid) {
      throw new Error(`Cannot load ${file}: configuration is ${current.missing ? 'missing' : 'invalid'} and no valid backup is available. Restore this file before reopening Tote.`);
    }
    const preserved = current.invalid ? this.preserve(file) : null;
    // Recovery must never restore a previously revoked permission. Preserve
    // the rules but suspend all remote access until reviewed locally.
    if (name === 'device-access.json') {
      backup.data.suspended = true;
      backup.data.revision = randomUUID();
      backup.text = JSON.stringify(backup.data,null,2);
    }
    if (name === 'tasks.json') {
      require('../host/taskData').recover(backup.data);
      backup.text = JSON.stringify(backup.data,null,2);
    }
    replaceJson(file, backup.text, this.io);
    this.onRecovery({ file, backup: file + '.bak', preserved });
    return backup.data;
  }

  preserve(file) {
    const preserved = `${file}.corrupt-${randomUUID()}`;
    this.io.copyFileSync(file, preserved, fs.constants.COPYFILE_EXCL);
    return preserved;
  }

  write(name, data) {
    const text = JSON.stringify(data, null, 2);
    if (text === undefined) throw new TypeError('Configuration must be JSON serializable');
    const serialized = JSON.parse(text);
    if (!validData(name, serialized)) throw new TypeError(`Invalid configuration structure: ${name}`);
    const file = path.join(this.dir, name);
    this.read(name); // Recover first; never replace good backup data with damage.
    const current = inspect(file, this.io, name);
    if (current.missing || current.invalid) throw new Error(`Configuration changed while saving ${file}`);
    // Startup normalization and repeated settings saves must not erase the
    // previous distinct version just by writing the current value again.
    if (isDeepStrictEqual(current.data, serialized)) return;
    // Saving, discarding and expiry must also revoke a recovery record
    // from the previous version. Retain only still-live ciphertext there.
    let previous = current.text;
    if (name === 'document-drafts.json') {
      const retained = new Set(serialized.rows.map(r=>r.id));
      previous = JSON.stringify({...current.data,epoch:serialized.epoch,
        rows:current.data.rows.filter(row=>retained.has(row.id))},null,2);
    }
    // Deleting a session or unlinking a chat must revoke its previous
    // identity from the backup too, even if the primary is later damaged.
    if (name === 'session-recovery.json') {
      const kept = new Map(serialized.rows.map(r => [r.runId,r]));
      const rows = current.data.rows.filter(r => kept.has(r.runId)).map(r => {
        const next = kept.get(r.runId);
        return {...r, state:next.state, chat:r.chat === next.chat ? r.chat : null};
      });
      previous = JSON.stringify({...current.data,rows},null,2);
    }
    if (name === 'desktop-session.json')
      previous = JSON.stringify(require('./desktopSession').backup(current.data,serialized),null,2);
    replaceJson(file + '.bak', previous, this.io);
    replaceJson(file, text, this.io);
  }

  getProviders() {
    const list = this.read('providers.json');
    // Upgrade only the shipped DSH launch settings. Preserve custom ports and
    // commands; use ConfigStore so the previous configuration remains recoverable.
    const dsh = list.find(p => p.id === 'dsh-local');
    if (dsh?.url === 'http://127.0.0.1:3080' && dsh.local?.startCommand === 'npx -y @deepseek-ai/dsh web') {
      const defaults = JSON.parse(this.io.readFileSync(path.join(DEFAULTS_DIR, 'providers.json'), 'utf8'));
      const local = defaults.find(p => p.id === 'dsh-local').local;
      dsh.local = { ...dsh.local, startCommand: local.startCommand, waitForUrl: local.waitForUrl, startupUrlPrefix: local.startupUrlPrefix };
      this.saveProviders(list);
    }
    return list;
  }
  saveProviders(list) { this.write('providers.json', list); }

  getCliProfiles() { return this.read('cli-profiles.json'); }
  saveCliProfiles(list) { this.write('cli-profiles.json', list); }

  getWorkspaces() { return this.read('workspaces.json'); }
  saveWorkspaces(data) { this.write('workspaces.json', data); }

  getApps() { return this.read('apps.json'); }
  saveApps(data) { this.write('apps.json', data); }

  getDocumentDrafts() { return this.read('document-drafts.json'); }
  saveDocumentDrafts(data) { this.write('document-drafts.json',data); }

  getSessionRecovery() { return this.read('session-recovery.json'); }
  saveSessionRecovery(data) { this.write('session-recovery.json', data); }

  getDesktopSession() { return this.read('desktop-session.json'); }
  saveDesktopSession(data) { this.write('desktop-session.json', data); }

  getTasks() { return this.read('tasks.json'); }
  saveTasks(data) { this.write('tasks.json',data); }

  getAccess() { return this.read('device-access.json'); }
  saveAccess(data) { this.write('device-access.json',data); }

  getSettings() { return this.read('settings.json'); }
  saveSettings(data) { this.write('settings.json', data); }

  // Per-workspace open views: { [wsId]: { tabs: [{id, providerId}],
  // groups: [{ id, name, tree, focus, zoom }], activeGroup, filesRatio } }
  getViews() { return this.read('views.json'); }
  saveViews(data) { this.write('views.json', data); }
}

module.exports = { ConfigStore };
