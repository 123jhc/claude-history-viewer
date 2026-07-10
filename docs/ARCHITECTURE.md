# Architecture

## Data flow

```text
Claude data directory (read-only)
        │
        ▼
Session discovery
        │
        ▼
Streaming transcript parser
        │
        ├── exact-text search
        └── normalized in-memory view
                    │
                    ▼
             loopback HTTP API
                    │
                    ▼
             static browser UI
```

There is no persistent application database. Memory state is discarded when the local helper exits.

## Component boundaries

### Discovery

- Resolve the source root from `CLAUDE_CONFIG_DIR`, falling back to `~/.claude`.
- Scan `projects/**` for transcript `.jsonl` files and related sidecar tool-result files.
- Return opaque internal identifiers. Never expose arbitrary filesystem access through URL parameters.
- Use file size and modification time to detect active changes while the viewer is open.

### Parser

- Parse JSONL incrementally.
- Recognize user, assistant, system, attachment, snapshot, title, mode, and permission metadata records.
- Preserve ordered content blocks including text, thinking, tool use, and tool result blocks.
- Return diagnostics for malformed lines and a raw fallback for unknown record types.
- Resolve large sidecar tool results only when the user expands them.

### Query and search

- Read source files on demand.
- Search exact text without creating a persistent full-text index.
- Return bounded result snippets and continue scanning without loading all sessions at once.
- Keep any acceleration index in memory only.

### Local HTTP service

- Bind only to `127.0.0.1` or `::1`.
- Use an unguessable per-launch token for browser API requests.
- Expose read-only endpoints only.
- Apply strict content-security and no-cache headers.
- Serve all UI assets from the plugin package; make no external network requests.
- Exit after the browser disconnects and an idle grace period passes.

### Browser UI

- Show project/session navigation and a readable conversation timeline.
- Render text safely; never inject transcript HTML directly.
- Collapse tool calls and results by default.
- Display unknown records and parse diagnostics without breaking the session.
- Poll or subscribe only while a session page is open.

## Runtime choice

Start with Node.js built-ins and dependency-free static assets. This keeps the harness portable and avoids Electron, a persistent daemon, a build pipeline, and package-install work during early iterations.

## Security model

Claude transcripts may contain source code, command output, pasted text, or secrets. The viewer therefore treats all transcript content as untrusted and sensitive:

- read-only filesystem access;
- loopback-only transport;
- no CDN or remote assets;
- no telemetry;
- output escaping and restrictive CSP;
- no browser-provided source paths;
- no persistent content cache.
