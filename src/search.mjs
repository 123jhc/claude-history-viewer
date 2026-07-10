import { readTranscriptLines } from './parser.mjs';

export const SEARCH_LIMITS = Object.freeze({
  queryChars: 200,
  results: 100,
  snippetChars: 240
});

function* stringValues(value) {
  const pending = [value];
  const seen = new Set();

  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current === 'string') {
      yield current;
    } else if (current && typeof current === 'object' && !seen.has(current)) {
      seen.add(current);
      if (Array.isArray(current)) {
        for (let index = current.length - 1; index >= 0; index -= 1) pending.push(current[index]);
      } else {
        const values = Object.values(current);
        for (let index = values.length - 1; index >= 0; index -= 1) pending.push(values[index]);
      }
    }
  }
}

function boundedSnippet(text, matchIndex, queryLength, limit) {
  if (text.length <= limit) return text;
  const sliceLimit = Math.max(1, limit - 2);
  const context = Math.max(0, sliceLimit - queryLength);
  const start = Math.max(0, matchIndex - Math.floor(context / 2));
  const end = Math.min(text.length, start + sliceLimit);
  const adjustedStart = Math.max(0, end - sliceLimit);
  return `${adjustedStart > 0 ? '…' : ''}${text.slice(adjustedStart, end)}${end < text.length ? '…' : ''}`;
}

function findMatch(record, query, { caseSensitive, snippetChars }) {
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  for (const value of stringValues(record)) {
    const haystack = caseSensitive ? value : value.toLocaleLowerCase();
    const matchIndex = haystack.indexOf(needle);
    if (matchIndex !== -1) {
      return boundedSnippet(value, matchIndex, query.length, snippetChars);
    }
  }
  return null;
}

export async function* searchSessions(store, {
  query,
  caseSensitive = false,
  maxResults = SEARCH_LIMITS.results,
  snippetChars = SEARCH_LIMITS.snippetChars,
  signal
} = {}) {
  if (typeof query !== 'string' || query.length === 0 || query.length > SEARCH_LIMITS.queryChars) {
    throw new TypeError(`Search query must contain 1-${SEARCH_LIMITS.queryChars} characters.`);
  }
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > SEARCH_LIMITS.results) {
    throw new TypeError(`Search result limit must be between 1 and ${SEARCH_LIMITS.results}.`);
  }
  if (!Number.isSafeInteger(snippetChars) || snippetChars < 40 || snippetChars > SEARCH_LIMITS.snippetChars) {
    throw new TypeError(`Search snippet limit must be between 40 and ${SEARCH_LIMITS.snippetChars}.`);
  }

  const sessions = await store.internalSessions();
  let yielded = 0;

  for (const candidate of sessions) {
    if (signal?.aborted || yielded >= maxResults) return;
    const session = await store.sourceForSearch(candidate.id);
    if (!session) continue;

    try {
      for await (const line of readTranscriptLines(session.source.filePath, { signal })) {
        if (signal?.aborted || yielded >= maxResults) return;
        if (!line.text.trim()) continue;

        let searchable;
        try {
          searchable = JSON.parse(line.text.replace(/^\uFEFF/, ''));
        } catch {
          searchable = line.text;
        }

        const snippet = findMatch(searchable, query, { caseSensitive, snippetChars });
        if (snippet === null) continue;

        yielded += 1;
        yield {
          session: {
            id: session.id,
            projectId: session.projectId,
            sourceSessionId: session.sourceSessionId,
            sourceName: session.sourceName,
            firstPrompt: session.firstPrompt,
            timestamp: session.timestamp
          },
          lineNumber: line.lineNumber,
          snippet
        };
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (error.code === 'ENOENT' || error.code === 'EACCES') continue;
      throw error;
    }
  }
}
