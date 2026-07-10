(() => {
  'use strict';

  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
  if (window.location.hash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }

  const state = {
    projects: [],
    sessions: [],
    selectedSessionId: null,
    token,
    searchController: null,
    sessionOffset: 0,
    sessionLine: 0,
    pollTimer: null,
    heartbeatTimer: null,
    discoveryTimer: null,
    active: true
  };

  const ui = {
    navigation: document.querySelector('#session-navigation'),
    refreshButton: document.querySelector('#refresh-button'),
    status: document.querySelector('#connection-status'),
    welcome: document.querySelector('#welcome-view'),
    sessionView: document.querySelector('#session-view'),
    sessionProject: document.querySelector('#session-project'),
    sessionTitle: document.querySelector('#session-title'),
    sessionMetadata: document.querySelector('#session-metadata'),
    timeline: document.querySelector('#timeline'),
    searchForm: document.querySelector('#search-form'),
    searchInput: document.querySelector('#search-input'),
    searchView: document.querySelector('#search-results'),
    searchSummary: document.querySelector('#search-summary'),
    searchList: document.querySelector('#search-result-list'),
    closeSearch: document.querySelector('#close-search')
  };

  function element(tag, { className, text, attrs } = {}, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    if (attrs) {
      for (const [name, value] of Object.entries(attrs)) {
        if (value !== null && value !== undefined) node.setAttribute(name, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child !== null && child !== undefined) node.append(child);
    }
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.firstChild.remove();
  }

  function safeJson(value) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  function setStatus(message, type = 'ok') {
    ui.status.textContent = message;
    ui.status.dataset.state = type;
  }

  async function api(pathname, options = {}) {
    if (!state.token) throw new Error('Missing launch token. Open the viewer from its local launcher.');
    const response = await fetch(pathname, {
      ...options,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${state.token}`,
        ...options.headers
      }
    });
    if (!response.ok) {
      const error = new Error(`Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  function sourceLabel(session) {
    return session.firstPrompt || session.sourceSessionId || session.sourceName;
  }

  function displayLabel(session, limit = 74) {
    const label = sourceLabel(session);
    return label.length <= limit ? label : `${label.slice(0, limit - 1)}…`;
  }

  function relativeTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return '';
    const seconds = Math.round((date.valueOf() - Date.now()) / 1000);
    const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    if (Math.abs(seconds) < 60) return formatter.format(seconds, 'second');
    const minutes = Math.round(seconds / 60);
    if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute');
    const hours = Math.round(minutes / 60);
    if (Math.abs(hours) < 24) return formatter.format(hours, 'hour');
    const days = Math.round(hours / 24);
    if (Math.abs(days) < 30) return formatter.format(days, 'day');
    return date.toLocaleDateString();
  }

  function exactTime(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? String(value) : date.toLocaleString();
  }

  function projectFor(projectId) {
    return state.projects.find((project) => project.id === projectId);
  }

  function renderNavigation() {
    clear(ui.navigation);
    if (state.sessions.length === 0) {
      ui.navigation.append(element('p', { className: 'empty-state', text: 'No retained transcripts found.' }));
      return;
    }

    for (const project of state.projects) {
      const sessions = state.sessions.filter((session) => session.projectId === project.id);
      if (sessions.length === 0) continue;
      const group = element('section', { className: 'project-group' });
      group.append(element('h2', { className: 'project-heading' },
        element('span', { text: project.name }),
        element('span', { text: sessions.length })
      ));
      const list = element('div', { className: 'session-list' });

      for (const session of sessions) {
        const button = element('button', {
          className: 'session-button',
          attrs: {
            type: 'button',
            title: sourceLabel(session),
            'aria-current': session.id === state.selectedSessionId ? 'page' : null
          }
        },
        element('span', { className: 'session-name', text: displayLabel(session) }),
        element('span', { className: 'session-time', text: relativeTime(session.timestamp || session.mtimeMs) }),
        element('span', { className: 'session-source', text: session.sourceName })
        );
        button.addEventListener('click', () => loadSession(session.id));
        list.append(button);
      }
      group.append(list);
      ui.navigation.append(group);
    }
  }

  function appendInline(container, text) {
    const tokenPattern = /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)]+\)|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
    let cursor = 0;
    for (const match of text.matchAll(tokenPattern)) {
      if (match.index > cursor) container.append(document.createTextNode(text.slice(cursor, match.index)));
      const tokenText = match[0];
      if (tokenText.startsWith('`')) {
        container.append(element('code', { text: tokenText.slice(1, -1) }));
      } else if (tokenText.startsWith('**')) {
        container.append(element('strong', { text: tokenText.slice(2, -2) }));
      } else if (tokenText.startsWith('*')) {
        container.append(element('em', { text: tokenText.slice(1, -1) }));
      } else {
        const linkMatch = tokenText.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        let safeUrl = null;
        try {
          const parsed = new URL(linkMatch[2], window.location.origin);
          if (['http:', 'https:'].includes(parsed.protocol)) safeUrl = parsed.href;
        } catch {
          safeUrl = null;
        }
        if (safeUrl) {
          container.append(element('a', {
            text: linkMatch[1],
            attrs: { href: safeUrl, target: '_blank', rel: 'noopener noreferrer' }
          }));
        } else {
          container.append(document.createTextNode(linkMatch[1]));
        }
      }
      cursor = match.index + tokenText.length;
    }
    if (cursor < text.length) container.append(document.createTextNode(text.slice(cursor)));
  }

  function isTableDivider(line) {
    return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  }

  function tableCells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
  }

  function renderMarkdown(text) {
    const fragment = document.createDocumentFragment();
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) {
        index += 1;
        continue;
      }

      const fence = line.match(/^\s*```([^\s`]*)\s*$/);
      if (fence) {
        const codeLines = [];
        index += 1;
        while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        fragment.append(element('pre', {}, element('code', {
          className: fence[1] ? `language-${fence[1].replace(/[^A-Za-z0-9_-]/g, '')}` : '',
          text: codeLines.join('\n')
        })));
        continue;
      }

      if (line.includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
        const table = element('table', { className: 'markdown-table' });
        const headRow = element('tr');
        for (const cell of tableCells(line)) {
          const th = element('th');
          appendInline(th, cell);
          headRow.append(th);
        }
        table.append(element('thead', {}, headRow));
        const body = element('tbody');
        index += 2;
        while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
          const row = element('tr');
          for (const cell of tableCells(lines[index])) {
            const td = element('td');
            appendInline(td, cell);
            row.append(td);
          }
          body.append(row);
          index += 1;
        }
        table.append(body);
        fragment.append(table);
        continue;
      }

      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const node = element(`h${heading[1].length}`);
        appendInline(node, heading[2]);
        fragment.append(node);
        index += 1;
        continue;
      }

      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        fragment.append(element('hr'));
        index += 1;
        continue;
      }

      const listMatch = line.match(/^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/);
      if (listMatch) {
        const ordered = Boolean(listMatch[2]);
        const list = element(ordered ? 'ol' : 'ul');
        while (index < lines.length) {
          const itemMatch = lines[index].match(/^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/);
          if (!itemMatch || Boolean(itemMatch[2]) !== ordered) break;
          const item = element('li');
          appendInline(item, itemMatch[3]);
          list.append(item);
          index += 1;
        }
        fragment.append(list);
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quote = element('blockquote');
        const quoteLines = [];
        while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
          quoteLines.push(lines[index].replace(/^\s*>\s?/, ''));
          index += 1;
        }
        appendInline(quote, quoteLines.join('\n'));
        fragment.append(quote);
        continue;
      }

      const paragraphLines = [line];
      index += 1;
      while (index < lines.length && lines[index].trim()) {
        const next = lines[index];
        if (/^\s*```/.test(next) || /^(#{1,4})\s+/.test(next) || /^\s*(?:[-+*]|\d+\.)\s+/.test(next)) break;
        if (next.includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1])) break;
        paragraphLines.push(next);
        index += 1;
      }
      const paragraph = element('p');
      appendInline(paragraph, paragraphLines.join('\n'));
      fragment.append(paragraph);
    }

    return fragment;
  }

  function recordPanel(label, value, className = '') {
    const details = element('details', { className: `record-panel ${className}`.trim() });
    details.append(
      element('summary', { text: label }),
      element('pre', { text: safeJson(value) })
    );
    return details;
  }

  function renderBlock(block) {
    if (block.kind === 'text') return renderMarkdown(block.text);

    if (block.kind === 'thinking') {
      const details = element('details', { className: 'record-panel thinking-panel' });
      details.append(
        element('summary', { text: 'Thinking' }),
        element('pre', { text: block.thinking })
      );
      return details;
    }

    if (block.kind === 'tool-use') {
      const details = element('details', { className: 'record-panel tool-panel' });
      details.append(
        element('summary', {},
          element('span', { text: 'Tool call' }),
          element('span', { className: 'tool-name', text: block.name || 'unknown tool' }),
          element('span', { className: 'tool-state', text: 'collapsed' })
        ),
        element('pre', { text: safeJson(block.input) })
      );
      return details;
    }

    if (block.kind === 'tool-result') {
      const details = element('details', { className: 'record-panel tool-panel' });
      const stateLabel = element('span', {
        className: 'tool-state',
        text: block.deferred ? `${block.contentLength} chars · load on expand` : 'collapsed'
      });
      const output = element('pre', {
        text: block.deferred
          ? 'Large tool output remains in the source transcript until this panel is expanded.'
          : typeof block.content === 'string' ? block.content : safeJson(block.content)
      });
      details.append(
        element('summary', {},
          element('span', { text: block.isError ? 'Tool error' : 'Tool result' }),
          element('span', { className: 'tool-name', text: block.toolUseId || 'unlinked' }),
          stateLabel
        ),
        output
      );
      if (block.deferred && block.deferredId) {
        let loaded = false;
        details.addEventListener('toggle', async () => {
          if (!details.open || loaded) return;
          loaded = true;
          stateLabel.textContent = 'loading…';
          try {
            const result = await api(`/api/sessions/${encodeURIComponent(state.selectedSessionId)}/tool-results/${encodeURIComponent(block.deferredId)}`);
            output.textContent = result.toolUseResult == null
              ? typeof result.content === 'string' ? result.content : safeJson(result.content)
              : safeJson({ content: result.content, toolUseResult: result.toolUseResult });
            stateLabel.textContent = Number.isSafeInteger(result.availableBytes)
              && Number.isSafeInteger(block.contentLength)
              && result.availableBytes < block.contentLength
              ? `loaded ${result.availableBytes} byte source prefix`
              : 'loaded from source';
          } catch {
            loaded = false;
            output.textContent = 'The source tool result is no longer available.';
            stateLabel.textContent = 'unavailable';
          }
        });
      }
      return details;
    }

    return recordPanel(`Unsupported content block${block.sourceType ? ` · ${block.sourceType}` : ''}`, block.raw, 'unknown-panel');
  }

  function entryHeader(label, timestamp) {
    return element('header', { className: 'entry-header' },
      element('span', { className: 'entry-role', text: label }),
      element('time', { className: 'entry-time', text: exactTime(timestamp), attrs: timestamp ? { datetime: timestamp } : {} })
    );
  }

  function renderEntry(entry) {
    const article = element('article', { className: `entry entry-${entry.kind}${entry.role ? ` entry-${entry.role}` : ''}` });

    if (entry.kind === 'message') {
      article.append(entryHeader(entry.role || entry.sourceType || 'message', entry.timestamp));
      const body = element('div', { className: 'entry-body' });
      for (const block of entry.blocks || []) body.append(renderBlock(block));
      if (!body.firstChild) body.append(element('p', { text: 'Empty message record.' }));
      if (Object.keys(entry.messageMetadata || {}).length > 0 || Object.keys(entry.recordMetadata || {}).length > 0) {
        body.append(recordPanel('Source record metadata', {
          message: entry.messageMetadata,
          record: entry.recordMetadata
        }));
      }
      article.append(body);
      return article;
    }

    if (entry.kind === 'diagnostic') {
      article.append(
        entryHeader('Parse diagnostic', null),
        element('p', { text: `Line ${entry.lineNumber}: ${entry.message}` }),
        element('pre', { className: 'diagnostic-preview', text: entry.rawPreview })
      );
      return article;
    }

    if (entry.kind === 'system') {
      article.append(entryHeader(entry.subtype ? `System · ${entry.subtype}` : 'System', entry.timestamp));
      article.append(recordPanel('Complete system record', entry.raw));
      return article;
    }

    if (entry.kind === 'metadata') {
      article.append(entryHeader(entry.sourceType || 'Metadata', entry.timestamp));
      article.append(recordPanel('Complete metadata record', entry.raw));
      return article;
    }

    article.append(entryHeader(entry.sourceType ? `Unsupported · ${entry.sourceType}` : 'Unsupported record', entry.timestamp));
    article.append(recordPanel('Raw source record', entry.raw, 'unknown-panel'));
    return article;
  }

  function showSessionView() {
    ui.welcome.hidden = true;
    ui.searchView.hidden = true;
    ui.sessionView.hidden = false;
  }

  function stopSessionPolling() {
    if (state.pollTimer !== null) window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }

  function stopHeartbeat() {
    if (state.heartbeatTimer !== null) window.clearTimeout(state.heartbeatTimer);
    state.heartbeatTimer = null;
  }

  function scheduleHeartbeat() {
    stopHeartbeat();
    if (!state.active) return;
    state.heartbeatTimer = window.setTimeout(async () => {
      try {
        await api('/api/heartbeat');
      } finally {
        scheduleHeartbeat();
      }
    }, 10_000);
  }

  function stopDiscoveryRefresh() {
    if (state.discoveryTimer !== null) window.clearTimeout(state.discoveryTimer);
    state.discoveryTimer = null;
  }

  function scheduleDiscoveryRefresh() {
    stopDiscoveryRefresh();
    if (!state.active || document.hidden) return;
    state.discoveryTimer = window.setTimeout(async () => {
      try {
        await loadSessions({ quiet: true });
      } catch {
        setStatus('Waiting to refresh retained sessions…', 'error');
      } finally {
        scheduleDiscoveryRefresh();
      }
    }, 15_000);
  }

  function scheduleSessionPoll(sessionId) {
    stopSessionPolling();
    if (state.selectedSessionId !== sessionId || ui.sessionView.hidden || document.hidden) return;
    state.pollTimer = window.setTimeout(async () => {
      try {
        await pollSession(sessionId);
      } catch (error) {
        if (error.status === 404) {
          stopSessionPolling();
          await loadSessions();
          return;
        }
        setStatus('Waiting to refresh source…', 'error');
      }
      if (state.selectedSessionId === sessionId) scheduleSessionPoll(sessionId);
    }, 1500);
  }

  function removeTransientEntries() {
    for (const node of ui.timeline.querySelectorAll('[data-transient="true"]')) node.remove();
  }

  function appendEntries(entries) {
    for (const entry of entries) {
      const node = renderEntry(entry);
      if (entry.transient) node.dataset.transient = 'true';
      ui.timeline.append(node);
    }
  }

  async function pollSession(sessionId) {
    if (state.selectedSessionId !== sessionId || ui.sessionView.hidden || document.hidden) return;
    const result = await api(`/api/sessions/${encodeURIComponent(sessionId)}?sinceOffset=${state.sessionOffset}&sinceLine=${state.sessionLine}`);
    if (state.selectedSessionId !== sessionId) return;

    removeTransientEntries();
    if (result.reset) clear(ui.timeline);
    appendEntries(result.entries);
    state.sessionOffset = result.nextOffset;
    state.sessionLine = result.nextLineNumber;
    if (result.entries.some((entry) => !entry.transient)) setStatus('Updated from active source');
  }

  async function loadSession(sessionId) {
    stopSessionPolling();
    state.selectedSessionId = sessionId;
    renderNavigation();
    const sessionSummary = state.sessions.find((session) => session.id === sessionId);
    if (!sessionSummary) return;

    showSessionView();
    ui.sessionProject.textContent = projectFor(sessionSummary.projectId)?.name || '';
    ui.sessionTitle.textContent = sourceLabel(sessionSummary);
    ui.sessionMetadata.textContent = `${sessionSummary.sourceName} · ${exactTime(sessionSummary.timestamp || sessionSummary.mtimeMs)}`;
    clear(ui.timeline);
    ui.timeline.append(element('p', { className: 'empty-state', text: 'Reading source transcript…' }));

    try {
      const result = await api(`/api/sessions/${encodeURIComponent(sessionId)}`);
      if (state.selectedSessionId !== sessionId) return;
      clear(ui.timeline);
      appendEntries(result.entries);
      if (result.entries.length === 0) ui.timeline.append(element('p', { className: 'empty-state', text: 'This transcript has no readable records.' }));
      state.sessionOffset = result.nextOffset;
      state.sessionLine = result.nextLineNumber;
      setStatus('Local source ready');
      scheduleSessionPoll(sessionId);
    } catch (error) {
      clear(ui.timeline);
      ui.timeline.append(element('p', { className: 'empty-state', text: error.status === 404 ? 'This source transcript is no longer available.' : error.message }));
      setStatus('Unable to read source', 'error');
    }
  }

  async function loadSessions({ quiet = false } = {}) {
    if (!quiet) setStatus('Refreshing…');
    const discovery = await api('/api/sessions');
    state.projects = discovery.projects;
    state.sessions = discovery.sessions;
    if (state.selectedSessionId && !state.sessions.some((session) => session.id === state.selectedSessionId)) {
      state.selectedSessionId = null;
      ui.sessionView.hidden = true;
      ui.welcome.hidden = false;
    }
    renderNavigation();
    if (!quiet) setStatus('Local source ready');
  }

  function appendSearchHit(hit) {
    const session = hit.session;
    const button = element('button', { className: 'search-hit', attrs: { type: 'button' } },
      element('strong', { text: sourceLabel(session) }),
      element('span', { text: hit.snippet })
    );
    button.addEventListener('click', async () => {
      if (!state.sessions.some((item) => item.id === session.id)) await loadSessions();
      await loadSession(session.id);
    });
    ui.searchList.append(button);
  }

  async function search(query) {
    stopSessionPolling();
    state.searchController?.abort();
    state.searchController = new AbortController();
    ui.welcome.hidden = true;
    ui.sessionView.hidden = true;
    ui.searchView.hidden = false;
    clear(ui.searchList);
    ui.searchSummary.textContent = `Scanning retained source files for “${query}”…`;
    setStatus('Searching source…');

    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${state.token}` },
      signal: state.searchController.signal
    });
    if (!response.ok) throw new Error(`Search failed (${response.status})`);
    if (!response.body) throw new Error('Search stream is unavailable.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let count = 0;

    const consumeLine = (line) => {
      if (!line.trim()) return;
      appendSearchHit(JSON.parse(line));
      count += 1;
      ui.searchSummary.textContent = `${count} match${count === 1 ? '' : 'es'} for “${query}”`;
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() || '';
      for (const line of lines) consumeLine(line);
    }
    pending += decoder.decode();
    consumeLine(pending);

    if (count === 0) {
      ui.searchSummary.textContent = `No matches for “${query}”`;
      ui.searchList.append(element('p', { className: 'empty-state', text: 'No retained source record contains that exact text.' }));
    }
    setStatus('Local source ready');
  }

  ui.refreshButton.addEventListener('click', () => loadSessions().catch(handleFatal));
  ui.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = ui.searchInput.value;
    if (!query) return;
    search(query).catch((error) => {
      if (error.name !== 'AbortError') handleFatal(error);
    });
  });
  ui.closeSearch.addEventListener('click', () => {
    state.searchController?.abort();
    ui.searchView.hidden = true;
    if (state.selectedSessionId) {
      ui.sessionView.hidden = false;
      scheduleSessionPoll(state.selectedSessionId);
    }
    else ui.welcome.hidden = false;
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopSessionPolling();
      stopDiscoveryRefresh();
    } else {
      loadSessions({ quiet: true })
        .then(scheduleDiscoveryRefresh)
        .catch(scheduleDiscoveryRefresh);
      if (state.selectedSessionId && !ui.sessionView.hidden) {
        pollSession(state.selectedSessionId)
          .then(() => scheduleSessionPoll(state.selectedSessionId))
          .catch(() => scheduleSessionPoll(state.selectedSessionId));
      }
    }
  });
  window.addEventListener('pagehide', () => {
    state.active = false;
    stopSessionPolling();
    stopHeartbeat();
    stopDiscoveryRefresh();
  }, { once: true });

  function handleFatal(error) {
    setStatus(error.message, 'error');
    clear(ui.navigation);
    ui.navigation.append(element('p', { className: 'empty-state', text: error.message }));
  }

  loadSessions().then(() => {
    scheduleHeartbeat();
    scheduleDiscoveryRefresh();
  }).catch(handleFatal);
})();
