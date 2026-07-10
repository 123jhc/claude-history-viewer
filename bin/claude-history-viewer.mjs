#!/usr/bin/env node
import process from 'node:process';
import { createViewerServer } from '../src/server.mjs';
import { openBrowser } from '../src/open-browser.mjs';

function parseArguments(args) {
  const options = { open: true, idleTimeoutMs: 45_000, configDir: undefined };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--no-open') options.open = false;
    else if (argument === '--config-dir' && args[index + 1]) options.configDir = args[++index];
    else if (argument === '--idle-ms' && args[index + 1]) {
      const value = Number(args[++index]);
      if (!Number.isSafeInteger(value) || value < 1_000) throw new TypeError('--idle-ms must be at least 1000.');
      options.idleTimeoutMs = value;
    } else if (argument === '--help') {
      options.help = true;
    } else {
      throw new TypeError(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function usage() {
  return [
    'Claude History Viewer',
    '',
    'Usage: node bin/claude-history-viewer.mjs [--no-open] [--config-dir PATH] [--idle-ms NUMBER]',
    '',
    'The helper reads retained Claude transcripts in place and serves them on loopback only.'
  ].join('\n');
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const viewer = createViewerServer({
    configDir: options.configDir,
    host: '127.0.0.1',
    port: 0,
    idleTimeoutMs: options.idleTimeoutMs
  });
  const origin = await viewer.listen();
  const launchUrl = `${origin}/#token=${encodeURIComponent(viewer.token)}`;

  const stop = async () => {
    await viewer.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  if (options.open) {
    const browser = openBrowser(launchUrl);
    if (browser.error || browser.status !== 0) {
      process.stdout.write(`Open this local URL: ${launchUrl}\n`);
    } else {
      process.stdout.write(`Claude History Viewer opened on ${origin}.\n`);
    }
  } else {
    process.stdout.write(`${launchUrl}\n`);
  }
}

main().catch((error) => {
  process.stderr.write(`Unable to start Claude History Viewer: ${error.message}\n`);
  process.exitCode = 1;
});
