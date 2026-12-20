// Recognize displayed paths only. Never stat files on hover or turn terminal
// output into a command. The viewer resolves a single choice on activation.
(function (root) {
  const limit = 4096;
  function candidate(value) {
    if (typeof value !== 'string' || value.length > limit || /[\x00-\x1f\x7f]/.test(value)) return;
    let name = value.trim().replace(/^([`"'])(.+)\1$/, '$2');
    name = name.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?(?:-L\d+)?)$/i, '');
    if (/^file:\/\//i.test(name)) return name;
    if (/^(?:[a-z][\w+.-]*:|[/\\]{2})/i.test(name) && !/^[a-z]:[/\\]/i.test(name)) return;
    if (!name || /[<>|?*]/.test(name) || !/[\p{L}\p{N}_]/u.test(name)) return;
    if (/^(?:[a-z]:|~|\.{0,2})[/\\]/i.test(name) ||
        /^[\p{L}_@.][^/\\]*[/\\]/u.test(name) ||
        /^[\p{L}\p{N}_. -]+\.[a-z][\w-]{0,10}$/iu.test(name)) return name;
  }

  function matches(text) {
    if (typeof text !== 'string' || text.length > 2*limit) return [];
    const found = [];
    // Keep quoted paths with spaces whole. Match the entire token before
    // checking its scheme so a web URL never contributes a local path.
    const tokens = /(?:^|[\s([{<])[(\[{<]{0,3}(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|([^\s`"'<>]+))/g;
    for (const m of text.matchAll(tokens)) {
      const token = m[1] || m[2] || m[3] || m[4];
      const value = m[4] ? token.replace(/[.,;:!?\])}]+$/, '') : token;
      const path = candidate(value);
      if (!path) continue;
      const start = m.index + m[0].indexOf(token);
      found.push({path, start, end:start + value.length});
    }
    return found;
  }
  const api = {candidate, matches};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PathLinks = api;
})(typeof window === 'undefined' ? globalThis : window);
