// Sign directly with the encrypted project identity. Squirrel evaluates the
// installed app’s requirement using macOS code-signature verification.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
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
    throw Error('Unexpected designated requirement: '+dr);
}

async function withSigningKey({pkcs12,password,cert = publicCertificate}, action) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-mac-sign-'));
  const p12 = path.join(dir,'identity.p12');
  const passFile = path.join(dir,'pass');
  const reqFile = path.join(dir,'requirement.bin');
  function sign(file, options) {
    execFileSync('rcodesign',['sign','--timestamp-url','none','--p12-file',p12,
      '--p12-password-file',passFile,...options,file],{stdio:'inherit',timeout:180000});
  }
  try {
    fs.writeFileSync(p12,pkcs12,{flag:'wx',mode:0o600});
    fs.writeFileSync(passFile,password,{flag:'wx',mode:0o600});
    await action({
      signBundle:(app, bundleId = 'com.tote.app') => {
        // Native csreq compiles a single expression for the outer bundle. The
        // inner helpers are already signed and sealed into its resource list.
        fs.rmSync(reqFile,{force:true});
        execFileSync('csreq',['-r','='+requirement(cert,bundleId),'-b',reqFile]);
        sign(app,['--shallow','--code-requirements-file',reqFile]);
        verifyBundle(app,cert,bundleId);
      },
      signImage:file => sign(file,[]),
    });
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
module.exports = { publicCertificate, certificateHash, requirement, verifyBundle, withSigningKey };
