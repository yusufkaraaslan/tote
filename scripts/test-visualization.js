const test = require('node:test');
const assert = require('node:assert/strict');
const {Terminal} = require('@xterm/headless');
const {match} = require('../src/renderer/termvisualization');
const {visualizationPage} = require('../src/main/visualization');

const message = 'Visualization unavailable on this device.';
test('the shortcut follows parsed cells across ANSI, partial writes and line wraps', async () => {
  for (const cols of [100, 43, 40, 28, 16]) {
    const term = new Terminal({cols, rows:10, allowProposedApi:true});
    const write = text => new Promise(done => term.write(text, done));
    try {
      await write('Intro\r\n  \x1b[3mVisualization un');
      assert.equal(match(term.buffer.active, 1), undefined);
      await write('available on this device.\x1b[0m\r\n');
      const end = message.length + 2;
      assert.deepEqual(match(term.buffer.active, 1), {
        start:{x:3, y:2}, end:{x:(end-1)%cols+1, y:Math.ceil(end/cols)+1},
      }, 'columns ' + cols);
    } finally { term.dispose(); }
  }
});

test('Codex line wrapping is supported, surrounding prose and paths are ignored', async () => {
  const term = new Terminal({cols:100, rows:10, allowProposedApi:true});
  try {
    await new Promise(done => term.write([
      '• Visualization unavailable', '  on this device.',
      'Output: ' + message, message + ' /outside/file.html', 'Visualization unavailable',
      '  in this session.', 'other text',
    ].join('\r\n'), done));
    assert.deepEqual(match(term.buffer.active, 0), {start:{x:3,y:1},end:{x:17,y:2}});
    for (let row=1;row<10;row++) assert.equal(match(term.buffer.active,row),undefined);
  } finally { term.dispose(); }
});

test('only small visualization fragments receive preview styles and page-local state', () => {
  for (const fragment of [
    '<section style="color:var(--viz-series-1)">Chart</section>',
    '<div data-visualize-await-ready></div>',
    '<script>window.openai?.setWidgetState?.({})</script>',
    '<script>const state = window.openai.widgetState</script>',
  ]) {
    const bytes = Buffer.from(fragment);
    const page = visualizationPage(bytes);
    assert(page.includes('--viz-series-1:'));
    assert(page.includes('window.openai ='));
    assert(page.includes(bytes));
    assert.equal(bytes.toString(),fragment);
    assert.equal(visualizationPage(page),page);
  }
  for (const bytes of [
    Buffer.from('<script src="local.js"></script>'),
    Buffer.from('<!DOCTYPE html><p>--viz-series-1</p>'),
    Buffer.from('<HTML lang="en"><body data-visualize-await-ready></body></HTML>'),
    Buffer.from('body { color:var(--viz-series-1); }'),
    Buffer.concat([Buffer.from('<div data-visualize-await-ready>'),Buffer.from([0xff])]),
    Buffer.concat([Buffer.from('<div data-visualize-await-ready>'),Buffer.alloc(2*1024*1024)]),
  ]) assert.equal(visualizationPage(bytes), bytes, 'ordinary pages and large files retain their bytes');
});
