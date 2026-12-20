// Boundaries for the privileged viewer, provider pages and document guests.
// All decisions are local, and a missing or opaque origin grants nothing.
function webURL(value) {
  if (typeof value !== 'string' || value.length > 16384 || /[\x00-\x20\x7f\\]/.test(value) ||
      !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch { return null; }
}
// Only ordinary outbound anchors are candidates for automatic handoff.
// Login providers can use cross-origin anchors as well as scripted popups.
function browserLink(provider, source, target) {
  const from = webURL(source), to = webURL(target);
  if (!from || !to || from.origin !== origin(provider?.url) || to.origin === from.origin) return null;
  for (const url of [from, to]) {
    if (/^(?:accounts?|auth|login|signin|sso|idp|identity|oauth|passport)\./i.test(url.hostname) ||
        /(?:^|\/)(?:oauth2?|authorize|auth|login|log-in|signin|sign-in|signup|sign-up|saml|sso|callback|logout|connect|session)(?:[./_-]|$)/i.test(url.pathname) ||
        [...url.searchParams.keys()].some(k => /^(?:client_id|redirect_uri|response_type|code_challenge|access_token|id_token|token|samlrequest|samlresponse)$/i.test(k))) return null;
  }
  return to;
}

function externalLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f\\]|%0[ad]/i.test(value)) return null;
  if (/^mailto:[^/?#]+/i.test(value) || /^tel:\+?[0-9()-]+$/i.test(value)) {
    try { return new URL(value); } catch {}
  }
  return null;
}

function viewerIPC(ipc, check) {
  return {
    handle(channel, handler) {
      ipc.handle(channel, (event,...args) => { check(event); return handler(event,...args); });
    },
    on(channel, handler) {
      ipc.on(channel,(event,...args) => {
        try { check(event); } catch { return; }
        return handler(event,...args);
      });
    },
  };
}

function origin(value) { return webURL(value)?.origin; }
function matchingProvider(providers,partition,src) {
  const page = webURL(src);
  if (!page) return;
  return providers.find(p => partition === 'persist:tote-' + p.id &&
    (page.origin === origin(p.url) ||
      (p.local && ['127.0.0.1','[::1]','localhost'].includes(page.hostname))));
}
function lockGuest(prefs, pdf = false) {
  delete prefs.preload;
  delete prefs.preloadURL;
  delete prefs.additionalArguments;
  delete prefs.blinkFeatures;
  delete prefs.disableBlinkFeatures;
  Object.assign(prefs,{nodeIntegration:false,nodeIntegrationInSubFrames:false,
    nodeIntegrationInWorker:false,contextIsolation:true,sandbox:true,webSecurity:true,
    webviewTag:false,allowRunningInsecureContent:false,experimentalFeatures:false,
    navigateOnDragDrop:false,plugins:pdf});
}
function permissions({provider, privateView, confirm}) {
  const always = new Set(['clipboard-sanitized-write','fullscreen']);
  const ask = new Set(['media','clipboard-read','notifications']);
  const pending = new WeakSet();
  function decide(wc,permission,details,requestingOrigin) {
    if (!provider || privateView || !wc || wc.isDestroyed() || details?.isMainFrame === false) return 'deny';
    const here = origin(wc.getURL()), home = origin(provider.url);
    if (!here || here !== home || origin(details?.requestingUrl || requestingOrigin) !== home ||
        (requestingOrigin && origin(requestingOrigin) !== home) ||
        (details?.embeddingOrigin && origin(details.embeddingOrigin) !== home)) return 'deny';
    if (always.has(permission)) return 'allow';
    if (!ask.has(permission)) return 'deny';
    if (permission === 'media' && (!Array.isArray(details?.mediaTypes) ||
        !details.mediaTypes.length || !details.mediaTypes.every(type=>type === 'audio' || type === 'video'))) return 'deny';
    return 'ask';
  }
  function check(wc,permission,requestingOrigin,details) {
    return decide(wc,permission,details,requestingOrigin) === 'allow';
  }
  function request(wc,permission,answer,details) {
    const action = decide(wc,permission,details);
    if (action !== 'ask') return answer(action === 'allow');
    if (pending.has(wc)) return answer(false);
    pending.add(wc);
    const page = wc.getURL(), frame = wc.mainFrame;
    const label = permission === 'media' ? details.mediaTypes.map(t=>t === 'audio' ? 'microphone' : 'camera').join(' and ')
      : permission === 'clipboard-read' ? 'clipboard contents' : 'desktop notifications';
    Promise.resolve().then(()=>confirm(wc,origin(page),label)).then(ok => {
      return !!(ok && !wc.isDestroyed() && wc.mainFrame === frame && wc.getURL() === page &&
        decide(wc,permission,details) === 'ask');
    }).catch(()=>false).then(ok => { pending.delete(wc); answer(ok); });
  }
  return {check,request};
}
function installPermissions(session,options) {
  const {check,request} = permissions(options);
  session.setPermissionCheckHandler(check);
  session.setPermissionRequestHandler(request);
  session.setDevicePermissionHandler(()=>false);
  session.setDisplayMediaRequestHandler((_request,callback)=>callback({}));
}

module.exports = {webURL,browserLink,externalLink,origin,viewerIPC,matchingProvider,lockGuest,permissions,installPermissions};
