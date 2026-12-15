import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const base = resolve(import.meta.dirname, '..');

// Only the disposable test HTML can connect to these two loopback servers.
// The Android bundle keeps its native transport and connect-src 'none'.
export async function buildPhone(dir, ports = null) {
  await mkdir(dir, { recursive:true });
  await build({absWorkingDir:base,define:{TEST_PORTS:JSON.stringify(ports)},entryPoints:['src/app.js'],bundle:true,outfile:join(dir,'app.js'),format:'iife',plugins:[{name:'fake-native',setup(b){
    b.onLoad({filter:/src\/app\.js$/},async args=>({contents:await readFile(args.path,'utf8')+'\nwindow.terminalViewport=()=>({top:term.buffer.active.viewportY,bottom:term.buffer.active.baseY});window.terminalSize=()=>({cols:term?.cols,rows:term?.rows});window.switchSpace=changeSpace;window.terminalText=()=>term ? Array.from({length:term.buffer.active.length},(_,i)=>term.buffer.active.getLine(i).translateToString(true)).join("\\n") : "";'}));
    b.onResolve({filter:/^\.\/native\.js$/},()=>({path:resolve(base,ports?'tests/native-connected.js':'tests/native-fake.js')}));
    b.onResolve({filter:/^@capacitor\/app$/},()=>({path:'app',namespace:'fake'}));
    b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:'export const App={addListener:async(name,fn)=>{window[name]=fn},exitApp:async()=>{}};'}));
  }}]});
  for(const [from,to] of [['../src/shared/taskBoard.css','taskBoard.css'],['../src/shared/finder.css','finder.css'],['../src/shared/review.css','review.css'],['../src/renderer/remoteWeb.css','remoteWeb.css'],['src/index.html','index.html'],['src/styles.css','styles.css'],['node_modules/@xterm/xterm/css/xterm.css','xterm.css']])await copyFile(resolve(base,from),join(dir,to));
  if (ports) {
    const html = join(dir, 'index.html');
    const sources = Object.values(ports).map(port => 'ws://127.0.0.1:'+port);
    await writeFile(html, (await readFile(html,'utf8')).replace("connect-src 'none'", 'connect-src '+sources.join(' ')));
  }
}
