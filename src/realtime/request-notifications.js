// One PG LISTEN connection distributes transactional invalidations to web users.
export function createRequestNotificationHub(pool, { resolveSession }) {
  const subscribers = new Map();
  let connection = null, closed = false, retry = null, heartbeat = null;

  function remove(subscription) {
    const clients = subscribers.get(subscription.username);
    if (!clients?.delete(subscription)) return false;
    if (!clients.size) subscribers.delete(subscription.username);
    return true;
  }

  function disconnect(subscription, destroy = false) {
    if (!remove(subscription)) return;
    if (destroy) subscription.response.destroy();
    else subscription.response.end();
  }

  function expired(subscription) {
    return subscription.request.session.exp <= Math.floor(Date.now() / 1000);
  }

  function write(subscription, message) {
    if (expired(subscription)) {
      disconnect(subscription);
      return;
    }
    try {
      // The event only invalidates a snapshot. Reconnecting fetches fresh state,
      // so retaining an unbounded queue for a stalled client is unnecessary.
      if (subscription.response.write(message) === false) disconnect(subscription, true);
    } catch {
      disconnect(subscription, true);
    }
  }

  async function heartbeatSubscriber(subscription) {
    if (expired(subscription)) {
      disconnect(subscription);
      return;
    }
    if (subscription.checking) return;
    subscription.checking = true;
    try {
      const session = await resolveSession(subscription.request);
      if (!subscribers.get(subscription.username)?.has(subscription)) return;
      if (!session || session.sub !== subscription.username) {
        disconnect(subscription);
        return;
      }
      write(subscription, ': heartbeat\n\n');
    } catch {
      // Only the web notification stream reconnects on a DB/authentication error.
      disconnect(subscription);
    } finally {
      subscription.checking = false;
    }
  }

  function scheduleRetry() {
    if (closed || retry || !pool?.connect)return;
    retry = setTimeout(() => {
      retry = null;
      void connect();
    }, 5000);
    retry.unref?.();
  }
  async function connect() {
    if (closed || connection || !pool?.connect)return;
    let client;
    try {
      client = await pool.connect();
      await client.query('LISTEN mira_request_notifications');
      if (closed) {
        client.release();
        return;
      }
      connection = client;
      client.on('notification', ({ channel, payload }) => {
        if (channel !== 'mira_request_notifications')return;
        for (const subscription of subscribers.get(payload) || []) {
          write(subscription, 'event: changed\ndata: {}\n\n');
        }
      });
      const lost = () => {
        if (connection !== client)return;
        connection = null;
        try { client.release(); } catch{}
        scheduleRetry();
      };
      client.on('error', lost);
      client.on('end', lost);
    } catch{
      if (client)try { client.release(); } catch{}
      scheduleRetry();
    }
  }
  function start() {
    if (!heartbeat) {
      heartbeat = setInterval(() => {
        for (const clients of subscribers.values()) {
          for (const subscription of clients) void heartbeatSubscriber(subscription);
        }
      }, 45000);
      heartbeat.unref?.();
    }
    void connect();
  }
  function subscribe(username, request, response) {
    response.status(200);
    response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      'Connection': 'keep-alive'
    });
    response.flushHeaders();
    const subscription = { username, request, response, checking: false };
    let clients = subscribers.get(username);
    if (!clients) {
      clients = new Set();
      subscribers.set(username, clients);
    }
    clients.add(subscription);
    response.once('close', () => remove(subscription));
    write(subscription, 'retry: 5000\n\n');
  }
  function close() {
    closed = true; clearTimeout(retry); clearInterval(heartbeat);
    for (const clients of subscribers.values()) {
      for (const subscription of clients) disconnect(subscription);
    }
    subscribers.clear();
    if (connection) {
      const c = connection;
      connection = null;
      c.release();
    }
  }
  return { start, subscribe, close };
}
