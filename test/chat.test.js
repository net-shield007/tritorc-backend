// Tests for the website chat foundation on an in-memory Postgres (pg-mem): sessions, messages, the live
// stream, replay after a dropped connection, delivery between two instances, the daily and per-chat caps,
// and the Postgres message bus (with a stand-in client, since pg-mem cannot LISTEN).
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const detailsMigration = require('../migrations/20261222140000_chat_visitor_details');
const chatRouter = require('../routes/chat');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');
const { createMemoryBus, createPgBus } = require('../utils/chatBus');
const { CAPPED_REPLY, SESSION_CAPPED_REPLY, createClaudeBot } = require('../utils/chatBot');
const { createKnowledgeBase } = require('../utils/chatSearch');
const { reindex } = require('../utils/chatIndexer');
const { fakeClient } = require('./fixtures/chatFakeClient');
const { fakeCms } = require('./fixtures/chatCms');
const chat = require('../utils/chat');

const quiet = { error() {}, warn() {}, log() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const open = () => createRateLimiter({ limit: 100000, windowMs: 60000 });

// A bot that answers "Echo: <text>" in three chunks and counts how often it was asked.
function echoBot() {
  const bot = async ({ text, onToken }) => {
    bot.calls += 1;
    const reply = `Echo: ${text}`;
    onToken(reply.slice(0, 8));
    onToken(reply.slice(8, 20));
    onToken(reply.slice(20));
    return { text: reply, usage: { input: 10, output: 5 } };
  };
  bot.calls = 0;
  return bot;
}

// Several "instances" sharing one database: each has its own router and its own bus, and the buses are linked
// the way Postgres NOTIFY links real instances.
async function setup({ instances = 1, ...routerDeps } = {}) {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  await detailsMigration.up(knex);
  const buses = Array.from({ length: instances }, () => createMemoryBus());
  const linked = buses.map((own) => ({
    publish: async (event) => { for (const b of buses) await b.publish(event); },
    subscribe: own.subscribe,
    close() {},
  }));
  const { makeBot, ...rest } = routerDeps;
  routerDeps = rest;
  const bot = makeBot ? makeBot(knex) : (routerDeps.bot || echoBot());
  const servers = linked.map((bus) => {
    const app = express();
    app.use('/api/chat', chatRouter({
      db: knex, bus, bot, log: quiet, startLimiter: open(), sessionLimiter: open(), ipLimiter: open(), ...routerDeps,
    }));
    app.use((err, req, res, next) => { console.error(err); errorHandler(err, req, res, next); });
    return app.listen(0);
  });
  const bases = servers.map((s) => `http://127.0.0.1:${s.address().port}`);
  const call = async (method, path, body, token, i = 0) => {
    const r = await fetch(bases[i] + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : await r.text() };
  };
  const start = async (body = {}, i = 0) => {
    const r = await call('POST', '/api/chat/session', body, undefined, i);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const streams = [];
  // Reads the server-sent events of one chat into a list.
  const stream = async (token, { lastEventId, i = 0 } = {}) => {
    const controller = new AbortController();
    const res = await fetch(`${bases[i]}/api/chat/stream`, {
      headers: { Authorization: `Bearer ${token}`, ...(lastEventId != null ? { 'Last-Event-ID': String(lastEventId) } : {}) },
      signal: controller.signal,
    });
    const events = [];
    let raw = '';
    let ended = false;
    (async () => {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const piece = decoder.decode(value, { stream: true });
          raw += piece;
          buffer += piece;
          let cut;
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const ev = {};
            for (const line of block.split('\n')) {
              if (line.startsWith('id: ')) ev.id = Number(line.slice(4));
              else if (line.startsWith('event: ')) ev.event = line.slice(7);
              else if (line.startsWith('data: ')) ev.data = JSON.parse(line.slice(6));
            }
            if (ev.event) events.push(ev);
          }
        }
      } catch { /* aborted */ }
      ended = true;
    })();
    const s = {
      status: res.status, contentType: res.headers.get('content-type'), events,
      get ended() { return ended; },
      get raw() { return raw; },
      of: (name) => events.filter((e) => e.event === name),
      async waitFor(predicate, ms = 3000) {
        const until = Date.now() + ms;
        while (Date.now() < until) { if (predicate(events)) return; await sleep(10); }
        assert.fail(`timed out waiting for stream; got ${JSON.stringify(events)}`);
      },
      close: () => controller.abort(),
    };
    streams.push(s);
    return s;
  };
  return {
    knex, call, start, stream, bot, bus: linked[0], base: bases[0],
    close() {
      for (const s of streams) s.close();
      for (const s of servers) { s.closeAllConnections(); s.close(); }
      return knex.destroy();
    },
  };
}

