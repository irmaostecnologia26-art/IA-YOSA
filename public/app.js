const STORAGE_KEY_SESSIONS = 'singularidade_ai_sessions_v1';
const STORAGE_KEY_PREFS = 'singularidade_ai_prefs_v1';
const MAX_LOCAL_SESSIONS = 40;
const AUTO_SCROLL_THRESHOLD = 96;

const DEFAULT_CONFIG = {
  defaultModel: 'gemini-4-hydrogen',
  models: [
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', tag: 'Principal' },
    { id: 'gemini-helium', label: 'Gemini Helium', tag: 'Equilíbrio · 1M' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', tag: 'Velocidade' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', tag: 'Código & Análise' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', tag: 'Raciocínio' },
  ],
  thinkingLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  limits: {
    maxMessageChars: 120_000,
    maxSystemChars: 8_000,
  },
  apiKeyConfigured: true,
};

const els = {
  body: document.body,
  cursorGlow: document.getElementById('cursor-glow'),
  drawer: document.getElementById('drawer'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  drawerToggle: document.getElementById('drawer-toggle'),
  drawerClose: document.getElementById('drawer-close'),
  newSessionBtn: document.getElementById('new-session-btn'),
  sessionList: document.getElementById('session-list'),
  sessionCount: document.getElementById('session-count'),
  connDot: document.getElementById('conn-dot'),
  connLabel: document.getElementById('conn-label'),
  metricTtft: document.getElementById('metric-ttft'),
  metricTotal: document.getElementById('metric-total'),
  metricTokens: document.getElementById('metric-tokens'),
  metricMode: document.getElementById('metric-mode'),
  openConfigDrawer: document.getElementById('open-config-drawer'),
  openConfigTop: document.getElementById('open-config-top'),
  sessionTitle: document.getElementById('session-title'),
  statusText: document.getElementById('status-text'),
  statelessChip: document.getElementById('stateless-chip'),
  canvas: document.getElementById('canvas'),
  emptyState: document.getElementById('empty-state'),
  messages: document.getElementById('messages'),
  scrollBottomBtn: document.getElementById('scroll-bottom-btn'),
  commandForm: document.getElementById('command-form'),
  modelSelect: document.getElementById('model-select'),
  thinkingSelect: document.getElementById('thinking-select'),
  charCounter: document.getElementById('char-counter'),
  promptInput: document.getElementById('prompt-input'),
  sendBtn: document.getElementById('send-btn'),
  stopBtn: document.getElementById('stop-btn'),
  configDialog: document.getElementById('config-dialog'),
  configForm: document.getElementById('config-form'),
  configClose: document.getElementById('config-close'),
  configCancel: document.getElementById('config-cancel'),
  systemInstruction: document.getElementById('system-instruction'),
  sysCharCounter: document.getElementById('sys-char-counter'),
  storeToggle: document.getElementById('store-toggle'),
  thoughtToggle: document.getElementById('thought-toggle'),
  clearHistoryBtn: document.getElementById('clear-history-btn'),
  toast: document.getElementById('toast'),
  srStatus: document.getElementById('sr-status'),
};

const state = {
  config: structuredClone(DEFAULT_CONFIG),
  prefs: {
    model: DEFAULT_CONFIG.defaultModel,
    thinkingLevel: 'medium',
    systemInstruction: '',
    stateless: false,
    showThoughts: true,
  },
  persistedSessions: [],
  ephemeralSession: null,
  activeSessionId: null,
  isStreaming: false,
  abortController: null,
  autoScroll: true,
  drawerOpen: false,
  toastTimer: null,
  lastTelemetry: {
    ttftMs: null,
    totalMs: null,
    totalTokens: null,
  },
};

/* ---------- Utilitários gerais ---------- */

function createId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeBasicEntities(escaped) {
  return escaped
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function sanitizeUrl(escapedUrl) {
  const raw = decodeBasicEntities(escapedUrl).trim();
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    ) {
      return escapeHtml(parsed.href);
    }
  } catch {
    return null;
  }
  return null;
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatTokens(usage) {
  if (!usage) return '—';
  const total =
    usage.totalTokens ??
    ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0));
  if (!total) return '—';
  return total.toLocaleString('pt-BR');
}

function getModelLabel(modelId) {
  const found = state.config.models.find((m) => m.id === modelId);
  return found ? found.label : modelId;
}

function showToast(message, isUrgent = false) {
  els.toast.textContent = message;
  els.toast.classList.remove('is-hidden');
  if (isUrgent) {
    els.srStatus.textContent = message;
  }
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('is-hidden');
  }, 3600);
}

function setAiState(mode, customLabel = null) {
  els.body.dataset.state = mode;
  const labels = {
    idle: 'Ocioso',
    thinking: 'Pensando',
    streaming: 'Transmitindo',
    error: 'Erro',
  };
  els.statusText.textContent = customLabel || labels[mode] || 'Ocioso';
}

