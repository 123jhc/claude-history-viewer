# Project Instructions

## Goal

Build a fast, local, read-only history viewer for Claude Code CLI sessions. Preserve the original conversation faithfully and make long terminal sessions comfortable to browse.

## Sources of truth

Read these in order before changing implementation code:

1. `docs/PRODUCT.md`
2. `docs/ARCHITECTURE.md`
3. `docs/ACCEPTANCE.md`
4. `docs/DECISIONS.md`
5. `TASKS.md`

When documents conflict, the earlier document wins. Update the relevant decision before changing a fixed product boundary.

## Non-negotiable constraints

- Treat Claude transcript files as read-only.
- Do not copy, archive, import, migrate, or normalize transcripts into persistent storage.
- Do not add SQLite, IndexedDB, localStorage conversation caches, telemetry, analytics, or cloud services.
- Do not silently change `cleanupPeriodDays` or any other Claude Code setting.
- Do not call an LLM to title, summarize, tag, classify, or reorganize sessions.
- Preserve user messages, assistant messages, thinking blocks present in source data, tool calls, tool results, system entries, and unknown future entry types.
- Collapse tool calls in the UI by default; never discard them.
- Bind any HTTP listener to loopback only. Do not load scripts, fonts, styles, or assets from a CDN.
- Use synthetic fixtures in tests. Never commit real files from `~/.claude`.
- Prefer Node built-ins. Add a runtime dependency only when it removes substantial complexity and document the decision.

## Development loop

1. Pick one task from `TASKS.md`.
2. Turn one matching TODO contract into a failing executable test.
3. Implement the smallest vertical slice.
4. Add a synthetic fixture for every new transcript shape.
5. Make malformed and unknown records recoverable with diagnostics.
6. Run `npm run check`.
7. Update `TASKS.md` only after the acceptance criterion is demonstrably met.

## Change discipline

- Keep parsing, discovery, search, HTTP transport, and rendering separate.
- Never let the UI read arbitrary filesystem paths supplied by a browser request.
- Stream or read on demand; do not eagerly load every transcript and tool result.
- Avoid background daemons. The helper process should exist only while the viewer is in use.
- Preserve unknown JSON fields in a raw fallback representation.
- A bad line may produce a diagnostic but must not hide the rest of the session.

## Definition of done

A slice is done only when its executable tests pass, `npm run check` succeeds, and the corresponding acceptance criterion in `docs/ACCEPTANCE.md` can be verified without writing to Claude's data directory.
