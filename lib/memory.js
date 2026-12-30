// Cairn memory layer.
//
// Durable memory lives in a Moss index, so a turn can name the index and Moss
// searches it before the model runs. The same documents are mirrored locally so
// the app still works (and still retrieves) when Moss keys are absent, and so the
// UI can show exactly what was recalled.
import { LocalIndex, mossConfigured } from './moss.js';
import { readState, withState } from './store.js';

const INDEX_NAME = process.env.MOSS_MEMORY_INDEX || 'cairn-memory';

let mossClient = null;
let mossReady = false;
let mossFailed = false;
let local = null;

async function getLocal() {
  if (local) return local;
  const state = await readState();
  local = new LocalIndex(state.memory || []);
  return local;
}

async function getMoss() {
  if (!mossConfigured || mossFailed) return null;
  if (mossReady) return mossClient;
  try {
    const { MossClient } = await import('@moss-js/moss');
    mossClient = new MossClient(process.env.MOSS_PROJECT_ID, process.env.MOSS_PROJECT_KEY);
    await mossClient.loadIndex(INDEX_NAME);
    mossReady = true;
    return mossClient;
  } catch (err) {
    // Index may not exist yet; create it with whatever we already hold.
    try {
      const state = await readState();
      const docs = (state.memory || []).map((m) => ({
        id: m.id,
        text: m.text,
        metadata: { kind: m.kind, at: m.at },
      }));
      await mossClient.createIndex(INDEX_NAME, docs.length ? docs : [{ id: 'seed', text: 'Cairn memory index.' }]);
      await mossClient.loadIndex(INDEX_NAME);
      mossReady = true;
      return mossClient;
    } catch (err2) {
      mossFailed = true;
      console.warn('[memory] Moss index unavailable, using local retrieval:', err2.message);
      return null;
    }
  }
}

export async function remember(docs) {
  const now = new Date().toISOString();
  const prepared = docs.map((d) => ({
    id: d.id || `mem_${Math.random().toString(36).slice(2, 10)}`,
    text: d.text,
    kind: d.kind || 'fact',
    tags: d.tags || [],
    goalId: d.goalId || null,
    at: d.at || now,
  }));

  await withState((state) => {
    for (const doc of prepared) {
      const i = state.memory.findIndex((m) => m.id === doc.id);
      if (i >= 0) state.memory[i] = doc;
      else state.memory.push(doc);
    }
    return prepared;
  });

  const localIndex = await getLocal();
  for (const doc of prepared) localIndex.add(doc);

  const client = await getMoss();
  if (client) {
    try {
      await client.addDocs(
        INDEX_NAME,
        prepared.map((d) => ({ id: d.id, text: d.text, metadata: { kind: d.kind, at: d.at } })),
        { upsert: true },
      );
    } catch (err) {
      console.warn('[memory] addDocs failed:', err.message);
    }
  }
  return prepared;
}

export async function recall(query, topK = 4) {
  const started = performance.now();
  const client = await getMoss();
  if (client) {
    try {
      const result = await client.query(INDEX_NAME, query, { topK });
      const docs = (result.docs || []).map((d) => ({
        id: d.id,
        text: d.text,
        score: d.score,
        kind: d.metadata?.kind || 'fact',
        at: d.metadata?.at || null,
      }));
      return { docs, ms: Math.round((performance.now() - started) * 10) / 10, source: 'moss' };
    } catch (err) {
      console.warn('[memory] Moss query failed, using local:', err.message);
    }
  }
  const localIndex = await getLocal();
  const docs = localIndex.query(query, topK);
  return { docs, ms: Math.round((performance.now() - started) * 10) / 10, source: 'local' };
}

export async function memorySize() {
  const state = await readState();
  return state.memory.length;
}

export function memoryIndexName() {
  return INDEX_NAME;
}
