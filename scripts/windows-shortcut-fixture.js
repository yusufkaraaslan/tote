// Exercise Windows shell integration in an isolated Electron main process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, shell } = require('electron');
const { plan, setEnabled, enabled, refreshEnabled, shortcutArgs } = require('../src/main/hostStartup');

const dir = process.env.TOTE_SHORTCUT_FIXTURE;
assert(dir && path.isAbsolute(dir) && path.basename(dir).startsWith('tote-shortcut-'));
const options = id => {
  const root = path.join(dir, 'host-runtimes', id.repeat(24), 'app');
  return { executable:path.join(root,'tote.exe'), entry:path.join(root,'host entry.js'),
    dataDir:path.join(dir,"owner's & profile"), appData:dir, shortcuts:shell };
};
function verify(options) {
  const p = plan(options);
  const link = shell.readShortcutLink(p.file);
  assert.equal(link.target.toLowerCase(), p.shell.toLowerCase());
  assert(p.args.length > 259);
  assert.equal(shortcutArgs(p.file,link.args), p.args);
}
app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const before = options('a'), after = options('b');
  assert.equal(enabled(before),false);
  assert.equal(setEnabled(true,before),true);
  verify(before);
  refreshEnabled({...after,dataDir:path.join(dir,'other')});
  verify(before);
  refreshEnabled(after);
  verify(after);
  assert.equal(setEnabled(false,after),false);
  fs.writeFileSync(path.join(dir,'verified'),'ok');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
