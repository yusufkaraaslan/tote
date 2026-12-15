const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {target} = require('./documents');

const types = new Map(Object.entries({
  css:'text/css',js:'text/javascript',mjs:'text/javascript',wasm:'application/wasm',
  png:'image/png',jpeg:'image/jpeg',jpg:'image/jpeg',gif:'image/gif',webp:'image/webp',
  svg:'image/svg+xml',avif:'image/avif',ico:'image/x-icon',
  woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf',
  mp3:'audio/mpeg',ogg:'audio/ogg',wav:'audio/wav',webm:'video/webm',mp4:'video/mp4',
}));
const MAX = 16 * 1024 * 1024;
function bytes(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX) throw Error('Preview needs a regular file of at most 16 MiB.');
  return fs.readFileSync(file);
}
function assetPath(ws, page, relative) {
  if (typeof relative !== 'string' || relative.length > 1024 || /[:\\\x00-\x1f]/.test(relative) ||
      relative.split('/').some(part => !part || part.startsWith('.'))) throw Error('Invalid preview asset.');
  const type = types.get(path.extname(relative).slice(1).toLowerCase());
  if (!type) throw Error('Unsupported preview asset.');
  const dir = path.dirname(page);
  const absolute = ws.resolveSafe(path.join(dir,relative));
  const root = fs.realpathSync(ws.resolveSafe(dir));
  const rel = path.relative(root,fs.realpathSync(absolute));
  if (!rel || rel.split(path.sep).some(p => p.startsWith('.')) || path.isAbsolute(rel) ||
      path.extname(rel).toLowerCase() !== path.extname(relative).toLowerCase())
    throw Error('Asset is outside the preview folder.');
  return {absolute,type};
}

// Serve only a saved page or static assets in its own directory. The viewer
// never delegates arbitrary file URLs, network requests or shell commands.
async function preview(ws, {wsId,path:page,base,asset}) {
  if (ws.active().id !== wsId || typeof page !== 'string' || !/\.html?$/i.test(page) ||
      !base?.target || target(ws,page) !== base.target)
    throw Error('Workspace changed. Reopen this document.');
  if (asset !== undefined) {
    if (ws.active().host) throw Error('SSH previews include only the page itself.');
    const {absolute,type} = assetPath(ws,page,asset);
    return {type,b64:bytes(absolute).toString('base64')};
  }
  const file = await ws.localFileFor(page);
  const value = bytes(file);
  if (target(ws,page) !== base.target || createHash('sha256').update(value).digest('hex') !== base.revision)
    throw Error('The HTML changed. Reopen the file before running it.');
  return {type:'text/html',b64:value.toString('base64')};
}
module.exports = {preview,assetPath,MAX};
