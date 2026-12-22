// The message bus that lets any App Runner instance tell any other instance "something happened in chat X".
// A visitor's stream can be open on instance 1 while the agent's reply is posted to instance 2, so events go
// through Postgres LISTEN / NOTIFY (no new service to run). Tests use the in-memory bus, which has the same
// shape.
//
// An event is a small object: { ch, type, ... }. `ch` is the channel the listener cares about, "s:<sessionId>"
// for one chat and "agents" for the staff queue. Postgres limits a notification to about 8 KB, so a message
// event carries only the message id (the receiver reads the text from the table); only short streamed
// chunks of text travel in the event itself.
//
//   bus.publish(event)            -> Promise
//   bus.subscribe(ch, fn)         -> unsubscribe()
//   bus.close()
//
// Every listener also receives { type: 'resync' } when the connection to the database was lost and came back:
// events may have been missed, so a stream should re-read from the table.

const { Client } = require('pg');

const MAX_PAYLOAD = 7500; // bytes, under the 8000 Postgres limit

function createRegistry() {
  const byChannel = new Map(); // ch -> Set<fn>
  const all = new Set(); // every fn, for resync

  return {
    subscribe(ch, fn) {
      if (!byChannel.has(ch)) byChannel.set(ch, new Set());
      byChannel.get(ch).add(fn);
      all.add(fn);
      return () => {
        const set = byChannel.get(ch);
        if (set) { set.delete(fn); if (!set.size) byChannel.delete(ch); }
        all.delete(fn);
      };
    },
    dispatch(event) {
      if (event.type === 'resync') {
        for (const fn of [...all]) safe(fn, event);
        return;
      }
      for (const fn of [...(byChannel.get(event.ch) || [])]) safe(fn, event);
    },
    count: () => all.size,
  };
}

function safe(fn, event) {
  try { fn(event); } catch (err) { console.error('chat bus listener failed:', err); }
}

// In-memory bus: one process only. Used in tests and as a fallback when there is no database listener.
function createMemoryBus() {
  const reg = createRegistry();
  return {
    async publish(event) { reg.dispatch(JSON.parse(JSON.stringify(event))); },
    subscribe: reg.subscribe,
    resync: () => reg.dispatch({ type: 'resync' }),
    close() {},
    count: reg.count,
  };
}

// Postgres bus. `db` is the knex instance (used to publish through pg_notify); `connection` is the same
// connection settings, used for the one dedicated LISTEN connection each instance keeps. That connection is
// kept out of the pool on purpose: the pool hands connections out and takes them back, a listener must stay.
function createPgBus({ db, connection, channel = 'chat_events', log = console, retryMs = 2000, makeClient } = {}) {
  const reg = createRegistry();
  const newClient = makeClient || (() => new Client(connection));
  let client = null;
  let closed = false;
  let timer = null;
  let everConnected = false;

  async function connect() {
    if (closed) return;
    const c = newClient();
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      if (client === c) client = null;
      try { c.end().catch(() => {}); } catch { /* already gone */ }
      if (err) log.error('chat bus: listener lost:', err.message || err);
      if (!closed) timer = setTimeout(connect, retryMs);
    };
    c.on('error', fail);
    c.on('end', () => fail());
    c.on('notification', (msg) => {
      if (msg.channel !== channel) return;
      let event;
      try { event = JSON.parse(msg.payload); } catch { return; }
      if (event && typeof event === 'object') reg.dispatch(event);
    });
    try {
      await c.connect();
      await c.query(`LISTEN ${channel}`);
      client = c;
      if (everConnected) reg.dispatch({ type: 'resync' }); // we may have missed events while away
      everConnected = true;
    } catch (err) {
      fail(err);
    }
  }

  connect();

  return {
    async publish(event) {
      const payload = JSON.stringify(event);
      if (Buffer.byteLength(payload) > MAX_PAYLOAD) throw new Error('chat event too large');
      await db.raw('select pg_notify(?, ?)', [channel, payload]);
    },
    subscribe: reg.subscribe,
    close() {
      closed = true;
      clearTimeout(timer);
      if (client) { client.end().catch(() => {}); client = null; }
    },
    count: reg.count,
  };
}

module.exports = { createMemoryBus, createPgBus, MAX_PAYLOAD };
