#!/usr/bin/env node
/**
 * Cross-platform dev runner.
 *
 * The obvious `npm run dev:server & npm run dev:web` does not work in
 * PowerShell (`&` is a reserved call operator there, not a backgrounding
 * token), and `concurrently` would be a dependency for something Node can do
 * in 40 lines. This spawns both workspaces, prefixes their output, and tears
 * the other one down when either exits.
 */
import { spawn } from 'node:child_process';
import process from 'node:process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** @type {ReadonlyArray<{name: string, color: string, args: string[]}>} */
const targets = [
  { name: 'server', color: '[36m', args: ['run', 'dev', '--workspace=@hydra/server'] },
  { name: 'web', color: '[35m', args: ['run', 'dev', '--workspace=@hydra/web'] },
];

const RESET = '[0m';
const children = [];
let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  process.exit(code);
}

for (const target of targets) {
  const child = spawn(npm, target.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  children.push(child);

  const prefix = `${target.color}[${target.name}]${RESET} `;
  const relay = (stream, sink) => {
    let buffered = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffered += chunk;
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) sink.write(`${prefix}${line}\n`);
    });
  };
  relay(child.stdout, process.stdout);
  relay(child.stderr, process.stderr);

  child.on('exit', (code) => {
    process.stderr.write(`${prefix}exited with code ${code}\n`);
    shutdown(code ?? 1);
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
