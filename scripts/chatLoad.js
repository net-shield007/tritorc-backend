// Opens many visitor chats with a live stream each, has an agent post to a few of them, and reports how long the
// live deliveries took. Meant for a LOCAL backend: it creates one real chat per simulated visitor.
//
//   CHAT_SMOKE_EMAIL=agent@x CHAT_SMOKE_PASSWORD=... node scripts/chatLoad.js [http://127.0.0.1:4200] [visitors=200]
//
// Refuses a non-local address (set CHAT_SMOKE_ALLOW_REMOTE=yes to override). Each simulated visitor sends its own
// X-Forwarded-For address, as real visitors do behind the load balancer, so the per-address limits are exercised
// the way they are in real life rather than all counting against one address.
const base = (process.argv[2] || 'http://127.0.0.1:4200').replace(/\/+$/, '');
const count = Math.max(1, Math.min(2000, Number(process.argv[3]) || 200));
const email = process.env.CHAT_SMOKE_EMAIL;
const password = process.env.CHAT_SMOKE_PASSWORD;
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(base);
if (!isLocal && process.env.CHAT_SMOKE_ALLOW_REMOTE !== 'yes') { console.error(`Refusing to run against ${base}: not a local address.`); process.exit(2); }
if (!email || !password) { console.error('Set CHAT_SMOKE_EMAIL and CHAT_SMOKE_PASSWORD.'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => (arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : NaN);

let nextIp = 1;
const fakeIp = (n) => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;

async function call(method, path, token, body, ip) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(`${method} ${path} -> ${res.status}`); e.status = res.status; throw e; }
  return json;
}

(async () => {
  const login = await call('POST', '/api/chat-admin/auth/login', null, { email, password });
  console.log(`Load test: ${count} visitors against ${base}\n`);

  const visitors = [];
  let refused = 0;
  const startedAt = Date.now();
  for (let i = 0; i < count; i += 25) {
    await Promise.all(Array.from({ length: Math.min(25, count - i) }, async () => {
      try {
        const ip = fakeIp(nextIp++);
        const s = await call('POST', '/api/chat/session', null, { pageUrl: `${base}/load`, locale: 'en', consent: true }, ip);
        visitors.push({ token: s.token, id: s.session.id, ip });
      } catch (e) { if (e.status === 429) refused++; else throw e; }
    }));
  }
  console.log(`sessions created: ${visitors.length} (${refused} refused by the rate limit) in ${Date.now() - startedAt} ms`);
  if (!visitors.length) process.exit(1);

  // A live stream per visitor; each records the arrival time of the first agent message it sees.
  const controllers = [];
  let ready = 0;
  const arrivals = new Map();
  for (const v of visitors) {
    const c = new AbortController();
    controllers.push(c);
    fetch(base + '/api/chat/stream', { headers: { Authorization: `Bearer ${v.token}`, 'X-Forwarded-For': v.ip }, signal: c.signal }).then(async (res) => {
      if (!res.ok) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        if (buf.includes('event: ready') && !v.ready) { v.ready = true; ready++; }
        if (/event: message[\s\S]*"sender":"agent"/.test(buf) && !arrivals.has(v.id)) arrivals.set(v.id, Date.now());
      }
    }).catch(() => {});
  }
  const t1 = Date.now();
  while (ready < visitors.length && Date.now() - t1 < 15000) await sleep(100);
  console.log(`live streams open: ${ready} of ${visitors.length} (${Date.now() - t1} ms to open)`);

  // The agent must be in each chat to post: queue them, accept them (up to the agent's limit), post.
  // To test fan-out without hitting the "chats at once" limit, post into the first few only.
  const sample = visitors.slice(0, 5);
  for (const v of sample) await call('POST', '/api/chat/handoff', v.token, {}, v.ip).catch(() => {});
  await sleep(300);
  const sent = new Map();
  for (const v of sample) {
    try {
      await call('POST', `/api/chat-admin/sessions/${v.id}/accept`, login.token);
      sent.set(v.id, Date.now());
      await call('POST', `/api/chat-admin/sessions/${v.id}/messages`, login.token, { text: `load test ${v.id}` });
    } catch (e) { /* the agent's limit on simultaneous chats */ }
  }
  await sleep(2000);
  const lat = [...sent.entries()].filter(([id]) => arrivals.has(id)).map(([id, t]) => arrivals.get(id) - t);
  console.log(`agent messages delivered live: ${lat.length} of ${sent.size}${lat.length ? `, p50 ${pct(lat, 50)} ms, max ${Math.max(...lat)} ms` : ''}`);

  // Throwaway-check on the database side is done by the caller (pg_stat_activity); print the memory of this client.
  console.log(`client memory: ${Math.round(process.memoryUsage().rss / 1048576)} MB`);
  controllers.forEach((c) => c.abort());
  // leave the chats; they are test data in a local database
  process.exit(ready === visitors.length ? 0 : 1);
})().catch((err) => { console.error('Load test stopped:', err.message); process.exit(1); });
