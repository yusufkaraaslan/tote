const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const xml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const desktopArg = value => '"' + String(value).replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%') + '"';

function plan({ executable, entry, dataDir, platform = process.platform, home = os.homedir(), configHome = process.env.XDG_CONFIG_HOME, appData = process.env.APPDATA }) {
  const args = [executable, entry, '--data-dir', dataDir];
  if (args.some(v => /[\r\n\0]/.test(v))) throw Error('Startup paths must be single-line paths');
  if (platform === 'darwin') {
    return { file: path.join(home, 'Library/LaunchAgents/com.tote.host.plist'), content:
      '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict><key>Label</key><string>com.tote.host</string><key>ProgramArguments</key><array>' +
      args.map(a => '<string>' + xml(a) + '</string>').join('') + '</array><key>EnvironmentVariables</key><dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string></dict><key>RunAtLoad</key><true/></dict></plist>\n' };
  }
  if (platform === 'win32') {
    // PowerShell encoded command avoids cmd expansion of %, &, and profile paths.
    const literal = s => "'" + s.replace(/'/g, "''") + "'";
    const command = "$env:ELECTRON_RUN_AS_NODE='1'; & " + args.map(literal).join(' ');
    const shell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const shellArgs = '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + Buffer.from(command, 'utf16le').toString('base64');
    return { file: path.join(appData || path.join(home, 'AppData/Roaming'), 'Microsoft/Windows/Start Menu/Programs/Startup/ToteHost.lnk'),
      shortcut: true, shell, args: shellArgs, command: '"' + shell + '" ' + shellArgs };
  }
  if (platform !== 'linux') throw Error('Start at login is not supported on this platform');
  return { file: path.join(configHome && path.isAbsolute(configHome) ? configHome : path.join(home, '.config'), 'autostart/tote-host.desktop'),
    content: '[Desktop Entry]\nType=Application\nName=Tote background host\nComment=Keep Tote agents available without opening a window\nTerminal=false\nExec=env ELECTRON_RUN_AS_NODE=1 ' + args.map(desktopArg).join(' ') + '\n' };
}

function enabled(options) { return fs.existsSync(plan(options).file); }

// Electron can clip readShortcutLink().args to MAX_PATH - 1 characters.
// Read only the Unicode COMMAND_LINE_ARGUMENTS field (MS-SHLLINK §2.1–2.4)
// and require agreement with the native reader. Never act on a prefix alone.
function shortcutArgs(file, nativeArgs) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024 || !nativeArgs) return null;
  const data = fs.readFileSync(file);
  let offset = 0x4c;
  if (data.length < offset || data.readUInt32LE(0) !== offset) return null;
  const flags = data.readUInt32LE(0x14);
  if (!(flags & 0x80) || !(flags & 0x20)) return null; // IsUnicode, HasArguments
  if (flags & 1) {
    if (offset + 2 > data.length) return null;
    offset += 2 + data.readUInt16LE(offset); // LinkTargetIDList
  }
  if (flags & 2) {
    if (offset + 4 > data.length || data.readUInt32LE(offset) < 0x1c) return null;
    offset += data.readUInt32LE(offset); // LinkInfo
  }
  for (const field of [4, 8, 16, 32]) { // Name, RelativePath, WorkingDir, Arguments
    if (!(flags & field)) continue;
    if (offset + 2 > data.length) return null;
    const start = offset + 2;
    offset = start + 2 * data.readUInt16LE(offset);
    if (offset > data.length) return null;
    if (field === 32) {
      const args = data.toString('utf16le', start, offset);
      return args === nativeArgs || (nativeArgs.length === 259 && args.startsWith(nativeArgs)) ? args : null;
    }
  }
  return null;
}

// A machine may have several profiles. Only retarget an entry generated for
// this profile whose sole change is the immutable runtime directory.
function refreshEnabled(options) {
  const p = plan(options);
  if (!fs.existsSync(p.file)) return;
  let before, after;
  if (p.shortcut) {
    const link = options.shortcuts.readShortcutLink(p.file);
    if (link.target.toLowerCase() !== p.shell.toLowerCase()) return;
    const args = shortcutArgs(p.file,link.args);
    const prefix = p.args.slice(0, p.args.lastIndexOf(' ') + 1);
    if (!args?.startsWith(prefix)) return;
    before = Buffer.from(args.slice(prefix.length), 'base64').toString('utf16le');
    if (prefix + Buffer.from(before, 'utf16le').toString('base64') !== args) return;
    after = Buffer.from(p.args.slice(prefix.length), 'base64').toString('utf16le');
  } else {
    before = fs.readFileSync(p.file, 'utf8'); after = p.content;
  }
  const normalize = value => value.replace(/(host-runtimes[\\/])[a-f0-9]{24}([\\/](?:app|Tote\.app)[\\/])/g, '$1*$2');
  if (before !== after && normalize(before) === normalize(after)) setEnabled(true, options);
}

function setEnabled(on, options) {
  const p = plan(options);
  if (on) {
    fs.mkdirSync(path.dirname(p.file), { recursive: true });
    if (p.shortcut) {
      // Use the viewer's native shortcut API. Starting a second PowerShell to
      // create the link can block the UI and time out on a cold Windows login.
      const operation = fs.existsSync(p.file) ? 'update' : 'create';
      if (!options.shortcuts.writeShortcutLink(p.file, operation, { target:p.shell, args:p.args }))
        throw Error('Could not save the Tote startup shortcut.');
    } else {
      const temporary = p.file + '.tmp-' + process.pid;
      fs.writeFileSync(temporary, p.content, { mode: 0o600 }); fs.renameSync(temporary, p.file);
    }
  } else fs.rmSync(p.file, { force: true });
  return enabled(options);
}
module.exports = { plan, enabled, setEnabled, refreshEnabled, shortcutArgs };
