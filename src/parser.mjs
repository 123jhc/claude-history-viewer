import { createReadStream } from 'node:fs';

const DEFAULT_DIAGNOSTIC_PREVIEW = 500;

function without(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return {};
  const omitted = new Set(keys);
  return Object.fromEntries(Object.entries(object).filter(([key]) => !omitted.has(key)));
}

function preview(value, limit = DEFAULT_DIAGNOSTIC_PREVIEW) {
  const text = String(value ?? '');
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function serializedLength(value) {
  if (typeof value === 'string') return value.length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

export function persistedOutputMarker(content) {
  const values = typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
      : [];

  for (const value of values) {
    if (!value.includes('<persisted-output>')) continue;
    const pathMatch = value.match(/Full output saved to:\s*([^\r\n]+)/);
    const sizeMatch = value.match(/Output too large \(([\d,]+) bytes?\)/);
    return {
      path: pathMatch?.[1]?.trim() || null,
      size: sizeMatch ? Number(sizeMatch[1].replaceAll(',', '')) : null
    };
  }
  return null;
}

function normalizeContentBlock(block, blockIndex, options = {}) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    return {
      kind: 'unknown-block',
      blockIndex,
      sourceType: null,
      raw: block
    };
  }

  if (block.type === 'text') {
    return {
      kind: 'text',
      blockIndex,
      text: typeof block.text === 'string' ? block.text : String(block.text ?? ''),
      extra: without(block, ['type', 'text'])
    };
  }

  if (block.type === 'thinking') {
    return {
      kind: 'thinking',
      blockIndex,
      thinking: typeof block.thinking === 'string' ? block.thinking : String(block.thinking ?? ''),
      signature: block.signature ?? null,
      extra: without(block, ['type', 'thinking', 'signature'])
    };
  }

  if (block.type === 'tool_use') {
    return {
      kind: 'tool-use',
      blockIndex,
      id: block.id ?? null,
      name: block.name ?? null,
      input: block.input ?? null,
      collapsed: true,
      extra: without(block, ['type', 'id', 'name', 'input'])
    };
  }

  if (block.type === 'tool_result') {
    const marker = persistedOutputMarker(block.content);
    const contentLength = Number.isSafeInteger(marker?.size) ? marker.size : serializedLength(block.content);
    const deferred = Boolean(marker) || (Number.isFinite(options.deferToolResultsAbove)
      && contentLength > options.deferToolResultsAbove);
    return {
      kind: 'tool-result',
      blockIndex,
      toolUseId: block.tool_use_id ?? null,
      content: deferred ? null : block.content ?? null,
      contentLength,
      deferred,
      deferredLocator: deferred ? {
        lineNumber: options.lineNumber,
        blockIndex,
        sidecarPath: marker?.path ?? null,
        sidecarMarker: Boolean(marker)
      } : null,
      isError: Boolean(block.is_error),
      collapsed: true,
      extra: without(block, ['type', 'tool_use_id', 'content', 'is_error'])
    };
  }

  return {
    kind: 'unknown-block',
    blockIndex,
    sourceType: typeof block.type === 'string' ? block.type : null,
    raw: block
  };
}

function normalizeMessageContent(content, options) {
  if (typeof content === 'string') {
    return [{ kind: 'text', blockIndex: 0, text: content, extra: {} }];
  }

  if (Array.isArray(content)) {
    return content.map((block, index) => normalizeContentBlock(block, index, options));
  }

  if (content == null) return [];
  return [{ kind: 'unknown-block', blockIndex: 0, sourceType: null, raw: content }];
}

export function normalizeRecord(record, {
  lineNumber,
  startOffset = null,
  endOffset = null,
  deferToolResultsAbove = Number.POSITIVE_INFINITY
} = {}) {
  const common = {
    lineNumber,
    startOffset,
    endOffset,
    sourceType: typeof record.type === 'string' ? record.type : null,
    sessionId: record.sessionId ?? null,
    uuid: record.uuid ?? null,
    parentUuid: record.parentUuid ?? null,
    timestamp: record.timestamp ?? null
  };

  if (record.type === 'user' || record.type === 'assistant') {
    const message = record.message && typeof record.message === 'object' ? record.message : {};
    const blocks = normalizeMessageContent(message.content, {
      lineNumber,
      deferToolResultsAbove
    });
    const rawPersistedOutputPath = record.toolUseResult?.persistedOutputPath
      ?? record.toolUseResult?.rawOutputPath;
    const persistedOutputPath = typeof rawPersistedOutputPath === 'string'
      ? rawPersistedOutputPath
      : null;
    const shouldDeferToolMetadata = Boolean(persistedOutputPath)
      || (Number.isFinite(deferToolResultsAbove)
        && serializedLength(record.toolUseResult) > deferToolResultsAbove);
    if (shouldDeferToolMetadata) {
      const toolBlocks = blocks.filter((block) => block.kind === 'tool-result');
      if (toolBlocks.length === 0 && record.toolUseResult != null) {
        toolBlocks.push({
          kind: 'tool-result',
          blockIndex: null,
          toolUseId: null,
          content: null,
          contentLength: Number.isSafeInteger(record.toolUseResult?.persistedOutputSize)
            ? record.toolUseResult.persistedOutputSize
            : serializedLength(record.toolUseResult),
          deferred: true,
          deferredLocator: {
            lineNumber,
            blockIndex: null,
            sidecarPath: persistedOutputPath,
            sidecarMarker: false
          },
          isError: false,
          collapsed: true,
          extra: { source: 'toolUseResult' }
        });
        blocks.push(toolBlocks[0]);
      }
      for (const block of toolBlocks) {
        if (block.kind !== 'tool-result') continue;
        block.content = null;
        block.deferred = true;
        block.contentLength = Number.isSafeInteger(record.toolUseResult?.persistedOutputSize)
          ? record.toolUseResult.persistedOutputSize
          : block.contentLength;
        block.deferredLocator = {
          lineNumber,
          blockIndex: block.blockIndex,
          sidecarPath: persistedOutputPath,
          sidecarMarker: false
        };
      }
    }
    const recordMetadata = without(record, [
      'type',
      'sessionId',
      'uuid',
      'parentUuid',
      'timestamp',
      'message'
    ]);
    if (shouldDeferToolMetadata || blocks.some((block) => block.deferred)) {
      delete recordMetadata.toolUseResult;
    }

    return {
      ...common,
      kind: 'message',
      role: message.role ?? record.type,
      blocks,
      messageMetadata: without(message, ['role', 'content']),
      recordMetadata
    };
  }

  if (record.type === 'system') {
    return {
      ...common,
      kind: 'system',
      subtype: record.subtype ?? null,
      raw: record
    };
  }

  if (['attachment', 'snapshot', 'title', 'mode', 'permission'].includes(record.type)) {
    return {
      ...common,
      kind: 'metadata',
      raw: record
    };
  }

  return {
    ...common,
    kind: 'unknown',
    raw: record
  };
}

