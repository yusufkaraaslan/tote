const {build}=require('electron-builder');
const {check}=require('./release-version');
const pkg=require('../package.json');
check(undefined,process.env.RELEASE_TAG);
const signed=process.env.TOTE_SIGNED_RELEASE==='true';
if(signed) require('./release-signing').check(process.platform);
const config={...pkg.build,directories:{...pkg.build.directories,output:"dist/release"},forceCodeSigning:signed && process.platform==='win32',
  mac:{...pkg.build.mac,identity:null,notarize:false}};

// Apple Silicon requires a valid signature even for local preview launches.
// An ad-hoc signature carries no publisher identity and is never notarized.
if(process.platform==='darwin') config.afterPack=async context=>{
  const app=require('node:path').join(context.appOutDir,'Tote.app');
  await require('@electron/osx-sign').signAsync({app,identity:'-',identityValidation:false,gatekeeperAssess:false,
    optionsForFile:()=>({hardenedRuntime:false})});
  require('node:child_process').execFileSync('codesign',['--verify','--deep','--strict',app],{stdio:'inherit'});
};
async function run() {
  if (signed && process.platform === 'darwin') {
    const { withSigningKey } = require('./mac-release-signing');
    const pkcs12 = Buffer.from(process.env.MAC_PROJECT_P12,'base64');
    const password = process.env.MAC_PROJECT_PASSWORD;
    delete process.env.MAC_PROJECT_P12;
    delete process.env.MAC_PROJECT_PASSWORD;
    config.extraMetadata = { toteMacUpdates:true };
    await withSigningKey({pkcs12,password}, async ({signBundle,signImage}) => {
      const signComponents = config.afterPack;
      config.afterPack = async context => {
        await signComponents(context);
        signBundle(require('node:path').join(context.appOutDir,'Tote.app'));
      };
      await build({config,publish:'never'});
      signImage(require('node:path').resolve(`dist/release/Tote-${pkg.version}-mac-${process.arch}.dmg`));
    });
  } else await build({config,publish:'never'});
}
run().catch(error=>{console.error(error.message);process.exit(1);});
