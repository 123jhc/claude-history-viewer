import { constants as fsConstants } from 'node:fs';
import { access, lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { createHmac, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';

const DEFAULT_METADATA_BYTES = 128 * 1024;

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function opaqueId(secret, namespace, value) {
  return createHmac('sha256', secret)
    .update(namespace)
    .update('\0')
    .update(value)
    .digest('base64url')
    .slice(0, 24);
}

function firstText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;

  const text = content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
  return text || null;
}

async function readLightweightMetadata(filePath, maxBytes) {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/);
    let firstPrompt = null;
    let sessionId = null;
    let timestamp = null;
    let cwd = null;

    for (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }

      sessionId ??= typeof record.sessionId === 'string' ? record.sessionId : null;
      timestamp ??= typeof record.timestamp === 'string' ? record.timestamp : null;
      cwd ??= typeof record.cwd === 'string' ? record.cwd : null;

      if (!firstPrompt && record.type === 'user') {
        firstPrompt = firstText(record.message?.content);
      }

      if (firstPrompt && sessionId && timestamp && cwd) break;
    }

    return { firstPrompt, sessionId, timestamp, cwd };
  } finally {
    await handle.close();
  }
}

async function* walkTranscriptFiles(directory, onError) {
  let entries;
  try {
    entries = await opendir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    onError?.(error, directory);
    return;
  }

  for await (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      yield* walkTranscriptFiles(entryPath, onError);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      yield entryPath;
    }
  }
}

export function resolveClaudeConfigDir({ env = process.env, home = homedir() } = {}) {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return path.resolve(configured || path.join(home, '.claude'));
}

export async function discoverSessions({
  configDir,
  env = process.env,
  home,
  idSecret = randomBytes(32),
  metadataBytes = DEFAULT_METADATA_BYTES
} = {}) {
  const requestedRoot = path.resolve(configDir || resolveClaudeConfigDir({ env, home }));
  const projectsPath = path.join(requestedRoot, 'projects');
  const diagnostics = [];
  const sessions = [];
  const projects = new Map();

  let sourceRoot;
  let projectsRoot;
  try {
    sourceRoot = await realpath(requestedRoot);
    projectsRoot = await realpath(projectsPath);
    if (!isWithin(sourceRoot, projectsRoot)) {
      throw new Error('Claude projects directory resolves outside the configured source root.');
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { sourceRoot: requestedRoot, projects: [], sessions: [], diagnostics: [] };
    }
    return {
      sourceRoot: requestedRoot,
      projects: [],
      sessions: [],
      diagnostics: [{ code: 'source-unreadable', message: error.message }]
    };
  }

  for await (const candidatePath of walkTranscriptFiles(projectsRoot, (error, directory) => {
    diagnostics.push({
      code: 'directory-unreadable',
      message: `${path.basename(directory)}: ${error.code ?? error.message}`
    });
  })) {
    try {
      const fileInfo = await lstat(candidatePath);
      if (!fileInfo.isFile()) continue;
      await access(candidatePath, fsConstants.R_OK);

      const filePath = await realpath(candidatePath);
      if (!isWithin(projectsRoot, filePath)) {
        diagnostics.push({ code: 'unsafe-path', message: 'Skipped a transcript outside the projects root.' });
        continue;
      }

      const relativePath = path.relative(projectsRoot, filePath);
      const relativeParts = relativePath.split(path.sep);
      const projectKey = relativeParts.length > 1 ? relativeParts[0] : '.';
      const metadata = await readLightweightMetadata(filePath, metadataBytes);
      const fileStat = await stat(filePath);
      const projectName = metadata.cwd ? path.basename(metadata.cwd) || projectKey : projectKey;
      const projectId = opaqueId(idSecret, 'project', projectKey);

      if (!projects.has(projectId)) {
        projects.set(projectId, { id: projectId, name: projectName });
      }

      sessions.push({
        id: opaqueId(idSecret, 'session', relativePath),
        projectId,
        sourceSessionId: metadata.sessionId,
        sourceName: path.basename(filePath, '.jsonl'),
        firstPrompt: metadata.firstPrompt,
        timestamp: metadata.timestamp,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        source: { filePath, relativePath }
      });
    } catch (error) {
      diagnostics.push({
        code: 'transcript-unreadable',
        message: `${path.basename(candidatePath)}: ${error.code ?? error.message}`
      });
    }
  }

  sessions.sort((left, right) => right.mtimeMs - left.mtimeMs || left.sourceName.localeCompare(right.sourceName));
  const projectList = [...projects.values()]
    .map((project) => ({
      ...project,
      sessionCount: sessions.filter((session) => session.projectId === project.id).length
    }))
    .sort((left, right) => left.name.localeCompare(right.name));

  return { sourceRoot, projects: projectList, sessions, diagnostics };
}

export function publicDiscovery(discovery) {
  return {
    projects: discovery.projects,
    sessions: discovery.sessions.map(({ source: _source, ...session }) => session),
    diagnostics: discovery.diagnostics
  };
}
