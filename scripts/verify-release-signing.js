const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const dist=path.resolve('dist/release');
if(process.platform==='darwin'){
 // Verify the distributed updater payload after extraction, against the pinned project certificate.
 const version = require('../release.json').version;
 const archive = path.join(dist, require('../src/shared/updates').macArchiveName(version, process.arch));
 const staging = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tote-verify-mac-'));
 try {
  execFileSync('ditto',['-x','-k',archive,staging],{stdio:'inherit'});
  const app = path.join(staging,'Tote.app');
  const {verifyBundle,certificateHash,publicCertificate} = require('./mac-release-signing');
  verifyBundle(app);
  execFileSync('codesign',['--verify','--strict','-R=certificate leaf = H"'+certificateHash(publicCertificate)+'"',
    path.join(dist,`Tote-${version}-mac-${process.arch}.dmg`)],{stdio:'inherit'});
 } finally { fs.rmSync(staging,{recursive:true,force:true}); }
}else if(process.platform==='win32'){
 const files=[path.join(dist,'win-unpacked/Tote.exe'),...fs.readdirSync(dist).filter(n=>n.endsWith('.exe')).map(n=>path.join(dist,n))];
 for(const file of files)execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"if ((Get-AuthenticodeSignature -LiteralPath $env:TOTE_VERIFY_FILE).Status -ne 'Valid') { throw 'Invalid Authenticode signature' }"],{env:{...process.env,TOTE_VERIFY_FILE:file},stdio:'inherit'});
}else console.log('Linux artifacts are covered by SHA256SUMS; no platform code-signing identity is claimed.');
