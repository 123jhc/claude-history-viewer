import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { parseTranscriptFile, parseTranscriptLines } from '../src/parser.mjs';
import { discoverSessions, publicDiscovery } from '../src/discovery.mjs';
import { createViewerServer } from '../src/server.mjs';
import { openBrowser } from '../src/open-browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fixtureLines(name) {
  return (await readFile(path.join(root, 'harness', 'fixtures', name), 'utf8'))
    .split(/\r?\n/)
    .filter(Boolean);
}

async function requestStatus(url, options) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, options, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject);
    request.end();
  });
}

test('minimal fixture contains ordered user, assistant, and system records', async () => {
  const records = (await fixtureLines('minimal-session.jsonl')).map(JSON.parse);
  assert.deepEqual(records.map((record) => record.type), ['user', 'assistant', 'system']);
  assert.equal(records[0].sessionId, 'fixture-minimal');
  assert.equal(records[1].message.content[0].type, 'text');
});

test('tool fixture preserves thinking, tool use, and tool result shapes', async () => {
  const records = (await fixtureLines('tool-session.jsonl')).map(JSON.parse);
  const blocks = records.flatMap((record) =>
    Array.isArray(record.message?.content) ? record.message.content : []
  );

  assert.ok(blocks.some((block) => block.type === 'thinking'));
  assert.ok(blocks.some((block) => block.type === 'tool_use'));
  assert.ok(blocks.some((block) => block.type === 'tool_result'));
});

