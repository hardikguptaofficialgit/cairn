// Cairn UI: asks questions over SSE, shows retrieval, latency and goal checkpoints.
const $ = (id) => document.getElementById(id);

async function refreshStatus() {
  try {
    const r = await fetch('/api/status');
    const s = await r.json();
    $('mode').textContent = s.moss.configured ? 'moss' : 'local';
    $('mode').title = s.moss.configured ? s.moss.model : 'Moss keys not set: local fallback';
    $('p50').textContent = s.latency.moss.count ? `${s.latency.moss.p50} ms` : '–';
    $('p90').textContent = s.latency.moss.count ? `${s.latency.moss.p90} ms` : '–';
    $('mem').textContent = `${s.memory.docs} docs`;
    $('footer-status').textContent = s.moss.configured
      ? `Moss Inference · ${s.moss.model} · index "${s.memory.index}"`
      : 'Local fallback mode: add MOSS_PROJECT_ID and MOSS_PROJECT_KEY to run on Moss Inference';
  } catch {
    $('footer-status').textContent = 'server unreachable';
  }
}

function addBubble(role, text) {
  const el = document.createElement('div');
  el.className = `bubble ${role}`;
  const p = document.createElement('p');
  p.textContent = text;
  el.appendChild(p);
  $('thread').appendChild(el);
  $('thread').scrollTop = $('thread').scrollHeight;
  return el;
}

async function ask(question) {
  addBubble('user', question);
  const bubble = addBubble('agent', '');
  const p = bubble.querySelector('p');
  const meta = document.createElement('span');
  meta.className = 'meta';
  bubble.appendChild(meta);
  $('recall-list').innerHTML = '';

  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data:')) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }
      if (event.type === 'retrieval') {
        $('recall-list').innerHTML = '';
        for (const d of event.docs) {
          const li = document.createElement('li');
          li.textContent = `${d.text} ${d.score ? `(${d.score.toFixed(2)})` : ''}`;
          $('recall-list').appendChild(li);
        }
        if (!event.docs.length) {
          const li = document.createElement('li');
          li.textContent = 'nothing relevant in memory';
          $('recall-list').appendChild(li);
        }
      } else if (event.type === 'token') {
        text += event.text;
        p.textContent = text;
      } else if (event.type === 'latency') {
        const l = event.latency;
        meta.textContent = `${l.ms ?? '–'} ms to first token · retrieval ${l.retrieveMs ?? '–'} ms · ${l.source}${l.model ? ` · ${l.model}` : ''}`;
      } else if (event.type === 'error') {
        p.textContent = `Something went wrong: ${event.message}`;
      }
    }
  }
  refreshStatus();
}

$('ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('ask-input').value.trim();
  if (!q) return;
  $('ask-input').value = '';
  ask(q);
});

// ------------------------------------------------------------------- goals

function renderGoals(goals) {
  const host = $('goals');
  host.innerHTML = '';
  for (const g of goals.slice().reverse()) {
    const card = document.createElement('div');
    card.className = 'goal';
    const done = g.steps.filter((s) => s.status === 'done').length;
    card.innerHTML = `
      <div class="goal-head">
        <p class="goal-title">${escapeHtml(g.title)}</p>
        <span class="badge ${g.status}">${g.status}</span>
      </div>
      <div class="steps-host"></div>
      <div class="goal-actions"></div>
      <div class="goal-log"></div>
      <div class="goal-meta" style="font-family:var(--mono);font-size:11px;color:var(--muted);margin-top:6px">
        checkpoint ${g.checkpoint?.stepIndex ?? 0}/${g.steps.length} · ${done} done
      </div>`;
    const stepsHost = card.querySelector('.steps-host');
    const ul = document.createElement('ul');
    ul.className = 'steps';
    for (const s of g.steps) {
      const li = document.createElement('li');
      li.className = s.status;
      li.innerHTML = `<span class="dot"></span><span>${escapeHtml(s.title)}</span>`;
      ul.appendChild(li);
    }
    stepsHost.appendChild(ul);

    const actions = card.querySelector('.goal-actions');
    const runBtn = document.createElement('button');
    runBtn.textContent = g.status === 'interrupted' ? 'Resume from checkpoint' : 'Run';
    runBtn.disabled = g.status === 'running';
    runBtn.addEventListener('click', () => runGoal(g.id, card, runBtn));
    actions.appendChild(runBtn);

    const log = card.querySelector('.goal-log');
    if (g.steps.some((s) => s.note)) {
      log.textContent = g.steps.filter((s) => s.note).map((s) => `${s.title}: ${s.note}`).join('\n');
    }
    host.appendChild(card);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadGoals() {
  const r = await fetch('/api/goals');
  const { goals } = await r.json();
  renderGoals(goals);
}

function runGoal(id, card, button) {
  button.disabled = true;
  const log = card.querySelector('.goal-log');
  const es = new EventSource(`/api/goals/${id}/run`);
  es.onmessage = (msg) => {
    let event;
    try {
      event = JSON.parse(msg.data);
    } catch {
      return;
    }
    if (event.type === 'token') {
      log.textContent += event.text;
      log.scrollTop = log.scrollHeight;
    } else if (event.type === 'tool') {
      log.textContent += `\n→ ${event.name}(${JSON.stringify(event.args)}) → ${String(event.output).slice(0, 160)}\n`;
      log.scrollTop = log.scrollHeight;
    } else if (event.type === 'checkpoint') {
      log.textContent += `\n[checkpoint saved: step ${event.stepIndex}/${event.of}]\n`;
    } else if (event.type === 'done' || event.type === 'error') {
      es.close();
      loadGoals();
      refreshStatus();
    }
  };
  es.onerror = () => {
    es.close();
    button.disabled = false;
    loadGoals();
  };
}

$('goal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('goal-title').value.trim();
  if (!title) return;
  $('goal-title').value = '';
  await fetch('/api/goals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  loadGoals();
});

refreshStatus();
loadGoals();
setInterval(refreshStatus, 8000);
