// Call simulator: an OpenAI model plays a caller from personas/ against your agent,
// through the agent's own /start, /turn and /finish endpoints.

import crypto from 'node:crypto';

const CALLER_MODEL = 'gpt-5.6-luna';
const MAX_CALLER_TURNS = 50;

// Appended to every persona.
const CALLER_RULES = `

You are on a live phone call with a law firm's intake line; the other speaker works for the firm. Reply with ONLY your next spoken line, in character, with no narration, no quotes and no speaker labels. Talk the way real callers do: answer in your own words, and when you tell what happened, tell it as a story with whatever details come to mind, not as a list. Use only the facts above. If you are asked something they don't cover, say you're not sure. Never volunteer that you are simulated. When the other speaker says goodbye and you have nothing more to say, reply exactly [HANGUP]. If your character decides to hang up, reply exactly [HANGUP].`;

async function callerLine(apiKey, persona, transcript) {
  const messages = [{ role: 'system', content: persona.text + CALLER_RULES }];
  // The caller sees the call from its side: the agent's lines arrive as the other speaker.
  for (const line of transcript) {
    messages.push({ role: line.role === 'agent' ? 'user' : 'assistant', content: line.text });
  }
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: CALLER_MODEL, reasoning_effort: 'none', messages, max_completion_tokens: 500 }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`OpenAI answered ${r.status}: ${body.error?.message ?? 'no message'}`);
  return (body.choices?.[0]?.message?.content ?? '').trim();
}

function latencyOf(transcript) {
  const ms = transcript.filter((l) => l.role === 'agent' && typeof l.ms === 'number').map((l) => l.ms);
  if (!ms.length) return null;
  return { avg: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), max: Math.max(...ms), turns: ms.length };
}

/**
 * deps: { apiKey, personas(), callAgent(route, body), saveRun(record), emit(snapshot) }
 */
export function createSimulator(deps) {
  async function runCall(id, persona) {
    const snap = {
      id,
      persona: persona.id,
      persona_title: persona.title,
      status: 'running',
      end_reason: null,
      transcript: [], // [{ role: 'agent' | 'user', text, ms? }]
      warnings: [],
    };
    const update = () => deps.emit({ ...snap, latency: latencyOf(snap.transcript) });
    // What the agent is sent: the call so far, without timings.
    const heard = () => snap.transcript.map(({ role, text }) => ({ role, text }));
    const timed = async (route, body) => {
      const started = performance.now();
      const reply = await deps.callAgent(route, body);
      return { reply, ms: Math.round(performance.now() - started) };
    };
    update();
    let state = null;
    try {
      const { reply: opening, ms } = await timed('start', { call_id: id, state });
      if (opening.state !== undefined) state = opening.state;
      if (opening.say) snap.transcript.push({ role: 'agent', text: String(opening.say), ms });
      if (opening.end_call) snap.end_reason = 'agent_ended';
      update();
      for (let turn = 1; !snap.end_reason && turn <= MAX_CALLER_TURNS; turn += 1) {
        let said = await callerLine(deps.apiKey, persona, snap.transcript);
        const label = said.match(/^\s*(caller|agent|receptionist|intake|me)\s*:\s*/i);
        if (label) {
          said = said.slice(label[0].length);
          snap.warnings.push(`turn ${turn}: the simulated caller added a speaker label`);
        }
        const hangup = said.includes('[HANGUP]');
        const clean = said.replaceAll('[HANGUP]', '').trim();
        if (clean) {
          snap.transcript.push({ role: 'user', text: clean });
          update();
          const { reply, ms } = await timed('turn', { call_id: id, transcript: heard(), state });
          if (reply.state !== undefined) state = reply.state;
          snap.transcript.push({ role: 'agent', text: String(reply.say ?? ''), ms });
          update();
          if (reply.end_call) snap.end_reason = 'agent_ended';
        }
        if (!snap.end_reason && (hangup || !clean)) snap.end_reason = 'caller_hung_up';
      }
      if (!snap.end_reason) {
        snap.end_reason = 'turn_cap';
        snap.warnings.push(`stopped after ${MAX_CALLER_TURNS} caller turns without the call ending`);
      }
    } catch (err) {
      snap.status = 'error';
      snap.end_reason = snap.end_reason ?? 'simulator_error';
      snap.error = err.message;
    }
    try {
      snap.finish = await deps.callAgent('finish', { call_id: id, transcript: heard(), state });
    } catch (err) {
      snap.finish = { error: err.message };
    }
    snap.run_file = deps.saveRun({ ...snap, state, caller_model: CALLER_MODEL, latency: latencyOf(snap.transcript) });
    if (snap.status !== 'error') snap.status = 'done';
    update();
  }

  return {
    // Starts one simulated call and returns its id; the call runs in the background.
    run(personaId) {
      const persona = deps.personas().find((p) => p.id === personaId);
      if (!persona) return null;
      const id = `sim_${crypto.randomBytes(6).toString('hex')}`;
      runCall(id, persona).catch((err) => console.error(id, 'simulator stopped:', err));
      return id;
    },
  };
}
