(function(root) {
  // Normalize compatibility forms and accents for matching only. Preserve
  // the real path, graphemes and device identifiers when opening a result.
  function fold(value) {
    return String(value ?? '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/ß/g,'ss').replace(/ς/g,'σ');
  }
  function query(text) {
    const words = fold(text).trim().split(/\s+/).filter(Boolean);
    return (...parts) => {
      const haystack = fold(parts.join(' '));
      return words.every(word => haystack.includes(word));
    };
  }
  // Matches use offsets into the original line to select the right text even
  // when normalization expands a character.
  function find(text,term,limit=1000) {
    const needle = fold(term);
    if (!needle) return [];
    const results = [];
    let start = 0;
    while (start <= text.length && results.length < limit) {
      let end = text.indexOf('\n',start);
      if (end < 0) end = text.length;
      const line = text.slice(start,end);
      if (fold(line).includes(needle)) {
        let offset = start, normalized = '';
        const offsets = [];
        for (const char of line) {
          const part = fold(char);
          normalized += part;
          for (let i=0;i<part.length;i++) offsets.push(offset);
          offset += char.length;
        }
        offsets.push(end);
        let at = 0;
        while (at < normalized.length && results.length < limit) {
          at = normalized.indexOf(needle,at);
          if (at === -1) break;
          let next = at + needle.length;
          while (next < normalized.length && offsets[next] === offsets[next-1]) next++;
          results.push([offsets[at],offsets[next]]);
          at = next;
        }
      }
      start = end+1;
    }
    return results;
  }
  const api = {fold,query,find};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ToteSearch = api;
})(typeof window === 'undefined' ? globalThis : window);
