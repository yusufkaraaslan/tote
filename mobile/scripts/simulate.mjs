// Real mobile UI, real server; only the Android plugin boundary is replaced.
import { build } from 'esbuild';
import { copyAssets } from './assets.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { tailnetAddress } from '../src/model.js';
const isolated = process.argv[2] === '--loopback';
const address = isolated ? '100.64.0.1' : tailnetAddress(process.argv[2]);
const dir = await mkdtemp(join(tmpdir(), 'tote-live-mobile-'));
process.exitCode = 1;
try {
  await build({entryPoints:['src/app.js'],bundle:true,outfile:join(dir,'app.js'),format:'iife',plugins:[{
    name:'simulator-plugins',setup(b){
      b.onLoad({filter:/src\/app\.js$/},async args=>({contents:await readFile(args.path,'utf8')+`
        window.simulation = {
          text:()=>term ? Array.from({length:term.buffer.active.length},(_,i)=>term.buffer.active.getLine(i).translateToString(true)).join('\\n') : '',
          session:()=>attached,
          workspace:()=>client.call('workspaces:list'),
          reconnect:()=>client?.socket.close(),
        };`}));
      b.onResolve({filter:/^@capacitor\/(core|app|browser)$/},args=>({path:args.path,namespace:'simulator'}));
      b.onLoad({filter:/.*/,namespace:'simulator'},()=>({contents:`
        export const registerPlugin = name => window.simulatorPlugins[name];
        export const Browser = {open:async()=>{throw Error('Browser tabs require an Android device.')}};
        export const App = {addListener:async()=>{},exitApp:async()=>{}};
      `}));
    },
  }]});
  await copyAssets(dir);
  const env = isolated ? Object.fromEntries(
    ['PATH','DISPLAY','WAYLAND_DISPLAY','XDG_SESSION_TYPE','XDG_RUNTIME_DIR','XAUTHORITY',
      'TMPDIR','LANG','LC_ALL','ELECTRON_OZONE_PLATFORM_HINT','ELECTRON_OVERRIDE_DIST_PATH']
      .filter(k=>process.env[k]).map(k=>[k,process.env[k]])
  ) : {...process.env};
  Object.assign(env,{TOTE_UI_DIR:dir,TOTE_SIM_ADDRESS:address,TOTE_SIM_LOCAL:isolated?'1':'0'});
  delete env.ELECTRON_RUN_AS_NODE;
  if (isolated) Object.assign(env,{ HOME:dir,SHELL:'/bin/bash' });
  const child=spawn('../node_modules/.bin/electron',['scripts/simulator.cjs'],{stdio:'inherit',env});
  process.exitCode = await new Promise((finish,fail) => {
    child.once('error',fail);
    child.once('exit',code=>finish(code??1));
  });
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:3});
}
