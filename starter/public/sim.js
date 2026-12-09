// Simulator page: pick personas, run simulated calls, watch them live.

const $ = (id) => document.getElementById(id);
const calls = new Map(); // id -> latest snapshot from the server
const personas = new Map(); // id -> { id, title, text }
let selected = null;

const END_LABELS = {
  agent_ended: 'Agent ended the call',
  caller_hung_up: 'Caller hung up',
  turn_cap: 'Hit the turn limit',
  simulator_error: 'Simulator error',
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}

function statusPill(snap) {
  const key = snap.end_reason ?? snap.status;
  const text = END_LABELS[key] ?? (snap.status === 'queued' ? 'Queued' : 'Running');
  return el('span', { class: `pill ${key}`, text });
}

function latencyText(latency) {
  return latency ? `avg ${latency.avg} ms, max ${latency.max} ms` : '';
}

function renderRuns() {
  const list = $('runs');
  const snaps = [...calls.values()].reverse();
  if (!snaps.length) return;
  list.replaceChildren(
    ...snaps.map((snap) => {
      const callerTurns = snap.transcript.filter((l) => l.role === 'user').length;
      return el(
        'button',
        { class: `run${snap.id === selected ? ' selected' : ''}`, onclick: () => select(snap.id) },
        el('div', { class: 'title', text: snap.persona_title }),
        el('div', { class: 'meta' }, statusPill(snap), `${callerTurns} caller turns`),
        snap.latency ? el('div', { class: 'meta', text: `Agent reply ${latencyText(snap.latency)}` }) : null
      );
    })
  );
}

function answersView(finish) {
  if (!finish) return el('div', { class: 'empty', text: 'Waiting for /finish…' });
  if (finish.error) return el('div', { class: 'error', text: `/finish failed: ${finish.error}` });
  const answers = Array.isArray(finish.answers) ? finish.answers : null;
  if (!answers || !answers.every((a) => a && typeof a === 'object')) {
    return el('pre', { class: 'json', text: JSON.stringify(finish, null, 2) });
  }
  const show = (v) => (v == null ? '—' : typeof v === 'string' ? v : JSON.stringify(v));
  const extra = Object.keys(finish).filter((k) => k !== 'answers');
  return el(
    'div',
    {},
    answers.length === 0 ? el('div', { class: 'empty', text: 'The agent returned no answers.' }) : el(
      'table',
      {},
      el('tr', {}, el('th', { text: 'Question' }), el('th', { text: 'Answer' }), el('th', { text: 'Caller said' })),
      ...answers.map((a) => el('tr', {}, el('td', { text: show(a.question) }), el('td', { text: show(a.answer) }), el('td', { text: show(a.quote) })))
    ),
    extra.length ? el('pre', { class: 'json', text: JSON.stringify(Object.fromEntries(extra.map((k) => [k, finish[k]])), null, 2) }) : null
  );
}

function renderDetail() {
  const snap = calls.get(selected);
  const detail = $('detail');
  if (!snap) return;
  const parts = [
    el('div', { class: 'summary' },
      el('span', {}, 'Persona ', el('b', { text: snap.persona_title })),
      el('span', {}, statusPill(snap)),
      snap.latency ? el('span', {}, 'Agent reply ', el('b', { text: latencyText(snap.latency) })) : null
    ),
    personas.has(snap.persona)
      ? el('details', { class: 'persona-text' }, el('summary', { text: 'Persona' }), el('pre', { text: personas.get(snap.persona).text }))
      : null,
    snap.error ? el('div', { class: 'error', text: snap.error }) : null,
    snap.warnings?.length ? el('ul', { class: 'warnings' }, ...snap.warnings.map((w) => el('li', { text: w }))) : null,
    el('div', { class: 'transcript' },
      ...snap.transcript.map((line) =>
        el('div', { class: `line ${line.role}` },
          el('div', { class: 'who', text: line.role === 'agent' ? `Agent${typeof line.ms === 'number' ? ` · ${line.ms} ms` : ''}` : 'Caller' }),
          el('div', { text: line.text })
        )
      )
    ),
    el('h2', { text: 'Answers from /finish' }),
    snap.status === 'done' || snap.status === 'error' ? answersView(snap.finish) : el('div', { class: 'empty', text: 'The call is still running.' }),
    snap.run_file ? el('div', { class: 'file', text: `Saved to ${snap.run_file}` }) : null,
  ];
  detail.replaceChildren(...parts.filter(Boolean));
}

function select(id) {
  selected = id;
  renderRuns();
  renderDetail();
}

async function run(personaId) {
  $('runError').textContent = '';
  try {
    const r = await fetch('/api/sim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Starter': '1' },
      body: JSON.stringify({ persona: personaId }),
    });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    select(body.call);
  } catch (err) {
    $('runError').textContent = `Could not start: ${err.message}`;
  }
}

async function load() {
  const list = await fetch('/api/personas').then((r) => r.json());
  for (const p of list) personas.set(p.id, p);
  $('personas').replaceChildren(
    ...list.map((p) =>
      el('div', { class: 'persona' },
        el('span', { text: p.title }),
        el('button', { class: 'small', onclick: () => run(p.id), text: 'Run' })
      )
    )
  );
}

const events = new EventSource('/api/sim/events');
events.onmessage = (m) => {
  const snap = JSON.parse(m.data);
  calls.set(snap.id, snap);
  renderRuns();
  if (snap.id === selected) renderDetail();
};

load();