const withEnv = async (vars, fn) => {
  const before = {};
  for (const k of Object.keys(vars)) { before[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return await fn(); } finally {
    for (const k of Object.keys(vars)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
  }
};

test('the migration creates the chat tables and can run twice', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await migration.up(knex);
  for (const t of ['chat_sessions', 'chat_messages', 'chat_handoffs', 'chat_form_drafts', 'chat_agents',
    'chat_canned_replies', 'chat_feedback', 'chat_audit', 'chat_usage']) {
    assert.equal(await knex.schema.hasTable(t), true, t);
  }
  await knex.destroy();
});

test('starting a chat stores only what is safe and returns a working token', async () => {
  const s = await setup();
  const r = await s.call('POST', '/api/chat/session', {
    pageUrl: 'https://tritorc.com/products/x', product: 'hydraulic-wrench', locale: 'en-IN', region: 'in',
    name: 'Asha', email: 'asha@example.com', consent: true,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.session.mode, 'bot');
  const row = await s.knex('chat_sessions').where({ id: r.body.session.id }).first();
  assert.equal(row.product_slug, 'hydraulic-wrench');
  assert.equal(row.visitor_email, 'asha@example.com');
  assert.ok(row.consent_at);
  assert.equal(Object.keys(row).some((k) => /ip/i.test(k) && k !== 'consent_at'), false, 'no IP column');
  const msgs = await s.call('GET', '/api/chat/messages', undefined, r.body.token);
  assert.equal(msgs.status, 200);
  assert.deepEqual(msgs.body, { mode: 'bot', messages: [] });
  await s.close();
});

test('bad page urls, locales and emails are dropped, not stored', async () => {
  const s = await setup();
  const { session } = await s.start({ pageUrl: 'javascript:alert(1)', locale: '<script>', email: 'nope', name: 'A\u0000B' });
  const row = await s.knex('chat_sessions').where({ id: session.id }).first();
  assert.equal(row.page_url, null);
  assert.equal(row.locale, null);
  assert.equal(row.visitor_email, null);
  assert.equal(row.visitor_name, 'A B');
  await s.close();
});

test('the honeypot field pretends to succeed and creates nothing', async () => {
  const s = await setup();
  const r = await s.call('POST', '/api/chat/session', { website: 'http://spam.example' });
  assert.equal(r.status, 201);
  assert.equal(r.body.token, undefined);
  assert.equal((await s.knex('chat_sessions').count('* as n').first()).n, 0);
  await s.close();
});

test('starting chats is rate limited per client', async () => {
  const s = await setup({ startLimiter: createRateLimiter({ limit: 2, windowMs: 60000 }) });
  await s.start();
  await s.start();
  const third = await s.call('POST', '/api/chat/session', {});
  assert.equal(third.status, 429);
  assert.ok(third.headers.get('retry-after'));
  await s.close();
});

test('Turnstile is enforced when configured', async () => {
  const s = await setup({ verifyTurnstile: async (token) => token === 'good' });
  assert.equal((await s.call('POST', '/api/chat/session', { turnstileToken: 'bad' })).status, 400);
  assert.equal((await s.call('POST', '/api/chat/session', { turnstileToken: 'good' })).status, 201);
  await s.close();
});

test('tokens of other kinds, and no token, cannot use the chat', async () => {
  const s = await setup();
  const { session } = await s.start();
  const leads = jwt.sign({ sid: session.id }, process.env.JWT_SECRET);
  const agent = chat.signToken('agent', { sid: session.id }, '1h');
  for (const token of [leads, agent, 'garbage', undefined]) {
    assert.equal((await s.call('GET', '/api/chat/messages', undefined, token)).status, 401);
    assert.equal((await s.call('POST', '/api/chat/message', { text: 'hi' }, token)).status, 401);
  }
  await s.close();
});

test('a visitor chat token is useless for another chat id: the id comes from the signed token only', async () => {
  const s = await setup();
  const a = await s.start();
  const b = await s.start();
  await s.call('POST', '/api/chat/message', { text: 'only in a' }, a.token);
  const mine = await s.call('GET', '/api/chat/messages?sid=' + a.session.id, undefined, b.token);
  assert.deepEqual(mine.body.messages, []);
  await s.close();
});

test('a visitor message gets a streamed bot answer, then the stored message, in order', async () => {
  const s = await setup();
  const { token } = await s.start();
  const stream = await s.stream(token);
  assert.equal(stream.status, 200);
  assert.match(stream.contentType, /text\/event-stream/);
  await stream.waitFor((e) => e.some((x) => x.event === 'ready'));

  const r = await s.call('POST', '/api/chat/message', { text: 'Which wrench for M36?' }, token);
  assert.equal(r.status, 201);
  await stream.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);

  const names = stream.events.map((e) => e.event);
  const firstToken = names.indexOf('token');
  const lastMessage = names.lastIndexOf('message');
  assert.ok(firstToken > names.indexOf('message'), 'visitor message comes first');
  assert.ok(lastMessage > names.lastIndexOf('token'), 'the stored reply arrives after all its chunks');

  const streamed = stream.of('token').map((e) => e.data.text).join('');
  const messages = stream.of('message').map((e) => e.data);
  assert.equal(messages[0].sender, 'visitor');
  assert.equal(messages[1].sender, 'bot');
  assert.equal(messages[1].body, 'Echo: Which wrench for M36?');
  assert.equal(streamed, messages[1].body);
  assert.equal(stream.of('token')[0].data.streamId, messages[1].meta.streamId);
  assert.ok(messages[1].id > messages[0].id);
  assert.equal(r.body.replyId, messages[1].id);
  await s.close();
});

test('the answer is stored and counted in the daily usage', async () => {
  const s = await setup();
  const { token } = await s.start();
  await s.call('POST', '/api/chat/message', { text: 'one' }, token);
  await s.call('POST', '/api/chat/message', { text: 'two' }, token);
  const usage = await s.knex('chat_usage').first();
  assert.equal(usage.messages, 2);
  assert.equal(usage.input_tokens, 20);
  assert.equal(usage.output_tokens, 10);
  const history = (await s.call('GET', '/api/chat/messages', undefined, token)).body.messages;
  assert.deepEqual(history.map((m) => m.sender), ['visitor', 'bot', 'visitor', 'bot']);
  await s.close();
});

test('reconnecting with Last-Event-ID replays exactly what was missed', async () => {
  const s = await setup();
  const { token } = await s.start();
  const first = await s.stream(token);
  await s.call('POST', '/api/chat/message', { text: 'first' }, token);
  await first.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  const lastSeen = first.of('message')[1].id;
  first.close(); // the connection drops

  await s.call('POST', '/api/chat/message', { text: 'second' }, token);
  const second = await s.stream(token, { lastEventId: lastSeen });
  await second.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  const bodies = second.of('message').map((e) => e.data.body);
  assert.deepEqual(bodies, ['second', 'Echo: second']);
  assert.ok(second.of('message').every((e) => e.id > lastSeen));
  await s.close();
});

test('a stream with no Last-Event-ID starts with the whole chat so far', async () => {
  const s = await setup();
  const { token } = await s.start();
  await s.call('POST', '/api/chat/message', { text: 'hello' }, token);
  const stream = await s.stream(token);
  await stream.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  assert.deepEqual(stream.of('message').map((e) => e.data.sender), ['visitor', 'bot']);
  await s.close();
});

test('the other instance delivers the answer to a stream open on this one', async () => {
  const s = await setup({ instances: 2 });
  const { token } = await s.start({}, 0);
  const stream = await s.stream(token, { i: 1 }); // stream on instance 2
  await stream.waitFor((e) => e.some((x) => x.event === 'ready'));
  await s.call('POST', '/api/chat/message', { text: 'across' }, token, 0); // message to instance 1
  await stream.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  assert.equal(stream.of('message')[1].data.body, 'Echo: across');
  assert.ok(stream.of('token').length >= 1);
  await s.close();
});

test('the stream is closed on purpose after its maximum age, with a reconnect hint', async () => {
  const s = await setup({ streamMaxMs: 120 });
  const { token } = await s.start();
  const stream = await s.stream(token);
  await stream.waitFor((e) => e.some((x) => x.event === 'reconnect'));
  await stream.waitFor(() => stream.ended);
  await s.close();
});

test('the stream sends a heartbeat comment so proxies keep it open', async () => {
  const s = await setup({ heartbeatMs: 30 });
  const { token } = await s.start();
  const stream = await s.stream(token);
  await stream.waitFor(() => /: ping/.test(stream.raw));
  assert.equal(stream.events.some((e) => e.event === 'ping'), false, 'a heartbeat is a comment, not an event');
  await s.close();
});

test('with a person in the chat the bot stays quiet and the staff queue is told', async () => {
  const s = await setup();
  const { token, session } = await s.start();
  await s.knex('chat_sessions').where({ id: session.id }).update({ mode: 'human' });
  const queue = [];
  s.bus.subscribe('agents', (e) => queue.push(e));
  const stream = await s.stream(token);
  const r = await s.call('POST', '/api/chat/message', { text: 'Is anyone there?' }, token);
  assert.equal(r.status, 201);
  assert.equal(r.body.replyId, undefined);
  await stream.waitFor((e) => e.some((x) => x.event === 'message'));
  await sleep(50);
  assert.equal(s.bot.calls, 0);
  assert.equal(stream.of('message').length, 1, 'only the visitor message');
  assert.equal((await s.knex('chat_messages').where({ sender: 'bot' }).count('* as n').first()).n, 0);
  assert.deepEqual(queue, [{ ch: 'agents', type: 'message', sessionId: session.id, id: r.body.id }]);
  await s.close();
});

test('an empty message is refused and a closed chat cannot be written to', async () => {
  const s = await setup();
  const { token } = await s.start();
  assert.equal((await s.call('POST', '/api/chat/message', { text: '   ' }, token)).status, 400);
  assert.equal((await s.call('POST', '/api/chat/message', { text: '\u0000\u0007' }, token)).status, 400);
  await s.call('POST', '/api/chat/end', {}, token);
  const closed = await s.call('POST', '/api/chat/message', { text: 'hi' }, token);
  assert.equal(closed.status, 409);
  assert.equal(closed.body.code, 'closed');
  await s.close();
});

test('ending a chat tells an open stream', async () => {
  const s = await setup();
  const { token } = await s.start();
  const stream = await s.stream(token);
  await stream.waitFor((e) => e.some((x) => x.event === 'ready'));
  await s.call('POST', '/api/chat/end', {}, token);
  await stream.waitFor((e) => e.some((x) => x.event === 'mode'));
  assert.deepEqual(stream.of('mode')[0].data, { mode: 'closed' });
  await s.close();
});

test('messages are limited per chat and per minute', async () => {
  const s = await setup({ sessionLimiter: createRateLimiter({ limit: 2, windowMs: 60000 }) });
  const { token } = await s.start();
  assert.equal((await s.call('POST', '/api/chat/message', { text: 'a' }, token)).status, 201);
  assert.equal((await s.call('POST', '/api/chat/message', { text: 'b' }, token)).status, 201);
  const third = await s.call('POST', '/api/chat/message', { text: 'c' }, token);
  assert.equal(third.status, 429);
  assert.ok(third.headers.get('retry-after'));
  await s.close();
});

test('a chat that reaches its length cap is refused with a clear message', async () => {
  await withEnv({ CHAT_SESSION_MESSAGE_CAP: '2' }, async () => {
    const s = await setup();
    const { token } = await s.start();
    await s.call('POST', '/api/chat/message', { text: 'one' }, token);
    await s.call('POST', '/api/chat/message', { text: 'two' }, token);
    const third = await s.call('POST', '/api/chat/message', { text: 'three' }, token);
    assert.equal(third.status, 429);
    assert.equal(third.body.code, 'session_cap');
    assert.equal(third.body.error, SESSION_CAPPED_REPLY);
    assert.equal(s.bot.calls, 2);
    await s.close();
  });
});

test('once the daily cap is reached nobody gets a model answer, only the fixed message', async () => {
  await withEnv({ CHAT_DAILY_MESSAGE_CAP: '1' }, async () => {
    const s = await setup();
    const a = await s.start();
    const b = await s.start();
    const first = await s.call('POST', '/api/chat/message', { text: 'one' }, a.token);
    assert.equal(first.body.capped, undefined);
    const second = await s.call('POST', '/api/chat/message', { text: 'two' }, b.token); // a different chat
    assert.equal(second.status, 201);
    assert.equal(second.body.capped, true);
    assert.equal(s.bot.calls, 1);
    const history = (await s.call('GET', '/api/chat/messages', undefined, b.token)).body.messages;
    assert.equal(history[1].body, CAPPED_REPLY);
    assert.equal(history[1].meta.capped, 'daily_messages');
    await s.close();
  });
});

test('the daily token cap works too, and a new day starts fresh', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  const day1 = new Date('2027-01-10T10:00:00Z');
  const day2 = new Date('2027-01-11T10:00:00Z');
  const limits = { dailyMessages: 1000, dailyTokens: 100, sessionMessages: 40 };
  assert.deepEqual(await chat.checkBudget(knex, day1, limits), { ok: true });
  await chat.recordUsage(knex, { messages: 1, input: 60, output: 30 }, day1);
  assert.deepEqual(await chat.checkBudget(knex, day1, limits), { ok: true });
  await chat.recordUsage(knex, { messages: 1, input: 5, output: 5 }, day1);
  assert.deepEqual(await chat.checkBudget(knex, day1, limits), { ok: false, reason: 'daily_tokens' });
  assert.deepEqual(await chat.checkBudget(knex, day2, limits), { ok: true });
  const row = await knex('chat_usage').where({ day: '2027-01-10' }).first();
  assert.equal(row.messages, 2);
  assert.equal(row.input_tokens + row.output_tokens, 100);
  await knex.destroy();
});

