/*
 * TheCoCare device-rpc Mock 服务器
 *
 * 复刻技术文档附录 A 的 API 契约：
 *   POST /api/device-rpc
 *   请求: { action, hardwareIdentifier, deviceApiKey, ... }
 *   响应: 200 {data} / 422|401|503 {error}
 *
 * 用途：TheCoCare 正式后端被墙时，用本 mock 测试 ESP32 HTTPS 链路。
 *
 * 运行：node server.js（默认端口 3000）
 * 部署：Render/Railway 自动 HTTPS
 */

const path = require('path');
const express = require('express');
const { OpenCommandQueue } = require('./open_queue');
const { EventStore } = require('./event_store');
const app = express();

// 解析 JSON body
app.use(express.json());

// 静态托管演示控制台（同源，免 CORS）— public/index.html
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

/* ============ 校验规则（复刻附录 A.6） ============ */
const HW_ID_RE = /^TCC[0-9]{2}-[0-9]{7}$/;       // 设备标识符
const API_KEY_RE = /^[0-9a-fA-F]{64}$/;          // API 密钥
const EVENT_TYPES = ['opened', 'snoozed', 'skipped'];

function validate(req) {
  const { action, hardwareIdentifier, deviceApiKey } = req.body || {};

  // 必填字段
  if (!action || typeof action !== 'string') return 'missing action';
  if (!hardwareIdentifier || !HW_ID_RE.test(hardwareIdentifier)) {
    return 'invalid hardwareIdentifier';
  }
  if (!deviceApiKey || !API_KEY_RE.test(deviceApiKey)) {
    return 'invalid deviceApiKey';
  }

  // 各 action 特有参数
  if (action === 'record-event') {
    const { compartmentNumber, eventType } = req.body;
    if (!Number.isInteger(compartmentNumber) || compartmentNumber < 1 || compartmentNumber > 14) {
      return 'invalid compartmentNumber';
    }
    if (!EVENT_TYPES.includes(eventType)) {
      return 'invalid eventType';
    }
    if (req.body.occurredAt !== undefined &&
        (typeof req.body.occurredAt !== 'string' || !Number.isFinite(Date.parse(req.body.occurredAt)))) {
      return 'invalid occurredAt';
    }
    if (req.body.operationId !== undefined &&
        (typeof req.body.operationId !== 'string' || !req.body.operationId.length || req.body.operationId.length > 128)) {
      return 'invalid operationId';
    }
  }
  if (action === 'sync-snapshot') {
    const { windowHours } = req.body;
    if (windowHours !== undefined && (!Number.isInteger(windowHours) || windowHours < 1 || windowHours > 168)) {
      return 'invalid windowHours';
    }
  }

  return null; // 校验通过
}

/* ============ 各 action 的响应（复刻附录 A） ============ */

function handleOtp() {
  return {
    code: '482913',
    valid_for_seconds: 287,
    box_paired: false
  };
}

/* ============ 远程开仓指令（模拟真实后端下发，测试用） ============ */
const queues = new Map();
const defaultHardware = process.env.MOCK_HARDWARE_ID || 'TCC26-0069010';
const queueDirectory = process.env.OPEN_QUEUE_DIR || path.join(__dirname, 'data');
let eventStore;
function openQueue(hardware) {
  if (!HW_ID_RE.test(hardware)) throw new Error('invalid hardware identifier');
  if (!queues.has(hardware)) {
    queues.set(hardware, new OpenCommandQueue({
      maxSize: 16, storagePath: path.join(queueDirectory, hardware + '.json')
    }));
  }
  return queues.get(hardware);
}

function handleSyncSnapshot(req) {
  const queue = openQueue(req.body.hardwareIdentifier);
  const reliable = req.body.reliableOpenQueue === true;
  const preview = req.body.previewOpenQueue === true;
  if (!preview && reliable && typeof req.body.openCommandAck === 'string') {
    const acknowledgedAt = Date.parse(req.body.openCommandAck);
    queue.acknowledge(acknowledgedAt, req.body.openCommandResult);
  }
  /* New firmware confirms durable outcomes. Legacy clients retain FIFO take. */
  const pendingOpen = preview ? queue.peek() : reliable ? queue.lease() : queue.take();
  return {
    hardware_identifier: req.body.hardwareIdentifier,
    box_paired: true,
    synced_at: new Date().toISOString(),
    // 远程开仓指令从 /api/mock/open 动态读取（模拟真实后端下发）
    pending_open_compartment: pendingOpen ? pendingOpen.compartment : -1,
    pending_open_requested_at: pendingOpen
      ? new Date(pendingOpen.requestedAt).toISOString()
      : null,
    events: [
      {
        event_id: 'evt_mock_0001',
        compartment_number: 3,
        item_summary: 'Morning tablets',
        scheduled_at: new Date(Date.now() + 3600 * 1000).toISOString(), // 1小时后
        status: 'scheduled',
        snooze_count: 0,
        snoozed_until: null
      },
      {
        event_id: 'evt_mock_0002',
        compartment_number: 7,
        item_summary: 'Evening vitamins',
        scheduled_at: new Date(Date.now() + 8 * 3600 * 1000).toISOString(), // 8小时后
        status: 'scheduled',
        snooze_count: 0,
        snoozed_until: null
      }
    ]
  };
}

