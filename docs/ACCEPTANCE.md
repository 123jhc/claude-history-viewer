# Acceptance Criteria

## A1 — Discover retained history

Given a Claude data directory containing multiple project transcripts, the viewer lists all readable sessions under their projects. `CLAUDE_CONFIG_DIR` overrides the default location.

## A2 — Faithful ordered rendering

For a selected session, user messages, assistant messages, system records, tool calls, and tool results appear in source order without generated summaries or labels.

## A3 — Tool calls default to collapsed

Tool calls and results are present in the document but collapsed on first render. Expanding one reveals its complete available input and output.

## A4 — Unknown and malformed records are recoverable

An unknown record type appears as a raw fallback. A malformed line creates a diagnostic. Valid records before and after either condition remain visible.

## A5 — Exact-text search

A query finds matching retained sessions and returns bounded snippets. Search creates no persistent transcript copy or index.

## A6 — Active-session refresh

While a selected transcript grows, new valid records appear without reopening the viewer. No watcher remains after the helper exits.

## A7 — Zero-copy and read-only

Running discovery, browsing, and search does not change source file contents, permissions, or modification times and does not create a conversation database, archive, or browser content cache.

## A8 — Local-only service

The server binds only to loopback, requires its per-launch token, exposes no write endpoint, loads no remote asset, and escapes untrusted transcript content.

## A9 — Bounded resource use

Listing sessions does not load every transcript body. Large tool results are read only when expanded. Search and parsing operate incrementally.

## A10 — Honest retention

When a source transcript disappears, it disappears from the viewer. The UI states that history availability follows Claude Code retention.
