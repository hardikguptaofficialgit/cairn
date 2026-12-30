// Seed Cairn with a realistic starting memory so the demo is not empty.
// Run: npm run seed
import { remember } from '../lib/memory.js';
import { withState, newId } from '../lib/store.js';

const today = new Date();
const iso = (daysFromNow) => {
  const d = new Date(today.getTime() + daysFromNow * 86400000);
  return d.toISOString().slice(0, 10);
};

const memories = [
  { text: 'Hardik is a final-year B.Tech CSE (AI/ML) student at KIIT Bhubaneswar, graduating 2028.', kind: 'fact' },
  { text: 'He wants a paid SDE, AI/ML or backend internship in India, ideally remote or Bengaluru.', kind: 'fact' },
  { text: 'He will not take unpaid internships. He dropped two because the stipend was below 15,000 a month.', kind: 'decision' },
  { text: 'He will not relocate to Bengaluru for a role that pays under 25,000 a month; travel and rent eat the stipend.', kind: 'decision' },
  { text: 'He prefers short, direct emails with no corporate padding, and signs off as Hardik.', kind: 'fact' },
  { text: 'He uses Claude Code and Codex daily and prefers roles where he can ship, not just shadow.', kind: 'fact' },
];

const commitments = [
  { title: 'Jetayu Gadgets - Software Development Internship', company: 'Jetayu Gadgets', stage: 'task', due: iso(1) },
  { title: 'Internshala - SDE (App) Internship video interview', company: 'Internshala', stage: 'interview', due: iso(1) },
  { title: 'FileSure - AI Builder Internship, CIN checker project', company: 'FileSure', stage: 'task', due: iso(2) },
  { title: 'HyperQuark Intelligence Labs - Generative AI Engineer Intern', company: 'HyperQuark', stage: 'task', due: iso(2) },
  { title: 'Deccan AI - application submitted', company: 'Deccan AI', stage: 'applied', due: iso(5) },
  { title: 'Moss Inference Hackathon - PRD and architecture', company: 'AI House', stage: 'task', due: iso(3) },
];

await remember(memories.map((m, i) => ({ ...m, id: `seed_fact_${i + 1}` })));

const state = await withState((s) => {
  s.commitments = s.commitments || [];
  for (const c of commitments) {
    const id = `seed_cm_${s.commitments.length + 1}`;
    const existing = s.commitments.findIndex((x) => x.id === id);
    const row = { id, createdAt: new Date().toISOString(), note: null, ...c };
    if (existing >= 0) s.commitments[existing] = row;
    else s.commitments.push(row);
  }
  return s;
});

for (const c of state.commitments.slice(-commitments.length)) {
  await remember([
    {
      id: `${c.id}_seed`,
      text: `Commitment: ${c.title}. Stage ${c.stage}.${c.due ? ` Next action due ${c.due}.` : ''}`,
      kind: 'commitment',
    },
  ]);
}

console.log(`Seeded ${memories.length} memories and ${commitments.length} commitments.`);
