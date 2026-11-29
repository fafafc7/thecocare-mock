# TheCoCare device-rpc Mock 服务器

## ESP32 远程固件升级

在 Render 服务的 Environment 中配置两个独立的 64 位小写十六进制密钥。

- `MOCK_OTA_ADMIN_KEY` 填在演示控制台的「OTA 管理密钥」。
- `MOCK_OTA_DEVICE_KEY` 对应首次 USB 烧录时 ESP32 主工程配置的 OTA device key。设备保存到 NVS，后续 OTA 发布镜像的这个配置留空。
- `MOCK_OTA_HARDWARE_ID` 可选，默认使用演示设备标识。

设备需要先烧入支持远程 OTA 的主工程，并启用应用回滚。以后在演示控制台选中支持同一远程 OTA 协议的主工程 `thecocare_box.bin`，输入管理密钥，点「下发升级」。后台验证 ESP32-S3 应用类型和镜像校验摘要。设备收到指令后，经鉴权下载对应镜像，重启确认后回报结果。独立 lab、合并烧录镜像和没有远程 OTA 支持的旧固件会被拒绝。

固件和升级状态存放在 `OPEN_QUEUE_DIR/ota-main`。Render 临时文件系统在重启或重新部署时可能清除这些数据，有持久磁盘时把 `OPEN_QUEUE_DIR` 指向挂载目录。台架上可重新上传待升级固件。待执行指令保留 24 小时，同一设备同时只接收一条指令。

本地新增演示日程：页面选择设备标识、仓号、北京时间和英文事项后添加，设备的 `sync-snapshot` 返回该设备最多10条日程，空列表不再生成固定C03。可清除该设备的全部日程。此功能只用于屏幕显示演示，不会自动提醒或开仓。日程保存在 `OPEN_QUEUE_DIR` 下，使用Render临时文件系统时重启或重新部署可能丢失，持久性需要配置和验证；此说明不代表线上已更新。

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
curl http://localhost:3000/health

# 演示控制台（浏览器打开遥控页面，见下）
# 浏览器访问 http://localhost:3000/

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

> ⚠️ **国内访问测试**：用手机 4G 访问 `https://thecocare-mock.onrender.com/health`，能看到 `{"status":"ok"...}` 说明国内可达。连不上就换国内云（腾讯云/阿里云轻量服务器）。

## 演示控制台（网页遥控远程开仓）

mock 同时托管一个**网页遥控台**（`public/index.html`，同源托管免 CORS）：

- 本地：浏览器打开 `http://localhost:3000/`
- 云端：部署后打开 `https://thecocare-mock.onrender.com/`（手机 4G 可访问）

页面功能：下发开仓指令（全开 0 / 指定隔仓 1~14 / 清除 -1）、实时显示后端待领取指令与 5 分钟倒计时、模拟一次 `sync-snapshot` 看设备轮询视角、模拟按键 `record-event` 上报。

> 演示闭环链路：网页 → `POST /api/mock/open`（写指令进 mock）→ 真机每 ~10s 轮询 `sync-snapshot` 读到 `pending_open_compartment` → 执行继电器（GPIO4/2/1/3）。
> mock 只记录指令、**不返回设备执行回执**，设备动作需观察真机继电器/串口日志；指令 5 分钟未领取自动清除。
> ⚠️ 页面**公开无鉴权**，仅演示/联调用，勿指向生产后继续暴露。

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
| ✅ 网页遥控台 | 托管演示控制台，浏览器远程下发开仓指令 |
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
