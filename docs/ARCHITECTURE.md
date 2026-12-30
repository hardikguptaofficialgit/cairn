# Cairn — Architecture

## One picture

```mermaid
flowchart LR
  subgraph Client["Browser (single page app)"]
    UI["Trail: goals + steps<br/>Ask: streaming answers<br/>HUD: p50/p90 TTFT"]
  end

  subgraph Server["Cairn server (Node, one process)"]
    API["HTTP + SSE API"]
    AGENT["Agent runtime<br/>answer() and runGoal()"]
    TOOLS["Action layer<br/>add_commitment, update_stage,<br/>list_due, draft_message,<br/>log_decision, recall_memory"]
    MEM["Memory layer<br/>remember() / recall()"]
    STORE["State store<br/>goals, checkpoints,<br/>commitments, latency"]
  end

  subgraph Moss["Moss Inference (inference.moss.dev)"]
    INF["moss/fastlane-1<br/>sub-200ms TTFT"]
    IDX[("Moss index<br/>cairn-memory")]
  end

  UI -->|"POST /api/ask (SSE)"| API
  UI -->|"GET /api/goals/:id/run (SSE)"| API
  API --> AGENT
  AGENT -->|"recall(query)"| MEM
  AGENT -->|"tool calls"| TOOLS
  TOOLS --> MEM
  TOOLS --> STORE
  AGENT --> STORE
  MEM -->|"query / addDocs"| IDX
  AGENT -->|"POST /v1/responses<br/>X-Moss-Indexes: cairn-memory"| INF
  INF -->|"search before inference, same host"| IDX
```

## The four layers

### 1. Memory (Moss index `cairn-memory`)

Every document is small, typed and stable-id:

| Kind | Example | Written by |
| --- | --- | --- |
| `fact` | "Wants a paid SDE/AI internship in India, remote or Bengaluru." | user, seed |
| `decision` | "Won't take unpaid work; dropped two below 15k/month." | `log_decision` |
| `commitment` | "FileSure CIN checker due 1 Jan." | `add_commitment` |
| `episode` | "Finished goal: follow up with Jetayu. Drafted a two-line nudge." | goal runner |

Retrieval happens two ways, on purpose:

- **Inside inference.** The agent names `cairn-memory` in `X-Moss-Indexes`, so Moss searches it before the model runs. One request, no second round trip, and the first token already includes the right context.
- **Explicitly.** `recall_memory` calls `MossClient.query` when the model decides it needs more than the pre-search returned.

Both paths return the same shape, and the UI shows what was recalled so the retrieval is visible instead of implied.

### 2. Inference

- `moss/fastlane-1` for turns a person is waiting on.
- Streaming on (`stream: true`); the client measures from request send to the first `response.output_text.delta`.
- Stable system prompt first, tool definitions next, conversation appended: keeps the prefix cacheable.
- `retrieve: false` on turns that need no knowledge (planning, drafting), so those turns skip the search fee and its milliseconds.
- Server-side measurement of `X-Moss-Retrieve-Ms` and `X-Moss-Request-Id` for every call, logged with the latency sample.

### 3. Agent runtime

```
answer(question)
  recall(question) -> top 4 memory docs
  Moss inference, index named, streamed
  -> text + TTFT + retrieve-ms -> SSE to the browser

runGoal(goalId)
  load goal + checkpoint
  for each step from checkpoint.stepIndex:
      build step prompt
      up to 3 model rounds with tools
          run tool -> append function_call_output -> next round
          save checkpoint (stepIndex, round, transcript) after every round
      mark step done, checkpoint stepIndex + 1
  write an episode to memory
```

Checkpoint after every round is the whole trick. A run that dies at step 3, round 2 restarts at step 3, round 2 with its transcript intact. `recoverInterrupted()` runs at boot and flips any run that was in flight to `interrupted`, which the UI surfaces as **Resume from checkpoint**.

### 4. Action layer

Six tools, each writing through to durable state, each returning text the model can reason about:

| Tool | Effect |
| --- | --- |
| `recall_memory(query)` | Searches the Moss index |
| `add_commitment(title, company, stage, due)` | New commitment + memory doc |
| `update_stage(id, stage, note)` | Moves a commitment, logs an episode |
| `list_due(days)` | What is due in the window |
| `draft_message(recipient, purpose, tone)` | Drafts text; never sends |
| `log_decision(decision, reason)` | Stores the decision with its reason |

## Data flow of one fast turn

1. Browser posts the question, opens an SSE stream.
2. Server recalls memory (Moss query, sub-10 ms) and pushes a `retrieval` event.
3. Server calls Moss Inference with the memory index named and the recalled block in the instructions.
4. Moss searches the index on the same host, prepends what it finds, and starts `moss/fastlane-1`.
5. First delta arrives; the server pushes `token` events as they come.
6. On completion the server pushes a `latency` event: TTFT, retrieval ms, model id, request id.
7. Browser prints the answer with its measured first-token time and the memory that grounded it.

## Failure behaviour

| Failure | What happens |
| --- | --- |
| Moss keys absent | Memory falls back to a local BM25 index and the answer path says `local-fallback`. Nothing claims Moss latency. |
| Moss index call fails | Logged, local retrieval used for that turn, inference still runs. |
| Moss inference 4xx/5xx | Error surfaces in the UI; the run stays at its last checkpoint and can be resumed. |
| Process killed mid-run | Checkpoint on disk; next boot marks the run `interrupted`; Resume continues. |
| Long memory | Typed documents with metadata; episodes collapse per goal. |

## Deployment

Single Node process, no build step, no native dependencies. State is one JSON file with atomic writes, so the same code runs on a laptop and on a PaaS with a disk. Environment: `MOSS_PROJECT_ID`, `MOSS_PROJECT_KEY`, `MOSS_MODEL`, `MOSS_MEMORY_INDEX`, `PORT`.