test('when the bot fails the visitor gets an apology, not silence, and nothing is counted', async () => {
  const s = await setup({ bot: async () => { throw new Error('model down'); } });
  const { token } = await s.start();
  const stream = await s.stream(token);
  const r = await s.call('POST', '/api/chat/message', { text: 'hello' }, token);
  assert.equal(r.status, 201);
  await stream.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  const reply = stream.of('message')[1].data;
  assert.equal(reply.sender, 'bot');
  assert.equal(reply.meta.error, true);
  assert.equal(await s.knex('chat_usage').first(), undefined);
  await s.close();
});

test('the Postgres bus announces through pg_notify and delivers what the listener hears', async () => {
  const sent = [];
  const db = { raw: async (sql, args) => { sent.push([sql, args]); } };
  const client = new EventEmitter();
  client.connect = async () => {};
  client.query = async () => {};
  client.end = async () => {};
  const bus = createPgBus({ db, makeClient: () => client, log: quiet });
  await sleep(10);
  const got = [];
  const off = bus.subscribe('s:7', (e) => got.push(e));
  bus.subscribe('s:8', (e) => got.push({ other: e }));

  await bus.publish({ ch: 's:7', type: 'message', id: 3 });
  assert.match(sent[0][0], /pg_notify/);
  assert.equal(sent[0][1][0], 'chat_events');
  assert.deepEqual(JSON.parse(sent[0][1][1]), { ch: 's:7', type: 'message', id: 3 });

  client.emit('notification', { channel: 'chat_events', payload: JSON.stringify({ ch: 's:7', type: 'message', id: 3 }) });
  client.emit('notification', { channel: 'chat_events', payload: 'not json' });
  client.emit('notification', { channel: 'other_channel', payload: JSON.stringify({ ch: 's:7' }) });
  assert.deepEqual(got, [{ ch: 's:7', type: 'message', id: 3 }]);

  off();
  client.emit('notification', { channel: 'chat_events', payload: JSON.stringify({ ch: 's:7', type: 'message', id: 4 }) });
  assert.equal(got.length, 1);
  await assert.rejects(bus.publish({ ch: 's:7', type: 'token', text: 'x'.repeat(9000) }), /too large/);
  bus.close();
});

