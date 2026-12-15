// Browser downloads and native app imports can outlive the selected space.
// Both the host and desktop use the same identity and filename checks.
const path = require('node:path');
const {createHash} = require('node:crypto');

function scope(space) {
  return space && createHash('sha256').update(JSON.stringify(
    [space.id,space.host,space.path,space.rootVersion])).digest('hex');
}

function component(name) {
  if (typeof name!=='string' || !name || name==='.' || name==='..' || /[\\/\x00-\x1f]/.test(name) ||
      (process.platform==='win32' && /[:*?"<>|]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)))
    throw Error('Invalid download name.');
  return name;
}

function filename(name) {
  return component(path.basename(String(name || 'download')));
}

module.exports = {component,filename,scope};
