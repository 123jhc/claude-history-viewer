import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const requiredFiles = [
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  'LICENSE',
  'CHANGELOG.md',
  'commands/history.md',
  'bin/claude-history-viewer.mjs',
  'public/index.html',
  'public/app.js',
  'public/styles.css',
  'src/parser.mjs',
  'src/discovery.mjs',
  'src/server.mjs',
  'src/search.mjs',
  'AGENTS.md',
  'README.md',
  'TASKS.md',
  'docs/PRODUCT.md',
  'docs/ARCHITECTURE.md',
  'docs/ACCEPTANCE.md',
  'docs/DECISIONS.md',
  'docs/VIBE_WORKFLOW.md',
  'harness/fixtures/minimal-session.jsonl',
  'harness/fixtures/tool-session.jsonl',
  'harness/fixtures/edge-session.jsonl',
  'harness/fixtures/sidecar-session.jsonl',
  'harness/fixtures/marker-sidecar-session.jsonl',
  'harness/fixtures/tool-results/synthetic-tool-output.txt'
];

const errors = [];

async function read(relativePath) {
  try {
    return await readFile(path.join(root, relativePath), 'utf8');
  } catch (error) {
    errors.push(`Missing or unreadable file: ${relativePath} (${error.code ?? error.message})`);
    return '';
  }
}

for (const file of requiredFiles) {
  await read(file);
}

const manifest = JSON.parse(await read('.claude-plugin/plugin.json'));
const packageJson = JSON.parse(await read('package.json'));

if (manifest.name !== 'claude-history-viewer') {
  errors.push('Plugin manifest name must be claude-history-viewer.');
}

if (packageJson.name !== manifest.name || packageJson.version !== manifest.version) {
  errors.push('package.json name and version must match the plugin manifest.');
}

if (!packageJson.private) {
  errors.push('The development package must remain private.');
}

if (packageJson.dependencies || packageJson.devDependencies) {
  errors.push('Harness baseline must remain dependency-free.');
}

const agentRules = await read('AGENTS.md');
for (const phrase of ['read-only', 'Do not copy', 'loopback', 'synthetic fixtures']) {
  if (!agentRules.includes(phrase)) {
    errors.push(`AGENTS.md is missing required guardrail: ${phrase}`);
  }
}

const browserSource = await read('public/app.js');
for (const unsafeDomApi of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
  if (browserSource.includes(unsafeDomApi)) {
    errors.push(`Browser source must not use unsafe DOM API: ${unsafeDomApi}`);
  }
}

const fixtureDir = path.join(root, 'harness', 'fixtures');
const fixtureFiles = (await readdir(fixtureDir)).filter((name) => name.endsWith('.jsonl')).sort();

for (const fixture of fixtureFiles) {
  const lines = (await read(path.join('harness', 'fixtures', fixture)))
    .split(/\r?\n/)
    .filter(Boolean);
  let malformed = 0;

  for (const [index, line] of lines.entries()) {
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        errors.push(`${fixture}:${index + 1} must contain a JSON object.`);
      }
    } catch {
      malformed += 1;
    }
  }

  const expectedMalformed = fixture === 'edge-session.jsonl' ? 1 : 0;
  if (malformed !== expectedMalformed) {
    errors.push(`${fixture} expected ${expectedMalformed} malformed line(s), found ${malformed}.`);
  }
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`ERROR: ${error}`);
  }
  process.exit(1);
}

console.log(`Harness valid: ${requiredFiles.length} required files, ${fixtureFiles.length} synthetic fixtures.`);
