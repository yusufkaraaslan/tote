import releaseVersion from '../../scripts/release-version.js';
import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { copyAssets } from './assets.mjs';

releaseVersion.check();
await mkdir('dist', { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, outfile: 'dist/app.js', format: 'iife', target: 'chrome100' });
await copyAssets('dist');
