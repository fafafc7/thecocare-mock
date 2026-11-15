const fs = require('node:fs');
const path = require('node:path');

class OpenCommandQueue {
  constructor({ maxSize = 16, ttlMs = 5 * 60 * 1000, now = Date.now, storagePath = null } = {}) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.now = now;
    this.storagePath = storagePath;
    this.items = [];
    this.lastRequestedAt = null;
    this.lastResult = null;
    if (storagePath && fs.existsSync(storagePath)) {
      const record = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      if (record.version !== 1 || !Array.isArray(record.items) ||
          record.items.length > maxSize ||
          !(record.lastRequestedAt === null || Number.isSafeInteger(record.lastRequestedAt)) ||
          record.items.some((item, i) =>
            !Number.isInteger(item.compartment) || item.compartment < 0 || item.compartment > 14 ||
            !Number.isSafeInteger(item.requestedAt) ||
            (item.delivered !== undefined && typeof item.delivered !== 'boolean') ||
            (i > 0 && item.requestedAt <= record.items[i - 1].requestedAt)) ||
          (record.items.length && record.lastRequestedAt < record.items.at(-1).requestedAt)) {
        throw new Error('Invalid persisted open queue');
      }
      this.items = record.items;
      this.lastRequestedAt = record.lastRequestedAt;
      this.lastResult = record.lastResult || null;
    }
  }

  persist() {
    if (!this.storagePath) return;
    fs.mkdirSync(path.dirname(this.storagePath), { recursive: true });
    const temporary = this.storagePath + '.tmp';
    const fd = fs.openSync(temporary, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify({
        version: 1, items: this.items,
        lastRequestedAt: this.lastRequestedAt, lastResult: this.lastResult
      }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, this.storagePath);
  }

  update(change) {
    const before = JSON.stringify([this.items, this.lastRequestedAt, this.lastResult]);
    try {
      const result = change();
      this.persist();
      return result;
    } catch (error) {
      [this.items, this.lastRequestedAt, this.lastResult] = JSON.parse(before);
      throw error;
    }
  }

  purgeExpired() {
    const cutoff = this.now() - this.ttlMs;
    if (this.items.some(item => !item.delivered && item.requestedAt < cutoff)) {
      this.update(() => {
        this.items = this.items.filter(item => item.delivered || item.requestedAt >= cutoff);
      });
    }
  }

  enqueue(compartment) {
    if (!Number.isInteger(compartment) || compartment < 0 || compartment > 14) return false;
    this.purgeExpired();
    if (this.items.length >= this.maxSize) return false;
    return this.update(() => {
      const now = this.now();
      const requestedAt = this.lastRequestedAt === null ? now : Math.max(now, this.lastRequestedAt + 1);
      this.lastRequestedAt = requestedAt;
      this.items.push({ compartment, requestedAt });
      return true;
    });
  }

  take() {
    this.purgeExpired();
    if (!this.items.length) return null;
    return this.update(() => {
      const { compartment, requestedAt } = this.items.shift();
      return { compartment, requestedAt };
    });
  }

  peek() {
    this.purgeExpired();
    const item = this.items[0];
    return item ? { compartment: item.compartment, requestedAt: item.requestedAt } : null;
  }

  list() {
    this.purgeExpired();
    return this.items.map(item => ({
      compartment: item.compartment,
      requested_at: new Date(item.requestedAt).toISOString(),
      delivered: item.delivered === true,
    }));
  }

  lease() {
    this.purgeExpired();
    if (this.items.length && !this.items[0].delivered) {
      this.update(() => { this.items[0].delivered = true; });
    }
    return this.peek();
  }

  acknowledge(requestedAt, result) {
    const head = this.items[0];
    if (!head || !head.delivered || head.requestedAt !== requestedAt ||
        !['executed', 'failed', 'interrupted'].includes(result)) return false;
    return this.update(() => {
      this.lastResult = { ...this.items.shift(), result, completedAt: this.now() };
      return true;
    });
  }

  clear() {
    this.update(() => { this.items.length = 0; });
  }

  size() {
    this.purgeExpired();
    return this.items.length;
  }
}

module.exports = { OpenCommandQueue };
