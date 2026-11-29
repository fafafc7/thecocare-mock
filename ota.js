const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const KEY = /^[0-9a-f]{64}$/;
const ID = /^[0-9a-f]{32}$/;
const SLOT_SIZE = 0x3e0000;
const JOB_TTL = 24 * 60 * 60 * 1000;

function imageHash(image) {
  // ESP32-S3 app image header, followed by a segment header and esp_app_desc_t.
  if (!Buffer.isBuffer(image) || image.length < 320 || image.length > SLOT_SIZE ||
      image[0] !== 0xe9 || image[1] < 1 || image[1] > 16 ||
      image.readUInt16LE(12) !== 9 || image[23] !== 1 ||
      image.readUInt32LE(28) < 256 || image.readUInt32LE(32) !== 0xabcd5432 ||
      image.subarray(80, 112).toString('latin1').split('\0', 1)[0] !== 'thecocare_box') return null;

  let offset = 24;
  for (let i = 0; i < image[1]; i++) {
    if (offset + 8 > image.length) return null;
    offset += 8 + image.readUInt32LE(offset + 4);
  }
  if (offset > image.length) return null;
  const hashOffset = Math.ceil((offset + 1) / 16) * 16;
  if (hashOffset + 32 !== image.length ||
      !image.subarray(0, hashOffset).includes(Buffer.from('TCC_REMOTE_OTA_V1\0'))) return null;
  const hash = crypto.createHash('sha256').update(image.subarray(0, hashOffset)).digest();
  return hash.equals(image.subarray(hashOffset)) ? hash.toString('hex') : null;
}

function matches(input, key) {
  return typeof input === 'string' && KEY.test(input) &&
    crypto.timingSafeEqual(Buffer.from(input, 'hex'), Buffer.from(key, 'hex'));
}

function installOtaRoutes(app, { directory, hardware, adminKey, deviceKey }) {
  const configured = KEY.test(adminKey || '') && KEY.test(deviceKey || '') &&
    adminKey !== deviceKey && /^TCC[0-9]{2}-[0-9]{7}$/.test(hardware);
  const dir = path.resolve(directory, 'ota-main');
  const jobFile = path.join(dir, 'job.json');
  const firmwareFile = sha => path.join(dir, sha + '.bin');
  function readJob() {
    if (!fs.existsSync(jobFile)) return null;
    const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
    if (job.hardware !== hardware) return null;
    if (active(job) && Date.now() - Date.parse(job.created_at) >= JOB_TTL)
      return { ...job, status: 'expired' };
    return job;
  }
  function active(job) {
    return job && (job.status === 'queued' || job.status === 'in_progress');
  }
  function writeAtomic(filename, data) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filename + '.tmp', data);
    fs.renameSync(filename + '.tmp', filename);
  }
  function authorize(role) {
    return (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      if (!configured) return res.status(503).json({ error: 'Render 尚未配置 OTA 密钥' });
      const admin = role === 'admin';
      const key = admin ? req.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
                        : req.get('x-ota-device-key');
      if (!matches(key, admin ? adminKey : deviceKey))
        return res.status(401).json({ error: 'OTA 鉴权失败' });
      if (req.get('x-ota-hardware') !== hardware)
        return res.status(403).json({ error: '该设备未启用 OTA' });
      if (!admin && req.get('x-ota-protocol') !== 'TCC_REMOTE_OTA_V1') return res.sendStatus(422);
      next();
    };
  }
  const admin = authorize('admin');
  const device = authorize('device');
  app.get('/api/mock/ota', admin, (req, res) => res.json({ job: readJob() }));
  app.post('/api/mock/ota', admin, express.raw({ type: 'application/octet-stream', limit: SLOT_SIZE }),
    (req, res) => {
      const prior = readJob();
      if (active(prior)) return res.status(409).json({ error: '已有待执行的升级' });
      const sha = imageHash(req.body);
      if (!sha) return res.status(422).json({ error: '请选择主工程的 ESP32-S3 thecocare_box.bin' });
      const job = { id: crypto.randomBytes(16).toString('hex'), hardware, sha256: sha,
                    status: 'queued', created_at: new Date().toISOString() };
      writeAtomic(firmwareFile(sha), req.body);
      writeAtomic(jobFile, JSON.stringify(job));
      // A completed or expired job can no longer initiate a download.
      if (prior && prior.sha256 !== sha && KEY.test(prior.sha256)) {
        try { fs.unlinkSync(firmwareFile(prior.sha256)); }
        catch (err) { if (err.code !== 'ENOENT') console.warn('[ota] old image cleanup failed'); }
      }
      res.status(202).json({ job });
    });
  app.post('/api/device-ota/sync', device, (req, res) => {
    let job = readJob();
    const { id, status } = req.body || {};
    if (id !== undefined && (typeof id !== 'string' || !ID.test(id) ||
        !['in_progress', 'succeeded', 'failed'].includes(status)))
      return res.status(422).json({ error: 'Invalid OTA report' });
    if (active(job) && id === job.id && status !== job.status) {
      job = { ...job, status, updated_at: new Date().toISOString() };
      writeAtomic(jobFile, JSON.stringify(job));
    }
    res.json({ command: active(job) ? { id: job.id, sha256: job.sha256 } : null });
  });
  app.get('/api/device-ota/image/:sha.bin', device, (req, res, next) => {
    const job = readJob();
    if (!active(job) || req.params.sha !== job.sha256 || !KEY.test(job.sha256)) return res.sendStatus(404);
    res.type('application/octet-stream');
    res.sendFile(firmwareFile(job.sha256), err => { if (err) next(err); });
  });
}

module.exports = { installOtaRoutes, imageHash };
