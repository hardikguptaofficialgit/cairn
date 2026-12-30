# Cairn — PRD

**Track:** Long-Horizon Agents
**Hackathon:** Moss Inference Hackathon 2027 (Bengaluru edition), AI House
**Author:** Hardik Gupta — B.Tech CSE (AI/ML), KIIT Bhubaneswar, 2028
**Status:** Architecture & PRD phase

---

## 1. The problem

An agent that runs for minutes is a demo. An agent that runs for weeks is a product, and almost nobody ships one, because the hard part is not intelligence. It is continuity.

A student applying to forty internships in a semester makes hundreds of small decisions: which roles are worth the time, which follow-ups are overdue, which company already said no, why the Bengaluru role was dropped. That state lives in a person's head, in eleven browser tabs and in a WhatsApp chat with themselves. Every time an assistant starts a conversation cold, the person pays the cost of re-explaining it. So they stop asking, and the assistant becomes a toy they open once.

The same failure shows up in every long-running agent build:

- **Amnesia.** The agent forgets the decision it made yesterday, so it re-derives it, differently, and contradicts itself.
- **Cold starts.** Every session begins with a slow, expensive context rebuild, so the first answer is the slowest one, exactly when the person is impatient.
- **No memory of *why*.** A list of tasks is not a plan. Without the reason behind a decision, the agent cannot apply it to a new case.
- **Interruptions.** A long run dies with the laptop, the tab or the deploy, and the work is lost because nothing was checkpointed.

## 2. What Cairn is

Cairn is a long-horizon personal agent with a durable memory of commitments and decisions, built on Moss Inference.

It does three things:

1. **Remembers, permanently.** Every commitment, decision and episode is written to a Moss index. The reason behind a decision is stored with the decision, so it can be reused instead of re-argued.
2. **Answers in one turn, fast.** Ask "what closes this week" or "did I already drop that one" and the answer comes back grounded in memory, with the first token measured and shown. No cold start, because retrieval is colocated with inference.
3. **Runs long work across sessions.** A goal becomes a short plan; the agent carries out one step at a time, records what it decided, and checkpoints after every step. Kill the process mid-run and it resumes from the checkpoint, not from zero.

The demo user is a final-year CS student running an internship pipeline: forty applications, eight live deadlines, a handful of interviews, and a rule they set for themselves months ago about not taking unpaid work. Cairn is the thing that still remembers that rule.

## 3. Why this is a long-horizon agent, not a chatbot

| Requirement of the track | How Cairn meets it |
| --- | --- |
| Persistent memory | Commitments, decisions and episodes live in a Moss index; every turn retrieves from it and every action writes back to it. |
| Decision history | `log_decision` stores the decision *and* the reason, so the next session applies it instead of re-deriving it. |
| Multi-step work | A goal is planned into 3–5 checkable steps and executed one at a time. |
| Interruption recovery | A checkpoint after every step holds the step index, the round, and the transcript so far. A killed run resumes at the checkpoint. |
| Sub-200ms responsiveness | `moss/fastlane-1` with retrieval colocated, streaming on, cacheable prefix, one index named per turn. |

## 4. What the user sees

- **Trail** — the goals, each with its steps, its checkpoint and a Run/Resume button. A run that was interrupted says so and resumes.
- **Ask** — one box. Answers stream in, with the recalled memory listed underneath and the measured time to first token printed on the answer.
- **HUD** — live p50 and p90 time to first token, memory size, and which path answered.

Nothing is sent, booked or submitted by Cairn. It drafts and records; the person sends. That is a deliberate limit for a personal agent holding someone's career state.

## 5. Why Moss, specifically

Cairn's latency budget is dominated by two things a normal stack pays separately: retrieving the right context, and starting the model. Moss puts both on one host:

- **Retrieval before inference, in one call.** Naming the memory index in `X-Moss-Indexes` means the search happens inside the same request, so the first token includes grounded context instead of waiting for a second round trip.
- **`moss/fastlane-1` for the turn that has to feel instant.** Vendor models are available through the same API for the rare turn that needs more reasoning.
- **Prefix cache.** Cairn sends a stable system prompt and appends turns, so the cached prefix keeps time to first token low and cost down.
- **Moss session memory for conversations.** Long threads are searchable instead of replayed.
- **Moss tasks for actions that need a browser.** A follow-up that has to be done on a real website can be handed to a Moss task instead of building a scraper.

## 6. Success criteria

Measured, not claimed:

