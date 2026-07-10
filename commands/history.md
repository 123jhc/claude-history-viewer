---
description: Open the local read-only Claude Code history viewer
disable-model-invocation: true
allowed-tools: ["Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs:*)"]
---

Launch the viewer once:

```!
node "${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs"
```

Return the launcher status to the user. Do not inspect or modify transcript files.
