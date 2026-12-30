// Latency benchmark: measures time to first token against Moss Inference.
// Writes bench/results.json and prints p50/p90. Refuses to claim numbers when
// Moss is not configured, because a local fallback has no model latency.
import { mossConfigured, mossStream, mossStatus } from '../lib/moss.js';
import { remember, recall } from '../lib/memory.js';
import { writeFile } from 'node:fs/promises';

const QUESTIONS = [
  'What closes in the next two days?',
  'Did I already decide anything about unpaid internships?',
  'Which of my applications still needs a project submitted?',
  'What should I do first tomorrow morning?',
  'Which company did I decide was not worth relocating for?',
];

const RUNS = Number(process.env.BENCH_RUNS || 3);

function pct(values, p) {
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10;
}

async function main() {
  const status = mossStatus();
  console.log(`mode: ${status.mode}  model: ${status.model}`);

  if (!mossConfigured) {
    console.log('Moss is not configured (MOSS_PROJECT_ID / MOSS_PROJECT_KEY missing).');
    console.log('This benchmark only reports real numbers, so it will not run a fake one.');
    const local = await recall('what closes this week', 4);
    console.log(`local retrieval only: ${local.ms} ms, ${local.docs.length} docs (source: ${local.source})`);
    process.exit(1);
  }

  await remember([
    { text: 'Benchmark marker: the FileSure CIN checker is due 1 January.', kind: 'commitment' },
  ]);

  const ttfts = [];
  const retrieves = [];
  const rows = [];

  for (let r = 0; r < RUNS; r += 1) {
    for (const q of QUESTIONS) {
      const res = await mossStream({
        instructions: 'Answer in one short sentence, grounded in what you remember.',
        input: q,
        indexes: [process.env.MOSS_MEMORY_INDEX || 'cairn-memory'],
        maxOutputTokens: 120,
        noCache: true,
      });
      ttfts.push(res.ttftMs);
      if (res.retrieveMs) retrieves.push(res.retrieveMs);
      rows.push({ question: q, ttftMs: res.ttftMs, retrieveMs: res.retrieveMs, totalMs: res.totalMs, requestId: res.requestId });
      console.log(`  ${String(res.ttftMs).padStart(7)} ms ttft · ${String(res.retrieveMs ?? '-').padStart(4)} ms retrieve · ${q}`);
    }
  }

  const summary = {
    at: new Date().toISOString(),
    model: status.model,
    runs: rows.length,
    ttft: { p50: pct(ttfts, 50), p90: pct(ttfts, 90), p99: pct(ttfts, 99), min: Math.min(...ttfts), max: Math.max(...ttfts) },
    retrieve: retrieves.length ? { p50: pct(retrieves, 50), p90: pct(retrieves, 90) } : null,
    rows,
  };

  await writeFile(new URL('./results.json', import.meta.url), JSON.stringify(summary, null, 2));
  console.log(`\ntime to first token: p50 ${summary.ttft.p50} ms, p90 ${summary.ttft.p90} ms over ${rows.length} calls`);
  if (summary.retrieve) console.log(`retrieval: p50 ${summary.retrieve.p50} ms, p90 ${summary.retrieve.p90} ms`);
  console.log('written to bench/results.json');
}

main().catch((err) => {
  console.error('benchmark failed:', err.message);
  process.exit(1);
});
