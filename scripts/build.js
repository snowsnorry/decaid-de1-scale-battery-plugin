// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const files = ['manifest.json', 'plugin.js', 'LICENSE'];
const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
if (version !== JSON.parse(readFileSync('package.json', 'utf8')).version) {
  throw new Error('Package and plugin versions must match.');
}
const output = 'dist/scale-battery-' + version + '.zip';
mkdirSync('dist', { recursive: true });
writeFileSync(output, execFileSync('zip', ['-qX', '-', ...files]));
console.log('Built ' + output);