| Metric | Target | How it is measured |
| --- | --- | --- |
| Time to first token, grounded turn | p50 ≤ 200 ms, p90 ≤ 400 ms | Client-side measurement from request send to first `response.output_text.delta`, plus `X-Moss-Retrieve-Ms` from Moss |
| Retrieval time | ≤ 10 ms | `X-Moss-Retrieve-Ms` reply header |
| Cold start | none | A new process answers a grounded question with the same latency profile as a warm one |
| Decision recall | the agent does not re-argue a settled decision | Scripted eval: ask about a company it already decided on; it answers with the recorded reason |
| Interruption recovery | a killed run resumes at the checkpoint | Kill the process mid-run, restart, resume, compare completed steps |
| Actions taken correctly | the right tool for the turn | Logged tool calls per turn against a fixed set of prompts |

## 6a. Measured results (not projections)

Benchmark: `npm run bench`, grounded turn with the memory index searched before the model, reply cache off, timed from the client, 15 calls over five different questions.

| metric | value |
| --- | --- |
| time to first token, p50 | 107.1 ms |
| time to first token, p90 | 127.2 ms |
| retrieval (X-Moss-Retrieve-Ms), p50 | 9.2 ms |
| retrieval, p90 | 10.6 ms |
| model | moss/fastlane-1 |

Observed in the running app during the demo capture: a grounded answer that carried a longer prompt and a fuller recalled block came back at 215 ms to first token with 9.4 ms retrieval, which is the honest cost of a heavier turn. The very first call in a fresh process pays a one-off index load of roughly 1.4 s; every call after it is in the table above.

## 6b. Eval table

| What is checked | How | Result |
| --- | --- | --- |
| Sub-200 ms first token | `npm run bench`, cache off, client-side timing | p50 107 ms, p90 127 ms |
| Retrieval inside the request | `X-Moss-Retrieve-Ms` on every call | p50 9.2 ms |
| Memory survives a new process | restart, ask about a commitment recorded earlier | answered from the index, no re-seeding |
| Decision reuse | ask about unpaid work after the rule was recorded | answered with the recorded reason, not a fresh opinion |
| Tool selection | run a goal and read the tool log | recall_memory, list_due, draft_message chosen per step |
| Interruption recovery | kill the server mid-run, restart | goal returns as interrupted at checkpoint 2/5, resume continues |
| No false actions | inspect every tool output | nothing sent, booked or submitted; drafts only |

## 7. Scope

**In scope for the submission**

- Memory: write, retrieve, and decision history in a Moss index.
- Fast grounded answers with measured latency, streamed.
- Goals: plan, run step by step, checkpoint, resume after an interruption.
- A small action layer: record a commitment, move its stage, list what is due, draft a message, log a decision.
- A benchmark script that reports p50/p90 time to first token against Moss.

**Out of scope (named, not hidden)**

- Sending email or applying to anything on the user's behalf. Cairn drafts; the person sends.
- Multi-user accounts and permissions.
- Mobile clients.
- Fine-tuning. The latency win comes from routing and retrieval, not from a custom model.

## 8. Risks and how they are handled

| Risk | Handling |
| --- | --- |
| The agent confidently invents a commitment | Every commitment is written by a tool call with an id; the UI shows the record, not a paraphrase. |
| Memory grows until retrieval slows | Documents are small and typed (fact, decision, episode, commitment), with metadata for filtering; old episodes are summarised into one document per goal. |
| Latency degrades with a long prompt | Stable prefix, appended turns, one index per turn, `retrieve=false` on turns that need no knowledge. |
| A model outage or a vendor rate limit | The same API serves several models; the fallback path is a different model id, not a different codebase. |
| Demo depends on live internet | The benchmark script and the checkpoint demo run locally against Moss; the UI has no other external dependency. |

## 9. What is built by the finale

- Working app with memory, fast answers, goals and checkpoints.
- Public repository with the latency benchmark and its results.
- A three-minute demo video: a question answered in under 200 ms, a decision recalled from a previous session, and a run killed and resumed.
- PRD and architecture (this document and the diagram).

## 10. Milestones

| Date | Milestone |
| --- | --- |
| 30 Dec | PRD + architecture submitted through the Architecture Copilot |
| 4 Jan | Memory and fast-answer path live on Moss, first latency numbers |
| 8 Jan | Build sprint: goals, checkpoints, resume; 200 ms lab |
| 12 Jan | Action layer complete; scripted evals passing |
| 16 Jan | Demo video recorded; repo cleaned; README |
| 19 Jan | Final submission |
| 24 Jan | Live demo, AI House Bengaluru |
