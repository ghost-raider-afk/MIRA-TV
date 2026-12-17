import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { createDevicePublicRouter } from '../src/api/device/public-routes.js';
import { createActivationCredentials, tokenHash } from '../src/services/device-session-service.js';

const DAY_MS = 86_400_000;

for (const [configuredDays, expectedDays] of [[365, 30], [30, 30], [14, 14]]) {
  for (const method of ['GET', 'POST']) {
    test(`TV activation ${method} uses matching DB and cookie TTL for ${configuredDays} days`, async () => {
      const credentials = createActivationCredentials();
      const config = {
        sessionSecret: 'test-only-session-secret'.repeat(2),
        deviceActivationMaxAttempts: 10,
        deviceActivationWindowMinutes: 15,
        deviceActivationLimiterMaxEntries: 1000,
        deviceSessionTtlDays: configuredDays,
        secureCookies: false
      };
      let createdSession;
      const store = {
        async transaction(callback) { return callback(this); },
        async getDeviceActivationForPoll(id, hash) {
          assert.equal(id, credentials.id);
          assert.equal(hash, tokenHash(credentials.pollSecret));
          return {
            id,
            status: 'approved',
            approved_screen_id: 17,
            expires_at: new Date(Date.now() + 60_000).toISOString()
          };
        },
        async getScreen() { return { id: 17, name: 'Test TV', active: true }; },
        async bindDevice() { return { id: 23 }; },
        async createDeviceSession(session) { createdSession = session; },
        async markDeviceActivationConsumed() { return true; },
        async getActiveDeviceSessionByHash(hash) {
          assert.equal(hash, createdSession.tokenHash);
          return { device_id: 23, screen_id: 17, screen_name: 'Test TV' };
        }
      };
      const app = express();
      app.use('/api/device', createDevicePublicRouter({ store, config }));
      const server = createServer(app);
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      try {
        const base = `http://127.0.0.1:${server.address().port}/api/device/activations/${credentials.id}`;
        const before = Date.now();
        const response = method === 'GET'
          ? await fetch(`${base}/status`, { headers: { 'x-device-activation-secret': credentials.pollSecret } })
          : await fetch(`${base}/complete`, {
            method: 'POST',
            body: new URLSearchParams({ poll_secret: credentials.pollSecret }),
            redirect: 'manual'
          });
        const after = Date.now();
        assert.equal(response.status, method === 'GET' ? 200 : 303);
        assert.ok(createdSession);
        const expiresAt = Date.parse(createdSession.expiresAt);
        assert.ok(expiresAt >= before + expectedDays * DAY_MS);
        assert.ok(expiresAt <= after + expectedDays * DAY_MS);
        assert.match(response.headers.get('set-cookie') || '', new RegExp(`Max-Age=${expectedDays * 86400}(?:;|$)`));
        if (method === 'GET') assert.equal((await response.json()).status, 'authorized');
        else assert.equal(response.headers.get('location'), '/player');
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
}
