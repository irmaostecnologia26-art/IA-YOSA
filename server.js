import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = parsePositiveInt(process.env.PORT, 3000);
const RATE_LIMIT_WINDOW_MS = parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000);
const RATE_LIMIT_MAX = parsePositiveInt(process.env.RATE_LIMIT_MAX, 30);
const IDLE_TIMEOUT_MS = parsePositiveInt(process.env.IDLE_TIMEOUT_MS, 90_000);
const REQUEST_TIMEOUT_MS = parsePositiveInt(process.env.REQUEST_TIMEOUT_MS, 180_000);
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

const MAX_MESSAGE_CHARS = 120_000;
const MAX_SYSTEM_CHARS = 8_000;
const MAX_HISTORY_ITEMS = 24;
const MAX_HISTORY_ITEM_CHARS = 40_000;
const MAX_TOTAL_INPUT_CHARS = 240_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

const MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tag: 'Principal',
    description: 'Endpoint principal informado na configuração inicial.',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    tag: 'Equilíbrio · 1M',
    description: 'Janela longa de 1M de tokens com equilíbrio entre custo e precisão.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    tag: 'Velocidade',
    description: 'Baixíssima latência para rascunhos, sínteses e iteração rápida.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    tag: 'Código & Análise',
    description: 'Engenharia de software, depuração e análise técnica complexa.',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    tag: 'Raciocínio',
    description: 'Resolução profunda de problemas multi-etapas.',
  },
];

const MODEL_ALLOWLIST = new Set(MODELS.map((m) => m.id));
const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const THINKING_ALLOWLIST = new Set(THINKING_LEVELS);
const INTERACTION_ID_RE = /^[A-Za-z0-9._:-]{1,256}$/;

const envDefaultModel = (process.env.DEFAULT_MODEL || '').trim();
const DEFAULT_MODEL = MODEL_ALLOWLIST.has(envDefaultModel)
  ? envDefaultModel
  : 'gemini-4-hydrogen';

// Inicialização oficial do SDK lendo process.env.GEMINI_API_KEY automaticamente
const ai = new GoogleGenAI({});

function isApiKeyConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

function parsePositiveInt(value, fallback) {
  const num = Number.parseInt(value ?? '', 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('ABORTED'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Rate limiter simples por IP em memória com limpeza periódica
const rateBuckets = new Map();
const rateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateBuckets.entries()) {
    if (now >= bucket.resetAt) {
      rateBuckets.delete(ip);
    }
  }
}, 60_000);
rateCleanupTimer.unref?.();

function rateLimiter(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(ip);

  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateBuckets.set(ip, bucket);
  }

  bucket.count += 1;

  const remaining = Math.max(0, RATE_LIMIT_MAX - bucket.count);
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX));
  res.setHeader('X-RateLimit-Remaining', String(remaining));

  if (bucket.count > RATE_LIMIT_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: `Muitas requisições em sequência. Aguarde ${retryAfterSec}s e tente novamente.`,
        retryable: true,
        retryAfterSec,
      },
    });
    return;
  }

  next();
}

function securityHeaders(_req, res, next) {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
}

function sameOriginGuard(req, res, next) {
  const origin = req.get('origin');
  if (!origin) {
    next();
    return;
  }

  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    res.status(403).json({
      error: { code: 'FORBIDDEN_ORIGIN', message: 'Origem da requisição inválida.' },
    });
    return;
  }

  const host = req.get('host');
  const isSameHost = Boolean(host && parsedOrigin.host === host);
  const isExplicitlyAllowed = ALLOWED_ORIGINS.has(origin);

  if (!isSameHost && !isExplicitlyAllowed) {
    res.status(403).json({
      error: { code: 'FORBIDDEN_ORIGIN', message: 'Acesso entre origens bloqueado.' },
    });
    return;
  }

  if (isExplicitlyAllowed || isSameHost) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
}

function validateChatPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Corpo JSON inválido.' };
  }

  if (typeof body.message !== 'string') {
    return { ok: false, message: 'O campo "message" precisa ser um texto válido.' };
  }

  const message = body.message.trim();
  if (!message) {
    return { ok: false, message: 'Digite uma mensagem antes de enviar.' };
  }

  if (message.length > MAX_MESSAGE_CHARS) {
    return {
      ok: false,
      message: `A mensagem excede o limite de ${MAX_MESSAGE_CHARS.toLocaleString('pt-BR')} caracteres.`,
    };
  }

  const model = body.model ?? DEFAULT_MODEL;
  if (typeof model !== 'string' || !MODEL_ALLOWLIST.has(model)) {
    return { ok: false, message: 'Modelo selecionado não está na lista permitida.' };
  }

  const thinkingLevel = body.thinkingLevel ?? 'medium';
  if (typeof thinkingLevel !== 'string' || !THINKING_ALLOWLIST.has(thinkingLevel)) {
    return { ok: false, message: 'Nível de raciocínio inválido.' };
  }

  let systemInstruction = '';
  if (body.systemInstruction !== undefined && body.systemInstruction !== null) {
    if (typeof body.systemInstruction !== 'string') {
      return { ok: false, message: 'Instrução de sistema inválida.' };
    }
    systemInstruction = body.systemInstruction.trim();
    if (systemInstruction.length > MAX_SYSTEM_CHARS) {
      return {
        ok: false,
        message: `A instrução de sistema excede ${MAX_SYSTEM_CHARS.toLocaleString('pt-BR')} caracteres.`,
      };
    }
  }

  const store = typeof body.store === 'boolean' ? body.store : true;

  let previousInteractionId = null;
  if (
    store &&
    body.previousInteractionId !== undefined &&
    body.previousInteractionId !== null &&
    body.previousInteractionId !== ''
  ) {
    if (
      typeof body.previousInteractionId !== 'string' ||
      !INTERACTION_ID_RE.test(body.previousInteractionId)
    ) {
      return { ok: false, message: 'Identificador de interação anterior inválido.' };
    }
    previousInteractionId = body.previousInteractionId;
  }

  const contextHistory = [];
  if (Array.isArray(body.contextHistory) && body.contextHistory.length > 0) {
    const recent = body.contextHistory.slice(-MAX_HISTORY_ITEMS);
    let totalChars = message.length;

    for (const item of recent) {
      if (!item || typeof item !== 'object') continue;
      if (item.role !== 'user' && item.role !== 'assistant') continue;
      if (typeof item.text !== 'string') continue;

      const text = item.text.trim().slice(0, MAX_HISTORY_ITEM_CHARS);
      if (!text) continue;
      if (totalChars + text.length > MAX_TOTAL_INPUT_CHARS) break;

      totalChars += text.length;
      contextHistory.push({ role: item.role, text });
    }
  }

  return {
    ok: true,
    value: {
      message,
      model,
      thinkingLevel,
      systemInstruction,
      store,
      previousInteractionId,
      contextHistory,
    },
  };
}

function buildInputString(message, contextHistory, useHistoryFallback) {
  if (!useHistoryFallback || contextHistory.length === 0) {
    return message;
  }

  const transcript = contextHistory
    .map((turn) => {
      const label = turn.role === 'user' ? 'Usuário' : 'Assistente';
      return `${label}: ${turn.text}`;
    })
    .join('\n\n');

  return [
    'Histórico recente desta conversa (use apenas como contexto):',
    transcript,
    `Usuário: ${message}`,
  ].join('\n\n');
}

function normalizeUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') return null;

  const pickNumber = (...keys) => {
    for (const key of keys) {
      const value = rawUsage[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
    }
    return null;
  };

  const inputTokens = pickNumber('total_input_tokens', 'input_tokens', 'prompt_tokens');
  const outputTokens = pickNumber('total_output_tokens', 'output_tokens', 'candidates_tokens');
  const thoughtTokens = pickNumber('total_thought_tokens', 'thought_tokens', 'reasoning_tokens');
  const totalTokens = pickNumber('total_tokens');

  if (
    inputTokens === null &&
    outputTokens === null &&
    thoughtTokens === null &&
    totalTokens === null
  ) {
    return null;
  }

  return { inputTokens, outputTokens, thoughtTokens, totalTokens };
}

