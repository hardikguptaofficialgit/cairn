# Cairn

A long-horizon personal agent that remembers your decisions and finishes what you started.

Built for the **Moss Inference Hackathon 2027** (Bengaluru), **Long-Horizon Agents** track.

---

## What it does

Cairn keeps a durable memory of your commitments, the decisions you made about them, and why. Ask it anything about your pipeline and it answers in one fast turn, grounded in that memory, with the first-token time measured and shown. Give it a goal and it plans the goal into steps, carries them out one at a time, and checkpoints after every step, so a run that gets interrupted resumes where it stopped instead of starting over.

It never sends, books or submits anything. It drafts and records; you send.

## Why it needs Moss

The two costs a personal agent feels are retrieving the right context and starting the model. Moss puts both on one host:

- **Retrieval inside inference.** The memory index is named in the request (`X-Moss-Indexes: cairn-memory`), so Moss searches it before the model runs. No second round trip, and the first token already carries the context.
- **`moss/fastlane-1`** for the turn a person is waiting on, with vendor models available through the same API when a turn needs more reasoning.
- **Prefix cache** kept warm by a stable system prompt with appended turns.
- **Measured, not claimed.** Every call records `X-Moss-Retrieve-Ms` and `X-Moss-Request-Id`, and the client measures time to first token itself.

## Run it

```bash
npm install
cp .env.example .env        # add MOSS_PROJECT_ID and MOSS_PROJECT_KEY
npm run seed                # optional: a realistic starting memory
npm start                   # http://localhost:8787
```

Without Moss keys the app still runs: memory falls back to a local BM25 index and every answer is labelled `local-fallback`, so nothing pretends to be a Moss latency number.

## Measure it

```bash
npm run bench               # p50/p90 time to first token against moss/fastlane-1
```

Writes `bench/results.json`. The script refuses to report numbers when Moss is not configured.

## Measured on moss/fastlane-1

Real numbers from `npm run bench` (grounded turn, memory index searched before the model, reply cache off, measured from the client):

| metric | value |
| --- | --- |
| time to first token, p50 | 107.1 ms |
| time to first token, p90 | 127.2 ms |
| retrieval (X-Moss-Retrieve-Ms), p50 | 9.2 ms |
| calls | 15 |
| model | moss/fastlane-1 |

Reproduce with `npm run bench`; it writes `bench/results.json`.

## Interruption recovery

The checkpoint is the feature. Start a goal, kill the process mid-run, restart:

```bash
curl -s -X POST localhost:8787/api/goals -H 'Content-Type: application/json' \
  -d '{"title":"Follow up with Jetayu before the deadline"}'
# run it, then kill the server while it is working
kill $(cat /tmp/cairn.pid)
npm start                   # the run is marked interrupted
# open the app: the goal says "Resume from checkpoint", and it continues at the
# step and round it stopped on, transcript intact
```

## How it is put together

| Path | What it is |
| --- | --- |
| `server.js` | HTTP + SSE API, static UI |
| `lib/moss.js` | Moss Inference client (streaming, tool calls, latency headers) + local fallback |
| `lib/memory.js` | Memory layer over the Moss index (`remember` / `recall`) |
| `lib/tools.js` | The action layer the model can call |
| `lib/agent.js` | Fast answer path, goal planner, step runner, checkpoints, resume |
| `lib/store.js` | Durable state: goals, commitments, checkpoints, latency samples |
| `public/` | The UI: Trail, Ask, latency HUD |
| `bench/latency.js` | The benchmark |
| `docs/PRD.md` | Product requirements |
| `docs/ARCHITECTURE.md` | Architecture, data flow, failure behaviour |

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `MOSS_PROJECT_ID` | – | Moss project id |
| `MOSS_PROJECT_KEY` | – | Moss project key |
| `MOSS_MODEL` | `moss/fastlane-1` | Model id |
| `MOSS_MEMORY_INDEX` | `cairn-memory` | Index name |
| `PORT` | `8787` | HTTP port |

## Licence

MIT.
