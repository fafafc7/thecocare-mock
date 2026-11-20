const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('per-device schedules flow to snapshots and survive a server restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-schedule-'));
  process.env.OPEN_QUEUE_DIR = dir;
  const app = require('../server');
  let server;
  async function start() {
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  let base = await start();
  const hw = 'TCC26-0069010', other = 'TCC26-0000001';
  async function request(route, method = 'GET', body) {
    const response = await fetch(base + route, {method, headers: {'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});
    return {status: response.status, data: await response.json()};
  }
  async function snapshot(id) {
    return request('/api/device-rpc', 'POST', { action: 'sync-snapshot', hardwareIdentifier: id,
      deviceApiKey: '0'.repeat(64), previewOpenQueue: true });
  }
  try {
    assert.deepEqual((await snapshot(hw)).data.data.events, []);
    const when = new Date(Date.now() + 3600000).toISOString();
    const entry = {hardwareIdentifier: hw, compartment: 4, summary: 'Evening tablets', scheduledAt: when};
    assert.equal((await request('/api/mock/schedule', 'POST', entry)).status, 200);
    assert.equal((await request('/api/mock/schedule', 'POST', {...entry, summary: '中文'})).status, 400);
    assert.equal((await request('/api/mock/schedule', 'POST', {...entry, scheduledAt: '2026-02-30T10:00:00.000Z'})).status, 400);
    let events = (await snapshot(hw)).data.data.events;
    assert.equal(events.length, 1); assert.equal(events[0].compartment_number, 4);
    assert.equal(events[0].scheduled_at, when); assert.equal(events[0].item_summary, entry.summary);
    assert.deepEqual((await snapshot(other)).data.data.events, []);
    for (let i = 0; i < 9; i++) {
      assert.equal((await request('/api/mock/schedule', 'POST', {...entry, summary: '\\'.repeat(63)})).status, 200);
    }
    assert.equal((await request('/api/mock/schedule', 'POST', entry)).status, 409);
    const full = await snapshot(hw);
    assert.ok(Buffer.byteLength(JSON.stringify(full.data)) < 4096);
    await stop(); base = await start();
    assert.equal((await snapshot(hw)).data.data.events.length, 10);
    assert.equal((await request('/api/mock/schedule?hardwareIdentifier=' + hw, 'DELETE')).status, 200);
    assert.deepEqual((await snapshot(hw)).data.data.events, []);
  } finally {
    await stop();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
