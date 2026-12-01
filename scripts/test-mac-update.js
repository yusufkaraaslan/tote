// Run under macOS Electron. A deliberately wrong hash proves Squirrel read both
// local files and reached native verification without ever staging an app.
const { app, autoUpdater } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { installMacUpdate } = require('../src/main/macUpdate');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote mac update '));
app.setPath('userData', dir);
const timer = setTimeout(() => { console.error('Native Mac update timed out'); app.exit(1); }, 60000);
app.whenReady().then(async () => {
  const file = path.join(dir,'artifact');
  fs.writeFileSync(file,'fixture');
  await assert.rejects(installMacUpdate({
    file, app, native:autoUpdater, assertGuard:() => {},
    artifact:{ name:'test.zip', size:7, sha256:'0'.repeat(64) },
  }), /downloaded file digest/i);
}).then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
  clearTimeout(timer);
  fs.rmSync(dir,{ recursive:true, force:true });
  app.exit(code);
}
