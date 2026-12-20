// Codex can save just the contents of a chart, expecting its viewer to
// supply theme variables, controls and per-page state. Only adapt fragments
// in the isolated guest, after the host verified the approved revision.
const fs = require('node:fs');
const path = require('node:path');
const {isUtf8} = require('node:buffer');

let styles;
function visualizationPage(bytes) {
  if (bytes.length > 2 * 1024 * 1024 || !isUtf8(bytes)) return bytes;
  const text = bytes.toString('utf8');
  if (!/^\s*</.test(text) || /<!doctype\b|<(?:html|head|body)\b/i.test(text) ||
      !/(?:--viz-series-[1-6]\b|data-visualize-await-ready\b|openai\??\.(?:widgetState|setWidgetState)\b|openai:set_globals\b)/.test(text))
    return bytes;
  styles ??= fs.readFileSync(path.join(__dirname, 'visualization.css'), 'utf8');
  // This is plain page memory. No preload, model calls, storage or messages
  // between the visualization and the terminal.
  return Buffer.from(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${styles}</style>
</head><body>
<script>
window.openai = {widgetState:null, async setWidgetState(value) { this.widgetState = value; }};
document.addEventListener('securitypolicyviolation', function blocked(event) {
  if (!event.effectiveDirective.startsWith('script-src') || !/^https?:/.test(event.blockedURI)) return;
  document.removeEventListener('securitypolicyviolation', blocked);
  const note = document.createElement('p');
  note.setAttribute('role', 'status');
  note.className = 'card';
  note.textContent = 'This chart uses an online script that the preview blocked. Ask Codex for a self-contained HTML copy.';
  document.body.prepend(note);
});
</script>
${text}</body></html>`);
}

module.exports = {visualizationPage};
