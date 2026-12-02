// Use an isolated signing keychain on the build machine. End-user Macs never
// import this certificate. Squirrel evaluates the installed app's requirement.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { X509Certificate, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const publicCertificate = path.join(__dirname, 'mac-release-cert.pem');

function certificateHash(cert) {
  return new X509Certificate(fs.readFileSync(cert)).fingerprint.replaceAll(':','');
}
function requirement(cert, bundleId) {
  return `identifier "${bundleId}" and certificate leaf = H"${certificateHash(cert)}"`;
}
function verifyBundle(bundle, cert = publicCertificate, bundleId = 'com.tote.app') {
  const expected = requirement(cert,bundleId);
  execFileSync('codesign',['--verify','--strict','--deep','-R='+expected,bundle],{stdio:'inherit'});
  const dr = execFileSync('codesign',['-d','-r-',bundle],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  if (!dr.toLowerCase().includes(('designated => '+expected).toLowerCase()))
    throw Error('The app does not pin the expected updater identity.');
}

async function withSigningKey({pkcs12,password,cert = publicCertificate}, action) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-mac-sign-'));
  const keychain = path.join(dir,'release.keychain-db');
  const p12 = path.join(dir,'identity.p12');
  const unlock = randomBytes(32).toString('hex');
  // child_process exceptions contain argv. Never log security's password arguments.
  const security = (...args) => {
    const result = require('node:child_process').spawnSync('/usr/bin/security',args,{stdio:'pipe'});
    if (result.status !== 0) throw Error('Mac signing keychain operation failed: '+args[0]);
  };
  let created = false;
  try {
    fs.writeFileSync(p12,pkcs12,{flag:'wx',mode:0o600});
    security('create-keychain','-p',unlock,keychain);
    created = true;
    security('unlock-keychain','-p',unlock,keychain);
    security('import',p12,'-k',keychain,'-P',password,'-T','/usr/bin/codesign');
    security('set-key-partition-list','-S','apple-tool:,apple:','-s','-k',unlock,keychain);
    fs.unlinkSync(p12);
    const identity = certificateHash(cert);
    await action({
      signBundle:async (app, bundleId = 'com.tote.app') => {
        await require('@electron/osx-sign').signAsync({app,keychain,identity,identityValidation:false,
          gatekeeperAssess:false,preAutoEntitlements:false,preEmbedProvisioningProfile:false,
          optionsForFile:file => ({
            hardenedRuntime:false,timestamp:'none',
            ...(file === app ? { requirements:'=designated => '+requirement(cert,bundleId) } : {}),
          }),
        });
        verifyBundle(app,cert,bundleId);
      },
      signImage:file => execFileSync('codesign',['--force','--timestamp=none','--keychain',keychain,'--sign',identity,file]),
    });
  } finally {
    try { if (created) security('delete-keychain',keychain); }
    finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
}
module.exports = { publicCertificate, certificateHash, requirement, verifyBundle, withSigningKey };
