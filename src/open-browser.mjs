import { spawnSync } from 'node:child_process';
import process from 'node:process';

export function openBrowser(url, { platform = process.platform, spawnProcess = spawnSync } = {}) {
  let command;
  let args;

  if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (platform === 'win32') {
    command = 'cmd';
    args = ['/d', '/s', '/c', 'start', '""', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  return spawnProcess(command, args, {
    stdio: 'ignore'
  });
}