function diagnosticFrom(error, line, context) {
  return {
    kind: 'diagnostic',
    sourceType: null,
    lineNumber: context.lineNumber,
    startOffset: context.startOffset ?? null,
    endOffset: context.endOffset ?? null,
    severity: 'warning',
    code: 'malformed-json',
    message: error instanceof Error ? error.message : String(error),
    rawPreview: preview(line),
    transient: context.complete === false
  };
}

export function parseTranscriptLine(line, context = {}) {
  const text = String(line).replace(/^\uFEFF/, '');
  if (text.trim() === '') return null;

  try {
    const record = JSON.parse(text);
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new TypeError('Transcript line must contain a JSON object.');
    }
    return normalizeRecord(record, context);
  } catch (error) {
    return diagnosticFrom(error, text, context);
  }
}

export function parseTranscriptLines(lines) {
  const entries = [];
  let lineNumber = 0;

  for (const item of lines) {
    lineNumber += 1;
    const context = typeof item === 'string'
      ? { lineNumber, complete: true }
      : { lineNumber, complete: true, ...item };
    const entry = parseTranscriptLine(typeof item === 'string' ? item : item.text, context);
    if (entry) entries.push(entry);
  }

  return entries;
}

export async function* readTranscriptLines(filePath, { startOffset = 0, lineNumberOffset = 0, signal } = {}) {
  const stream = createReadStream(filePath, { start: startOffset });
  let pendingChunks = [];
  let pendingLength = 0;
  let absoluteOffset = startOffset;
  let lineNumber = lineNumberOffset;

  const abort = () => stream.destroy(signal?.reason ?? new Error('Read aborted.'));
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });

  try {
    for await (const chunk of stream) {
      let cursor = 0;
      while (cursor < chunk.length) {
        const newlineIndex = chunk.indexOf(0x0a, cursor);
        if (newlineIndex === -1) {
          const remainder = chunk.subarray(cursor);
          pendingChunks.push(remainder);
          pendingLength += remainder.length;
          break;
        }

        const segment = chunk.subarray(cursor, newlineIndex);
        const rawLine = pendingLength === 0
          ? segment
          : Buffer.concat([...pendingChunks, segment], pendingLength + segment.length);
        const byteLength = pendingLength + segment.length + 1;
        lineNumber += 1;
        yield {
          text: rawLine.toString('utf8').replace(/\r$/, ''),
          lineNumber,
          startOffset: absoluteOffset,
          endOffset: absoluteOffset + byteLength,
          complete: true
        };
        absoluteOffset += byteLength;
        pendingChunks = [];
        pendingLength = 0;
        cursor = newlineIndex + 1;
      }
    }

    if (pendingLength > 0) {
      const pending = pendingChunks.length === 1
        ? pendingChunks[0]
        : Buffer.concat(pendingChunks, pendingLength);
      lineNumber += 1;
      yield {
        text: pending.toString('utf8').replace(/\r$/, ''),
        lineNumber,
        startOffset: absoluteOffset,
        endOffset: absoluteOffset + pendingLength,
        complete: false
      };
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    stream.destroy();
  }
}

export async function parseTranscriptFile(filePath, {
  startOffset = 0,
  lineNumberOffset = 0,
  deferToolResultsAbove = Number.POSITIVE_INFINITY,
  signal
} = {}) {
  const entries = [];
  let nextOffset = startOffset;
  let nextLineNumber = lineNumberOffset;
  let trailingOffset = null;

  for await (const line of readTranscriptLines(filePath, { startOffset, lineNumberOffset, signal })) {
    const entry = parseTranscriptLine(line.text, { ...line, deferToolResultsAbove });
    if (!entry) {
      if (line.complete) {
        nextOffset = line.endOffset;
        nextLineNumber = line.lineNumber;
      }
      continue;
    }

    entries.push(entry);
    if (line.complete || entry.kind !== 'diagnostic') {
      nextOffset = line.endOffset;
      nextLineNumber = line.complete ? line.lineNumber : line.lineNumber - 1;
    } else {
      trailingOffset = line.startOffset;
    }
  }

  return { entries, nextOffset, nextLineNumber, trailingOffset };
}
