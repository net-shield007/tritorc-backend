// End-to-end check of a running chat backend over real HTTP and server-sent events: a visitor starts a chat and asks
// for a person, an agent sees it live, accepts, and they exchange messages. Prints what happened and how long the
// live deliveries took. It needs no AI key: it goes through the handoff, not the bot.
//
//   CHAT_SMOKE_EMAIL=agent@x CHAT_SMOKE_PASSWORD=... node scripts/chatSmoke.js [http://127.0.0.1:4200]
//
// It creates a real (test) chat and closes it. It refuses a non-local address unless CHAT_SMOKE_ALLOW_REMOTE=yes,
// because on a live system it would put a test chat in front of the real agents.
const base = (process.argv[2] || process.env.CHAT_SMOKE_URL || 'http://127.0.0.1:4200').replace(/\/+$/, '');
const email = process.env.CHAT_SMOKE_EMAIL;
const password = process.env.CHAT_SMOKE_PASSWORD;
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(base);

if (!isLocal && process.env.CHAT_SMOKE_ALLOW_REMOTE !== 'yes') {
  console.error(`Refusing to run against ${base}: it is not a local address. Set CHAT_SMOKE_ALLOW_REMOTE=yes if you really mean it.`);
  process.exit(2);
}
if (!email || !password) {
  console.error('Set CHAT_SMOKE_EMAIL and CHAT_SMOKE_PASSWORD to an agent login.');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

async function call(method, path, token, body) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json.error || ''}`);
  return json;
}

// Reads a server-sent event stream and keeps every event with the time it arrived.
function listen(path, token) {
  const controller = new AbortController();
  const events = [];
  const waiters = [];
  const done = (async () => {
    const res = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (!res.ok) throw new Error(`stream ${path} -> ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let event = '';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (!event) continue;
        let payload = {};
        try { payload = data ? JSON.parse(data) : {}; } catch { /* ignore */ }
        const entry = { event, payload, at: Date.now() };
        events.push(entry);
        waiters.slice().forEach((w) => w(entry));
      }
    }
  })().catch(() => {});
  return {
    events,
    // Resolves with the first event, from now on, that matches; or null after the timeout.
    next(match, ms = 5000) {
      return new Promise((resolve) => {
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(fn), 1); resolve(null); }, ms);
        const fn = (e) => { if (match(e)) { clearTimeout(t); waiters.splice(waiters.indexOf(fn), 1); resolve(e); } };
        waiters.push(fn);
      });
    },
    stop() { controller.abort(); return done; },
  };
}

