// The intake agent: the system prompt, plus the conversation so far, goes to the
// model, and the model writes the next line.
//
// The system prompt is built from templates: prompt.md, with the questionnaires in
// questionnaires/ filled in. common.md holds the questions for every caller, and
// each other file holds one case type's questions.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chat } from './llm.mjs';

const FIRM_NAME = 'ACME Test Firm';
const BEGIN_MESSAGE = `Thank you for calling ${FIRM_NAME}. How can I help you today?`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const QUESTIONNAIRES = path.join(HERE, 'questionnaires');
const read = (file) => fs.readFileSync(file, 'utf8').trim();

// Built on every turn, so edits to the templates apply to the next turn.
export function systemPrompt() {
  const caseTypes = fs
    .readdirSync(QUESTIONNAIRES)
    .filter((name) => name.endsWith('.md') && name !== 'common.md')
    .sort()
    .map((name) => read(path.join(QUESTIONNAIRES, name)))
    .join('\n\n');
  return read(path.join(HERE, 'prompt.md'))
    .replaceAll('{{firm_name}}', FIRM_NAME)
    .replaceAll('{{common_questions}}', read(path.join(QUESTIONNAIRES, 'common.md')))
    .replaceAll('{{case_type_questions}}', caseTypes);
}

const END_CALL_TOOL = {
  type: 'function',
  function: { name: 'end_call', description: 'Hang up the call.', parameters: { type: 'object', properties: {} } },
};

// POST /start { call_id, state }
export async function start() {
  return { say: BEGIN_MESSAGE };
}

// POST /turn { call_id, transcript, state }
export async function turn({ transcript }) {
  const message = await chat(
    [
      { role: 'system', content: systemPrompt() },
      ...transcript.map((line) => ({ role: line.role === 'agent' ? 'assistant' : 'user', content: line.text })),
    ],
    [END_CALL_TOOL]
  );
  const endCall = Boolean(message.tool_calls?.some((call) => call.function.name === 'end_call'));
  return { say: message.content ?? (endCall ? 'Goodbye.' : ''), end_call: endCall };
}

// POST /finish { call_id, transcript, state }
// Answer extraction is not built yet.
export async function finish() {
  return { answers: [] };
}
