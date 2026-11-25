#!/usr/bin/env node
// Camp Simba BDOC feed service.
//   HTTP  : operator console (/), REST + SSE (/api/*), MCP Streamable HTTP (/mcp)
//   stdio : --stdio serves MCP on stdin/stdout (console + REST still on HTTP)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { Engine } from './engine/index.js';
import { createMcpServer, wireNotifications, commonOperatingPicture } from './mcp.js';
import { FEEDS } from './feeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// ------------------------------------------------------------ config

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : process.env[name.toUpperCase().replace(/-/g, '_')] ?? def;
};

const PORT = Number(opt('port', 8787));
const HOST = opt('host', '127.0.0.1');
const SEED = Number(opt('seed', 20417));
const STDIO = flag('stdio');
const log = (...m) => process.stderr.write(`[simba-feeds ${new Date().toISOString()}] ${m.join(' ')}\n`);

// ------------------------------------------------------------ engine

const engine = new Engine({ seed: SEED });
engine.on('log', (m) => log(m));
if (opt('tempo')) engine.control('tempo', { value: Number(opt('tempo')) });
if (flag('autoplay')) engine.control('autoplay', { on: true });
if (opt('phase')) engine.control('jump', { phase: Number(opt('phase')) });
engine.start();

const sessions = new Map(); // mcp-session-id -> { transport, server, subs }
wireNotifications(engine, sessions);

// ------------------------------------------------------------ helpers

function send(res, code, body, type = 'application/json') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2e6) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID, Authorization');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Mcp-Protocol-Version');
}

function sse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': connected\n\n');
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    send(res, 200, buf, MIME[path.extname(file)] ?? 'application/octet-stream');
  });
}

let leafletDir = null;
try {
  leafletDir = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
} catch {
  leafletDir = null;
}

// ------------------------------------------------------------ MCP over Streamable HTTP

async function handleMcp(req, res) {
  const sid = req.headers['mcp-session-id'];
  if (req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return send(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
    }
    let entry = sid ? sessions.get(sid) : null;
    if (!entry) {
      const isInit = Array.isArray(body) ? body.some((m) => isInitializeRequest(m)) : isInitializeRequest(body);
      if (sid || !isInit) return send(res, sid ? 404 : 400, { jsonrpc: '2.0', error: { code: -32000, message: sid ? 'Session not found' : 'Bad Request: no valid session ID provided' }, id: null });
      const session = { subs: new Set() };
      const server = createMcpServer(engine, session);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, server, subs: session.subs, opened: new Date().toISOString() });
          log(`MCP session opened ${id} (${sessions.size} active)`);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId && sessions.delete(transport.sessionId)) log(`MCP session closed ${transport.sessionId}`);
      };
      await server.connect(transport);
      return transport.handleRequest(req, res, body);
    }
    return entry.transport.handleRequest(req, res, body);
  }
  if (req.method === 'GET' || req.method === 'DELETE') {
    const entry = sid ? sessions.get(sid) : null;
    if (!entry) return send(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Invalid or missing session ID' }, id: null });
    return entry.transport.handleRequest(req, res);
  }
  return send(res, 405, { error: 'method not allowed' });
}

