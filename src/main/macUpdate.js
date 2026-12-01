// Squirrel verifies the app's signing identity and replaces the viewer after quit.
// Both inputs are local: Tote has already fetched and rehashed the release ZIP.
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function installMacUpdate({ file, artifact, assertGuard, app, native }) {
  const staging = await fs.mkdtemp(path.join(path.dirname(file), 'mac-feed-'));
  const feed = path.join(staging, 'release.json');
  try {
    await fs.writeFile(feed, JSON.stringify({
      url:pathToFileURL(file).href, name:artifact.name, sha256:artifact.sha256, size:artifact.size,
    }), { mode:0o600 });
    await new Promise((resolve, reject) => {
      let failed = false;
      const cleanup = () => {
        native.removeListener('error', fail);
        native.removeListener('update-not-available', unavailable);
        native.removeListener('update-downloaded', ready);
        app.removeListener('quit', quit);
      };
      const fail = error => { failed = true; cleanup(); reject(error); };
      const quit = () => { cleanup(); resolve(); };
      const unavailable = () => fail(Error('macOS did not accept the staged update.'));
      const ready = () => {
        try {
          assertGuard();
          app.once('quit', quit);
          native.quitAndInstall();
        } catch (error) { fail(error); }
      };
      native.once('error', fail);
      native.once('update-not-available', unavailable);
      native.once('update-downloaded', ready);
      try {
        assertGuard();
        native.setFeedURL({ url:pathToFileURL(feed).href });
        // Electron can emit an initialization error synchronously from setFeedURL.
        if (!failed) native.checkForUpdates();
      } catch (error) { fail(error); }
    });
  } finally { await fs.rm(staging, { recursive:true, force:true }); }
}
module.exports = { installMacUpdate };
