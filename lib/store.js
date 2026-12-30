// Cairn state store: durable JSON with atomic writes.
// Holds goals, memory documents, checkpoints and latency samples.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.CAIRN_DATA_DIR || path.join(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const EMPTY = { goals: [], memory: [], latency: [], version: 1 };

let cache = null;
let writeChain = Promise.resolve();

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

async function load() {
  if (cache) return cache;
  try {
    const raw = await readFile(STATE_FILE, 'utf8');
    cache = { ...clone(EMPTY), ...JSON.parse(raw) };
  } catch {
    cache = clone(EMPTY);
  }
  return cache;
}

async function persist() {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  await writeFile(tmp, JSON.stringify(cache, null, 2));
  await rename(tmp, STATE_FILE);
}

// Serialise writes so two requests cannot interleave a read-modify-write.
export function withState(fn) {
  const run = writeChain.then(async () => {
    const state = await load();
    const result = await fn(state);
    await persist();
    return result;
  });
  writeChain = run.catch(() => {});
  return run;
}

export async function readState() {
  return load();
}

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export async function recordLatency(sample) {
  return withState((state) => {
    state.latency.push({ ...sample, at: new Date().toISOString() });
    if (state.latency.length > 500) state.latency = state.latency.slice(-500);
    return sample;
  });
}

export function percentiles(values) {
  const nums = values.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return { count: 0, p50: null, p90: null, p99: null, min: null, max: null };
  const pick = (p) => nums[Math.min(nums.length - 1, Math.floor((p / 100) * nums.length))];
  return {
    count: nums.length,
    p50: Math.round(pick(50) * 10) / 10,
    p90: Math.round(pick(90) * 10) / 10,
    p99: Math.round(pick(99) * 10) / 10,
    min: Math.round(nums[0] * 10) / 10,
    max: Math.round(nums[nums.length - 1] * 10) / 10,
  };
}
