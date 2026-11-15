const test = require('node:test');
const assert = require('node:assert/strict');

const { OpenCommandQueue } = require('../open_queue');

test('takes rapid open commands in FIFO order without overwriting', () => {
  let now = 1000;
  const queue = new OpenCommandQueue({ now: () => now });

  assert.equal(queue.enqueue(1), true);
  now += 1;
  assert.equal(queue.enqueue(2), true);
  now += 1;
  assert.equal(queue.enqueue(3), true);

  assert.deepEqual(queue.take(), { compartment: 1, requestedAt: 1000 });
  assert.deepEqual(queue.take(), { compartment: 2, requestedAt: 1001 });
  assert.deepEqual(queue.take(), { compartment: 3, requestedAt: 1002 });
  assert.equal(queue.take(), null);
});

test('assigns unique timestamps when commands arrive in the same millisecond', () => {
  const queue = new OpenCommandQueue({ now: () => 1000 });
  queue.enqueue(1);
  queue.enqueue(2);
  queue.enqueue(3);

  assert.equal(queue.take().requestedAt, 1000);
  assert.equal(queue.take().requestedAt, 1001);
  assert.equal(queue.take().requestedAt, 1002);
});

test('clear removes every pending command', () => {
  const queue = new OpenCommandQueue();
  queue.enqueue(1);
  queue.enqueue(2);
  queue.clear();

  assert.equal(queue.size(), 0);
  assert.equal(queue.peek(), null);
});

test('expired commands are discarded before delivery', () => {
  let now = 0;
  const queue = new OpenCommandQueue({ ttlMs: 300000, now: () => now });
  queue.enqueue(1);
  now = 300001;

  assert.equal(queue.take(), null);
  assert.equal(queue.size(), 0);
});

test('a full queue rejects a new command without overwriting old commands', () => {
  const queue = new OpenCommandQueue({ maxSize: 16 });
  for (let compartment = 0; compartment < 16; compartment += 1) {
    assert.equal(queue.enqueue(compartment % 15), true);
  }

  assert.equal(queue.enqueue(3), false);
  assert.equal(queue.size(), 16);
  assert.equal(queue.take().compartment, 0);
});