(async () => {
  console.log(`Chat smoke test against ${base}\n`);

  const login = await call('POST', '/api/chat-admin/auth/login', null, { email, password });
  const agentToken = login.token;
  check('agent can log in', !!agentToken);

  const agentStream = listen('/api/chat-admin/stream', agentToken);
  await agentStream.next((e) => e.event === 'ready', 5000);
  check('agent live stream opens', agentStream.events.some((e) => e.event === 'ready'));

  const session = await call('POST', '/api/chat/session', null, { pageUrl: `${base}/smoke-test`, locale: 'en', consent: true });
  const visitorToken = session.token;
  check('visitor can start a chat', !!visitorToken && session.session.mode === 'bot');

  const visitorStream = listen('/api/chat/stream', visitorToken);
  await visitorStream.next((e) => e.event === 'ready', 5000);
  check('visitor live stream opens', visitorStream.events.some((e) => e.event === 'ready'));

  // 1. visitor asks for a person -> the agent's inbox is told live, the visitor is told they are waiting
  let t0 = Date.now();
  const queueHint = agentStream.next((e) => e.event === 'queue');
  const waitingMode = visitorStream.next((e) => e.event === 'mode' && e.payload.mode === 'waiting');
  const handoff = await call('POST', '/api/chat/handoff', visitorToken, {});
  check('visitor handoff is queued', handoff.queued === true, JSON.stringify(handoff));
  const q = await queueHint;
  check('agent is told about the waiting chat live', !!q, q ? `${q.at - t0} ms` : 'no hint within 5 s');
  const w = await waitingMode;
  check('visitor is told they are waiting live', !!w, w ? `${w.at - t0} ms` : 'no event within 5 s');

  const queue = await call('GET', '/api/chat-admin/queue', agentToken);
  const mine = queue.waiting.find((x) => x.sessionId === session.session.id);
  check('chat shows in the agent queue', !!mine);

  // 2. agent accepts -> visitor is told a person joined
  t0 = Date.now();
  const humanMode = visitorStream.next((e) => e.event === 'mode' && e.payload.mode === 'human');
  await call('POST', `/api/chat-admin/sessions/${session.session.id}/accept`, agentToken);
  const h = await humanMode;
  check('visitor is told a person joined live', !!h, h ? `${h.at - t0} ms` : 'no event within 5 s');

  // 3. agent replies -> visitor receives it live
  t0 = Date.now();
  const agentMsg = visitorStream.next((e) => e.event === 'message' && e.payload.sender === 'agent');
  await call('POST', `/api/chat-admin/sessions/${session.session.id}/messages`, agentToken, { text: 'Hello from the smoke test agent' });
  const am = await agentMsg;
  check('visitor receives the agent reply live', !!am && /smoke test agent/.test(am.payload.body || ''), am ? `${am.at - t0} ms` : 'no event within 5 s');

  // 4. visitor writes -> agent is told live
  t0 = Date.now();
  const visitorHint = agentStream.next((e) => e.event === 'message' && e.payload.sessionId === session.session.id);
  await call('POST', '/api/chat/message', visitorToken, { text: 'Hello from the smoke test visitor' });
  const vh = await visitorHint;
  check('agent is told about the visitor message live', !!vh, vh ? `${vh.at - t0} ms` : 'no hint within 5 s');

  // 5. a private note never reaches the visitor
  const noteSeen = visitorStream.next((e) => e.event === 'message' && /PRIVATE-NOTE/.test(e.payload.body || ''), 1500);
  await call('POST', `/api/chat-admin/sessions/${session.session.id}/notes`, agentToken, { text: 'PRIVATE-NOTE for the team' });
  check('private note is not sent to the visitor stream', (await noteSeen) === null);
  const history = await call('GET', '/api/chat/messages?after=0', visitorToken);
  check('private note is not in the visitor history', !history.messages.some((m) => /PRIVATE-NOTE/.test(m.body || '')));

  // 6. a dropped visitor stream catches up from the table with Last-Event-ID
  await visitorStream.stop();
  await call('POST', `/api/chat-admin/sessions/${session.session.id}/messages`, agentToken, { text: 'Sent while you were away' });
  const lastId = Math.max(...visitorStream.events.filter((e) => e.event === 'message').map((e) => e.payload.id || 0), 0);
  const res = await fetch(`${base}/api/chat/stream`, { headers: { Authorization: `Bearer ${visitorToken}`, 'Last-Event-ID': String(lastId) } });
  const reader = res.body.getReader();
  let text = '';
  const until = Date.now() + 4000;
  while (Date.now() < until && !/Sent while you were away/.test(text)) {
    const r = await Promise.race([reader.read(), sleep(1000).then(() => ({ timeout: true }))]);
    if (r.timeout) continue;
    if (r.done) break;
    text += new TextDecoder().decode(r.value);
  }
  reader.cancel().catch(() => {});
  check('reconnecting visitor catches up on a missed message', /Sent while you were away/.test(text));

  // 7. close
  await call('POST', `/api/chat-admin/sessions/${session.session.id}/close`, agentToken, { returnToBot: false });
  const after = await call('GET', '/api/chat-admin/queue', agentToken);
  check('closed chat leaves the agent lists', !after.active.some((x) => x.sessionId === session.session.id));

  await agentStream.stop();
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error('\nSmoke test stopped:', err.message); process.exit(1); });