/* ---------- Armazenamento local seguro ---------- */

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Silencia erro de cota ou modo privado restrito
  }
}

function savePrefs() {
  writeJsonStorage(STORAGE_KEY_PREFS, state.prefs);
}

function saveSessions() {
  const trimmed = state.persistedSessions
    .slice(0, MAX_LOCAL_SESSIONS)
    .map((s) => ({
      ...s,
      messages: s.messages.slice(-120),
    }));
  writeJsonStorage(STORAGE_KEY_SESSIONS, trimmed);
}

function loadLocalState() {
  const savedPrefs = readJsonStorage(STORAGE_KEY_PREFS, null);
  if (savedPrefs && typeof savedPrefs === 'object') {
    if (typeof savedPrefs.model === 'string') state.prefs.model = savedPrefs.model;
    if (typeof savedPrefs.thinkingLevel === 'string') {
      state.prefs.thinkingLevel = savedPrefs.thinkingLevel;
    }
    if (typeof savedPrefs.systemInstruction === 'string') {
      state.prefs.systemInstruction = savedPrefs.systemInstruction;
    }
    if (typeof savedPrefs.stateless === 'boolean') {
      state.prefs.stateless = savedPrefs.stateless;
    }
    if (typeof savedPrefs.showThoughts === 'boolean') {
      state.prefs.showThoughts = savedPrefs.showThoughts;
    }
  }

  const savedSessions = readJsonStorage(STORAGE_KEY_SESSIONS, []);
  if (Array.isArray(savedSessions)) {
    state.persistedSessions = savedSessions.filter(
      (s) => s && typeof s.id === 'string' && Array.isArray(s.messages)
    );
  }
}

/* ---------- Renderizador Markdown blindado contra XSS ---------- */

function formatInlineMarkdown(escapedLine, tokenPrefix) {
  const inlineCodes = [];
  let line = escapedLine.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `${tokenPrefix}IC${idx}@@`;
  });

  line = line.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, href) => {
    const safeUrl = sanitizeUrl(href);
    if (!safeUrl) return full;
    return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  line = line
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

  line = line.replace(
    new RegExp(`${tokenPrefix}IC(\\d+)@@`, 'g'),
    (_m, idx) => inlineCodes[Number(idx)] ?? ''
  );

  return line;
}

