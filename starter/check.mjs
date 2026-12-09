// Setup check: run `npm run check` before the interview.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok, detail) => results.push({ check: name, ok, detail });

const major = Number(process.versions.node.split('.')[0]);
check('Node 20 or newer', major >= 20, process.versions.node);

const env = {};
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
check('OPENAI_API_KEY in .env', Boolean(env.OPENAI_API_KEY), env.OPENAI_API_KEY ? 'set' : 'missing');

if (env.OPENAI_API_KEY) {
  try {
    const r = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(15000),
    });
    check('OpenAI key works', r.ok, `HTTP ${r.status}`);
  } catch (err) {
    check('OpenAI key works', false, err.message);
  }
}

console.table(results);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} check(s) failed.` : 'All set. Next: npm start');
process.exit(failed ? 1 : 0);
