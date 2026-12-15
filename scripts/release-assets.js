const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {check}=require('./release-version');
const {platforms}=require('./release-targets');
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const extensions={linux:['AppImage','deb','pacman'],darwin:['dmg','zip'],win32:['exe'],android:['apk']};
function group(platform, arch) {
 if(platform!=='darwin')return platform;
 if(!['arm64','x64'].includes(arch))throw Error('Expected Mac package architecture');
 return 'darwin-'+arch;
}
function checkKinds(files,platform,version,arch) {
 if(platform==='darwin' && !extensions.darwin.every(ext=>files.includes(`Tote-${version}-mac-${arch}.${ext}`))) throw Error('Missing Mac package for '+arch);
 if(!extensions[platform] || files.length!==extensions[platform].length || !extensions[platform].every(ext=>files.filter(n=>n.endsWith('.'+ext)).length===1))throw Error('Missing or duplicate '+platform+' package formats');
}
function metadataBytes(version,platform,signed,files) {
 const entries=files.map(({name,sha256,size})=>({name,sha256,size})).sort((a,b)=>a.name.localeCompare(b.name,'en'));
 return JSON.stringify({version,platform,signed,files:entries},null,2)+'\n';
}
const allowed=/^[A-Za-z0-9_.-]+\.(?:AppImage|deb|pacman|dmg|zip|exe|apk)$/;
function collect(source,out,platform,signed=false,arch) {
 const r=check();if(!platforms(r,signed).includes(platform))throw Error('Platform is outside the release scope');fs.mkdirSync(out,{recursive:true});
 const files=fs.readdirSync(source).filter(n=>allowed.test(n)&&n.startsWith('Tote-'+r.version+'-'));
 checkKinds(files,platform,r.version,arch);
 const entries=files.map(name=>{const from=path.join(source,name);if(!fs.lstatSync(from).isFile())throw Error('Artifact must be a regular file');fs.copyFileSync(from,path.join(out,name));return {name,sha256:hash(from),size:fs.statSync(from).size};});
 fs.writeFileSync(path.join(out,group(platform,arch)+'.json'),metadataBytes(r.version,platform,signed,entries));
}
function manifest(out,signed=false) {
 const r=check(), files=[], seen=new Set();
 const metadata = [];
 for(const platform of platforms(r,signed)) for(const arch of platform==='darwin'?['arm64','x64']:[undefined]) {
  metadata.push(group(platform,arch)+'.json');
  const m=JSON.parse(fs.readFileSync(path.join(out,group(platform,arch)+'.json'),'utf8'));
  if(m.version!==r.version || m.platform!==platform || m.signed!==signed || !Array.isArray(m.files)||!m.files.length)throw Error('Incomplete or inconsistent '+platform+' artifacts');
  checkKinds(m.files.map(f=>f.name),platform,r.version,arch);
  for(const f of m.files) {
   if(!allowed.test(f.name)||!f.name.startsWith('Tote-'+r.version+'-')||seen.has(f.name)||!fs.lstatSync(path.join(out,f.name)).isFile()||hash(path.join(out,f.name))!==f.sha256||fs.statSync(path.join(out,f.name)).size!==f.size)throw Error('Invalid release artifact');
   seen.add(f.name);files.push({...f,platform});
  }
 }
 for(const n of fs.readdirSync(out))if(!seen.has(n)&&!metadata.includes(n))throw Error('Unexpected release file '+n);
 files.sort((a,b)=>a.name.localeCompare(b.name));
 fs.writeFileSync(path.join(out,'SHA256SUMS'),files.map(f=>`${f.sha256}  ${f.name}`).join('\n')+'\n');
 fs.writeFileSync(path.join(out,'release-manifest.json'),JSON.stringify({...r,updateSchema:1,releasePlatforms:platforms(r,signed),signed,files},null,2)+'\n');
 return files;
}
if(require.main===module){const [mode,source,out,platform,arch]=process.argv.slice(2);const signed=process.env.TOTE_SIGNED_RELEASE==='true';if(mode==='collect')collect(source,out,platform,signed,arch);else if(mode==='manifest')manifest(source,signed);else throw Error('Unknown asset operation');}
module.exports={collect,manifest,group,metadataBytes,checkKinds};