test('edge fixture has valid records around exactly one malformed line', async () => {
  const lines = await fixtureLines('edge-session.jsonl');
  const parsed = [];
  let malformed = 0;

  for (const line of lines) {
    try {
      parsed.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
  }

  assert.equal(malformed, 1);
  assert.deepEqual(parsed.map((record) => record.type), ['user', 'future-event', 'assistant']);
});

test('S1 parses a minimal session into an ordered normalized view', async () => {
  const entries = parseTranscriptLines(await fixtureLines('minimal-session.jsonl'));

  assert.deepEqual(entries.map((entry) => entry.kind), ['message', 'message', 'system']);
  assert.deepEqual(entries.map((entry) => entry.sourceType), ['user', 'assistant', 'system']);
  assert.equal(entries[0].blocks[0].text, 'Explain the retry behavior in this synthetic project.');
  assert.equal(entries[1].blocks[0].text, 'The synthetic client retries twice with a fixed delay.');
  assert.deepEqual(entries.map((entry) => entry.lineNumber), [1, 2, 3]);
});
test('S2 marks tool calls and results as collapsed by default', async () => {
  const entries = parseTranscriptLines(await fixtureLines('tool-session.jsonl'));
  const blocks = entries.flatMap((entry) => entry.blocks ?? []);
  const toolUse = blocks.find((block) => block.kind === 'tool-use');
  const toolResult = blocks.find((block) => block.kind === 'tool-result');

  assert.equal(blocks[0].kind, 'text');
  assert.equal(blocks[1].kind, 'thinking');
  assert.equal(toolUse.collapsed, true);
  assert.deepEqual(toolUse.input, { file_path: '/workspace/demo/config.example.json' });
  assert.equal(toolResult.collapsed, true);
  assert.equal(toolResult.content, '{"retryCount":2}');
});
test('S3 preserves unknown records and reports malformed lines', async () => {
  const entries = parseTranscriptLines(await fixtureLines('edge-session.jsonl'));

  assert.deepEqual(entries.map((entry) => entry.kind), [
    'message',
    'unknown',
    'diagnostic',
    'message'
  ]);
  assert.deepEqual(entries[1].raw.futureField, { enabled: true });
  assert.equal(entries[2].code, 'malformed-json');
  assert.equal(entries[2].lineNumber, 3);
  assert.match(entries[2].rawPreview, /intentionally malformed/);
  assert.equal(entries[3].blocks[0].text, 'Valid records after the malformed line remain visible.');
});
test('S4 discovers retained transcripts using CLAUDE_CONFIG_DIR', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-discovery-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-demo');
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    path.join(projectDir, 'fixture.jsonl'),
    `${(await readFile(path.join(root, 'harness', 'fixtures', 'minimal-session.jsonl'), 'utf8'))}`
  );

  const discovery = await discoverSessions({
    env: { CLAUDE_CONFIG_DIR: configDir },
    idSecret: Buffer.alloc(32, 7)
  });
  const publicView = publicDiscovery(discovery);

  assert.equal(publicView.projects.length, 1);
  assert.equal(publicView.projects[0].name, 'demo');
  assert.equal(publicView.sessions.length, 1);
  assert.equal(publicView.sessions[0].sourceSessionId, 'fixture-minimal');
  assert.equal(
    publicView.sessions[0].firstPrompt,
    'Explain the retry behavior in this synthetic project.'
  );
  assert.match(publicView.sessions[0].id, /^[A-Za-z0-9_-]{24}$/);
  assert.equal('source' in publicView.sessions[0], false);
});
test('S5 serves selected sessions through a token-protected loopback API', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-server-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-demo');
  await mkdir(projectDir, { recursive: true });
  await writeFile(
    path.join(projectDir, 'fixture.jsonl'),
    await readFile(path.join(root, 'harness', 'fixtures', 'minimal-session.jsonl'), 'utf8')
  );

  const viewer = createViewerServer({ configDir, token: 'synthetic-test-token' });
  const origin = await viewer.listen();
  context.after(() => viewer.close());

  assert.match(origin, /^http:\/\/127\.0\.0\.1:/);
  assert.equal((await fetch(`${origin}/api/sessions`)).status, 401);

  const headers = { Authorization: 'Bearer synthetic-test-token' };
  const listResponse = await fetch(`${origin}/api/sessions`, { headers });
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.headers.get('cache-control'), 'no-store, max-age=0');
  const list = await listResponse.json();
  assert.equal(list.sessions.length, 1);
  assert.equal(JSON.stringify(list).includes(configDir), false);

  const sessionResponse = await fetch(`${origin}/api/sessions/${list.sessions[0].id}`, { headers });
  assert.equal(sessionResponse.status, 200);
  const session = await sessionResponse.json();
  assert.deepEqual(session.entries.map((entry) => entry.kind), ['message', 'message', 'system']);
});
test('S6 renders messages without injecting transcript HTML', async () => {
  const appSource = await readFile(path.join(root, 'public', 'app.js'), 'utf8');
  const documentSource = await readFile(path.join(root, 'public', 'index.html'), 'utf8');
  const entries = parseTranscriptLines(await fixtureLines('security-session.jsonl'));
  const hostileText = entries[0].blocks[0].text;

  assert.match(hostileText, /<img src=x onerror=/);
  assert.doesNotMatch(appSource, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/);
  assert.match(appSource, /document\.createTextNode/);
  assert.match(appSource, /\.textContent\s*=/);
  assert.equal(documentSource.includes(hostileText), false);
  assert.match(documentSource, /id="session-navigation"/);
  assert.match(documentSource, /id="timeline"/);
});

