import { spawnSync } from 'node:child_process';
import process from 'node:process';

function run(command, args, { optional = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: 'pipe'
  });

  if (result.error?.code === 'ENOENT' && optional) {
    console.warn(`SKIP: ${command} is unavailable.`);
    return;
  }

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.error || result.status !== 0) {
    process.exit(result.status || 1);
  }
}

run(process.execPath, ['scripts/validate-harness.mjs']);
run('claude', ['plugin', 'validate', '.'], { optional: true });
run(process.execPath, ['--test', 'tests/*.test.mjs']);