function extractTextFromCandidate(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value.text === 'string') return value.text;
  if (Array.isArray(value)) {
    return value
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

function extractErrorStatus(err) {
  const candidates = [
    err?.status,
    err?.statusCode,
    err?.response?.status,
    typeof err?.code === 'number' ? err.code : null,
  ];
  for (const status of candidates) {
    if (typeof status === 'number' && status >= 400 && status <= 599) {
      return status;
    }
  }
  return null;
}

function classifyApiError(err, { hadPreviousInteraction = false, abortReason = null } = {}) {
  const reasonStr = typeof abortReason === 'string' ? abortReason : abortReason?.message || '';
  if (reasonStr === 'CLIENT_DISCONNECTED') {
    return {
      httpStatus: 499,
      code: 'CLIENT_ABORTED',
      message: 'Geração interrompida pelo usuário.',
      retryable: false,
      expiredInteraction: false,
      silent: true,
    };
  }
  if (reasonStr === 'IDLE_TIMEOUT' || reasonStr === 'REQUEST_TIMEOUT' || err?.name === 'TimeoutError') {
    return {
      httpStatus: 504,
      code: 'TIMEOUT',
      message: 'A resposta excedeu o tempo limite de espera. Tente novamente ou reduza o nível de raciocínio.',
      retryable: true,
      expiredInteraction: false,
      silent: false,
    };
  }

  const status = extractErrorStatus(err);
  const rawMessage = typeof err?.message === 'string' ? err.message : '';

  const isExpiredInteraction =
    hadPreviousInteraction &&
    (status === 404 ||
      (status === 400 && /previous_interaction|interaction.*(not found|expired|invalid)/i.test(rawMessage)));

  if (isExpiredInteraction) {
    return {
      httpStatus: 409,
      code: 'INTERACTION_EXPIRED',
      message: 'O vínculo de sessão expirou no servidor. Reiniciando contexto automaticamente.',
      retryable: true,
      expiredInteraction: true,
      silent: false,
    };
  }

  if (status === 400) {
    return {
      httpStatus: 400,
      code: 'BAD_REQUEST',
      message: 'A API rejeitou os parâmetros enviados. Verifique o modelo e o nível de raciocínio selecionados.',
      retryable: false,
      expiredInteraction: false,
      silent: false,
    };
  }

  if (status === 401 || status === 403) {
    return {
      httpStatus: status,
      code: 'AUTH_ERROR',
      message: 'Credencial recusada pela Gemini API. Verifique se GEMINI_API_KEY no arquivo .env está ativa e autorizada.',
      retryable: false,
      expiredInteraction: false,
      silent: false,
    };
  }

  if (status === 429) {
    return {
      httpStatus: 429,
      code: 'QUOTA_EXCEEDED',
      message: 'Limite temporário de requisições ou cota atingido na API. Aguarde alguns instantes e tente novamente.',
      retryable: true,
      expiredInteraction: false,
      silent: false,
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      httpStatus: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'O serviço Gemini está temporariamente sobrecarregado ou indisponível. Tente novamente em breve.',
      retryable: true,
      expiredInteraction: false,
      silent: false,
    };
  }

  return {
    httpStatus: 500,
    code: 'INTERNAL_ERROR',
    message: 'Não foi possível concluir a geração agora. Tente novamente.',
    retryable: true,
    expiredInteraction: false,
    silent: false,
  };
}

async function openInteractionStreamWithRetry(params, signal) {
  const maxAttempts = 2;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const stream = await ai.interactions.create(params, { signal });
      if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
        throw new Error('INVALID_STREAM_RESPONSE');
      }
      return stream;
    } catch (err) {
      lastError = err;
      if (signal.aborted) throw err;

      const status = extractErrorStatus(err);
      const isTransient = status === 429 || status === 503;
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }

      const jitter = Math.floor(Math.random() * 350);
      await sleep(750 * attempt + jitter, signal);
    }
  }

  throw lastError;
}

const app = express();
app.disable('x-powered-by');
if (TRUST_PROXY) {
  app.set('trust proxy', 1);
}

app.use(securityHeaders);
app.use('/api', sameOriginGuard);
app.use(express.json({ limit: '512kb', strict: true }));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    apiKeyConfigured: isApiKeyConfigured(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/config', (_req, res) => {
  res.json({
    defaultModel: DEFAULT_MODEL,
    models: MODELS,
    thinkingLevels: THINKING_LEVELS,
    limits: {
      maxMessageChars: MAX_MESSAGE_CHARS,
      maxSystemChars: MAX_SYSTEM_CHARS,
    },
    apiKeyConfigured: isApiKeyConfigured(),
  });
});

