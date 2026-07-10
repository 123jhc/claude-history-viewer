import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../src/open-browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let child = null;
try {
  child = spawn(process.execPath, [path.join(root, 'bin', 'claude-history-viewer.mjs'), '--no-open'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  });
  const launchUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(reject, new Error('helper startup timed out')), 5_000);
    let output = '';
    let errors = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback(value);
    };
    child.once('error', (error) => finish(reject, error));
    child.once('exit', (code) => {
      if (code !== null) finish(reject, new Error(errors.trim() || `helper exited with status ${code}`));
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const newline = output.indexOf('\n');
      if (newline !== -1) finish(resolve, output.slice(0, newline).trim());
    });
  });
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
  child = null;

  const browser = openBrowser(launchUrl);
  if (browser.error || browser.status !== 0) {
    process.stdout.write(`Claude History Viewer is running. Open this local URL: ${launchUrl}\n`);
  } else {
    process.stdout.write('Claude History Viewer opened in your browser.\n');
  }
} catch (error) {
  child?.stdout?.destroy();
  child?.stderr?.destroy();
  child?.unref();
  process.stderr.write(`Unable to launch Claude History Viewer: ${error.message}\n`);
  process.exitCode = 1;
}
