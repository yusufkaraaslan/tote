// The recovery index is intentionally separate from terminal output, input,
// task assignments and the shared layout. Only known, unmodified profiles
// can be launched from this file. Never persist or reconstruct a command.
const {createHash} = require('node:crypto');
const profiles = require('../../config/cli-profiles.json');
const LIMIT = 256;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const hash = /^[\da-f]{64}$/;
const sid = /^[a-zA-Z0-9_-]{1,64}$/;
const line = s => typeof s === 'string' && s.length > 0 && s.length <= 128 &&
  !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(s);
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fingerprint = p => digest([p.id,p.command,p.args || []]);
const standard = p => p && profiles.some(d => fingerprint(d) === fingerprint(p));
const size = n => Number.isInteger(n) && n > 0 && n <= 1000;

function valid({version,rows} = {}) {
  const ids = new Set();
  return version === 1 && Array.isArray(rows) && rows.length <= LIMIT && rows.every(r => {
    if (!r || typeof r !== 'object' || ids.has(r.id)) return false;
    ids.add(r.id);
    return typeof r.id === 'string' && sid.test(r.id) && line(r.runId) && uuid.test(r.runId) &&
      line(r.wsId) && line(r.title) && line(r.profileId) && hash.test(r.scope) && hash.test(r.profile) &&
      size(r.cols) && size(r.rows) && Number.isSafeInteger(r.at) && r.at > 0 &&
      ['open','ended'].includes(r.state) && (r.chat === null || validChat(r.profileId,r.chat));
  });
}

const supportsLink = id => ['claude-code','gemini-cli','codex','kimi-cli','opencode'].includes(id);
function validChat(id, value) {
  return supportsLink(id) && typeof value === 'string' &&
    (id === 'opencode' ? /^ses_[a-zA-Z0-9]{12,64}$/.test(value) : uuid.test(value));
}
function options(profileId, remote, chat) {
  if (remote) return ['restart'];
  const actions = [];
  if (validChat(profileId,chat)) actions.push('resume');
  if (['codex','claude-code','kimi-cli'].includes(profileId)) actions.push('choose');
  if (supportsLink(profileId)) actions.push('link');
  return [...actions,'restart'];
}
function parameters(id, action, chat) {
  if (action === 'restart') return [];
  if (!options(id,false,chat).includes(action) || !['resume','choose'].includes(action))
    throw Error('Choose a supported conversation first.');
  const flag = id === 'codex' ? 'resume' : ['kimi-cli','opencode'].includes(id) ? '--session' : '--resume';
  return action === 'choose' ? [flag] : [flag,chat];
}

module.exports = { LIMIT, valid, standard, fingerprint, validChat, supportsLink, options, parameters, size, line };
