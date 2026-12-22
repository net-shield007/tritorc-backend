// A concurrency gate: run(fn) starts fn at once while fewer than `limit` calls are running, and otherwise queues it
// in order. Used to keep a burst of live-stream opens (every visitor's page reconnecting at the same moment) from
// taking every database connection and starving the rest of the site, which shares the same database.
function createGate(limit) {
  const max = Math.max(1, Number(limit) || 1);
  let running = 0;
  const queue = [];
  const next = () => {
    while (running < max && queue.length) {
      const { fn, resolve, reject } = queue.shift();
      running++;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; next(); });
    }
  };
  return {
    run(fn) { return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); }); },
    get running() { return running; },
    get waiting() { return queue.length; },
  };
}

module.exports = { createGate };
