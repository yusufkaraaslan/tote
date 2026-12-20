const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/main/guestPolicy');
const provider = {id:'fixture',url:'https://example.org/assistant'};
test('only provider partitions matching the initial origin are used',()=>{
  assert.equal(policy.matchingProvider([provider],'persist:tote-fixture',provider.url),provider);
  for (const address of [null,'','data:text/plain,Hello','file:///work/page','http://example.org',
    'https://example.org.example.net/','https://user@example.org/','https://example.org:8123/'])
    assert.equal(policy.matchingProvider([provider],'persist:tote-fixture',address),undefined);
  assert.equal(policy.matchingProvider([provider],'tote-doc',provider.url),undefined);
  assert(policy.matchingProvider([{...provider,local:{}}],'persist:tote-fixture','http://127.0.0.1:10000/'));
  const prefs = {preload:'file',nodeIntegration:true,webviewTag:true,allowRunningInsecureContent:true,webSecurity:false};
  policy.lockGuest(prefs);
  assert(!prefs.preload && !prefs.webviewTag && !prefs.nodeIntegration && !prefs.allowRunningInsecureContent);
  assert(prefs.contextIsolation && prefs.sandbox && prefs.webSecurity);
});
test('external application requests have a narrow allowlist',()=>{
  for(const address of ['file:///x','data:,','about:blank','other:app','mailto:a@example.org%0a','tel:abc','https://example.org'])
    assert.equal(policy.externalLink(address),null);
  assert.equal(policy.externalLink('mailto:user@example.org').protocol,'mailto:');
  assert.equal(policy.externalLink('tel:+123456789').protocol,'tel:');
});
test('both IPC forms check the sender, unauthorized fire-and-forget messages are dropped',()=>{
  let received = 0, check = 0;
  const handlers = new Map();
  const register = (key,handler)=>handlers.set(key,handler);
  const bridge = policy.viewerIPC({on:register,handle:register},e=>{check++;if(!e.ok)throw Error('refused');});
  bridge.handle('read',()=>received++);
  bridge.on('write',()=>received++);
  assert.throws(()=>handlers.get('read')({}),/refused/);
  handlers.get('write')({});
  assert.equal(received,0);
  for(const handler of handlers.values()) handler({ok:true});
  assert.equal(received,2);
  assert.equal(check,4);
});
test('permission prompts check origin, frame, resource, private mode and navigation during consent',async()=>{
  let prompts = 0;
  let url = provider.url;
  const wc = {getURL:()=>url,isDestroyed:()=>false,mainFrame:{}};
  const details = {isMainFrame:true,requestingUrl:provider.url};
  const options = {provider,confirm:async()=>{prompts++;return true;}};
  const current = policy.permissions(options);
  const ask = (p,info=details,group=current)=>new Promise(resolve=>group.request(wc,p,resolve,info));
  assert(current.check(wc,'clipboard-sanitized-write','https://example.org',details));
  assert(!current.check(wc,'clipboard-sanitized-write','https://example.net',details));
  assert(!current.check(null,'notifications','https://example.org',details));
  assert.equal(await ask('geolocation'),false);
  assert.equal(await ask('media',{...details,mediaTypes:['screen']}),false);
  assert.equal(await ask('clipboard-read',{...details,isMainFrame:false}),false);
  assert.equal(await ask('clipboard-read',{...details,requestingUrl:'https://example.net/'}),false);
  assert.equal(await ask('notifications',details,policy.permissions({...options,privateView:true})),false);
  assert.equal(prompts,0);
  assert.equal(await ask('media',{...details,mediaTypes:['audio']}),true);
  assert.equal(prompts,1);
  const pending = ask('clipboard-read');
  url = 'https://example.org/next';
  assert.equal(await pending,false);
});

test('only ordinary outbound web links from the configured provider use the browser',()=>{
  const route = target => policy.browserLink(provider, provider.url, target);
  assert.equal(route('https://github.com/org/repo?tab=readme#install').href,
    'https://github.com/org/repo?tab=readme#install');
  for (const target of ['https://example.org/chat/123','https://accounts.google.com/o/oauth2/auth',
    'https://github.com/login/oauth/authorize','https://id.example.net/auth/continue',
    'https://other.example/?client_id=app','https://other.example/sign-in',
    'https://other.example/start?token=secret','file:///path','javascript:alert(1)',
    'mailto:user@example.org','https://user:password@example.net','https://example.net/\n']) {
    assert.equal(route(target),null,target);
  }
  for (const source of ['https://untrusted.example','https://example.org/login','about:blank'])
    assert.equal(policy.browserLink(provider,source,'https://github.com/'),null);
});
