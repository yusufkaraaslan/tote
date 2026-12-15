// Exercise the two tar APIs used by app-builder-lib's archive and tool download paths.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const builder = createRequire(require.resolve('app-builder-lib/package.json'));
const tar = builder('tar');

test('builder archives and extracts portable tools with a stripped prefix', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tote-builder-tar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const name = path.join('nested', 'ü fixture');
  const bytes = Buffer.from([0, 255, 17, 127]);
  await fs.mkdir(path.join(source, 'nested'), { recursive: true });
  await fs.writeFile(path.join(source, name), bytes, { mode: 0o755 });
  for (const gzip of [false, true]) {
    const file = path.join(root, gzip ? 'tool.tar.gz' : 'tool.tar');
    const cwd = file + '-result';
    await fs.mkdir(cwd);
    await tar.create({ file, cwd: source, portable: true, prefix: 'tool', gzip }, ['.']);
    await tar.extract({ file, cwd, strip: 1 });
    assert.deepEqual(await fs.readFile(path.join(cwd, name)), bytes);
    if (process.platform !== 'win32') assert((await fs.stat(path.join(cwd, name))).mode & 0o100);
  }
});

// An existing Node/Electron header cache masks a broken tar streaming API.
// Serve a tiny distribution locally so every platform exercises a cold install.
test('the native rebuild tool streams and validates fresh Node headers', async t => {
  const { createHash } = require('node:crypto');
  const { createServer } = require('node:http');
  const { promisify } = require('node:util');
  const run = promisify(require('node:child_process').execFile);
  const rebuild = createRequire(builder.resolve('@electron/rebuild'));
  const cli = rebuild.resolve('node-gyp/bin/node-gyp.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tote-headers-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const version = '22.24.0';
  const source = path.join(root, 'node');
  const header = path.join('include', 'node', 'node.h');
  await fs.mkdir(path.dirname(path.join(source, header)), { recursive: true });
  await fs.writeFile(path.join(source, header), 'test header');
  const name = `node-v${version}-headers.tar.gz`, file = path.join(root, name);
  await tar.create({ file, cwd: source, prefix: `node-v${version}`, gzip: true }, ['.']);
  const files = { [name]: await fs.readFile(file), [`win-${process.arch}/node.lib`]: Buffer.from('library') };
  const sums = Object.entries(files).map(([key, data]) =>
    createHash('sha256').update(data).digest('hex') + '  ' + key).join('\n');
  const server = createServer((req, res) => {
    const key = req.url.slice(`/v${version}/`.length);
    if (key === 'SHASUMS256.txt') return res.end(sums);
    if (Object.hasOwn(files, key)) return res.end(files[key]);
    res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const dir = path.join(root, 'headers');
    await run(process.execPath, [cli, 'install', '--target=' + version, '--devdir=' + dir,
      '--dist-url=http://127.0.0.1:' + server.address().port], { cwd: root, timeout: 15000,
      env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
    assert.equal(await fs.readFile(path.join(dir, version, header), 'utf8'), 'test header');
  } finally { server.close(); }
});
