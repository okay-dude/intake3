// Minimal OpenAI chat client used by the agent.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODEL = 'gpt-5.6-luna';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The key in .env wins over one exported in the shell.
function apiKey() {
  const file = path.join(ROOT, '.env');
  const line = fs.existsSync(file) && fs.readFileSync(file, 'utf8').match(/^\s*OPENAI_API_KEY\s*=\s*(.*?)\s*$/m);
  if (line?.[1]) return line[1].replace(/^(['"])(.*)\1$/, '$2');
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  throw new Error('OPENAI_API_KEY is missing from .env');
}

// Returns the model's message: { content, tool_calls }.
export async function chat(messages, tools) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, reasoning_effort: 'none', messages, ...(tools ? { tools } : {}) }),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(`OpenAI answered ${r.status}: ${body.error?.message}`);
  return body.choices[0].message;
}
