// Cairn server: static UI + JSON API + SSE streams.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mossStatus } from './lib/moss.js';
import { recall, remember, memorySize, memoryIndexName } from './lib/memory.js';
import { answer, createGoal, runGoal, listGoals, recoverInterrupted } from './lib/agent.js';
import { readState, percentiles, withState, newId } from './lib/store.js';
import { bootstrapIfEmpty } from './lib/bootstrap.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(payload);
}

function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  return (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
}

async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  try {
    if (req.method === 'GET' && pathname === '/api/status') {
      const state = await readState();
      const mossSamples = (state.latency || []).filter((s) => s.source === 'moss').map((s) => s.ttft);
      const allSamples = (state.latency || []).map((s) => s.ttft);
      return json(res, 200, {
        moss: mossStatus(),
        memory: { index: memoryIndexName(), docs: await memorySize() },
        latency: {
          moss: percentiles(mossSamples),
          all: percentiles(allSamples),
        },
        goals: (state.goals || []).length,
        commitments: (state.commitments || []).length,
      });
    }

    if (req.method === 'GET' && pathname === '/api/goals') {
      return json(res, 200, { goals: await listGoals() });
    }

    if (req.method === 'POST' && pathname === '/api/goals') {
      const b = await body(req);
      if (!b.title) return json(res, 400, { error: 'title_required' });
      const goal = await createGoal({ title: b.title, brief: b.brief });
      return json(res, 200, { goal });
    }

    if (req.method === 'GET' && /^\/api\/goals\/[^/]+\/run$/.test(pathname)) {
      const id = pathname.split('/')[3];
      const emit = sse(res);
      req.on('close', () => res.end());
      try {
        await runGoal(id, emit);
      } catch (err) {
        emit({ type: 'error', message: err.message });
      }
      return res.end();
    }

    if (req.method === 'POST' && pathname === '/api/ask') {
      const b = await body(req);
      if (!b.question) return json(res, 400, { error: 'question_required' });
      const emit = sse(res);
      let closed = false;
      req.on('close', () => {
        closed = true;
      });
      try {
        const result = await answer(b.question, {
          onRetrieval: (r) => emit({ type: 'retrieval', docs: r.docs, ms: r.ms, source: r.source }),
          onToken: (t) => {
            if (!closed) emit({ type: 'token', text: t });
          },
        });
        emit({ type: 'latency', latency: result.latency });
        emit({ type: 'done' });
      } catch (err) {
        emit({ type: 'error', message: err.message });
      }
      return res.end();
    }

    if (req.method === 'GET' && pathname === '/api/memory') {
      const q = url.searchParams.get('q') || '';
      const r = await recall(q, Number(url.searchParams.get('k') || 6));
      return json(res, 200, r);
    }

    if (req.method === 'POST' && pathname === '/api/memory') {
      const b = await body(req);
      if (!b.text) return json(res, 400, { error: 'text_required' });
      const docs = await remember([{ text: b.text, kind: b.kind || 'fact', tags: b.tags || [] }]);
      return json(res, 200, { docs });
    }

    if (req.method === 'GET' && pathname === '/api/commitments') {
      const state = await readState();
      return json(res, 200, { commitments: state.commitments || [] });
    }

    if (req.method === 'GET' && pathname === '/api/metrics') {
      const state = await readState();
      const mossSamples = (state.latency || []).filter((s) => s.source === 'moss').map((s) => s.ttft);
      return json(res, 200, { moss: percentiles(mossSamples), samples: state.latency || [] });
    }

    if (req.method === 'GET') return serveStatic(req, res, pathname);
    return json(res, 405, { error: 'method_not_allowed' });
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) return json(res, 500, { error: err.message });
    res.end();
  }
});

const seeded = await bootstrapIfEmpty();
if (seeded) console.log(`  bootstrapped ${seeded.memories} memories and ${seeded.commitments} commitments`);

const interrupted = await recoverInterrupted();
server.listen(PORT, () => {
  const status = mossStatus();
  console.log(`Cairn on http://localhost:${PORT}`);
  console.log(`  mode: ${status.mode}  model: ${status.model}`);
  if (interrupted.length) console.log(`  resumable runs found: ${interrupted.join(', ')}`);
});
