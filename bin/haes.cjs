#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

const argv = process.argv.slice(2);
const root = resolve(__dirname, '..');
const python = process.platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']];

for (const [command, ...prefix] of python) {
  const probe = spawnSync(command, [...prefix, '-c', 'import sys; sys.exit(sys.version_info < (3, 11))'], {
    stdio: 'ignore', windowsHide: true,
  });
  if (probe.status !== 0) continue;
  const result = spawnSync(command, [...prefix, '-B', '-m', 'haes_cli', ...argv], {
    stdio: 'inherit',
    env: { ...process.env, PYTHONPATH: root, HAES_CALLER_CWD: process.cwd() },
    cwd: root,
    windowsHide: true,
  });
  process.exit(result.status ?? 1);
}
console.error('HAES requires Python 3.11 or later on PATH.');
process.exit(1);