test('S7 renders tool and raw records in closed accessible details panels', async () => {
  const appSource = await readFile(path.join(root, 'public', 'app.js'), 'utf8');
  assert.match(appSource, /element\('details'/);
  assert.match(appSource, /element\('summary'/);
  assert.match(appSource, /Tool call/);
  assert.match(appSource, /Tool result/);
  assert.match(appSource, /Raw source record/);
  assert.doesNotMatch(appSource, /\.open\s*=\s*true/);
});
test('S8 searches exact text without writing a persistent index', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-search-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-demo');
  await mkdir(projectDir, { recursive: true });
  const transcriptPath = path.join(projectDir, 'fixture.jsonl');
  await writeFile(
    transcriptPath,
    await readFile(path.join(root, 'harness', 'fixtures', 'minimal-session.jsonl'), 'utf8')
  );
  await appendFile(transcriptPath, `${JSON.stringify({
    type: 'user',
    sessionId: 'fixture-minimal',
    message: { role: 'user', content: `${'x'.repeat(220)}bounded-needle${'y'.repeat(220)}` }
  })}\n`);
  const beforeFiles = (await readdir(projectDir)).sort();

  const viewer = createViewerServer({ configDir, token: 'synthetic-search-token' });
  const origin = await viewer.listen();
  context.after(() => viewer.close());
  const response = await fetch(`${origin}/api/search?q=${encodeURIComponent('RETRIES TWICE')}`, {
    headers: { Authorization: 'Bearer synthetic-search-token' }
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
  const matches = (await response.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].session.sourceSessionId, 'fixture-minimal');
  assert.match(matches[0].snippet, /retries twice/);
  assert.ok(matches[0].snippet.length <= 240);
  const boundedResponse = await fetch(`${origin}/api/search?q=bounded-needle`, {
    headers: { Authorization: 'Bearer synthetic-search-token' }
  });
  const boundedMatches = (await boundedResponse.text()).trim().split('\n').filter(Boolean).map(JSON.parse);
  assert.equal(boundedMatches.length, 1);
  assert.ok(boundedMatches[0].snippet.length <= 240);
  assert.deepEqual(beforeFiles, (await readdir(projectDir)).sort());
});
test('S9 refreshes a growing session and uses polling without filesystem watchers', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-refresh-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-demo');
  await mkdir(projectDir, { recursive: true });
  const transcriptPath = path.join(projectDir, 'active.jsonl');
  await writeFile(
    transcriptPath,
    await readFile(path.join(root, 'harness', 'fixtures', 'minimal-session.jsonl'), 'utf8')
  );

  const viewer = createViewerServer({ configDir, token: 'synthetic-refresh-token' });
  const origin = await viewer.listen();
  context.after(() => viewer.close());
  const headers = { Authorization: 'Bearer synthetic-refresh-token' };
  const sessions = await (await fetch(`${origin}/api/sessions`, { headers })).json();
  const sessionId = sessions.sessions[0].id;
  const initial = await (await fetch(`${origin}/api/sessions/${sessionId}`, { headers })).json();

  const appended = {
    type: 'assistant',
    sessionId: 'fixture-minimal',
    timestamp: '2026-01-01T08:00:03.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Appended synthetic record.' }] }
  };
  await appendFile(transcriptPath, `${JSON.stringify(appended)}\n`);
  const incremental = await (await fetch(
    `${origin}/api/sessions/${sessionId}?sinceOffset=${initial.nextOffset}&sinceLine=${initial.nextLineNumber}`,
    { headers }
  )).json();

  assert.equal(incremental.reset, false);
  assert.equal(incremental.entries.length, 1);
  assert.equal(incremental.entries[0].blocks[0].text, 'Appended synthetic record.');
  assert.equal(incremental.entries[0].lineNumber, 4);
  assert.ok(incremental.nextOffset > initial.nextOffset);

  const partialStart = incremental.nextOffset;
  const partialLine = JSON.stringify({ type: 'system', subtype: 'synthetic-active-tail', sessionId: 'fixture-minimal' });
  const splitAt = Math.floor(partialLine.length / 2);
  await appendFile(transcriptPath, partialLine.slice(0, splitAt));
  const partial = await (await fetch(
    `${origin}/api/sessions/${sessionId}?sinceOffset=${partialStart}&sinceLine=${incremental.nextLineNumber}`,
    { headers }
  )).json();
  assert.equal(partial.entries[0].transient, true);
  assert.equal(partial.nextOffset, partialStart);

  await appendFile(transcriptPath, `${partialLine.slice(splitAt)}\n`);
  const completed = await (await fetch(
    `${origin}/api/sessions/${sessionId}?sinceOffset=${partialStart}&sinceLine=${incremental.nextLineNumber}`,
    { headers }
  )).json();
  assert.equal(completed.entries[0].kind, 'system');
  assert.equal(completed.entries[0].lineNumber, 5);

  const storeSource = await readFile(path.join(root, 'src', 'session-store.mjs'), 'utf8');
  assert.doesNotMatch(storeSource, /\b(?:watch|watchFile)\s*\(/);
  await viewer.close();
  assert.equal(viewer.server.listening, false);
});

