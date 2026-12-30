// Moss Inference client.
//
// One API for low-latency inference and retrieval: name a Moss index in the
// request and Moss searches it before the model runs. Time to first token is
// measured here, and Moss reports its own retrieval time in X-Moss-Retrieve-Ms.
//
// When MOSS_PROJECT_ID / MOSS_PROJECT_KEY are not set the module falls back to a
// local BM25 index and a deterministic responder so the app still runs offline.
// Every response says which path answered, so nothing claims Moss latency when
// Moss was not the one answering.

const BASE = (process.env.MOSS_BASE_URL || 'https://inference.moss.dev/v1').replace(/\/$/, '');
const PROJECT_ID = process.env.MOSS_PROJECT_ID || '';
const PROJECT_KEY = process.env.MOSS_PROJECT_KEY || '';
const MODEL = process.env.MOSS_MODEL || 'moss/fastlane-1';

export const mossConfigured = Boolean(PROJECT_ID && PROJECT_KEY);
export const mossModel = MODEL;

function authHeader() {
  return `Bearer ${PROJECT_ID}:${PROJECT_KEY}`;
}

// ---------------------------------------------------------------- local index
// Small BM25 index used when Moss is not configured, and as the fallback if a
// Moss index call fails. It keeps the app honest: retrieval still happens, it
// just is not Moss doing it.

const STOP = new Set('a an the and or of to in on for is are was were be been it its this that with as at by from we you your i me my our'.split(' '));

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s+#.-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export class LocalIndex {
  constructor(docs = []) {
    this.docs = [];
    this.df = new Map();
    this.avgLen = 0;
    for (const d of docs) this.add(d);
  }

  add(doc) {
    const tokens = tokenize(`${doc.text} ${(doc.tags || []).join(' ')}`);
    const existing = this.docs.findIndex((d) => d.id === doc.id);
    if (existing >= 0) this.docs.splice(existing, 1);
    const entry = { ...doc, tokens, len: tokens.length };
    this.docs.push(entry);
    for (const t of new Set(tokens)) this.df.set(t, (this.df.get(t) || 0) + 1);
    this.avgLen = this.docs.reduce((s, d) => s + d.len, 0) / Math.max(1, this.docs.length);
    return entry;
  }

  query(text, topK = 4) {
    const q = tokenize(text);
    if (!q.length || !this.docs.length) return [];
    const N = this.docs.length;
    const k1 = 1.4;
    const b = 0.75;
    const scored = this.docs.map((doc) => {
      let score = 0;
      for (const term of q) {
        const f = doc.tokens.filter((t) => t === term).length;
        if (!f) continue;
        const df = this.df.get(term) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.len) / (this.avgLen || 1))));
      }
      return { ...doc, score };
    });
    return scored
      .filter((d) => d.score > 0)
      .sort((a, b2) => b2.score - a.score)
      .slice(0, topK)
      .map(({ tokens, len, ...rest }) => rest);
  }
}

// ------------------------------------------------------------------ inference

function parseSSELine(line) {
  if (!line.startsWith('data:')) return null;
  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

/**
 * Stream a grounded response from Moss Inference.
 * Resolves with the full text, any tool calls, and the latency breakdown.
 */
export async function mossStream({
  instructions,
  input,
  tools,
  indexes = [],
  retrieve = true,
  maxOutputTokens = 700,
  noCache = false,
  onToken,
  signal,
} = {}) {
  if (!mossConfigured) throw new Error('moss_not_configured');

  const started = performance.now();
  const body = { model: MODEL, input, stream: true, max_output_tokens: maxOutputTokens };
  if (instructions) body.instructions = instructions;
  if (tools && tools.length) body.tools = tools;

  const headers = { 'Content-Type': 'application/json', Authorization: authHeader() };
  if (indexes.length) headers['X-Moss-Indexes'] = indexes.join(',');
  if (noCache) headers['X-Moss-Cache'] = 'off';
  if (!retrieve) headers['X-Moss-Retrieve'] = 'off';

  const res = await fetch(`${BASE}/responses`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`moss_http_${res.status}: ${detail.slice(0, 400)}`);
  }

  const retrieveMs = Number(res.headers.get('x-moss-retrieve-ms') || 0) || null;
  const requestId = res.headers.get('x-moss-request-id') || null;

  let text = '';
  let ttftMs = null;
  const outputItems = [];
  let usage = null;
  let buffer = '';

  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const event = parseSSELine(line.trim());
      if (!event) continue;
      if (event.type === 'response.output_text.delta' && event.delta) {
        if (ttftMs === null) ttftMs = performance.now() - started;
        text += event.delta;
        if (onToken) onToken(event.delta);
      } else if (event.type === 'response.output_item.done' && event.item) {
        outputItems.push(event.item);
      } else if (event.type === 'response.completed' && event.response) {
        if (event.response.usage) usage = event.response.usage;
        if (Array.isArray(event.response.output) && event.response.output.length) {
          outputItems.push(...event.response.output);
        }
      }
    }
  }

  const toolCalls = outputItems
    .filter((i) => i && i.type === 'function_call')
    .map((i) => ({
      call_id: i.call_id,
      name: i.name,
      arguments: i.arguments,
      item: i,
    }));

  return {
    text,
    toolCalls,
    outputItems,
    usage,
    requestId,
    source: 'moss',
    model: MODEL,
    ttftMs: ttftMs === null ? null : Math.round(ttftMs * 10) / 10,
    totalMs: Math.round((performance.now() - started) * 10) / 10,
    retrieveMs,
  };
}

/**
 * Non-streaming helper for short internal calls (planning, classification,
 * extraction). Still goes through Moss so retrieval and latency are real.
 */
export async function mossComplete({ instructions, input, indexes = [], maxOutputTokens = 500, json = false }) {
  const result = await mossStream({ instructions, input, indexes, maxOutputTokens });
  return result;
}

export function mossStatus() {
  return {
    configured: mossConfigured,
    model: MODEL,
    base: BASE,
    mode: mossConfigured ? 'moss' : 'local-fallback',
  };
}
