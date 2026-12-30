// Cairn agent runtime.
//
// Two entry points:
//   answer(question)      one fast turn, grounded in memory (the <200ms path)
//   runGoal(goalId)       a long-horizon run: plan, act, checkpoint after every
//                         step, and resume from the last checkpoint after an
//                         interruption instead of starting over.
import { mossConfigured, mossStream } from './moss.js';
import { recall, remember } from './memory.js';
import { toolSpecs, runTool } from './tools.js';
import { readState, withState, newId, recordLatency } from './store.js';

const MODEL = process.env.MOSS_MODEL || 'moss/fastlane-1';

const SYSTEM = `You are Cairn, a long-horizon personal agent for one person: a final-year Computer Science student in India who is juggling many internship applications, deadlines and follow-ups.

What you know comes from your memory of their commitments, decisions and preferences, plus anything they tell you now. Use it. Never ask for something you already remember.

Rules:
- Be brief. Two or three sentences unless they ask for more.
- Lead with the answer, then the one thing they need to do.
- When a decision has to be made, make the call and say why in one clause.
- Call recall_memory before answering anything about their pipeline, deadlines or past decisions.
- Record new commitments and decisions with the tools instead of just describing them.
- Never claim something was sent, booked or submitted. You draft; they send.
- On this fast path the relevant memory has already been retrieved and pasted below for you. Answer from it directly. Do not call tools and never write tool-call syntax.`;

const PLANNER = `You break a personal goal into the smallest sequence of steps an agent can carry out over several days.
Return JSON only: {"steps":[{"title":"...","detail":"..."}]} with 3 to 5 steps, each one action.
Steps must be concrete and checkable, and must end with a step that reports back to the person.`;