test('incremental parsing keeps physical line numbers when a final newline arrives later', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'claude-history-tail-lines-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const transcriptPath = path.join(directory, 'tail.jsonl');
  const firstRecord = JSON.stringify({ type: 'system', subtype: 'first' });
  const secondRecord = JSON.stringify({ type: 'system', subtype: 'second' });
  await writeFile(transcriptPath, firstRecord);

  const first = await parseTranscriptFile(transcriptPath);
  assert.equal(first.entries[0].lineNumber, 1);
  assert.equal(first.nextLineNumber, 0);
  await appendFile(transcriptPath, `\n${secondRecord}\n`);
  const second = await parseTranscriptFile(transcriptPath, {
    startOffset: first.nextOffset,
    lineNumberOffset: first.nextLineNumber
  });
  assert.equal(second.entries[0].lineNumber, 2);
  assert.equal(second.nextLineNumber, 2);
});

test('S10 exposes a namespaced history command and helper exits when idle', async () => {
  const command = await readFile(path.join(root, 'commands', 'history.md'), 'utf8');
  const launcher = await readFile(path.join(root, 'scripts', 'launch.mjs'), 'utf8');
  const helper = await readFile(path.join(root, 'bin', 'claude-history-viewer.mjs'), 'utf8');

  assert.match(command, /disable-model-invocation:\s*true/);
  assert.match(command, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/launch\.mjs/);
  assert.match(launcher, /detached:\s*true/);
  assert.match(launcher, /\.unref\(\)/);
  assert.match(launcher, /--no-open/);
  assert.match(launcher, /openBrowser/);
  assert.match(helper, /#token=/);
  assert.match(helper, /idleTimeoutMs:\s*options\.idleTimeoutMs/);

  const viewer = createViewerServer({ token: 'synthetic-idle-token', idleTimeoutMs: 40 });
  const closed = once(viewer.server, 'close');
  await viewer.listen();
  await closed;
  assert.equal(viewer.server.listening, false);

  const calls = [];
  const browserResult = openBrowser('http://127.0.0.1:1234/#token=synthetic', {
    platform: 'linux',
    spawnProcess: (commandName, args, options) => {
      calls.push({ commandName, args, options });
      return { error: Object.assign(new Error('missing opener'), { code: 'ENOENT' }), status: null };
    }
  });
  assert.equal(browserResult.error.code, 'ENOENT');
  assert.equal(calls[0].commandName, 'xdg-open');
});

test('idle shutdown waits until an authenticated request finishes', async () => {
  const store = {
    async list() {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { projects: [], sessions: [], diagnostics: [] };
    }
  };
  const viewer = createViewerServer({
    token: 'synthetic-slow-token',
    idleTimeoutMs: 30,
    store
  });
  const closed = once(viewer.server, 'close');
  const origin = await viewer.listen();
  const response = await fetch(`${origin}/api/sessions`, {
    headers: { Authorization: 'Bearer synthetic-slow-token' }
  });
  assert.equal(response.status, 200);
  await response.json();
  assert.equal(viewer.server.listening, true);
  await closed;
  assert.equal(viewer.server.listening, false);
});

test('S11 enforces local read-only security and defers large tool results', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-security-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-security-demo');
  await mkdir(projectDir, { recursive: true });
  const transcriptPath = path.join(projectDir, 'tools.jsonl');
  const transcript = await readFile(path.join(root, 'harness', 'fixtures', 'tool-session.jsonl'));
  await writeFile(transcriptPath, transcript);
  const outsidePath = path.join(configDir, 'outside.jsonl');
  await writeFile(outsidePath, transcript);
  await symlink(outsidePath, path.join(projectDir, 'unsafe-link.jsonl'));
  const beforeStat = await stat(transcriptPath);
  const beforeFiles = (await readdir(projectDir)).sort();

  const viewer = createViewerServer({
    configDir,
    token: 'synthetic-security-token',
    maxInlineToolResultChars: 8
  });
  const origin = await viewer.listen();
  context.after(() => viewer.close());
  const headers = { Authorization: 'Bearer synthetic-security-token' };

  const shell = await fetch(origin);
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(shell.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal((await fetch(`${origin}/api/search?q=retry`)).status, 401);
  assert.equal((await fetch(`${origin}/api/sessions`, { method: 'POST', headers })).status, 405);
  assert.equal(await requestStatus(`${origin}/api/sessions`, {
    headers: { ...headers, Host: 'attacker.invalid' }
  }), 421);
  assert.equal((await fetch(`${origin}/api/sessions`, {
    headers: { ...headers, Origin: 'https://attacker.invalid' }
  })).status, 403);

  const discovery = await (await fetch(`${origin}/api/sessions`, { headers })).json();
  assert.equal(discovery.sessions.length, 1);
  const sessionId = discovery.sessions[0].id;
  const detail = await (await fetch(`${origin}/api/sessions/${sessionId}`, { headers })).json();
  const deferredEntry = detail.entries.find((entry) =>
    entry.blocks?.some((block) => block.kind === 'tool-result')
  );
  const deferred = deferredEntry.blocks.find((block) => block.kind === 'tool-result');
  assert.equal(deferred.deferred, true);
  assert.equal(deferred.content, null);
  assert.match(deferred.deferredId, /^[A-Za-z0-9_-]{24}$/);
  assert.equal('toolUseResult' in deferredEntry.recordMetadata, false);

  const expanded = await (await fetch(
    `${origin}/api/sessions/${sessionId}/tool-results/${deferred.deferredId}`,
    { headers }
  )).json();
  assert.equal(expanded.content, '{"retryCount":2}');
  assert.deepEqual(expanded.toolUseResult, {
    type: 'text',
    file: { filePath: '/workspace/demo/config.example.json' }
  });
  await (await fetch(`${origin}/api/search?q=retryCount`, { headers })).text();

  const afterStat = await stat(transcriptPath);
  assert.deepEqual(await readFile(transcriptPath), transcript);
  assert.equal(afterStat.size, beforeStat.size);
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  assert.equal(afterStat.mode, beforeStat.mode);
  assert.deepEqual((await readdir(projectDir)).sort(), beforeFiles);

  const documentSource = await readFile(path.join(root, 'public', 'index.html'), 'utf8');
  const styleSource = await readFile(path.join(root, 'public', 'styles.css'), 'utf8');
  const appSource = await readFile(path.join(root, 'public', 'app.js'), 'utf8');
  assert.doesNotMatch(documentSource, /(?:src|href)=["']https?:/i);
  assert.doesNotMatch(styleSource, /@import|url\(\s*["']?https?:/i);
  assert.doesNotMatch(appSource, /\b(?:localStorage|sessionStorage|indexedDB|serviceWorker)\b/);
});

test('persisted tool-result sidecars are opened only on expansion and stay path-isolated', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-sidecar-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-sidecar-demo');
  const toolResultDir = path.join(projectDir, 'fixture-sidecar', 'tool-results');
  await mkdir(toolResultDir, { recursive: true });
  const sidecarPath = path.join(toolResultDir, 'synthetic-tool-output.txt');
  const sidecarContent = await readFile(
    path.join(root, 'harness', 'fixtures', 'tool-results', 'synthetic-tool-output.txt'),
    'utf8'
  );
  await writeFile(sidecarPath, sidecarContent);
  const fixture = await readFile(path.join(root, 'harness', 'fixtures', 'sidecar-session.jsonl'), 'utf8');
  const escapedSidecarPath = JSON.stringify(sidecarPath).slice(1, -1);
  await writeFile(
    path.join(projectDir, 'sidecar.jsonl'),
    fixture.replace('__SIDECAR_PATH__', escapedSidecarPath)
  );

  const outsidePath = path.join(configDir, 'outside-output.txt');
  await writeFile(outsidePath, 'This outside content must never be opened.');
  const escapedOutsidePath = JSON.stringify(outsidePath).slice(1, -1);
  await writeFile(
    path.join(projectDir, 'unsafe-sidecar.jsonl'),
    fixture
      .replace('__SIDECAR_PATH__', escapedOutsidePath)
      .replaceAll('fixture-sidecar', 'fixture-sidecar-unsafe')
  );

  const markerToolResultDir = path.join(projectDir, 'fixture-marker', 'tool-results');
  await mkdir(markerToolResultDir, { recursive: true });
  const markerSidecarPath = path.join(markerToolResultDir, 'tool-marker-1.txt');
  await writeFile(markerSidecarPath, sidecarContent);
  const markerFixture = await readFile(
    path.join(root, 'harness', 'fixtures', 'marker-sidecar-session.jsonl'),
    'utf8'
  );
  await writeFile(
    path.join(projectDir, 'marker-sidecar.jsonl'),
    markerFixture.replace(
      '__SIDECAR_PATH__',
      JSON.stringify(markerSidecarPath).slice(1, -1)
    )
  );
  const jsonToolResultDir = path.join(projectDir, 'fixture-marker-json', 'tool-results');
  await mkdir(jsonToolResultDir, { recursive: true });
  const jsonSidecarPath = path.join(jsonToolResultDir, 'tool-marker-json.json');
  const jsonSidecarContent = [{ type: 'text', text: 'Synthetic JSON sidecar block.' }];
  await writeFile(jsonSidecarPath, JSON.stringify(jsonSidecarContent, null, 2));
  await writeFile(
    path.join(projectDir, 'marker-json-sidecar.jsonl'),
    markerFixture
      .replace('__SIDECAR_PATH__', JSON.stringify(jsonSidecarPath).slice(1, -1))
      .replaceAll('fixture-marker', 'fixture-marker-json')
      .replaceAll('tool-marker-1', 'tool-marker-json')
  );

  let sidecarReads = 0;
  const viewer = createViewerServer({
    configDir,
    token: 'synthetic-sidecar-token',
    readSidecar: async (filePath) => {
      sidecarReads += 1;
      return readFile(filePath, 'utf8');
    }
  });
  const origin = await viewer.listen();
  context.after(() => viewer.close());
  const headers = { Authorization: 'Bearer synthetic-sidecar-token' };
  const discovery = await (await fetch(`${origin}/api/sessions`, { headers })).json();
  const validSession = discovery.sessions.find((session) => session.sourceName === 'sidecar');
  const unsafeSession = discovery.sessions.find((session) => session.sourceName === 'unsafe-sidecar');
  const markerSession = discovery.sessions.find((session) => session.sourceName === 'marker-sidecar');
  const jsonSession = discovery.sessions.find((session) => session.sourceName === 'marker-json-sidecar');

  const validDetail = await (await fetch(`${origin}/api/sessions/${validSession.id}`, { headers })).json();
  const validBlock = validDetail.entries.flatMap((entry) => entry.blocks ?? [])
    .find((block) => block.kind === 'tool-result');
  assert.equal(validBlock.deferred, true);
  assert.equal(validBlock.content, null);
  assert.equal(JSON.stringify(validDetail).includes('Synthetic persisted output line one.'), false);
  assert.equal(sidecarReads, 0);

  const validExpandedResponse = await fetch(
    `${origin}/api/sessions/${validSession.id}/tool-results/${validBlock.deferredId}`,
    { headers }
  );
  assert.equal(validExpandedResponse.status, 200);
  const validExpanded = await validExpandedResponse.json();
  assert.equal(validExpanded.content, sidecarContent);
  assert.equal('persistedOutputPath' in validExpanded.toolUseResult, false);
  assert.equal(JSON.stringify(validExpanded).includes(configDir), false);
  assert.equal(validExpanded.availableBytes, Buffer.byteLength(sidecarContent));
  assert.equal(sidecarReads, 1);

  const markerDetail = await (await fetch(`${origin}/api/sessions/${markerSession.id}`, { headers })).json();
  const markerBlock = markerDetail.entries.flatMap((entry) => entry.blocks ?? [])
    .find((block) => block.kind === 'tool-result');
  assert.equal(markerBlock.deferred, true);
  assert.equal(markerBlock.content, null);
  assert.equal(sidecarReads, 1);
  const markerExpanded = await (await fetch(
    `${origin}/api/sessions/${markerSession.id}/tool-results/${markerBlock.deferredId}`,
    { headers }
  )).json();
  assert.equal(markerExpanded.content, sidecarContent);
  assert.equal(sidecarReads, 2);

  const jsonDetail = await (await fetch(`${origin}/api/sessions/${jsonSession.id}`, { headers })).json();
  const jsonBlock = jsonDetail.entries.flatMap((entry) => entry.blocks ?? [])
    .find((block) => block.kind === 'tool-result');
  assert.equal(sidecarReads, 2);
  const jsonExpanded = await (await fetch(
    `${origin}/api/sessions/${jsonSession.id}/tool-results/${jsonBlock.deferredId}`,
    { headers }
  )).json();
  assert.deepEqual(jsonExpanded.content, jsonSidecarContent);
  assert.equal(sidecarReads, 3);

  const unsafeDetail = await (await fetch(`${origin}/api/sessions/${unsafeSession.id}`, { headers })).json();
  const unsafeBlock = unsafeDetail.entries.flatMap((entry) => entry.blocks ?? [])
    .find((block) => block.kind === 'tool-result');
  assert.equal((await fetch(
    `${origin}/api/sessions/${unsafeSession.id}/tool-results/${unsafeBlock.deferredId}`,
    { headers }
  )).status, 404);
  assert.equal(sidecarReads, 3);
});

test('S12 removes deleted source sessions and explains source-controlled retention', async (context) => {
  const configDir = await mkdtemp(path.join(tmpdir(), 'claude-history-retention-'));
  context.after(() => rm(configDir, { recursive: true, force: true }));
  const projectDir = path.join(configDir, 'projects', '-workspace-demo');
  await mkdir(projectDir, { recursive: true });
  const transcriptPath = path.join(projectDir, 'retained.jsonl');
  await writeFile(
    transcriptPath,
    await readFile(path.join(root, 'harness', 'fixtures', 'minimal-session.jsonl'), 'utf8')
  );

  const viewer = createViewerServer({ configDir, token: 'synthetic-retention-token' });
  const origin = await viewer.listen();
  context.after(() => viewer.close());
  const headers = { Authorization: 'Bearer synthetic-retention-token' };
  const before = await (await fetch(`${origin}/api/sessions`, { headers })).json();
  assert.equal(before.sessions.length, 1);
  const deletedId = before.sessions[0].id;

  await unlink(transcriptPath);
  const after = await (await fetch(`${origin}/api/sessions`, { headers })).json();
  assert.equal(after.sessions.length, 0);
  assert.equal((await fetch(`${origin}/api/sessions/${deletedId}`, { headers })).status, 404);

  const documentSource = await readFile(path.join(root, 'public', 'index.html'), 'utf8');
  const appSource = await readFile(path.join(root, 'public', 'app.js'), 'utf8');
  assert.match(documentSource, /History follows Claude retention/);
  assert.match(documentSource, /reads source transcripts in place/);
  assert.match(appSource, /scheduleDiscoveryRefresh/);
  assert.match(appSource, /source transcript is no longer available/);
});
