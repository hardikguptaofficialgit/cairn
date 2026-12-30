// Seeds a demo memory on a fresh instance (empty state only), so a deployed
// copy has something to answer about. Never overwrites existing memory.
import { remember } from './memory.js';
import { readState, withState } from './store.js';

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

const FACTS = [
  { id: 'seed_fact_1', text: 'Hardik is a final-year B.Tech CSE (AI/ML) student at KIIT Bhubaneswar, graduating 2028.', kind: 'fact' },
  { id: 'seed_fact_2', text: 'He wants a paid SDE, AI/ML or backend internship in India, ideally remote or Bengaluru.', kind: 'fact' },
  { id: 'seed_fact_3', text: 'He will not take unpaid internships. He dropped two because the stipend was below 15,000 a month.', kind: 'decision' },
  { id: 'seed_fact_4', text: 'He will not relocate to Bengaluru for a role that pays under 25,000 a month; travel and rent eat the stipend.', kind: 'decision' },
  { id: 'seed_fact_5', text: 'He prefers short, direct emails with no corporate padding, and signs off as Hardik.', kind: 'fact' },
];

const COMMITMENTS = [
  { title: 'Jetayu Gadgets - Software Development Internship', company: 'Jetayu Gadgets', stage: 'task', due: iso(1) },
  { title: 'Internshala - SDE (App) Internship video interview', company: 'Internshala', stage: 'interview', due: iso(1) },
  { title: 'FileSure - AI Builder Internship, CIN checker project', company: 'FileSure', stage: 'task', due: iso(2) },
  { title: 'HyperQuark Intelligence Labs - Generative AI Engineer Intern', company: 'HyperQuark', stage: 'task', due: iso(2) },
  { title: 'Deccan AI - application submitted', company: 'Deccan AI', stage: 'applied', due: iso(5) },
];

export async function bootstrapIfEmpty() {
  const state = await readState();
  if ((state.memory || []).length > 0 || (state.commitments || []).length > 0) return null;

  await remember(FACTS);
  await withState((s) => {
    s.commitments = s.commitments || [];
    COMMITMENTS.forEach((c, i) => {
      s.commitments.push({ id: `seed_cm_${i + 1}`, createdAt: new Date().toISOString(), note: null, ...c });
    });
  });
  for (let i = 0; i < COMMITMENTS.length; i += 1) {
    const c = COMMITMENTS[i];
    await remember([
      {
        id: `seed_cm_${i + 1}_doc`,
        text: `Commitment: ${c.title}. Stage ${c.stage}.${c.due ? ` Next action due ${c.due}.` : ''}`,
        kind: 'commitment',
      },
    ]);
  }
  return { memories: FACTS.length, commitments: COMMITMENTS.length };
}
