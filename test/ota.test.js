const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { installOtaRoutes, imageHash } = require('../ota');

function image(project, marker = true) {
  const signedBytes = Buffer.alloc(320);
  signedBytes[0] = 0xe9;
  signedBytes[1] = 1;
  signedBytes.writeUInt16LE(9, 12);
  signedBytes[23] = 1;
  signedBytes.writeUInt32LE(272, 28);
  signedBytes.writeUInt32LE(0xabcd5432, 32);
  signedBytes.write(project, 80);
  if (marker) signedBytes.write('TCC_REMOTE_OTA_V1', 288);
  return Buffer.concat([signedBytes, createHash('sha256').update(signedBytes).digest()]);
}

test('validates the main ESP32-S3 image, digest and OTA capability marker', () => {
  const main = image('thecocare_box');
  assert.equal(imageHash(main), main.subarray(-32).toString('hex'));
  assert.equal(imageHash(image('tcc_lab')), null);
  assert.equal(imageHash(image('thecocare_box', false)), null);
  main[150] ^= 1;
  assert.equal(imageHash(main), null);
});

test('OTA upload, authenticated Range download and durable device result', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-ota-'));
  const hardware = 'TCC26-0069010', adminKey = 'a'.repeat(64), deviceKey = 'b'.repeat(64);
  const opts = { directory, hardware, adminKey, deviceKey };
  const app = express();
  app.use(express.json());
  installOtaRoutes(app, opts);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const admin = { authorization: 'Bearer ' + adminKey, 'x-ota-hardware': hardware };
  const device = { 'x-ota-device-key': deviceKey, 'x-ota-hardware': hardware,
                   'x-ota-protocol': 'TCC_REMOTE_OTA_V1' };
  const request = (url, headers, method = 'GET', body) => fetch(base + url, { headers, method, body });
  const poll = (data = {}, headers = device) => request('/api/device-ota/sync',
    { ...headers, 'content-type': 'application/json' }, 'POST', JSON.stringify(data));
  const upload = (bin, headers = admin) => request('/api/mock/ota',
    { ...headers, 'content-type': 'application/octet-stream' }, 'POST', bin);

  assert.equal((await upload(image('thecocare_box'), device)).status, 401);
  assert.equal((await poll({}, admin)).status, 401);
  assert.equal((await poll({}, { ...device, 'x-ota-hardware': 'TCC26-0000000' })).status, 403);
  assert.deepEqual(await (await poll()).json(), { command: null });
  assert.equal((await upload(image('tcc_lab'))).status, 422);

  const bin = image('thecocare_box');
  const queued = await upload(bin);
  assert.equal(queued.status, 202);
  const { job } = await queued.json();
  assert.equal(job.status, 'queued');
  assert.equal((await upload(bin)).status, 409);
  const { command } = await (await poll()).json();
  assert.deepEqual(command, { id: job.id, sha256: imageHash(bin) });
  const url = '/api/device-ota/image/' + command.sha256 + '.bin';
  assert.equal((await request(url, admin)).status, 401);
  const partial = await request(url, { ...device, Range: 'bytes=64-' });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 64-351/352');
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bin.subarray(64));

  await poll({ id: job.id, status: 'in_progress' });
  assert.equal((await (await request('/api/mock/ota', admin)).json()).job.status, 'in_progress');
  await poll({ id: 'f'.repeat(32), status: 'succeeded' });
  assert.equal((await (await request('/api/mock/ota', admin)).json()).job.status, 'in_progress');
  assert.deepEqual(await (await poll({ id: job.id, status: 'succeeded' })).json(), { command: null });
  await poll({ id: job.id, status: 'in_progress' });
  assert.equal((await (await request('/api/mock/ota', admin)).json()).job.status, 'succeeded');
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'ota-main', 'job.json'))).status, 'succeeded');
  assert.equal((await request(url, device)).status, 404);
});