app.post('/api/chat', rateLimiter, async (req, res) => {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);

  if (!isApiKeyConfigured()) {
    res.status(503).json({
      error: {
        code: 'MISSING_API_KEY',
        message: 'GEMINI_API_KEY não configurada no servidor. Crie o arquivo .env a partir de .env.example e reinicie.',
        retryable: false,
      },
    });
    return;
  }

  const validation = validateChatPayload(req.body);
  if (!validation.ok) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: validation.message,
        retryable: false,
      },
    });
    return;
  }

  const {
    message,
    model,
    thinkingLevel,
    systemInstruction,
    store,
    previousInteractionId,
    contextHistory,
  } = validation.value;

  const useHistoryFallback = !store || !previousInteractionId;
  const finalInput = buildInputString(message, contextHistory, useHistoryFallback);

  const interactionParams = {
    model,
    input: finalInput,
    stream: true,
    store,
    generation_config: {
      thinking_level: thinkingLevel,
    },
  };

  if (systemInstruction) {
    interactionParams.system_instruction = systemInstruction;
  }
  if (store && previousInteractionId) {
    interactionParams.previous_interaction_id = previousInteractionId;
  }

  const abortController = new AbortController();
  const startedAt = Date.now();
  let streamClosed = false;
  let idleTimer = null;
  let hardTimer = null;
  let heartbeatTimer = null;
  let streamHandle = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!abortController.signal.aborted) {
        abortController.abort(new Error('IDLE_TIMEOUT'));
      }
    }, IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  };

  // Em requisições POST no Node 22, res.on('close') com !res.writableEnded detecta
  // desconexão real do cliente sem disparar prematuramente ao fim da leitura do body.
  const onResponseClose = () => {
    if (!res.writableEnded && !streamClosed && !abortController.signal.aborted) {
      abortController.abort(new Error('CLIENT_DISCONNECTED'));
    }
  };
  res.on('close', onResponseClose);

  hardTimer = setTimeout(() => {
    if (!abortController.signal.aborted) {
      abortController.abort(new Error('REQUEST_TIMEOUT'));
    }
  }, REQUEST_TIMEOUT_MS);
  hardTimer.unref?.();
  resetIdleTimer();

  const sendSse = (eventName, payload) => {
    if (res.writableEnded || res.destroyed || streamClosed) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    streamHandle = await openInteractionStreamWithRetry(
      interactionParams,
      abortController.signal
    );

    if (abortController.signal.aborted || res.destroyed) {
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    heartbeatTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keep-alive\n\n');
      }
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    const stepKinds = new Map();
    let interactionId = null;
    let emittedText = false;
    let emittedCompleted = false;

    for await (const event of streamHandle) {
      if (abortController.signal.aborted || res.destroyed) break;
      resetIdleTimer();

      if (!event || typeof event !== 'object') continue;
      const rawType = event.event_type ?? event.type ?? '';
      const eventType = typeof rawType === 'string' ? rawType : '';

      switch (eventType) {
        case 'interaction.created':
        case 'interaction.start': {
          interactionId =
            event.interaction?.id ?? event.interaction_id ?? event.id ?? interactionId;
          sendSse('interaction.created', {
            interactionId,
            model,
            store,
          });
          break;
        }

        case 'step.start':
        case 'content.start': {
          const index = Number.isInteger(event.index) ? event.index : 0;
          const rawKind = String(
            event.step?.type ?? event.content?.type ?? event.kind ?? ''
          ).toLowerCase();
          const kind =
            rawKind.includes('thought') || rawKind.includes('think') || rawKind.includes('reason')
              ? 'thought'
              : rawKind === 'text'
                ? 'text'
                : rawKind || 'unknown';
          stepKinds.set(index, kind);
          sendSse('step.start', { index, kind });
          break;
        }

        case 'step.delta':
        case 'content.delta': {
          const index = Number.isInteger(event.index) ? event.index : 0;
          const delta = event.delta ?? event.content ?? null;
          if (!delta || typeof delta !== 'object') break;

          const rawDeltaType = String(
            delta.type ?? stepKinds.get(index) ?? ''
          ).toLowerCase();

          const isThought =
            rawDeltaType === 'thought' ||
            rawDeltaType === 'thought_summary' ||
            rawDeltaType === 'thinking' ||
            rawDeltaType === 'reasoning';

          if (isThought) {
            const text =
              extractTextFromCandidate(delta.text) ||
              extractTextFromCandidate(delta.thought) ||
              extractTextFromCandidate(delta.summary);
            if (text) {
              sendSse('step.delta', { index, kind: 'thought', text });
            }
          } else if (
            rawDeltaType === 'text' ||
            (!rawDeltaType && typeof delta.text === 'string')
          ) {
            const text = extractTextFromCandidate(delta.text);
            if (text) {
              emittedText = true;
              sendSse('step.delta', { index, kind: 'text', text });
            }
          }
          // Outros tipos de delta são ignorados com segurança
          break;
        }

        case 'step.stop':
        case 'content.stop': {
          const index = Number.isInteger(event.index) ? event.index : 0;
          sendSse('step.stop', {
            index,
            kind: stepKinds.get(index) ?? 'unknown',
          });
          break;
        }

        case 'interaction.completed':
        case 'interaction.complete': {
          interactionId =
            event.interaction?.id ?? event.interaction_id ?? event.id ?? interactionId;

          // Fallback defensivo caso a API retorne saída consolidada sem deltas de texto
          if (!emittedText && Array.isArray(event.interaction?.outputs)) {
            const consolidated = event.interaction.outputs
              .filter((out) => out?.type === 'text' && typeof out.text === 'string')
              .map((out) => out.text)
              .join('');
            if (consolidated) {
              emittedText = true;
              sendSse('step.delta', { index: 0, kind: 'text', text: consolidated });
            }
          }

          emittedCompleted = true;
          sendSse('interaction.completed', {
            interactionId,
            status: event.interaction?.status ?? 'completed',
            usage: normalizeUsage(event.interaction?.usage ?? event.usage),
            latencyMs: Date.now() - startedAt,
          });
          break;
        }

        case 'error': {
          const classified = classifyApiError(event.error ?? event, {
            hadPreviousInteraction: Boolean(store && previousInteractionId),
          });
          sendSse('error', {
            code: classified.code,
            message: classified.message,
            retryable: classified.retryable,
            expiredInteraction: classified.expiredInteraction,
          });
          emittedCompleted = true;
          break;
        }

        default:
          // Eventos desconhecidos são ignorados sem exceção para compatibilidade futura
          break;
      }
    }

    if (!emittedCompleted && !abortController.signal.aborted && !res.destroyed) {
      sendSse('interaction.completed', {
        interactionId,
        status: 'completed',
        usage: null,
        latencyMs: Date.now() - startedAt,
      });
    }
  } catch (err) {
    const classified = classifyApiError(err, {
      hadPreviousInteraction: Boolean(store && previousInteractionId),
      abortReason: abortController.signal.aborted ? abortController.signal.reason : null,
    });

    if (!classified.silent) {
      console.error(`[${requestId}] Falha /api/chat (${classified.code})`);

      if (!res.headersSent) {
        res.status(classified.httpStatus).json({
          error: {
            code: classified.code,
            message: classified.message,
            retryable: classified.retryable,
            expiredInteraction: classified.expiredInteraction,
          },
        });
      } else if (!res.writableEnded && !res.destroyed) {
        sendSse('error', {
          code: classified.code,
          message: classified.message,
          retryable: classified.retryable,
          expiredInteraction: classified.expiredInteraction,
        });
      }
    }
  } finally {
    streamClosed = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (hardTimer) clearTimeout(hardTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    res.off('close', onResponseClose);

    if (typeof streamHandle?.controller?.abort === 'function' && abortController.signal.aborted) {
      try {
        streamHandle.controller.abort();
      } catch {
        // Ignora erro ao encerrar stream já fechado
      }
    }

    if (res.headersSent && !res.writableEnded) {
      res.end();
    }
  }
});

