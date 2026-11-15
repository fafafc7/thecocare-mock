const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OpenCommandQueue } = require('../open_queue');
const { EventStore } = require('../event_store');

test('offline event timestamp and idempotency survive backend restart', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-events-'));
  try {
    const filename = path.join(directory, 'events.json');
    let store = new EventStore(filename);
    const event = {
      hardwareIdentifier: 'TCC26-0069010', compartmentNumber: 2,
      eventType: 'opened', occurredAt: '2026-11-14T01:00:00.123456Z',
      operationId: '2026-11-14T01:00:00.123456Z/2/opened'
    };
    assert.equal(store.record(event).duplicate, false);
    store = new EventStore(filename);
    assert.equal(store.record(event).duplicate, true);
    assert.equal(store.events.length, 1);
    assert.equal(store.events[0].occurredAt, event.occurredAt);
    assert.throws(() => store.record({ ...event, compartmentNumber: 3 }), /Conflicting/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('durable lease survives restart and TTL until acknowledgement', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-queue-'));
  try {
    let now = 1000;
    const options = { now: () => now, storagePath: path.join(directory, 'queue.json') };
    let queue = new OpenCommandQueue(options);
    queue.enqueue(1);
    queue.enqueue(2);
    const first = queue.lease();
    assert.deepEqual(queue.lease(), first);
    now += 400000;
    queue = new OpenCommandQueue(options);
    assert.deepEqual(queue.lease(), first);
    assert.equal(queue.acknowledge(first.requestedAt + 1, 'executed'), false);
    assert.equal(queue.acknowledge(first.requestedAt, 'interrupted'), true);
    assert.equal(queue.size(), 0);
    queue = new OpenCommandQueue(options);
    assert.equal(queue.lastResult.result, 'interrupted');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('persistence failure preserves in-memory queue and rejects the operation', () => {
  const queue = new OpenCommandQueue({ now: () => 1000 });
  queue.enqueue(1);
  queue.persist = () => { throw new Error('disk full'); };
  assert.throws(() => queue.enqueue(2), /disk full/);
  assert.equal(queue.items.length, 1);
  assert.throws(() => queue.lease(), /disk full/);
  assert.equal(queue.items[0].delivered, undefined);
});

test('HTTP rapid requests, lost response, ACK replay and device isolation', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-http-'));
  process.env.OPEN_QUEUE_DIR = directory;
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const hardwareIdentifier = 'TCC26-0069010';
  async function post(route, body) {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function snapshot(extra = {}) {
    return (await post('/api/device-rpc', {
      action: 'sync-snapshot', hardwareIdentifier, deviceApiKey: '0'.repeat(64),
      reliableOpenQueue: true, ...extra
    })).data;
  }
  try {
    for (const compartment of [1, 2, 3, 4, 2]) {
      await post('/api/mock/open', { compartment, hardwareIdentifier });
    }
    const getQueue = async hw => {
      const response = await fetch(base + '/api/mock/open?hardwareIdentifier=' + encodeURIComponent(hw));
      assert.equal(response.status, 200);
      return response.json();
    };
    let state = await getQueue(hardwareIdentifier);
    assert.deepEqual(state.queue.map(item => item.compartment), [1, 2, 3, 4, 2]);
    assert.deepEqual(state.queue.map(item => item.delivered), [false, false, false, false, false]);
    const preview = await snapshot({ previewOpenQueue: true });
    assert.equal(preview.pending_open_compartment, 1);
    state = await getQueue(hardwareIdentifier);
    assert.deepEqual(state.queue.map(item => item.delivered), [false, false, false, false, false]);
    assert.equal((await snapshot({ hardwareIdentifier: 'TCC26-0000001' })).pending_open_compartment, -1);
    const first = await snapshot();
    assert.equal(first.pending_open_compartment, 1);
    state = await getQueue(hardwareIdentifier);
    assert.deepEqual(state.queue.map(item => item.delivered), [true, false, false, false, false]);
    await snapshot({
      previewOpenQueue: true, openCommandAck: first.pending_open_requested_at,
      openCommandResult: 'executed'
    });
    assert.equal((await getQueue(hardwareIdentifier)).queue_depth, 5);
    assert.equal((await snapshot()).pending_open_requested_at, first.pending_open_requested_at);
    const ack = { openCommandAck: first.pending_open_requested_at, openCommandResult: 'executed' };
    const second = await snapshot(ack);
    assert.equal(second.pending_open_compartment, 2);
    assert.equal((await snapshot(ack)).pending_open_requested_at, second.pending_open_requested_at);
    const third = await snapshot({
      openCommandAck: second.pending_open_requested_at, openCommandResult: 'executed'
    });
    assert.equal(third.pending_open_compartment, 3);
    const fourth = await snapshot({
      openCommandAck: third.pending_open_requested_at, openCommandResult: 'executed'
    });
    assert.equal(fourth.pending_open_compartment, 4);
    const fifth = await snapshot({
      openCommandAck: fourth.pending_open_requested_at, openCommandResult: 'executed'
    });
    assert.equal(fifth.pending_open_compartment, 2);
    assert.equal((await snapshot({
      openCommandAck: fifth.pending_open_requested_at, openCommandResult: 'executed'
    })).pending_open_compartment, -1);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
