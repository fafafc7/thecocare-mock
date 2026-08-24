# TheCoCare device-rpc Mock 服务器

复刻 TheCoCare 后端 API 的 mock 服务器，用于 TheCoCare 正式后端被墙时测试 ESP32 HTTPS 链路。

## 本地运行

```bash
cd mock-server
npm install
node server.js        # 默认端口 3000
```

测试：
```bash
# 健康检查
curl http://localhost:3000/

# sync-snapshot（API key 必须是 64 位 hex）
curl -X POST http://localhost:3000/api/device-rpc \
  -H "Content-Type: application/json" \
  -d '{"action":"sync-snapshot","hardwareIdentifier":"TCC26-0069010","deviceApiKey":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","windowHours":48}'
```

## 部署到 Render（免费 + 自动 HTTPS）

### 前提
1. 一个 GitHub 账号（免费注册）
2. 一个 Render 账号（注册时用 GitHub 登录，**无需信用卡**）

### 步骤

**1. 把 mock-server 推到 GitHub**
```bash
cd d:\esp32\thecocare_box\mock-server
git init
git add .
git commit -m "TheCoCare mock server"
git remote add origin https://github.com/<你的用户名>/thecocare-mock.git
git push -u origin main
```
> 或者直接手动在 GitHub 网页上传这 3 个文件：`server.js`、`package.json`、`README.md`

**2. 在 Render 创建 Web Service**
1. 打开 https://dashboard.render.com → 登录
2. 点 **New +** → **Web Service**
3. 连接你的 GitHub 仓库（选 thecocare-mock）
4. 填配置：
   - **Name**: `thecocare-mock`（随便）
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
   - **Instance Type**: Free（免费）
5. 点 **Create Web Service**
6. 等几分钟，它会自动构建并给一个地址：`https://thecocare-mock.onrender.com`

**3. 验证部署**
```bash
curl https://thecocare-mock.onrender.com/api/device-rpc \
  -H "Content-Type: application/json" \
  -d '{"action":"otp","hardwareIdentifier":"TCC26-0069010","deviceApiKey":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}'
```
应返回 `{"data":{"code":"482913",...}}`

> ⚠️ **国内访问测试**：用手机 4G 浏览器打开 `https://thecocare-mock.onrender.com/`，能看到 `{"status":"ok"...}` 说明国内可达。连不上就换国内云（腾讯云/阿里云轻量服务器）。

## 改 ESP32 配置

在 thecocare_box 项目，改 `main/Kconfig.projbuild` 或 `menuconfig`：

```
CONFIG_TCC_HTTPS_HOST = https://thecocare-mock.onrender.com
CONFIG_TCC_API_PATH = /api/device-rpc
```

重新编译烧录，ESP32 就会连 mock 服务器测试。

## mock 能做什么 / 不能做什么

| 能做 | 说明 |
|------|------|
| ✅ 测试 HTTPS 链路 | ESP32 ↔ 云端 HTTPS 通信是否通 |
| ✅ 测试 6 种 action | otp/sync-snapshot/record-event/reset/sim-removed/due-events |
| ✅ 测试 JSON 解析 | ESP32 是否正确解析附录 A 格式响应 |
| ✅ 测试错误处理 | 422 校验失败、未知 action |
| ✅ 模拟事件 | 修改 `handleSyncSnapshot` 里的 events 数组 |

| 不能做 | 说明 |
|--------|------|
| ❌ 真实配对/身份 | 不存设备凭据，只校验格式 |
| ❌ 真实事件调度 | 不管理隔仓事件，返回固定假数据 |
| ❌ 远程开仓真实请求 | pending_open_compartment 是写死的 |

## 注入故障（测试固件容错）

想测 ESP32 断网/错误处理，可以临时改 server.js 返回 503：
```javascript
// 在分发之前加：
// if (process.env.FAIL === '1') return res.status(503).json({ error: 'unavailable' });
```
然后 `FAIL=1 node server.js` 启动。
