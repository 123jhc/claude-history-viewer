import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { discoverSessions, publicDiscovery } from './discovery.mjs';
import { parseTranscriptFile, persistedOutputMarker, readTranscriptLines } from './parser.mjs';

const DEFAULT_INLINE_TOOL_RESULT_CHARS = 32 * 1024;

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function publicToolUseResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value ?? null;
  const { persistedOutputPath: _persistedOutputPath, rawOutputPath: _rawOutputPath, ...safe } = value;
  return safe;
}

export class SessionStore {
  #configDir;
  #env;
  #home;
  #idSecret;
  #maxInlineToolResultChars;
  #readSidecar;
  #discovery = null;
  #sessions = new Map();
  #deferredBlocks = new Map();

  constructor({
    configDir,
    env = process.env,
    home,
    idSecret = randomBytes(32),
    maxInlineToolResultChars = DEFAULT_INLINE_TOOL_RESULT_CHARS,
    readSidecar = (filePath) => readFile(filePath, 'utf8')
  } = {}) {
    this.#configDir = configDir;
    this.#env = env;
    this.#home = home;
    this.#idSecret = idSecret;
    this.#maxInlineToolResultChars = maxInlineToolResultChars;
    this.#readSidecar = readSidecar;
  }

  async refresh() {
    const discovery = await discoverSessions({
      configDir: this.#configDir,
      env: this.#env,
      home: this.#home,
      idSecret: this.#idSecret
    });
    this.#discovery = discovery;
    this.#sessions = new Map(discovery.sessions.map((session) => [session.id, session]));
    const activeSessionIds = new Set(this.#sessions.keys());
    for (const [key, locator] of this.#deferredBlocks) {
      if (!activeSessionIds.has(locator.sessionId)) this.#deferredBlocks.delete(key);
    }
    return publicDiscovery(discovery);
  }

  async list() {
    return this.refresh();
  }

  async #resolveSession(id) {
    if (!this.#discovery || !this.#sessions.has(id)) await this.refresh();
    const session = this.#sessions.get(id);
    if (!session) return null;

    try {
      const info = await lstat(session.source.filePath);
      if (!info.isFile() || info.isSymbolicLink()) return null;
      const canonicalPath = await realpath(session.source.filePath);
      if (!isWithin(this.#discovery.sourceRoot, canonicalPath) || canonicalPath !== session.source.filePath) {
        return null;
      }
      return { ...session, source: { ...session.source, filePath: canonicalPath } };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async read(id, { startOffset = 0, lineNumberOffset = 0, signal } = {}) {
    let session = await this.#resolveSession(id);
    if (!session) {
      await this.refresh();
      session = await this.#resolveSession(id);
    }
    if (!session) return null;

    const before = await stat(session.source.filePath);
    const reset = startOffset > before.size;
    const effectiveOffset = reset ? 0 : startOffset;
    const parsed = await parseTranscriptFile(session.source.filePath, {
      startOffset: effectiveOffset,
      lineNumberOffset: reset ? 0 : lineNumberOffset,
      deferToolResultsAbove: this.#maxInlineToolResultChars,
      signal
    });
    this.#registerDeferredBlocks(session, parsed.entries);
    const after = await stat(session.source.filePath);

    return {
      session: {
        id: session.id,
        projectId: session.projectId,
        sourceSessionId: session.sourceSessionId,
        sourceName: session.sourceName,
        firstPrompt: session.firstPrompt,
        timestamp: session.timestamp,
        size: after.size,
        mtimeMs: after.mtimeMs
      },
      entries: parsed.entries,
      nextOffset: parsed.nextOffset,
      nextLineNumber: parsed.nextLineNumber,
      trailingOffset: parsed.trailingOffset,
      reset,
      changedDuringRead: before.size !== after.size || before.mtimeMs !== after.mtimeMs
    };
  }

  #registerDeferredBlocks(session, entries) {
    for (const entry of entries) {
      for (const block of entry.blocks ?? []) {
        if (!block.deferred || !block.deferredLocator) continue;
        const blockId = createHmac('sha256', this.#idSecret)
          .update('tool-result\0')
          .update(session.id)
          .update('\0')
          .update(String(block.deferredLocator.lineNumber))
          .update('\0')
          .update(String(block.deferredLocator.blockIndex))
          .digest('base64url')
          .slice(0, 24);
        this.#deferredBlocks.set(`${session.id}:${blockId}`, {
          sessionId: session.id,
          lineNumber: block.deferredLocator.lineNumber,
          blockIndex: block.deferredLocator.blockIndex,
          sidecarPath: block.deferredLocator.sidecarPath ?? null,
          sidecarMarker: Boolean(block.deferredLocator.sidecarMarker),
          recordSessionId: entry.sessionId,
          toolUseId: block.toolUseId
        });
        block.deferredId = blockId;
        delete block.deferredLocator;
      }
    }
  }

  async readDeferredToolResult(sessionId, blockId, { signal } = {}) {
    const locator = this.#deferredBlocks.get(`${sessionId}:${blockId}`);
    if (!locator) return null;
    const session = await this.#resolveSession(sessionId);
    if (!session) return null;

    for await (const line of readTranscriptLines(session.source.filePath, { signal })) {
      if (line.lineNumber < locator.lineNumber) continue;
      if (line.lineNumber > locator.lineNumber) return null;

      let record;
      try {
        record = JSON.parse(line.text.replace(/^\uFEFF/, ''));
      } catch {
        return null;
      }
      const block = locator.blockIndex === null
        ? null
        : Array.isArray(record.message?.content)
          ? record.message.content[locator.blockIndex]
          : null;
      if (locator.blockIndex !== null && block?.type !== 'tool_result') return null;
      if (locator.blockIndex === null && record.toolUseResult == null) return null;
      let content = block?.content ?? record.toolUseResult ?? null;
      let availableBytes = null;
      if (locator.sidecarPath || locator.sidecarMarker) {
        const currentSidecarPath = record.toolUseResult?.persistedOutputPath
          ?? record.toolUseResult?.rawOutputPath
          ?? persistedOutputMarker(block?.content)?.path
          ?? null;
        if (currentSidecarPath !== locator.sidecarPath) return null;
        const sidecar = await this.#readSafeSidecar(session, locator);
        if (sidecar === null) return null;
        content = sidecar.content;
        availableBytes = sidecar.availableBytes;
      }
      return {
        toolUseId: block?.tool_use_id ?? null,
        content,
        toolUseResult: publicToolUseResult(record.toolUseResult),
        availableBytes,
        isError: Boolean(block?.is_error)
      };
    }
    return null;
  }

  async #readSafeSidecar(session, locator) {
    const projectsRoot = await realpath(path.join(this.#discovery.sourceRoot, 'projects'));
    if (typeof locator.recordSessionId !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(locator.recordSessionId)) return null;
    const relativeSource = path.relative(projectsRoot, session.source.filePath);
    const projectKey = relativeSource.split(path.sep)[0];
    if (!projectKey || projectKey === '..') return null;
    const expectedRootPath = path.join(
      projectsRoot,
      projectKey,
      locator.recordSessionId,
      'tool-results'
    );

    try {
      const expectedRoot = await realpath(expectedRootPath);
      if (!isWithin(projectsRoot, expectedRoot)) return null;
      const derivedCandidates = [];
      if (typeof locator.toolUseId === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(locator.toolUseId)) {
        derivedCandidates.push(path.join(expectedRoot, `${locator.toolUseId}.txt`));
        derivedCandidates.push(path.join(expectedRoot, `${locator.toolUseId}.json`));
      }
      const declaredCandidate = locator.sidecarPath
        ? path.resolve(path.isAbsolute(locator.sidecarPath)
          ? locator.sidecarPath
          : path.join(expectedRoot, locator.sidecarPath))
        : null;
      const candidates = locator.sidecarMarker
        ? [...derivedCandidates, declaredCandidate]
        : [declaredCandidate, ...derivedCandidates];

      for (const candidatePath of new Set(candidates.filter(Boolean))) {
        try {
          const info = await lstat(candidatePath);
          if (!info.isFile() || info.isSymbolicLink()) continue;
          const canonicalPath = await realpath(candidatePath);
          if (!isWithin(expectedRoot, canonicalPath)) continue;
          const rawContent = await this.#readSidecar(canonicalPath);
          let content = rawContent;
          if (path.extname(canonicalPath) === '.json') {
            try {
              const parsed = JSON.parse(rawContent);
              if (Array.isArray(parsed) && parsed.every((block) => block && typeof block === 'object')) {
                content = parsed;
              }
            } catch {
              content = rawContent;
            }
          }
          return { content, availableBytes: Buffer.byteLength(rawContent) };
        } catch (error) {
          if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
        }
      }
      return null;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES') return null;
      throw error;
    }
  }

  async sourceForSearch(id) {
    return this.#resolveSession(id);
  }

  async internalSessions() {
    await this.refresh();
    return [...this.#sessions.values()];
  }
}
