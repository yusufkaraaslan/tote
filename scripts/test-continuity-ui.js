// Linux, real Electron windows, detached host, node-pty and offline CLI
// stand-ins. Every profile and workspace used here is disposable.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {LocalHost} = require('../src/main/localHost');
const {ConfigStore} = require('../src/main/config');
const hook = require('../src/shared/sessionLink');
const signals = require('../src/shared/agentHooks');
const templates = process.argv.includes('--templates');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-continuity-ui-'));
const profile = path.join(dir,'profile');
const config = new ConfigStore({getPath:() => profile});
const control = new LocalHost(profile);
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
const bin = path.join(dir,'bin');
fs.mkdirSync(bin);
fs.symlinkSync(process.execPath,path.join(bin,'node'));
function script(name,contents) {
  fs.writeFileSync(path.join(bin,name),'#!/bin/sh\nset -eu\n'+contents+'\n',{mode:0o700});
}
script('login',`export PATH="$TOTE_FIXTURE/bin:/usr/bin:/bin"
if [ "$#" -ge 4 ]; then exec /bin/sh -c "$4"; fi
exec /bin/cat`);
script('capture',hook.settings(signals.settings('codex')).hooks.SessionStart.at(-1).hooks[0].command);
script('codex',`if [ "$1" = "--help" ]; then echo --no-daemon; exit 0; fi
test "$1" = "--no-daemon" && test "$2" = "--no-alt-screen"
shift 2
if [ "$#" = 0 ]; then mode=new; id=$(cat /proc/sys/kernel/random/uuid)
else test "$1" = resume; mode=resume; id=$2; fi
printf '{"session_id":"%s","hook_event_name":"SessionStart"}' "$id" | capture
printf 'codex %s %s\\n' "$mode" "$id" >> "$TOTE_FIXTURE/log"
printf 'Codex fixture %s\\n' "$mode"
exec /bin/cat`);
script('claude',`if [ "$1" = "--help" ]; then echo --session-id; exit 0; fi
if [ "$1" = "--session-id" ]; then mode=new; else test "$1" = "--resume"; mode=resume; fi
printf 'claude %s %s\\n' "$mode" "$2" >> "$TOTE_FIXTURE/log"
printf 'Claude fixture %s\\n' "$mode"
exec /bin/cat`);
const spaces = ['studio','notes'].map((id,i) => ({id,name:i ? 'Notes' : 'Studio',path:path.join(dir,id)}));
for (const w of spaces) fs.mkdirSync(w.path);
fs.writeFileSync(path.join(dir,'notes','readme.md'),'# Fixture document\n');
if (templates) {
  fs.writeFileSync(path.join(dir,'studio','notes.txt'),'Previous work');
  fs.writeFileSync(path.join(dir,'notes','README.md'),'# Preview target');
}
config.saveWorkspaces({active:'studio',list:spaces});
config.saveSettings({setupDone:true,agentSignals:true,keepAwake:false,bridgeDownloads:false,
  shareDevice:false,scratchRoot:path.join(dir,'scratch')});
config.saveProviders([{id:'chatgpt',name:'ChatGPT',url:'https://chatgpt.com',color:'#10a37f'}]);
config.saveApps({list:[]});
const launches = () => fs.readFileSync(path.join(dir,'log'),'utf8').trim().split('\n');
async function launch(phase) {
  const child = spawn(require('electron'),[path.join(__dirname,'continuity-viewer-fixture.js'),'--ozone-platform=x11'],{
    env:{...process.env,HOME:dir,SHELL:path.join(bin,'login'),TOTE_FIXTURE:dir,TOTE_PHASE:phase},
    stdio:['ignore','pipe','pipe'],
  });
  let logs = '';
  for (const stream of [child.stdout,child.stderr]) stream.on('data',b => {logs = (logs+b).slice(-5000);});
  const timeout = setTimeout(() => child.kill('SIGKILL'),55000);
  const code = await new Promise(resolve => child.once('exit',resolve));
  clearTimeout(timeout);
  if (code !== 0 || !fs.existsSync(path.join(dir,phase+'.ok'))) throw Error(phase+' failed\n'+logs);
}
async function shutdown() {
  await control.admin('local:stop',[{force:true}]).catch(()=>{});
  for (let i=0;i<60;i++) {
    await pause(100);
    try { await control.admin('local:status'); } catch { return; }
  }
  throw Error('Isolated host did not shut down.');
}
(async () => {
  try {
    if (templates) {
      await launch('templates');
      assert.equal(launches().length,2);
      assert.equal(config.getTasks().tasks.length,3);
      assert.equal(config.read('workspace-templates.json').items.length,1);
      assert.equal(fs.readFileSync(path.join(dir,'studio','notes.txt'),'utf8'),'Previous work');
      console.log('Template UI passed with a real host, two reviewed PTYs, workflow, local library, preserved edit and accessibility checks.');
      return;
    }
    await launch('create');
    const before = launches();
    assert.equal(before.length,3);
    const pid = (await control.admin('local:status')).pid;
    const saved = config.getDesktopSession();
    assert.equal(saved.windows.length,2);
    assert.equal(saved.windows.flatMap(w => w.chats).length,1);
    assert.ok(!JSON.stringify(saved).includes('private'));
    assert.deepEqual(new Set(saved.windows.map(w=>w.wsId)),new Set(['studio','notes']));
    await launch('live');
    assert.equal((await control.admin('local:status')).pid,pid);
    assert.deepEqual(launches(),before);
    await shutdown();
    assert.equal(config.getSessionRecovery().rows.filter(r => r.state === 'open').length,4);
    await launch('resume');
    assert.deepEqual(launches().slice(3).sort(),before.map(line => line.replace(' new ',' resume ')).sort());
    assert.equal(config.getDesktopSession().windows.length,2);
    config.saveDesktopSession({...config.getDesktopSession(),mode:'ask'});
    await launch('ask');
    config.saveDesktopSession({...config.getDesktopSession(),mode:'clean'});
    await launch('clean');
    assert.equal(launches().length,6);
    console.log('Continuity UI passed — two windows, multiple groups, real PTYs, offline web navigation, live reattach, host restart, exact reviewed resume, ask and clean startup.');
  } finally {
    await shutdown(); control.close();
    await pause(250);
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(e => {console.error(e);process.exitCode=1;});
