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

const express = require('express');
const app = express();

// 解析 JSON body
app.use(express.json());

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

function handleSyncSnapshot(req) {
  return {
    hardware_identifier: req.body.hardwareIdentifier,
    box_paired: true,
    synced_at: new Date().toISOString(),
    // 模拟远程开仓：可改这里返回 1-14（指定隔仓）或 0（全开），-1/省略 = 无请求
    pending_open_compartment: -1,
    pending_open_requested_at: null,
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
  return { recorded: true };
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

/* 健康检查 */
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'thecocare-mock' });
});

app.listen(PORT, () => {
  console.log(`TheCoCare mock server running on port ${PORT}`);
});
