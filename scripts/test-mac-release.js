// Build disposable, differently versioned viewer bundles from the packaged app.
// The original Tote ASAR remains alongside the small viewer entry for its real host.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { withSigningKey } = require('./mac-release-signing');

async function rehearse() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-mac-rehearsal-'));
  try {
    const bundleId = 'com.tote.update-rehearsal';
    const version = require('../release.json').version;
    const cert = path.join(dir,'fixture.crt'), key = path.join(dir,'fixture.key');
    const p12 = path.join(dir,'fixture.p12');
    const openssl = arg => execFileSync('openssl', arg, {stdio:'pipe'});
    const config = path.join(dir,'cert.cnf');
    fs.writeFileSync(config,'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=Tote CI fixture\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n');
    openssl(['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-config',config,'-keyout',key,'-out',cert]);
    openssl(['pkcs12','-export','-inkey',key,'-in',cert,'-out',p12,'-passout','pass:fixture','-keypbe','PBE-SHA1-3DES','-certpbe','PBE-SHA1-3DES','-macalg','sha1']);
    const dist = path.resolve('dist/release');
    const source = path.join(dist,fs.readdirSync(dist).find(n=>/^mac(?:-arm64)?$/.test(n)),'Tote.app');
    const zip = path.join(dir,'update.zip');
    const installed = path.join(dir,'reopened.json');
    const fixtureApp = v => path.join(dir,v,'Tote.app');
    await withSigningKey({pkcs12:fs.readFileSync(p12), password:'fixture', cert}, async ({signBundle}) => {
      for (const v of ['0.0.1',version]) {
        const app = fixtureApp(v), resources = path.join(app,'Contents/Resources');
        execFileSync('ditto',[source,app]);
        // node-pty derives the physical spawn-helper location from the literal
        // app.asar basename. Preserve it when moving the production host.
        fs.mkdirSync(path.join(resources,'host'));
        for (const suffix of ['','.unpacked']) {
          fs.renameSync(path.join(resources,'app.asar'+suffix),path.join(resources,'host','app.asar'+suffix));
        }
        const fixture = path.join(dir,'entry-'+v);
        fs.mkdirSync(fixture);
        fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:'tote-rehearsal',version:v,main:'main.js'}));
        fs.writeFileSync(path.join(fixture,'main.js'),`
          const {app,autoUpdater} = require('electron');
          const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
          const marker = ${JSON.stringify(installed)}, zip = ${JSON.stringify(zip)};
          app.setPath('userData',${JSON.stringify(dir)});
          app.whenReady().then(async () => {
            if (app.getVersion() === ${JSON.stringify(version)}) {
              fs.writeFileSync(marker,JSON.stringify({version:app.getVersion(), executable:process.execPath}));
              app.quit();
              return;
            }
            const artifact = {name:'update.zip',size:fs.statSync(zip).size,
              sha256:crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex')};
            const {installMacUpdate} = require(path.join(process.resourcesPath,'host/app.asar/src/main/macUpdate'));
            await installMacUpdate({file:zip,artifact,app,native:autoUpdater,assertGuard:()=>{}});
          }).catch(error=>{fs.writeFileSync(marker,JSON.stringify({error:error.message}));app.exit(1);});
        `);
        const archive = path.join(resources,'app.asar');
        const asar = require('@electron/asar');
        await asar.createPackage(fixture,archive);
        const hash = crypto.createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex');
        const plist = path.join(app,'Contents/Info.plist');
        for (const [field,value] of Object.entries({CFBundleIdentifier:bundleId,CFBundleVersion:v,CFBundleShortVersionString:v}))
          execFileSync('plutil',['-replace',field,'-string',value,plist]);
        execFileSync('plutil',['-replace','ElectronAsarIntegrity','-json',JSON.stringify({'Resources/app.asar':{algorithm:'SHA256',hash}}),plist]);
        await signBundle(app,bundleId);
      }
    });
    // The runner never imports or trusts the signing certificate.
    execFileSync('ditto',['-c','-k','--sequesterRsrc','--keepParent',fixtureApp(version),zip]);
    execFileSync(process.execPath,['scripts/test-packaged.js'],{stdio:'inherit',env:{
      ...process.env,TOTE_TEST_MAC_SOURCE:fixtureApp('0.0.1'),TOTE_TEST_MAC_REOPENED:installed,
    }});
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
rehearse().catch(error=>{console.error(error);process.exitCode=1;});
