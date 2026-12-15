// Production and both UI fixtures need the same stylesheets and markup.
// Resolve from this package even when the desktop suite starts at repo root.
import { copyFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const sources = [
  '../src/shared/taskBoard.css', '../src/shared/finder.css', '../src/shared/review.css',
  '../src/shared/sessionName.css', '../src/shared/sessionPanel.css', '../src/renderer/remoteWeb.css', 'src/index.html', 'src/styles.css',
  'node_modules/@xterm/xterm/css/xterm.css',
];

export function copyAssets(dir) {
  return Promise.all(sources.map(file => copyFile(
    resolve(import.meta.dirname,'..',file), join(dir,basename(file)),
  )));
}