function jsonFromText(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- fast turn

export async function answer(question, { onToken, onRetrieval } = {}) {
  const retrieved = await recall(question, 4);
  if (onRetrieval) onRetrieval(retrieved);

  const contextBlock = retrieved.docs.length
    ? retrieved.docs.map((d) => `- ${d.text}`).join('\n')
    : '- (nothing in memory matches this)';

  const started = performance.now();

  if (!mossConfigured) {
    const text = localAnswer(question, retrieved.docs);
    if (onToken) {
      for (const word of text.split(' ')) onToken(word + ' ');
    }
    const latency = {
      ms: Math.round((performance.now() - started) * 10) / 10,
      retrieveMs: retrieved.ms,
      source: 'local-fallback',
      model: 'none',
    };
    await recordLatency({ ttft: latency.ms, total: latency.ms, source: latency.source });
    return { text, latency, retrieved };
  }

  const result = await mossStream({
    instructions: `${SYSTEM}\n\nWhat you remember that is relevant right now:\n${contextBlock}`,
    input: question,
    indexes: [process.env.MOSS_MEMORY_INDEX || 'cairn-memory'],
    maxOutputTokens: 320,
    onToken,
  });

  result.text = stripToolSyntax(result.text);
  const latency = {
    ms: result.ttftMs,
    totalMs: result.totalMs,
    retrieveMs: result.retrieveMs ?? retrieved.ms,
    source: 'moss',
    model: result.model,
    requestId: result.requestId,
  };
  await recordLatency({ ttft: result.ttftMs, total: result.totalMs, source: 'moss' });
  return { text: result.text, latency, retrieved };
}

function stripToolSyntax(text) {
  return String(text || '')
    .replace(/<function=[\s\S]*?(<\/function>|$)/g, '')
    .replace(/<\/?(function|tool_call)[^>]*>/g, '')
    .trim();
}

function localAnswer(question, docs) {
  const q = question.toLowerCase();
  if (!docs.length) {
    return 'I do not have anything in memory about that yet. Tell me once and I will keep it.';
  }
  const top = docs[0];
  if (/due|deadline|closing|tomorrow|today|this week/.test(q)) {
    return `Closest thing in memory: ${top.text} I am running in local fallback, so nothing was sent to a model. Add the Moss keys and this answer comes from moss/fastlane-1 with your index searched first.`;
  }
  return `From memory: ${top.text} (Local fallback: no Moss keys in this environment, so this is retrieval only, not a model answer.)`;
}

// ------------------------------------------------------------------- goals

export async function createGoal({ title, brief }) {
  const steps = await planSteps(title, brief);
  const goal = {
    id: newId('goal'),
    title,
    brief: brief || '',
    status: 'planned',
    steps: steps.map((s, i) => ({ id: `s${i + 1}`, title: s.title, detail: s.detail || '', status: 'pending' })),
    checkpoint: { stepIndex: 0, round: 0, transcript: [], running: false, updatedAt: new Date().toISOString() },
    createdAt: new Date().toISOString(),
  };
  await withState((state) => {
    state.goals = state.goals || [];
    state.goals.push(goal);
  });
  await remember([
    {
      id: `${goal.id}_created`,
      text: `Started a goal: ${title}. ${brief || ''} Plan: ${goal.steps.map((s) => s.title).join('; ')}`,
      kind: 'episode',
      goalId: goal.id,
    },
  ]);
  return goal;
}

async function planSteps(title, brief) {
  if (mossConfigured) {
    try {
      const result = await mossStream({
        instructions: PLANNER,
        input: `Goal: ${title}\nContext: ${brief || '(none given)'}`,
        maxOutputTokens: 400,
        retrieve: false,
      });
      const parsed = jsonFromText(result.text);
      if (parsed?.steps?.length) return parsed.steps.slice(0, 5);
    } catch (err) {
      console.warn('[agent] planning via Moss failed:', err.message);
    }
  }
  return fallbackPlan(title);
}

function fallbackPlan(title) {
  return [
    { title: 'Gather what is already known', detail: `Search memory for anything related to: ${title}` },
    { title: 'Decide the next concrete action', detail: 'Pick the one step that moves this forward today, and record why' },
    { title: 'Take the action', detail: 'Draft the message, record the commitment, or set the deadline' },
    { title: 'Report back', detail: 'Tell the person what changed and what is next' },
  ];
}

/**
 * Run one goal from its last checkpoint. Emits events as it goes so the UI can
 * show retrieval, tool calls and checkpoints as they happen.
 */
export async function runGoal(goalId, emit = () => {}) {
  const state = await readState();
  const goal = (state.goals || []).find((g) => g.id === goalId);
  if (!goal) throw new Error('goal_not_found');

  await withState((s) => {
    const g = s.goals.find((x) => x.id === goalId);
    g.status = 'running';
    g.checkpoint.running = true;
    g.checkpoint.updatedAt = new Date().toISOString();
  });

  const transcript = [...(goal.checkpoint.transcript || [])];
  let stepIndex = goal.checkpoint.stepIndex || 0;

  for (; stepIndex < goal.steps.length; stepIndex += 1) {
    const step = goal.steps[stepIndex];
    await withState((s) => {
      const g = s.goals.find((x) => x.id === goalId);
      g.steps[stepIndex].status = 'running';
      g.checkpoint.stepIndex = stepIndex;
      g.checkpoint.round = 0;
    });

    const stepPrompt = `Goal: ${goal.title}\nStep ${stepIndex + 1} of ${goal.steps.length}: ${step.title}\nWhat this step means: ${step.detail}\nCarry out this step now. Use your tools where they help.`;

    let stepText = '';
    if (!mossConfigured) {
      stepText = `[local fallback] Would carry out: ${step.title}. Add Moss keys for the real run.`;
      emit({ type: 'token', text: stepText });
      await new Promise((r) => setTimeout(r, 120));
    } else {
      const items = [{ role: 'user', content: stepPrompt }];
      for (let round = 0; round < 3; round += 1) {
        const result = await mossStream({
          instructions: SYSTEM,
          input: items,
          tools: toolSpecs,
          indexes: [process.env.MOSS_MEMORY_INDEX || 'cairn-memory'],
          maxOutputTokens: 600,
          onToken: (t) => emit({ type: 'token', text: t }),
        });
        stepText += result.text;
        items.push(...result.outputItems);
        await withState((s) => {
          const g = s.goals.find((x) => x.id === goalId);
          g.checkpoint.round = round + 1;
          g.checkpoint.transcript = [...transcript, { step: stepIndex, text: stepText }];
          g.checkpoint.updatedAt = new Date().toISOString();
        });
        if (!result.toolCalls.length) break;
        for (const call of result.toolCalls) {
          let args = {};
          try {
            args = JSON.parse(call.arguments || '{}');
          } catch {
            args = {};
          }
          const outcome = await runTool(call.name, args, {
            goalId,
            draft: async (a) =>
              mossConfigured
                ? (await mossStream({
                    instructions: `${SYSTEM}\nWrite the message itself, no preamble.`,
                    input: `Draft a ${a.tone || 'brief'} message to ${a.recipient} about: ${a.purpose}`,
                    maxOutputTokens: 300,
                    retrieve: false,
                  })).text
                : null,
          });
          emit({ type: 'tool', name: call.name, args, output: outcome.output, meta: outcome.meta });
          items.push({ type: 'function_call_output', call_id: call.call_id, output: outcome.output });
        }
      }
    }

    transcript.push({ step: stepIndex, text: stepText });
    await withState((s) => {
      const g = s.goals.find((x) => x.id === goalId);
      g.steps[stepIndex].status = 'done';
      g.steps[stepIndex].note = stepText.slice(0, 240);
      g.checkpoint.stepIndex = stepIndex + 1;
      g.checkpoint.round = 0;
      g.checkpoint.transcript = transcript;
      g.checkpoint.updatedAt = new Date().toISOString();
    });
    emit({ type: 'checkpoint', stepIndex: stepIndex + 1, of: goal.steps.length });
  }

  await withState((s) => {
    const g = s.goals.find((x) => x.id === goalId);
    g.status = 'done';
    g.checkpoint.running = false;
    g.completedAt = new Date().toISOString();
  });
  await remember([
    {
      id: `${goalId}_done_${Date.now().toString(36)}`,
      text: `Finished goal: ${goal.title}. ${transcript.map((t) => t.text).join(' ').slice(0, 600)}`,
      kind: 'episode',
      goalId,
    },
  ]);
  emit({ type: 'done', goalId });
  return { goalId, status: 'done' };
}

/**
 * Mark runs that were in flight when the process stopped, so the UI can offer
 * "resume" and the agent continues from its checkpoint rather than from zero.
 */
export async function recoverInterrupted() {
  return withState((state) => {
    const interrupted = [];
    for (const g of state.goals || []) {
      if (g.checkpoint?.running) {
        g.checkpoint.running = false;
        g.status = 'interrupted';
        interrupted.push(g.id);
      }
    }
    return interrupted;
  });
}

export async function listGoals() {
  const state = await readState();
  return state.goals || [];
}
