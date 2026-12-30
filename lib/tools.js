// Cairn action layer.
//
// These are the tools the agent can actually call. Each one writes through to
// durable state, so an action taken in one session is visible in the next one.
import { withState, newId, readState } from './store.js';
import { remember, recall } from './memory.js';

export const toolSpecs = [
  {
    type: 'function',
    name: 'recall_memory',
    description:
      'Search everything Cairn remembers about this user: their commitments, past decisions and why they were made, and preferences. Use before answering any question about what the user has going on.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, in the user\'s own words.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'add_commitment',
    description: 'Record something the user has to follow through on, such as an application, a deadline or an interview.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name, e.g. "Jetayu Gadgets - SDE Intern".' },
        company: { type: 'string' },
        stage: { type: 'string', description: 'One of: found, applied, screening, interview, task, offer, rejected, dropped.' },
        due: { type: 'string', description: 'ISO date or date-time the next action is due, if known.' },
      },
      required: ['title'],
    },
  },
  {
    type: 'function',
    name: 'update_stage',
    description: 'Move an existing commitment to a new stage.',
    parameters: {
      type: 'object',
      properties: {
        commitment_id: { type: 'string' },
        stage: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['commitment_id', 'stage'],
    },
  },
  {
    type: 'function',
    name: 'draft_message',
    description: 'Write a short message the user could send. Returns the draft; it is never sent by Cairn.',
    parameters: {
      type: 'object',
      properties: {
        recipient: { type: 'string' },
        purpose: { type: 'string' },
        tone: { type: 'string', description: 'e.g. brief, warm, formal' },
      },
      required: ['recipient', 'purpose'],
    },
  },
  {
    type: 'function',
    name: 'log_decision',
    description: 'Record a decision and the reason, so it does not have to be re-derived later.',
    parameters: {
      type: 'object',
      properties: {
        decision: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['decision', 'reason'],
    },
  },
  {
    type: 'function',
    name: 'list_due',
    description: 'List commitments due within the next N days.',
    parameters: {
      type: 'object',
      properties: { days: { type: 'number' } },
      required: [],
    },
  },
];

export async function runTool(name, args, ctx = {}) {
  switch (name) {
    case 'recall_memory': {
      const { docs, ms, source } = await recall(args.query || '', 4);
      return {
        output: docs.length
          ? docs.map((d) => `- ${d.text}`).join('\n')
          : 'Nothing in memory about that yet.',
        meta: { ms, source, hits: docs.length },
      };
    }

    case 'add_commitment': {
      const commitment = {
        id: newId('cm'),
        title: args.title,
        company: args.company || null,
        stage: args.stage || 'found',
        due: args.due || null,
        createdAt: new Date().toISOString(),
        goalId: ctx.goalId || null,
      };
      await withState((state) => {
        state.commitments = state.commitments || [];
        state.commitments.push(commitment);
      });
      await remember([
        {
          id: commitment.id,
          text: `Commitment: ${commitment.title}${commitment.company ? ` at ${commitment.company}` : ''}. Stage ${commitment.stage}.${commitment.due ? ` Next action due ${commitment.due}.` : ''}`,
          kind: 'commitment',
          goalId: ctx.goalId,
        },
      ]);
      return { output: `Recorded ${commitment.title} (${commitment.id}) at stage ${commitment.stage}.`, meta: { commitment } };
    }

    case 'update_stage': {
      let updated = null;
      await withState((state) => {
        state.commitments = state.commitments || [];
        const c = state.commitments.find((x) => x.id === args.commitment_id);
        if (c) {
          c.stage = args.stage;
          c.updatedAt = new Date().toISOString();
          if (args.note) c.note = args.note;
          updated = { ...c };
        }
      });
      if (!updated) return { output: `No commitment with id ${args.commitment_id}.` };
      await remember([
        {
          id: `${updated.id}_stage_${Date.now().toString(36)}`,
          text: `${updated.title} moved to ${updated.stage}.${args.note ? ` ${args.note}` : ''}`,
          kind: 'episode',
          goalId: ctx.goalId,
        },
      ]);
      return { output: `${updated.title} is now at ${updated.stage}.`, meta: { commitment: updated } };
    }

    case 'draft_message': {
      const draft = await ctx.draft?.(args);
      const text = draft || `Hi ${args.recipient}, following up on ${args.purpose}. Best, Hardik`;
      return { output: text, meta: { draft: text } };
    }

    case 'log_decision': {
      await remember([
        {
          id: newId('dec'),
          text: `Decision: ${args.decision}. Reason: ${args.reason}`,
          kind: 'decision',
          goalId: ctx.goalId,
        },
      ]);
      return { output: 'Decision recorded.' };
    }

    case 'list_due': {
      const state = await readState();
      const days = args.days || 3;
      const cutoff = Date.now() + days * 86400000;
      const due = (state.commitments || []).filter((c) => c.due && new Date(c.due).getTime() <= cutoff);
      return {
        output: due.length
          ? due.map((c) => `- ${c.title}: ${c.stage}, due ${c.due}`).join('\n')
          : `Nothing due in the next ${days} days.`,
        meta: { count: due.length },
      };
    }

    default:
      return { output: `Unknown tool ${name}.` };
  }
}