// Arquivos estáticos do frontend
app.use(
  express.static(PUBLIC_DIR, {
    extensions: false,
    dotfiles: 'ignore',
    maxAge: '1h',
  })
);

// Tratamento 404 para rotas /api desconhecidas e SPA fallback para demais GETs
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Endpoint não encontrado.' },
    });
    return;
  }
  if (req.method === 'GET') {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    return;
  }
  next();
});

// Tratamento centralizado de JSON inválido / payload acima do limite / erros inesperados
app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Requisição acima do limite máximo permitido pelo servidor.',
      },
    });
    return;
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'O corpo enviado não é um JSON válido.',
      },
    });
    return;
  }
  console.error('Erro não tratado no servidor.');
  if (!res.headersSent) {
    res.status(500).json({
      error: {
        code: 'SERVER_ERROR',
        message: 'Erro interno inesperado.',
      },
    });
  }
});

const server = app.listen(PORT, HOST, () => {
  console.log(`Singularidade AI ativa em http://${HOST}:${PORT}`);
  console.log(`Modelo padrão: ${DEFAULT_MODEL}`);
  if (!isApiKeyConfigured()) {
    console.warn('Aviso: GEMINI_API_KEY ausente. Configure o arquivo .env antes de enviar mensagens.');
  }
});

const shutdown = (signal) => {
  console.log(`\nRecebido ${signal}. Encerrando servidor com segurança...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref?.();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
