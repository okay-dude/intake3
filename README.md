# Voice intake agent

A phone intake agent for a personal injury law firm, ACME Test Firm. The agent is a system prompt: each turn, the prompt and the conversation so far go to a model, which writes the next line. You test it with simulated calls, where another model plays the caller.

## Run it

1. Install Node 20 or newer.
2. Copy `.env.example` to `.env` and paste in the OpenAI key your interviewer sends you.
3. `npm run check`, then `npm start`.
4. Open http://localhost:8787 and click **Run** next to a persona to place one simulated call.

`npm start` also runs the agent, and restarts it whenever you save a file in `agent/`. Each persona file in `personas/` lists the caller's true facts and how they behave on the phone. Every call is saved to `runs/` with the transcript, each reply's latency, and the answers.

## How it's built

- `agent/prompt.md`: the system prompt template. `{{firm_name}}` is filled in with the firm's name, `{{common_questions}}` with `agent/questionnaires/common.md`, and `{{case_type_questions}}` with every other file in `agent/questionnaires/`, one per case type.
- `agent/agent.mjs`: the firm name, the opening line, how the prompt is built, and the model call for each turn. The model can call an `end_call` tool to hang up.
- `agent/llm.mjs`: the OpenAI call and the model name. `agent/server.mjs`: the endpoints below.
- `personas/`: the simulated callers.
- `starter/`: the simulator and the page. You shouldn't need to change it.

## The agent's endpoints

The simulator calls the agent with JSON over HTTP:

| Endpoint | Request body | Response |
|---|---|---|
| `POST /start` | `{ call_id, state }` | `{ say, state }`: the opening line |
| `POST /turn` | `{ call_id, transcript, state }` | `{ say, end_call, state }` |
| `POST /finish` | `{ call_id, transcript, state }` | `{ answers: [...] }` |

- `transcript` is the whole call so far, as `[{ role, text }]`, where `role` is `agent` or `user` (the caller).
- `state` is whatever the agent returned last time for this call. The simulator keeps it, so it survives agent restarts.
- `end_call: true` hangs up after `say`.
- `/finish` should return one entry per question, with `question`, `answer` and `quote` (the caller's own words). The agent doesn't extract answers yet.

The key is for this interview only and is revoked afterwards. It has a spending cap. Please don't share or commit it.
