// Runs backend + frontend together with prefixed, colourised output.
import { spawn } from 'node:child_process';

const procs = [
  { name: 'api', color: '\x1b[36m', args: ['run', 'dev', '-w', 'backend'] },
  { name: 'web', color: '\x1b[35m', args: ['run', 'dev', '-w', 'frontend'] },
];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const children = procs.map((p) => {
  const child = spawn(npm, p.args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const pipe = (stream, out) =>
    stream.on('data', (d) =>
      String(d).split('\n').filter(Boolean).forEach((l) => out.write(`${p.color}[${p.name}]\x1b[0m ${l}\n`)));
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    console.log(`[${p.name}] exited (${code})`);
    shutdown(code ?? 0);
  });
  return child;
});

let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  children.forEach((c) => c.kill('SIGTERM'));
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