function handleRecordEvent(req) {
  // 记录到日志（方便调试）
  console.log(`[record-event] comp=${req.body.compartmentNumber} type=${req.body.eventType}`);
  if (!eventStore) eventStore = new EventStore(path.join(queueDirectory, 'events.json'));
  return eventStore.record({
    hardwareIdentifier: req.body.hardwareIdentifier,
    compartmentNumber: req.body.compartmentNumber,
    eventType: req.body.eventType,
    occurredAt: req.body.occurredAt || null,
    operationId: req.body.operationId || null,
  });
}

function handleReset() {
  return { acknowledged: true };
}

function handleSimRemoved() {
  return { acknowledged: true };
}

function handleDueEvents() {
  return {
    events: [
      {
        event_id: 'evt_mock_0001',
        compartment_number: 3,
        item_summary: 'Morning tablets',
        scheduled_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        status: 'scheduled',
        snooze_count: 0,
        snoozed_until: null
      }
    ]
  };
}

/* ============ 主路由 ============ */

app.post('/api/device-rpc', (req, res) => {
  console.log(`[request] ${new Date().toISOString()} action=${req.body?.action} hw=${req.body?.hardwareIdentifier}`);

  // 1. 校验
  const err = validate(req);
  if (err) {
    console.log(`  → 422 ${err}`);
    return res.status(422).json({ error: 'TheCoCare Box request could not be completed.' });
  }

  // 2. 分发
  const action = req.body.action;
  let data;
  switch (action) {
    case 'otp':          data = handleOtp(); break;
    case 'sync-snapshot': data = handleSyncSnapshot(req); break;
    case 'record-event':  data = handleRecordEvent(req); break;
    case 'reset':         data = handleReset(); break;
    case 'sim-removed':   data = handleSimRemoved(); break;
    case 'due-events':    data = handleDueEvents(); break;
    default:
      console.log(`  → 422 unknown action: ${action}`);
      return res.status(422).json({ error: 'TheCoCare Box request could not be completed.' });
  }

  // 3. 成功返回
  console.log(`  → 200 ${action}`);
  res.status(200).json({ data });
});

/* ============ 指令控制接口（测试远程开仓，模拟后端下发） ============ */
app.post('/api/mock/open', (req, res) => {
  const hardware = req.body?.hardwareIdentifier || defaultHardware;
  if (!HW_ID_RE.test(hardware)) return res.status(400).json({ error: 'invalid hardwareIdentifier' });
  const mockOpenQueue = openQueue(hardware);
  const comp = req.body?.compartment;
  if (!Number.isInteger(comp) || comp < -1 || comp > 14) {
    return res.status(400).json({ error: 'compartment must be -1..14' });
  }
  if (comp === -1) {
    mockOpenQueue.clear();
    console.log('[mock-open] queue cleared');
    return res.json({ pending_open_compartment: -1, queue_depth: 0 });
  }
  if (!mockOpenQueue.enqueue(comp)) {
    return res.status(409).json({ error: 'open command queue is full' });
  }
  console.log(`[mock-open] compartment=${comp} queued depth=${mockOpenQueue.size()}`);
  res.json({
    pending_open_compartment: comp,
    queue_depth: mockOpenQueue.size(),
  });
});

app.get('/api/mock/open', (req, res) => {
  const hardware = req.query.hardwareIdentifier || defaultHardware;
  if (!HW_ID_RE.test(hardware)) return res.status(400).json({ error: 'invalid hardwareIdentifier' });
  const mockOpenQueue = openQueue(hardware);
  const pendingOpen = mockOpenQueue.peek();
  res.json({
    pending_open_compartment: pendingOpen ? pendingOpen.compartment : -1,
    requested_at: pendingOpen
      ? new Date(pendingOpen.requestedAt).toISOString()
      : null,
    queue_depth: mockOpenQueue.size(),
    last_result: mockOpenQueue.lastResult,
    queue: mockOpenQueue.list(),
  });
});

/* 健康检查（根路径 '/' 由 public/index.html 演示控制台接管） */
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'thecocare-mock' });
});

app.use((error, req, res, next) => {
  console.error('[storage/request failure]', error.message);
  res.status(503).json({ error: 'Request could not be persisted or processed.' });
});

if (require.main === module) app.listen(PORT, () => {
  console.log(`TheCoCare mock server running on port ${PORT}`);
});
module.exports = app;
