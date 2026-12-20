const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {fileURLToPath} = require('node:url');
const {candidate} = require('../shared/pathLinks');

// A path in a reply is untrusted. Only the current local viewer can ask
// the host to resolve it, and only a folder can be passed to openPath.
async function revealMention(raw, wsId, {space, resolve, shell}) {
  let name = candidate(raw);
  if (!name || !wsId) throw Error('Invalid path');
  if (/^file:/i.test(name)) {
    const url = new URL(name);
    if (url.hostname || url.search || url.hash) throw Error('Invalid file URL');
    name = fileURLToPath(url);
  }
  if (/^~[/\\]/.test(name)) name = path.join(os.homedir(),name.slice(2));
  if (/^[/\\]{2}|[\x00-\x1f\x7f]/.test(name)) throw Error('Invalid path');
  const before = await space();
  if (before.space.id !== wsId || before.space.host) throw Error('Not the active local workspace');
  const absolute = path.resolve(before.root,name);
  const relative = path.relative(before.root,absolute);
  if (relative === '..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))
    throw Error('Outside workspace');
  // local:resolve runs WorkspaceManager.resolveSafe, including realpath checks.
  const target = await resolve(absolute);
  if (target !== absolute) throw Error('Workspace changed');
  const stat = await fs.promises.stat(target);
  const after = await space();
  if (after.space.id !== wsId || after.space.host || after.root !== before.root ||
      after.space.rootVersion !== before.space.rootVersion) throw Error('Workspace changed');
  if (stat.isDirectory()) {
    if (await shell.openPath(path.join(target,path.sep))) throw Error('Could not open folder');
  } else if (stat.isFile()) shell.showItemInFolder(target);
  else throw Error('Not a file or folder');
}
module.exports = {revealMention};