test('the Postgres bus reconnects after losing its connection and tells listeners to re-read', async () => {
  const clients = [];
  const makeClient = () => {
    const c = new EventEmitter();
    c.queries = [];
    c.connect = async () => {};
    c.query = async (q) => { c.queries.push(q); };
    c.end = async () => {};
    clients.push(c);
    return c;
  };
  const bus = createPgBus({ db: { raw: async () => {} }, makeClient, retryMs: 10, log: quiet });
  await sleep(10);
  const got = [];
  bus.subscribe('s:1', (e) => got.push(e));
  assert.equal(clients.length, 1);
  assert.deepEqual(clients[0].queries, ['LISTEN chat_events']);

  clients[0].emit('error', new Error('connection reset'));
  await sleep(60);
  assert.equal(clients.length, 2, 'a new listener was opened');
  assert.deepEqual(clients[1].queries, ['LISTEN chat_events']);
  assert.deepEqual(got, [{ type: 'resync' }]);
  clients[1].emit('notification', { channel: 'chat_events', payload: JSON.stringify({ ch: 's:1', type: 'message', id: 9 }) });
  assert.equal(got.length, 2);

  bus.close();
  clients[1].emit('error', new Error('closing'));
  await sleep(40);
  assert.equal(clients.length, 2, 'no reconnect after close');
});

