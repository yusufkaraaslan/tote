// The protected assembly job has no npm install. OpenSSL reads the encrypted
// identity directly. The password stays out of argv and no raw key is exported.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { signatureFile, signatureInput, verifyManifest, projectKey } = require('../src/main/releaseSignature');
const { artifact } = require('../src/shared/updates');
const { productionPlatforms } = require('./release-targets');

function checkManifest(manifest, release) {
  const platforms = productionPlatforms(release);
  if (manifest.version !== release.version || !manifest.signed ||
      manifest.androidVersionCode !== release.androidVersionCode ||
      manifest.androidMinSdkVersion !== release.androidMinSdkVersion ||
      JSON.stringify(manifest.releasePlatforms) !== JSON.stringify(platforms))
    throw Error('Refusing an unexpected release manifest.');
  const policy = { current:'0.0.0', latest:release.version, protocol:release.protocol };
  if (platforms.includes('linux')) artifact(manifest, { ...policy, platform:'linux', arch:'x64' });
  if (platforms.includes('darwin')) for (const arch of ['x64','arm64'])
    artifact(manifest, { ...policy, platform:'darwin', arch });
}

function signManifest(bytes, { pkcs12, password, release, key = projectKey }) {
  const input = signatureInput(bytes);
  checkManifest(JSON.parse(bytes.toString('utf8')), release);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-release-sign-'));
  const identity = path.join(dir, 'project.p12');
  try {
    fs.writeFileSync(identity, pkcs12, { flag:'wx', mode:0o600 });
    const result = spawnSync('openssl', ['dgst', '-sha256', '-binary', '-keyform', 'P12',
      '-sign', identity, '-passin', 'env:TOTE_SIGN_PASSWORD',
      '-sigopt', 'rsa_padding_mode:pss', '-sigopt', 'rsa_pss_saltlen:digest'], {
      env:{ PATH:process.env.PATH, TOTE_SIGN_PASSWORD:password }, input, timeout:15000, maxBuffer:65536,
    });
    if (result.status !== 0) throw Error('Release signing failed. Check the encrypted project identity.');
    verifyManifest(bytes, result.stdout, key);
    return result.stdout;
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
}

// Rebind the checksums used by the draft job to the authenticated values.
// The job receives a downloaded copy of the assembled bundle.
function checkFiles(folder, manifest) {
  const names = new Set();
  for (const entry of manifest.files) {
    if (!/^Tote-[A-Za-z0-9_.-]+$/.test(entry.name) || names.has(entry.name)) throw Error('Invalid signed file name.');
    names.add(entry.name);
    const file = path.join(folder, entry.name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size !== entry.size ||
        createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== entry.sha256)
      throw Error('Package differs from its signed manifest.');
  }
  const sums = manifest.files.map(f => `${f.sha256}  ${f.name}\n`).join('');
  if (sums !== fs.readFileSync(path.join(folder, 'SHA256SUMS'), 'utf8'))
    throw Error('Checksums differ from the signed manifest.');
}

function run(mode, folder) {
  const release = require('./release-version').check();
  const bytes = fs.readFileSync(path.join(folder, 'release-manifest.json'));
  const file = path.join(folder, signatureFile);
  if (mode === 'sign') {
    if (process.env.TOTE_SIGNED_RELEASE !== 'true') throw Error('Previews cannot sign release manifests.');
    require('./release-signing').check('darwin');
    const pkcs12 = Buffer.from(process.env.MAC_PROJECT_P12, 'base64');
    const password = process.env.MAC_PROJECT_PASSWORD;
    delete process.env.MAC_PROJECT_P12;
    delete process.env.MAC_PROJECT_PASSWORD;
    try {
      fs.writeFileSync(file, signManifest(bytes, { pkcs12, password, release }), { flag:'wx' });
    } finally { pkcs12.fill(0); }
  } else if (mode !== 'verify') throw Error('Expected sign or verify.');
  const manifest = verifyManifest(bytes, fs.readFileSync(file));
  checkManifest(manifest, release);
  checkFiles(folder, manifest);
  console.log('Verified project signature for Tote ' + release.version);
}

if (require.main === module) run(process.argv[2], process.argv[3]);
module.exports = { signManifest, checkManifest, checkFiles };
