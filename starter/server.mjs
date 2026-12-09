// Starter server. You should not need to change this file.
//
// It runs the agent in agent/ and serves the call simulator at http://localhost:8787,
// where an OpenAI model plays a caller from personas/ against the agent. The agent
// runs as its own process and restarts when its files change. Each simulated call
// is written to runs/<call_id>.json: the transcript, every reply with its latency,
// and what the agent returned from /finish.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSimulator } from './sim.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'starter', 'public');
const RUNS = path.join(ROOT, 'runs');
const PORT = 8787;
const AGENT_TIMEOUT_MS = 10_000;

const log = (...args) => console.log(new Date().toISOString().slice(11, 23), ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadEnv(file) {
  const values = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      values[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  // .env wins, so a key exported in the shell never replaces the one for this project.
  return { ...process.env, ...values };
}

const env = loadEnv(path.join(ROOT, '.env'));
const AGENT_URL = (env.AGENT_URL || 'http://localhost:8790').replace(/\/+$/, '');

// Read fresh on every request, so edits show up without a restart.
function listPersonas() {
  const dir = path.join(ROOT, 'personas');
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      return { id: name.slice(0, -3), title: text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? name, text };
    });
}

// ---- The agent ----

async function callAgent(route, body) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const r = await fetch(`${AGENT_URL}/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`/${route} answered ${r.status}: ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : {};
    } catch (err) {
      // Connection refused usually means the agent is restarting after an edit.
      if (err.cause?.code === 'ECONNREFUSED' && attempt < 4) {
        await sleep(500);
        continue;
      }
      throw err.name === 'TimeoutError' ? new Error(`/${route} took longer than ${AGENT_TIMEOUT_MS} ms`) : err;
    }
  }
}

let agentProcess = null;

function relayLines(stream) {
  let pending = '';
  stream.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) console.log(`[agent] ${line}`);
  });
}

// Runs agent/server.mjs, restarting it whenever a file it loads changes. Set
// AGENT_COMMAND in .env to run an agent written in something else, or to "none"
// to start one yourself at AGENT_URL.
function startAgent() {
  const command = env.AGENT_COMMAND;
  if (command === 'none') {
    log(`expecting your agent at ${AGENT_URL}`);
    return;
  }
  const options = { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] };
  agentProcess = command
    ? spawn(command, { ...options, shell: true, detached: process.platform !== 'win32' })
    : spawn(process.execPath, ['--watch', 'agent/server.mjs'], options);
  relayLines(agentProcess.stdout);
  relayLines(agentProcess.stderr);
  agentProcess.on('exit', (code) => log(`agent process exited (${code})`));
}

function stopAgent() {
  if (!agentProcess) return;
  try {
    if (env.AGENT_COMMAND && process.platform !== 'win32') process.kill(-agentProcess.pid);
    else agentProcess.kill();
  } catch {
    // Already gone.
  }
}

process.on('exit', stopAgent);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

// ---- Simulator ----

// The latest snapshot of every simulated call, streamed to the page.
const watchers = new Set();
const snapshots = new Map();

function emit(snapshot) {
  snapshots.set(snapshot.id, snapshot);
  const data = `data: ${JSON.stringify(snapshot)}\n\n`;
  for (const res of watchers) res.write(data);
}

function saveRun(record) {
  fs.mkdirSync(RUNS, { recursive: true });
  const file = path.join(RUNS, `${record.id}.json`);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  const name = path.relative(ROOT, file);
  log(record.id, `${record.end_reason}, saved ${name}`);
  return name;
}

const simulator = createSimulator({ apiKey: env.OPENAI_API_KEY, personas: listPersonas, callAgent, saveRun, emit });

// ---- Page and API (local only) ----

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendFile(res, name, type) {
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  fs.createReadStream(path.join(PUBLIC, name)).pipe(res);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

async function startSimulation(req, res) {
  if (!env.OPENAI_API_KEY) return sendJson(res, 400, { error: 'OPENAI_API_KEY is missing from .env' });
  const { persona } = await readJson(req);
  const id = simulator.run(persona);
  if (!id) return sendJson(res, 400, { error: `Unknown persona "${persona}"` });
  sendJson(res, 200, { call: id });
}

function streamSnapshots(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  for (const snapshot of snapshots.values()) res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
  watchers.add(res);
  req.on('close', () => watchers.delete(res));
}

const routes = {
  'GET /': (req, res) => sendFile(res, 'sim.html', 'text/html; charset=utf-8'),
  'GET /sim.js': (req, res) => sendFile(res, 'sim.js', 'text/javascript'),
  'GET /api/personas': (req, res) => sendJson(res, 200, listPersonas()),
  'GET /api/sim/events': streamSnapshots,
  'POST /api/sim': startSimulation,
};

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return res.writeHead(404).end();
    // A custom header forces a CORS preflight, which this server never answers, so
    // another website open in the browser cannot start simulations.
    if (req.method === 'POST' && req.headers['x-starter'] !== '1') {
      return sendJson(res, 403, { error: 'Missing X-Starter header' });
    }
    Promise.resolve(handler(req, res)).catch((err) => {
      log(`${req.method} ${url.pathname} failed:`, err.message);
      if (!res.headersSent) sendJson(res, 400, { error: err.message });
    });
  })
  .listen(PORT, '127.0.0.1', () => {
    log(`simulator: http://localhost:${PORT}`);
    startAgent();
  });
