import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeviceSessionRotationMiddleware } from '../src/middleware/device-session-rotation.js';
import { tokenHash, deviceSessionRotationDue } from '../src/services/device-session-service.js';

const config = { sessionSecret: 'test-only-session-secret', deviceSessionTtlDays: 30, secureCookies: false };

test('TV middleware renews successive generations without changing the registered device', async () => {
  const sessions = new Map();
  const byId = new Map();
  const deviceId = 41;
  const seedToken = 'test-initial-session';
  const root = { session_id: 'root', device_id: deviceId, expires_at: new Date(Date.now() + 86400000).toISOString(), parent_session_id: null, revoked: false };
  sessions.set(tokenHash(seedToken), root);
  byId.set(root.session_id, root);
  let rotations = 0;
  let confirmations = 0;
  const store = {
    async getRotatableDeviceSessionByHash(hash) {
      const row = sessions.get(hash);
      return row && !row.revoked && Date.parse(row.expires_at) > Date.now() ? { ...row } : null;
    },
    async confirmDeviceSessionRotation(id, parentId, device) {
      const child = byId.get(id), parent = byId.get(parentId);
      assert.equal(device, deviceId);
      assert.equal(child.parent_session_id, parentId);
      if (parent.revoked) return false;
      parent.revoked = true;
      confirmations++;
      return true;
    },
    async transaction(callback) {
      return callback({ async beginOrResumeDeviceSessionRotation({ parentSessionId, deviceId: device, candidateSessionId, candidateTokenHash, expiresAt }) {
        assert.equal(device, deviceId);
        assert.equal(byId.get(parentSessionId).revoked, false);
        const existing = [...byId.values()].find(s => s.parent_session_id === parentSessionId && !s.revoked);
        if (existing) return existing;
        const row = { session_id: candidateSessionId, device_id: device, expires_at: expiresAt, parent_session_id: parentSessionId, revoked: false };
        byId.set(candidateSessionId, row);
        sessions.set(candidateTokenHash, row);
        rotations++;
        return row;
      } });
    }
  };
  const middleware = createDeviceSessionRotationMiddleware({ store, config });
  async function request(token) {
    let cookie = null, called = 0;
    await middleware({ headers: { cookie: 'mira_tv_device_session=' + encodeURIComponent(token) } },
      { setHeader(name, value) {
        assert.equal(name, 'Set-Cookie');
        cookie = value;
      } },
      error => {
        if (error)throw error;
        called++;
      });
    assert.equal(called, 1);
    return cookie ? decodeURIComponent(cookie.split(';')[0].split('=')[1]) : null;
  }

  let token = seedToken;
  for (let i = 0; i < 3; i++) {
    const predecessor = sessions.get(tokenHash(token));
    assert.equal(deviceSessionRotationDue(predecessor, config), true);
    const successor = await request(token);
    assert.ok(successor, 'each due generation must issue its successor');
    assert.equal(await request(token), successor, 'a repeated parent request resumes the same rotation');
    assert.equal(predecessor.revoked, false, 'parent stays valid until successor is observed');
    assert.equal(await request(successor), null, 'fresh successor confirms without another rotation');
    assert.equal(predecessor.revoked, true);
    assert.equal(await request(successor), null, 'confirmation remains idempotent');
    assert.equal(await request(token), null, 'retired token must not receive a cookie');
    const current = sessions.get(tokenHash(successor));
    assert.equal(current.device_id, deviceId);
    assert.equal(current.revoked, false);
    assert.equal(deviceSessionRotationDue(current, config), false);
    token = successor;
    current.expires_at = new Date(Date.now() + 86400000).toISOString();
  }
  assert.equal(rotations, 3);
  assert.equal(confirmations, 3);
  assert.equal([...byId.values()].filter(s => !s.revoked).length, 1);
  // Expiry must not silently authorize an invalid credential.
  sessions.get(tokenHash(token)).expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal(await request(token), null);
  assert.equal(rotations, 3);
});