// ------------------------------------------------------------ HTTP routes

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const p = url.pathname;
  cors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  try {
    if (p === '/mcp') return await handleMcp(req, res);

    if (p === '/' || p === '/console') return serveFile(res, path.join(__dirname, '..', 'public', 'index.html'));
    if (p.startsWith('/vendor/leaflet/') && leafletDir) {
      const f = path.normalize(path.join(leafletDir, p.replace('/vendor/leaflet/', '')));
      if (!f.startsWith(leafletDir)) return send(res, 403, { error: 'forbidden' });
      return serveFile(res, f);
    }
    if (p === '/healthz') return send(res, 200, { ok: true, uptime_s: Math.round(process.uptime()), mcp_sessions: sessions.size, phase: engine.story.status().phase_id });

    // ---- console / REST
    if (p === '/api/state' && req.method === 'GET') return send(res, 200, { ...engine.consoleState(), mcp_sessions: [...sessions.entries()].map(([id, s]) => ({ id, opened: s.opened, subscriptions: [...s.subs] })) });
    if (p === '/api/geometry') return send(res, 200, engine.geometry());
    if (p === '/api/catalog') return send(res, 200, engine.catalog());
    if (p === '/api/cop') return send(res, 200, commonOperatingPicture(engine));
    if (p === '/api/feeds' && req.method === 'GET') return send(res, 200, Object.keys(FEEDS).map((id) => ({ feed: id, title: FEEDS[id].title, rate_ms: FEEDS[id].rate_ms, seq: engine.hub.seq[id] ?? 0 })));
    if (p.startsWith('/api/feeds/') && p !== '/api/feeds/stream') {
      const id = p.split('/')[3];
      if (!FEEDS[id]) return send(res, 404, { error: `unknown feed ${id}` });
      return send(res, 200, engine.hub.get(id));
    }
    if (p === '/api/events') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return send(res, 200, { latest_seq: engine.world.eventSeq, events: engine.world.events.filter((e) => e.seq > since).slice(-500) });
    }
    if (p === '/api/chat') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return send(res, 200, { latest_id: engine.world.chatSeq, messages: engine.world.chat.filter((m) => m.id > since).slice(-500) });
    }
    if (p === '/api/control' && req.method === 'POST') {
      const body = (await readBody(req)) ?? {};
      try {
        const result = engine.control(body.action, body.params ?? {});
        return send(res, 200, { ok: true, result });
      } catch (e) {
        return send(res, 400, { ok: false, error: e.message });
      }
    }

    // Console stream: compact world state each second + events/chat/phase as they happen.
    if (p === '/api/stream') {
      const emit = sse(res);
      emit('hello', { geometry: engine.geometry(), catalog: engine.catalog() });
      emit('state', engine.consoleState());
      const onEvent = (e) => !engine.world.quiet && emit('event', e);
      const onChat = (m) => !engine.world.quiet && emit('chat', m);
      const onPhase = (s) => emit('phase', s);
      const onRebuilt = () => emit('rebuilt', {});
      const onTick = () => emit('state', engine.consoleState());
      engine.world.on('event', onEvent);
      engine.world.on('chat', onChat);
      engine.world.on('phase', onPhase);
      engine.world.on('rebuilt', onRebuilt);
      engine.world.on('reset', onRebuilt);
      engine.on('tick', onTick);
      const ka = setInterval(() => res.write(': ka\n\n'), 15000);
      req.on('close', () => {
        clearInterval(ka);
        engine.world.off('event', onEvent);
        engine.world.off('chat', onChat);
        engine.world.off('phase', onPhase);
        engine.world.off('rebuilt', onRebuilt);
        engine.world.off('reset', onRebuilt);
        engine.off('tick', onTick);
      });
      return;
    }

    // Raw data stream (non-MCP consumers): feed envelopes + events.
    if (p === '/api/feeds/stream') {
      const want = (url.searchParams.get('feeds') ?? '').split(',').filter(Boolean);
      const emit = sse(res);
      const onFeed = (env) => (!want.length || want.includes(env.feed)) && emit('feed', env);
      const onEvent = (e) => !engine.world.quiet && emit('event', e);
      engine.hub.on('feed', onFeed);
      engine.world.on('event', onEvent);
      const ka = setInterval(() => res.write(': ka\n\n'), 15000);
      req.on('close', () => {
        clearInterval(ka);
        engine.hub.off('feed', onFeed);
        engine.world.off('event', onEvent);
      });
      return;
    }

    return send(res, 404, { error: 'not found' });
  } catch (err) {
    log(`request error ${p}: ${err?.stack ?? err}`);
    if (!res.headersSent) send(res, 500, { error: 'internal error' });
  }
});

server.on('error', (err) => {
  log(`HTTP server error: ${err.message}${STDIO ? ' (continuing with stdio only)' : ''}`);
  if (!STDIO) process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`console  http://${HOST}:${PORT}/`);
  log(`MCP      http://${HOST}:${PORT}/mcp (Streamable HTTP)`);
  log(`REST/SSE http://${HOST}:${PORT}/api/*`);
});

// ------------------------------------------------------------ stdio MCP

if (STDIO) {
  const session = { subs: new Set() };
  const mcp = createMcpServer(engine, session);
  const transport = new StdioServerTransport();
  sessions.set('stdio', { transport, server: mcp, subs: session.subs, opened: new Date().toISOString() });
  await mcp.connect(transport);
  log('MCP      stdio transport connected');
}

const shutdown = () => {
  log('shutting down');
  engine.stop();
  for (const s of sessions.values()) s.transport.close?.().catch?.(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
