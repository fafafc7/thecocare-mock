const fs = require('node:fs');
const path = require('node:path');

class EventStore {
  constructor(filename) {
    this.filename = filename;
    this.events = [];
    if (fs.existsSync(filename)) {
      const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (record.version !== 1 || !Array.isArray(record.events)) {
        throw new Error('Invalid persisted event history');
      }
      this.events = record.events;
    }
  }

  record(event) {
    if (event.operationId) {
      const previous = this.events.find(entry =>
        entry.hardwareIdentifier === event.hardwareIdentifier &&
        entry.operationId === event.operationId);
      if (previous) {
        if (previous.compartmentNumber !== event.compartmentNumber ||
            previous.eventType !== event.eventType || previous.occurredAt !== event.occurredAt) {
          throw new Error('Conflicting operation identifier');
        }
        return { recorded: true, duplicate: true };
      }
    }
    const events = [...this.events, { ...event, receivedAt: new Date().toISOString() }];
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const temporary = this.filename + '.tmp';
    const fd = fs.openSync(temporary, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 1, events }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, this.filename);
    this.events = events;
    return { recorded: true, duplicate: false };
  }
}

module.exports = { EventStore };