function renderMarkdownSafe(source) {
  const input = String(source || '').replace(/\r\n/g, '\n');
  const tokenPrefix = `\u0000S${Math.random().toString(36).slice(2, 8)}_`;

  // 1. Extrai blocos de código antes de qualquer formatação para evitar corrupção e XSS
  const codeBlocks = [];
  const withPlaceholders = input.replace(
    /```([^\n`]*)(?:\n([\s\S]*?))?(?:```|$)/g,
    (_match, rawLang, rawCode = '') => {
      const idx = codeBlocks.length;
      const safeLangMatch = String(rawLang || '').trim().match(/^[a-zA-Z0-9+#._-]{1,24}/);
      const lang = safeLangMatch ? safeLangMatch[0] : 'texto';
      const cleanedCode = rawCode.replace(/\n$/, '');
      codeBlocks.push(
        `<div class="code-block">` +
          `<div class="code-header">` +
            `<span class="code-lang">${escapeHtml(lang)}</span>` +
            `<button type="button" class="copy-btn" aria-label="Copiar código">Copiar</button>` +
          `</div>` +
          `<pre><code>${escapeHtml(cleanedCode)}</code></pre>` +
        `</div>`
      );
      return `\n${tokenPrefix}CB${idx}@@\n`;
    }
  );

  // 2. Escapa TODO HTML bruto fora dos blocos já escapados
  const escaped = escapeHtml(withPlaceholders);
  const lines = escaped.split('\n');
  const out = [];
  const blockTokenRe = new RegExp(`^${tokenPrefix}CB(\\d+)@@$`);

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const tokenMatch = trimmed.match(blockTokenRe);
    if (tokenMatch) {
      out.push(codeBlocks[Number(tokenMatch[1])] ?? '');
      i += 1;
      continue;
    }

    // Títulos
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${formatInlineMarkdown(headingMatch[2], tokenPrefix)}</h${level}>`);
      i += 1;
      continue;
    }

    // Linha horizontal
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Tabela Markdown simples
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => formatInlineMarkdown(cell.trim(), tokenPrefix));

      const headers = parseRow(rawLine);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
        bodyRows.push(parseRow(lines[i]));
        i += 1;
      }

      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows
            .map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`)
            .join('')}</tbody>`
        : '';
      out.push(`<div class="table-scroll"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Citação
    if (/^&gt;\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i].trim())) {
        quoteLines.push(
          formatInlineMarkdown(lines[i].trim().replace(/^&gt;\s?/, ''), tokenPrefix)
        );
        i += 1;
      }
      out.push(`<blockquote><p>${quoteLines.join('<br />')}</p></blockquote>`);
      continue;
    }

    // Lista não ordenada
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(
          `<li>${formatInlineMarkdown(lines[i].trim().replace(/^[-*]\s+/, ''), tokenPrefix)}</li>`
        );
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Lista ordenada
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(
          `<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ''), tokenPrefix)}</li>`
        );
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Parágrafo padrão
    const paraLines = [];
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        blockTokenRe.test(next) ||
        /^(#{1,4})\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(next) ||
        /^&gt;\s?/.test(next) ||
        /^[-*]\s+/.test(next) ||
        /^\d+\.\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(formatInlineMarkdown(lines[i], tokenPrefix));
      i += 1;
    }
    out.push(`<p>${paraLines.join('<br />')}</p>`);
  }

  return out.join('\n');
}

/* ---------- Clipboard com fallback seguro ---------- */

async function copyTextSafe(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Prossegue para fallback
    }
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/* ---------- Gestão de sessões e telemetria ---------- */

function getActiveSession() {
  if (state.prefs.stateless) {
    return state.ephemeralSession;
  }
  return state.persistedSessions.find((s) => s.id === state.activeSessionId) || null;
}

function createFreshSession() {
  const now = new Date().toISOString();
  return {
    id: createId(),
    title: 'Nova sessão',
    previousInteractionId: null,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function ensureActiveSession() {
  if (state.prefs.stateless) {
    if (!state.ephemeralSession) {
      state.ephemeralSession = createFreshSession();
    }
    return state.ephemeralSession;
  }

  let session = state.persistedSessions.find((s) => s.id === state.activeSessionId);
  if (!session) {
    session = createFreshSession();
    state.persistedSessions.unshift(session);
    state.activeSessionId = session.id;
    saveSessions();
  }
  return session;
}

function deriveTitle(text) {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > 46 ? `${singleLine.slice(0, 45)}…` : singleLine || 'Nova sessão';
}

function updateTelemetryUI() {
  els.metricTtft.textContent = formatMs(state.lastTelemetry.ttftMs);
  els.metricTotal.textContent = formatMs(state.lastTelemetry.totalMs);
  els.metricTokens.textContent =
    typeof state.lastTelemetry.totalTokens === 'number'
      ? state.lastTelemetry.totalTokens.toLocaleString('pt-BR')
      : '—';
  els.metricMode.textContent = state.prefs.stateless ? 'Efêmero' : 'Stateful';
  els.statelessChip.classList.toggle('is-hidden', !state.prefs.stateless);
}

function renderSessionList() {
  const list = els.sessionList;
  list.textContent = '';

  const sessions = state.prefs.stateless
    ? state.ephemeralSession
      ? [state.ephemeralSession]
      : []
    : state.persistedSessions;

  els.sessionCount.textContent = String(sessions.length);

  if (sessions.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'session-item-meta';
    empty.textContent = 'Nenhuma sessão salva ainda.';
    list.appendChild(empty);
    return;
  }

  const active = getActiveSession();
  const fragment = document.createDocumentFragment();

  for (const session of sessions) {
    const item = document.createElement('div');
    item.className = `session-item${active?.id === session.id ? ' is-active' : ''}`;

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'session-select-btn';
    selectBtn.dataset.sessionId = session.id;

    const title = document.createElement('span');
    title.className = 'session-item-title';
    title.textContent = session.title || 'Nova sessão';

    const meta = document.createElement('span');
    meta.className = 'session-item-meta';
    const count = session.messages.length;
    meta.textContent = `${count} ${count === 1 ? 'mensagem' : 'mensagens'}${
      state.prefs.stateless ? ' · efêmera' : ''
    }`;

    selectBtn.append(title, meta);
    item.appendChild(selectBtn);

    if (!state.prefs.stateless) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'session-del-btn';
      delBtn.dataset.deleteId = session.id;
      delBtn.setAttribute('aria-label', `Excluir sessão ${session.title}`);
      delBtn.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>';
      item.appendChild(delBtn);
    }

    fragment.appendChild(item);
  }

  list.appendChild(fragment);
}

/* ---------- Renderização de mensagens ---------- */

function createAssistantDom(msg, isLive = false) {
  const article = document.createElement('article');
  article.className = `message message-assistant${isLive ? ' is-streaming' : ''}${
    msg.error ? ' is-error' : ''
  }`;
  article.dataset.messageId = msg.id;

  const head = document.createElement('div');
  head.className = 'message-head';

  const author = document.createElement('span');
  author.className = 'message-author';
  author.textContent = 'Singularidade AI';
  head.appendChild(author);

  if (msg.model) {
    const dot = document.createElement('span');
    dot.className = 'message-meta-dot';
    dot.textContent = '·';
    const modelTag = document.createElement('span');
    modelTag.textContent = getModelLabel(msg.model);
    head.append(dot, modelTag);
  }

  if (msg.thinkingLevel) {
    const dot = document.createElement('span');
    dot.className = 'message-meta-dot';
    dot.textContent = '·';
    const levelTag = document.createElement('span');
    levelTag.textContent = msg.thinkingLevel;
    head.append(dot, levelTag);
  }

  if (msg.latencyMs) {
    const dot = document.createElement('span');
    dot.className = 'message-meta-dot';
    dot.textContent = '·';
    const latTag = document.createElement('span');
    latTag.textContent = formatMs(msg.latencyMs);
    head.append(dot, latTag);
  }

  article.appendChild(head);

  const thoughtPanel = document.createElement('details');
  thoughtPanel.className = `thought-panel${
    state.prefs.showThoughts && msg.thought ? '' : ' is-hidden'
  }`;
  const thoughtSummary = document.createElement('summary');
  thoughtSummary.textContent = 'Resumo de raciocínio';
  const thoughtBody = document.createElement('div');
  thoughtBody.className = 'thought-content';
  thoughtBody.textContent = msg.thought || '';
  thoughtPanel.append(thoughtSummary, thoughtBody);
  article.appendChild(thoughtPanel);

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble md-body';

  if (isLive && !msg.text && !msg.error) {
    bubble.innerHTML =
      '<div class="thinking-wave">' +
      '<span class="thinking-dot"></span>' +
      '<span class="thinking-dot"></span>' +
      '<span class="thinking-dot"></span>' +
      '<span>Sintetizando resposta…</span>' +
      '</div>';
  } else if (msg.error && !msg.text) {
    bubble.textContent = msg.error;
  } else {
    bubble.innerHTML =
      renderMarkdownSafe(msg.text || '') +
      (isLive ? '<span class="stream-caret" aria-hidden="true"></span>' : '');
  }

  article.appendChild(bubble);

  if (msg.interrupted) {
    const badge = document.createElement('span');
    badge.className = 'message-notice';
    badge.textContent = 'Geração interrompida';
    article.appendChild(badge);
  } else if (msg.error && msg.text) {
    const badge = document.createElement('span');
    badge.className = 'message-notice';
    badge.textContent = msg.error;
    article.appendChild(badge);
  }

  return { article, head, thoughtPanel, thoughtBody, bubble };
}

function createUserDom(msg) {
  const article = document.createElement('article');
  article.className = 'message message-user';
  article.dataset.messageId = msg.id;

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  bubble.textContent = msg.text;

  article.appendChild(bubble);
  return article;
}

function renderActiveSession() {
  const session = getActiveSession();
  const hasMessages = Boolean(session && session.messages.length > 0);

  els.sessionTitle.textContent = session?.title || 'Singularidade AI';
  els.emptyState.classList.toggle('is-hidden', hasMessages);
  els.messages.textContent = '';

  if (hasMessages) {
    const fragment = document.createDocumentFragment();
    for (const msg of session.messages) {
      if (msg.role === 'user') {
        fragment.appendChild(createUserDom(msg));
      } else {
        fragment.appendChild(createAssistantDom(msg, false).article);
      }
    }
    els.messages.appendChild(fragment);
  }

  renderSessionList();
  updateTelemetryUI();
  if (hasMessages) {
    state.autoScroll = true;
    scrollToBottom();
  }
}

/* ---------- Auto-scroll inteligente ---------- */

function distanceFromBottom() {
  return els.canvas.scrollHeight - els.canvas.scrollTop - els.canvas.clientHeight;
}

function scrollToBottom() {
  els.canvas.scrollTop = els.canvas.scrollHeight;
  els.scrollBottomBtn.classList.add('is-hidden');
}

function maybeAutoScroll() {
  if (state.autoScroll) {
    scrollToBottom();
  }
}

/* ---------- Streaming SSE com buffer de linha ---------- */

function parseSseFrames(rawBuffer) {
  const normalized = rawBuffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    const dataLines = [];

    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const rawData = dataLines.join('\n');
    try {
      events.push({ event: eventName, data: JSON.parse(rawData) });
    } catch {
      // Ignora payload SSE malformado sem travar o fluxo
    }
  }

  return { events, remainder };
}

function setStreamingUI(streaming) {
  state.isStreaming = streaming;
  els.sendBtn.classList.toggle('is-hidden', streaming);
  els.stopBtn.classList.toggle('is-hidden', !streaming);
  els.sendBtn.disabled = streaming;
  els.modelSelect.disabled = streaming;
  els.thinkingSelect.disabled = streaming;
  els.newSessionBtn.disabled = streaming;
}

function buildContextHistory(session, excludeMessageIds = new Set()) {
  return session.messages
    .filter(
      (m) =>
        !excludeMessageIds.has(m.id) &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0 &&
        !m.error
    )
    .slice(-24)
    .map((m) => ({ role: m.role, text: m.text }));
}

async function sendMessage(rawText) {
  if (state.isStreaming) return;

  const text = rawText.trim();
  if (!text) return;

  if (text.length > state.config.limits.maxMessageChars) {
    showToast(
      `Mensagem acima do limite de ${state.config.limits.maxMessageChars.toLocaleString('pt-BR')} caracteres.`,
      true
    );
    return;
  }

  const session = ensureActiveSession();
  const isFirstMessage = session.messages.length === 0;
  const previousDraft = els.promptInput.value;

  const userMsg = {
    id: createId(),
    role: 'user',
    text,
    timestamp: new Date().toISOString(),
  };

  const assistantMsg = {
    id: createId(),
    role: 'assistant',
    text: '',
    thought: '',
    model: state.prefs.model,
    thinkingLevel: state.prefs.thinkingLevel,
    latencyMs: null,
    usage: null,
    error: null,
    interrupted: false,
    timestamp: new Date().toISOString(),
  };

  const historySnapshot = buildContextHistory(session);

  session.messages.push(userMsg, assistantMsg);
  if (isFirstMessage) {
    session.title = deriveTitle(text);
  }
  session.updatedAt = new Date().toISOString();
  if (!state.prefs.stateless) saveSessions();

  els.emptyState.classList.add('is-hidden');
  els.sessionTitle.textContent = session.title;
  els.messages.appendChild(createUserDom(userMsg));

  const domRefs = createAssistantDom(assistantMsg, true);
  els.messages.appendChild(domRefs.article);
  renderSessionList();

  els.promptInput.value = '';
  updateCharCounter();
  autoResizeTextarea();

  state.autoScroll = true;
  scrollToBottom();

  setStreamingUI(true);
  setAiState('thinking');

  const controller = new AbortController();
  state.abortController = controller;

  const requestStartedAt = performance.now();
  let ttftMs = null;
  let receivedAnyContent = false;
  let rafPending = false;
  let retriedAfterExpiration = false;

  const scheduleRender = (isLive = true) => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (state.prefs.showThoughts && assistantMsg.thought) {
        domRefs.thoughtPanel.classList.remove('is-hidden');
        domRefs.thoughtBody.textContent = assistantMsg.thought;
      }
      if (assistantMsg.text) {
        domRefs.bubble.innerHTML =
          renderMarkdownSafe(assistantMsg.text) +
          (isLive ? '<span class="stream-caret" aria-hidden="true"></span>' : '');
      }
      maybeAutoScroll();
    });
  };

  const executeStreamRequest = async (usePreviousInteractionId) => {
    const payload = {
      message: text,
      model: assistantMsg.model,
      thinkingLevel: assistantMsg.thinkingLevel,
      systemInstruction: state.prefs.systemInstruction,
      store: !state.prefs.stateless,
      previousInteractionId:
        !state.prefs.stateless && usePreviousInteractionId
          ? session.previousInteractionId
          : null,
      contextHistory:
        state.prefs.stateless || !usePreviousInteractionId || !session.previousInteractionId
          ? historySnapshot
          : [],
    };

    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      let errPayload = null;
      try {
        errPayload = await response.json();
      } catch {
        // Sem corpo JSON
      }
      const errInfo = errPayload?.error || {};
      const err = new Error(errInfo.message || `Falha HTTP ${response.status}`);
      err.code = errInfo.code || `HTTP_${response.status}`;
      err.expiredInteraction = Boolean(errInfo.expiredInteraction);
      throw err;
    }

    if (!response.body) {
      throw new Error('O navegador não recebeu stream de resposta.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const handleEvent = ({ event, data }) => {
      switch (event) {
        case 'interaction.created': {
          if (!state.prefs.stateless && data?.interactionId) {
            session.previousInteractionId = data.interactionId;
          }
          break;
        }

        case 'step.start': {
          if (data?.kind === 'thought') {
            setAiState('thinking', 'Raciocinando');
          }
          break;
        }

        case 'step.delta': {
          if (ttftMs === null) {
            ttftMs = performance.now() - requestStartedAt;
            state.lastTelemetry.ttftMs = ttftMs;
            updateTelemetryUI();
          }

          if (data?.kind === 'thought' && typeof data.text === 'string') {
            receivedAnyContent = true;
            assistantMsg.thought += data.text;
            setAiState('thinking', 'Raciocinando');
            scheduleRender(true);
          } else if (data?.kind === 'text' && typeof data.text === 'string') {
            receivedAnyContent = true;
            assistantMsg.text += data.text;
            setAiState('streaming');
            scheduleRender(true);
          }
          break;
        }

        case 'step.stop':
          break;

        case 'interaction.completed': {
          if (!state.prefs.stateless && data?.interactionId) {
            session.previousInteractionId = data.interactionId;
          }
          if (data?.usage) {
            assistantMsg.usage = data.usage;
            state.lastTelemetry.totalTokens =
              data.usage.totalTokens ??
              ((data.usage.inputTokens ?? 0) +
                (data.usage.outputTokens ?? 0) +
                (data.usage.thoughtTokens ?? 0));
          }
          assistantMsg.latencyMs =
            typeof data?.latencyMs === 'number'
              ? data.latencyMs
              : performance.now() - requestStartedAt;
          state.lastTelemetry.totalMs = assistantMsg.latencyMs;
          break;
        }

        case 'error': {
          const err = new Error(data?.message || 'Erro durante a transmissão.');
          err.code = data?.code || 'STREAM_ERROR';
          err.expiredInteraction = Boolean(data?.expiredInteraction);
          throw err;
        }

        default:
          // Eventos desconhecidos são ignorados com segurança
          break;
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const { events, remainder } = parseSseFrames(buffer);
        buffer = remainder;

        for (const ev of events) {
          handleEvent(ev);
        }
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        const { events } = parseSseFrames(`${buffer}\n\n`);
        for (const ev of events) {
          handleEvent(ev);
        }
      }
    } finally {
      reader.releaseLock();
    }
  };

  try {
    try {
      await executeStreamRequest(true);
    } catch (err) {
      if (
        err?.expiredInteraction &&
        !retriedAfterExpiration &&
        !receivedAnyContent &&
        !controller.signal.aborted
      ) {
        retriedAfterExpiration = true;
        session.previousInteractionId = null;
        showToast('Contexto do servidor expirado — retomando sessão automaticamente.');
        await executeStreamRequest(false);
      } else {
        throw err;
      }
    }

    assistantMsg.latencyMs ??= performance.now() - requestStartedAt;
    state.lastTelemetry.totalMs = assistantMsg.latencyMs;
    setAiState('idle');
  } catch (err) {
    if (err?.name === 'AbortError') {
      assistantMsg.interrupted = true;
      setAiState('idle', 'Interrompido');
      showToast('Geração interrompida.');
    } else {
      const message = err?.message || 'Falha de comunicação com o servidor.';
      assistantMsg.error = message;
      setAiState('error');
      showToast(message, true);

      // Preserva o rascunho do usuário se nada foi transmitido ainda
      if (!receivedAnyContent) {
        els.promptInput.value = previousDraft || text;
        updateCharCounter();
        autoResizeTextarea();
      }
    }
  } finally {
    domRefs.article.classList.remove('is-streaming');
    domRefs.article.classList.toggle('is-error', Boolean(assistantMsg.error && !assistantMsg.text));

    if (assistantMsg.text) {
      domRefs.bubble.innerHTML = renderMarkdownSafe(assistantMsg.text);
    } else if (assistantMsg.error) {
      domRefs.bubble.textContent = assistantMsg.error;
    } else if (assistantMsg.interrupted) {
      domRefs.bubble.textContent = 'Resposta interrompida antes do primeiro token.';
    }

    if (state.prefs.showThoughts && assistantMsg.thought) {
      domRefs.thoughtPanel.classList.remove('is-hidden');
      domRefs.thoughtBody.textContent = assistantMsg.thought;
    }

    if (assistantMsg.latencyMs && !assistantMsg.error) {
      const dot = document.createElement('span');
      dot.className = 'message-meta-dot';
      dot.textContent = '·';
      const latTag = document.createElement('span');
      latTag.textContent = formatMs(assistantMsg.latencyMs);
      domRefs.head.append(dot, latTag);
    }

    if (assistantMsg.interrupted) {
      const badge = document.createElement('span');
      badge.className = 'message-notice';
      badge.textContent = 'Geração interrompida';
      domRefs.article.appendChild(badge);
    } else if (assistantMsg.error && assistantMsg.text) {
      const badge = document.createElement('span');
      badge.className = 'message-notice';
      badge.textContent = assistantMsg.error;
      domRefs.article.appendChild(badge);
    }

    state.abortController = null;
    setStreamingUI(false);
    session.updatedAt = new Date().toISOString();
    if (!state.prefs.stateless) saveSessions();
    updateTelemetryUI();
    renderSessionList();
    maybeAutoScroll();
    els.promptInput.focus();
  }
}

/* ---------- Gaveta e modal ---------- */

function setDrawerOpen(open) {
  state.drawerOpen = open;
  els.drawer.classList.toggle('is-open', open);
  els.drawer.setAttribute('aria-hidden', String(!open));
  els.drawerToggle.setAttribute('aria-expanded', String(open));

  if (open) {
    els.drawerBackdrop.classList.remove('is-hidden');
    requestAnimationFrame(() => els.drawerBackdrop.classList.add('is-open'));
    els.drawerClose.focus();
  } else {
    els.drawerBackdrop.classList.remove('is-open');
    setTimeout(() => {
      if (!state.drawerOpen) els.drawerBackdrop.classList.add('is-hidden');
    }, 300);
  }
}

function openConfigDialog() {
  els.systemInstruction.value = state.prefs.systemInstruction;
  els.storeToggle.checked = state.prefs.stateless;
  els.thoughtToggle.checked = state.prefs.showThoughts;
  updateSysCharCounter();
  if (typeof els.configDialog.showModal === 'function') {
    els.configDialog.showModal();
  } else {
    els.configDialog.setAttribute('open', '');
  }
}

function closeConfigDialog() {
  if (typeof els.configDialog.close === 'function' && els.configDialog.open) {
    els.configDialog.close();
  } else {
    els.configDialog.removeAttribute('open');
  }
}

/* ---------- Sensores de UI (60fps GPU) ---------- */

function initCursorGlow() {
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!finePointer || reducedMotion) return;

  let x = -9999;
  let y = -9999;
  let rafId = 0;

  const paint = () => {
    rafId = 0;
    els.cursorGlow.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
  };

  window.addEventListener(
    'pointermove',
    (e) => {
      x = e.clientX;
      y = e.clientY;
      els.cursorGlow.classList.add('is-active');
      if (!rafId) rafId = requestAnimationFrame(paint);
    },
    { passive: true }
  );

  document.addEventListener('pointerleave', () => {
    els.cursorGlow.classList.remove('is-active');
  });
}

function autoResizeTextarea() {
  els.promptInput.style.height = 'auto';
  const nextHeight = Math.min(210, Math.max(28, els.promptInput.scrollHeight));
  els.promptInput.style.height = `${nextHeight}px`;
}

function updateCharCounter() {
  const len = els.promptInput.value.length;
  const max = state.config.limits.maxMessageChars;
  els.charCounter.textContent = `${len.toLocaleString('pt-BR')} / ${max.toLocaleString('pt-BR')}`;
}

function updateSysCharCounter() {
  const len = els.systemInstruction.value.length;
  const max = state.config.limits.maxSystemChars;
  els.sysCharCounter.textContent = `${len.toLocaleString('pt-BR')} / ${max.toLocaleString('pt-BR')}`;
}

function startNewSession() {
  if (state.isStreaming) return;
  const fresh = createFreshSession();

  if (state.prefs.stateless) {
    state.ephemeralSession = fresh;
  } else {
    state.persistedSessions.unshift(fresh);
    state.activeSessionId = fresh.id;
    saveSessions();
  }

  state.lastTelemetry = { ttftMs: null, totalMs: null, totalTokens: null };
  setAiState('idle');
  renderActiveSession();
  setDrawerOpen(false);
  els.promptInput.focus();
}

/* ---------- Sincronização com backend ---------- */

function populateSelectors() {
  els.modelSelect.textContent = '';
  for (const model of state.config.models) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.tag ? `${model.label} · ${model.tag}` : model.label;
    els.modelSelect.appendChild(opt);
  }

  const validModelIds = new Set(state.config.models.map((m) => m.id));
  if (!validModelIds.has(state.prefs.model)) {
    state.prefs.model = state.config.defaultModel;
  }
  els.modelSelect.value = state.prefs.model;

  els.thinkingSelect.textContent = '';
  for (const level of state.config.thinkingLevels) {
    const opt = document.createElement('option');
    opt.value = level;
    opt.textContent = level;
    els.thinkingSelect.appendChild(opt);
  }
  if (!state.config.thinkingLevels.includes(state.prefs.thinkingLevel)) {
    state.prefs.thinkingLevel = 'medium';
  }
  els.thinkingSelect.value = state.prefs.thinkingLevel;
}

async function fetchBackendConfig() {
  try {
    const response = await fetch('/api/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Config indisponível');
    const data = await response.json();

    if (Array.isArray(data.models) && data.models.length > 0) {
      state.config = { ...state.config, ...data };
    }
    populateSelectors();

    if (data.apiKeyConfigured) {
      els.connDot.className = 'conn-dot is-online';
      els.connLabel.textContent = 'API conectada';
    } else {
      els.connDot.className = 'conn-dot is-warning';
      els.connLabel.textContent = 'Sem .env key';
      showToast('Configure GEMINI_API_KEY no arquivo .env do servidor.', true);
    }
  } catch {
    els.connDot.className = 'conn-dot is-offline';
    els.connLabel.textContent = 'Offline';
  }
}

/* ---------- Eventos ---------- */

function bindEvents() {
  els.drawerToggle.addEventListener('click', () => setDrawerOpen(!state.drawerOpen));
  els.drawerClose.addEventListener('click', () => setDrawerOpen(false));
  els.drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));

  els.newSessionBtn.addEventListener('click', startNewSession);

  els.openConfigDrawer.addEventListener('click', () => {
    setDrawerOpen(false);
    openConfigDialog();
  });
  els.openConfigTop.addEventListener('click', openConfigDialog);
  els.configClose.addEventListener('click', closeConfigDialog);
  els.configCancel.addEventListener('click', closeConfigDialog);

  els.systemInstruction.addEventListener('input', updateSysCharCounter);

  els.configForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const prevStateless = state.prefs.stateless;
    state.prefs.systemInstruction = els.systemInstruction.value.trim();
    state.prefs.stateless = els.storeToggle.checked;
    state.prefs.showThoughts = els.thoughtToggle.checked;
    savePrefs();

    if (prevStateless !== state.prefs.stateless) {
      if (state.prefs.stateless) {
        state.ephemeralSession = createFreshSession();
      } else if (!state.activeSessionId && state.persistedSessions.length > 0) {
        state.activeSessionId = state.persistedSessions[0].id;
      }
      renderActiveSession();
    } else {
      renderActiveSession();
    }

    closeConfigDialog();
    showToast('Configurações aplicadas.');
  });

  els.clearHistoryBtn.addEventListener('click', () => {
    if (state.isStreaming) {
      showToast('Interrompa a geração antes de limpar o histórico.');
      return;
    }
    state.persistedSessions = [];
    state.activeSessionId = null;
    try {
      localStorage.removeItem(STORAGE_KEY_SESSIONS);
    } catch {
      // Ignora indisponibilidade
    }
    if (!state.prefs.stateless) {
      const fresh = createFreshSession();
      state.persistedSessions.push(fresh);
      state.activeSessionId = fresh.id;
    }
    renderActiveSession();
    closeConfigDialog();
    showToast('Histórico local removido.');
  });

  els.modelSelect.addEventListener('change', () => {
    state.prefs.model = els.modelSelect.value;
    savePrefs();
  });

  els.thinkingSelect.addEventListener('change', () => {
    state.prefs.thinkingLevel = els.thinkingSelect.value;
    savePrefs();
  });

  els.promptInput.addEventListener('input', () => {
    autoResizeTextarea();
    updateCharCounter();
  });

  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!state.isStreaming) {
        sendMessage(els.promptInput.value);
      }
    }
  });

  els.commandForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage(els.promptInput.value);
  });

  els.stopBtn.addEventListener('click', () => {
    if (state.abortController) {
      state.abortController.abort();
    }
  });

  // Prompts de ignição clicáveis
  els.emptyState.addEventListener('click', (e) => {
    const card = e.target.closest('.ignition-card');
    if (!card || state.isStreaming) return;
    const prompt = card.dataset.prompt || '';
    if (prompt) {
      sendMessage(prompt);
    }
  });

  // Cópia de blocos de código via delegação
  els.messages.addEventListener('click', async (e) => {
    const btn = e.target.closest('.copy-btn');
    if (!btn) return;
    const block = btn.closest('.code-block');
    const codeEl = block?.querySelector('pre code');
    if (!codeEl) return;

    const ok = await copyTextSafe(codeEl.textContent || '');
    if (ok) {
      btn.textContent = 'Copiado';
      btn.classList.add('is-copied');
      setTimeout(() => {
        btn.textContent = 'Copiar';
        btn.classList.remove('is-copied');
      }, 1800);
    } else {
      showToast('Não foi possível copiar automaticamente neste navegador.');
    }
  });

  // Seleção e exclusão de sessões
  els.sessionList.addEventListener('click', (e) => {
    const delBtn = e.target.closest('.session-del-btn');
    if (delBtn) {
      if (state.isStreaming) {
        showToast('Aguarde ou interrompa a geração atual.');
        return;
      }
      const id = delBtn.dataset.deleteId;
      state.persistedSessions = state.persistedSessions.filter((s) => s.id !== id);
      if (state.activeSessionId === id) {
        state.activeSessionId = state.persistedSessions[0]?.id ?? null;
      }
      saveSessions();
      renderActiveSession();
      return;
    }

    const selectBtn = e.target.closest('.session-select-btn');
    if (selectBtn) {
      if (state.isStreaming) {
        showToast('Interrompa a geração antes de trocar de sessão.');
        return;
      }
      state.activeSessionId = selectBtn.dataset.sessionId;
      setAiState('idle');
      renderActiveSession();
      setDrawerOpen(false);
    }
  });

  // Auto-scroll inteligente
  els.canvas.addEventListener(
    'scroll',
    () => {
      const dist = distanceFromBottom();
      if (dist > AUTO_SCROLL_THRESHOLD) {
        state.autoScroll = false;
        els.scrollBottomBtn.classList.remove('is-hidden');
      } else {
        state.autoScroll = true;
        els.scrollBottomBtn.classList.add('is-hidden');
      }
    },
    { passive: true }
  );

  els.scrollBottomBtn.addEventListener('click', () => {
    state.autoScroll = true;
    scrollToBottom();
  });

  // Atalho global Escape
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (els.configDialog.open) return;
    if (state.drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (state.isStreaming && state.abortController) {
      state.abortController.abort();
    }
  });
}

/* ---------- Inicialização ---------- */

function init() {
  loadLocalState();
  populateSelectors();

  if (state.prefs.stateless) {
    state.ephemeralSession = createFreshSession();
  } else if (state.persistedSessions.length > 0) {
    state.activeSessionId = state.persistedSessions[0].id;
  }

  initCursorGlow();
  bindEvents();
  updateCharCounter();
  autoResizeTextarea();
  renderActiveSession();
  fetchBackendConfig();
}

init();
