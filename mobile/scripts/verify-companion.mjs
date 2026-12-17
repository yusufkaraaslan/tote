// Exercise the native plugins and process recovery on a fresh, explicitly
// selected Android emulator. Never replace an existing installation.
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const serial = process.env.TOTE_ADB_SERIAL;
assert.match(serial||'',/^emulator-\d+$/,'Set TOTE_ADB_SERIAL to a fresh emulator from adb devices.');
const binary = process.env.ANDROID_HOME ? join(process.env.ANDROID_HOME,'platform-tools','adb') : 'adb';
const adb = (...args)=>execFileSync(binary,['-s',serial,...args],{encoding:'utf8',timeout:120000}).trim();
const shell = (...args)=>adb('shell',...args);
const root = fileURLToPath(new URL('../android/app/build/outputs/apk/',import.meta.url));
const pkg = 'com.tote.mobile';
assert.equal(shell('getprop','ro.kernel.qemu'),'1','Use a disposable Android emulator.');
assert.equal(shell('getprop','sys.boot_completed'),'1','Wait for Android to finish starting.');
assert.ok(Number(shell('getprop','ro.build.version.sdk'))>=33);
assert.equal(shell('pm','list','packages',pkg),'','This emulator already contains Tote. Use a fresh one.');
for (const apk of ['debug/app-debug.apk','androidTest/debug/app-debug-androidTest.apk']) {
  // The platform installer refuses replacement even if a package appeared
  // since pm list. Explicit -R overrides adb's default replacement behavior.
  assert.match(adb('install','-R',join(root,apk)),/Success/);
}
function run(name,count,...options) {
  const log = shell('am','instrument','-w',...options,'-e','class',pkg+'.'+name,
    pkg+'.test/androidx.test.runner.AndroidJUnitRunner');
  console.log(log);
  assert.ok(log.includes('OK ('+count+' test'+(count===1?'':'s')+')') && !log.includes('FAILURES!!!'),
    name+' did not run all checks');
}
run('CompanionTest',3);
run('DraftRestartTest',1,'-e','draftPhase','seed');
shell('am','force-stop',pkg);
run('DraftRestartTest',1,'-e','draftPhase','review');
console.log('Native Android checks passed on '+serial+'.');