test('a resync announcement makes an open stream re-read, so nothing missed is lost', async () => {
  // Stand-in for a bus whose connection dropped while a message was stored: the stream hears only "resync".
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await detailsMigration.up(knex);
  const bus = createMemoryBus();
  const app = express();
  app.use('/api/chat', chatRouter({ db: knex, bus, bot: echoBot(), log: quiet, startLimiter: open(), sessionLimiter: open(), ipLimiter: open() }));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const { token, session } = await (await fetch(`${base}/api/chat/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();

  const controller = new AbortController();
  const res = await fetch(`${base}/api/chat/stream`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const pump = (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) break; text += decoder.decode(value); } } catch { /* aborted */ } })();
  await sleep(50);

  await chat.addMessage(knex, session.id, { sender: 'bot', body: 'stored while the link was down' }); // no announcement
  assert.doesNotMatch(text, /stored while the link was down/);
  bus.resync();
  await sleep(80);
  assert.match(text, /stored while the link was down/);

  controller.abort();
  await pump;
  server.closeAllConnections();
  server.close();
  await knex.destroy();
});

// ---- the real bot, feedback and re-indexing through the chat API -------------------------------------------------
const TSL = '/torque-wrenches/hydraulic-torque-wrenches-tsl-series';

test('the real bot answers through the live stream with a grounded link, and its usage is counted', async () => {
  const client = fakeClient([
    { tools: [{ name: 'search_knowledge', input: { query: 'torque wrench 4500 Nm' } }] },
    { chunks: [`The [TSL series](${TSL}) `, 'goes up to 4500 Nm.'] },
  ]);
  const s = await setup({
    makeBot: (knex) => createClaudeBot({ client, kb: createKnowledgeBase({ db: knex, refreshMs: 0 }), db: knex, log: quiet }),
  });
  await reindex({ db: s.knex, locales: ['en'], get: fakeCms(), log: quiet });
  const { token } = await s.start({ locale: 'en' });
  const stream = await s.stream(token);
  await stream.waitFor((e) => e.some((x) => x.event === 'ready'));
  const r = await s.call('POST', '/api/chat/message', { text: 'Which wrench goes up to 4500 Nm?' }, token);
  assert.equal(r.status, 201);
  await stream.waitFor((e) => e.filter((x) => x.event === 'message').length === 2);
  const reply = stream.of('message')[1].data;
  assert.equal(reply.body, `The [TSL series](${TSL}) goes up to 4500 Nm.`);
  assert.equal(stream.of('token').map((e) => e.data.text).join(''), reply.body);
  assert.deepEqual(reply.meta.sources, [{ title: 'TSL Series Hydraulic Torque Wrench', url: TSL }]);
  const usage = await s.knex('chat_usage').first();
  assert.equal(usage.messages, 1);
  assert.equal(usage.input_tokens, 200);
  assert.equal(usage.output_tokens, 40);
  await s.close();
});

test('a visitor can rate a bot answer once, changing their mind updates it, and only their own chat counts', async () => {
  const s = await setup();
  const a = await s.start();
  const b = await s.start();
  const sent = await s.call('POST', '/api/chat/message', { text: 'hello' }, a.token);
  const botMessage = sent.body.replyId;
  const visitorMessage = sent.body.id;

  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: botMessage, rating: 1 }, a.token)).status, 200);
  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: botMessage, rating: -1, comment: 'wrong\u0000model' }, a.token)).status, 200);
  const rows = await s.knex('chat_feedback');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rating, -1);
  assert.equal(rows[0].comment, 'wrong model');

  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: botMessage, rating: 1 }, b.token)).status, 404, 'not someone else\'s chat');
  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: visitorMessage, rating: 1 }, a.token)).status, 404, 'only bot answers');
  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: botMessage, rating: 5 }, a.token)).status, 400);
  assert.equal((await s.call('POST', '/api/chat/feedback', { rating: 1 }, a.token)).status, 400);
  assert.equal((await s.call('POST', '/api/chat/feedback', { messageId: botMessage, rating: 1 })).status, 401);
  await s.close();
});

test('re-indexing needs the secret key, says when it is not set up, and reports when another run is going', async () => {
  const calls = [];
  const reindexFn = async () => { calls.push(1); return calls.length === 2 ? { ok: false, skipped: 'another run is in progress' } : { ok: true, counts: { product: 3 }, problems: [] }; };

  const off = await setup({ reindex: reindexFn, reindexKey: '' });
  assert.equal((await off.call('POST', '/api/chat/reindex', {})).status, 503);
  await off.close();

  const s = await setup({ reindex: reindexFn, reindexKey: 'secret-key' });
  const post = async (key) => {
    const r = await fetch(`${s.base}/api/chat/reindex`, { method: 'POST', headers: key === undefined ? {} : { 'x-reindex-key': key } });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await post()).status, 401);
  assert.equal((await post('wrong')).status, 401);
  assert.equal(calls.length, 0, 'nothing runs without the key');
  const ok = await post('secret-key');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.counts, { product: 3 });
  assert.equal((await post('secret-key')).status, 409);
  await s.close();
});
