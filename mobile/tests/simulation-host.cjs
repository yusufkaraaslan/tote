// Standalone mobile simulator smoke test. The desktop never joins a tailnet,
// looks up real peers, reads the user's configuration or starts a login shell.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { WebSocket } = require('../../node_modules/ws');
const { ConfigStore } = require('../../src/main/config');
const { WorkspaceManager } = require('../../src/main/workspace');
const { PtyManager } = require('../../src/main/ptyManager');
const { Host } = require('../../src/host/host');
const { DeviceServer } = require('../../src/host/server');

module.exports = async function simulationHost(dir) {
  const cfg = new ConfigStore({ getPath:() => path.join(dir,'host') });
  const list = ['studio','notes'].map(id => {
    const folder = path.join(dir,id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'sample.txt'),id);
    return { id, path:folder, name:id };
  });
  cfg.saveWorkspaces({active:list[0].id,list});
  cfg.saveCliProfiles([{ id:'shell', name:'Shell', command:'', args:[] }]);
  const workspace = new WorkspaceManager(cfg);
  workspace.watchSpaces = async () => {};
  class Shells extends PtyManager {
    launch(spec,...args) {
      return super.launch({ ...spec, file:'/bin/bash', args:['--noprofile','--norc','-i'] },...args);
    }
  }
  const ptys = new Shells();
  const host = new Host({cfg,workspace,ptys,platform:{}});
  host.methods['device:peers'] = () => [];
  // A real shell runs behind this listener. Only the Electron test process
  // has the one-time bearer. The renderer cannot connect to it directly.
  const bearer = 'Bearer ' + randomBytes(32).toString('hex');
  const server = new DeviceServer({
    host, device:'Test computer', tote:require('../../release.json').version,
    authorize:(_ip,req) => ({ok:!req.headers.origin && req.headers.authorization === bearer}),
  });
  const address = await server.start({ bind:'127.0.0.1',port:0 });
  return {
    open:() => new WebSocket('ws://'+address,{headers:{authorization:bearer}}),
    stop() {
      const remaining = host.sessions.map.size || ptys.sessions.size;
      server.stop();
      host.sessions.killWhere(()=>true);
      ptys.killAll();
      if (remaining) throw Error('Simulator left sessions running.');
    },
  };
};
