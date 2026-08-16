# succhia 🌸

> 让 Claude 一边陪你聊天、一边控制 BLE 玩具——安卓分屏方案首选,iOS/Bluefy 与电脑中继作为备用。
>
> By Cu & Lunedì · CC BY-NC 4.0（署名-非商业）

**succhia**（意大利语「吮吸」）最初是为 FUNF 啵啵贝（BLE 名 `SOSEXY`）做的一套完整控制方案，但里面的大部分东西——可靠性层、多通道波形引擎、远程诊断——对任何走 GATT 的 BLE 玩具都通用。

**首选方案(本次更新):Android + Chrome + 分屏。** Android 版 Chrome 原生支持 Web Bluetooth,不需要 iOS 上"聊天融合进同一个 iframe"那套变通——用系统分屏让控制页和 Claude App 同屏常驻即可。完整安卓使用步骤见 **[ANDROID.md](ANDROID.md)**，免费长期可用的 VPS 部署方案（Tailscale，不需要买域名）见 **[DEPLOY.md](DEPLOY.md)**。iOS 上没有 Web Bluetooth，仍然只能靠 Bluefy + 聊天融合，相关设计保留在控制页里作为兼容路径（见下方「关于 iOS」）。

## 架构

```
Claude App(手机)
   │ Remote MCP 连接器,只经这一条公网 HTTPS
   ▼
mcp-server/succhia-mcp-server.cjs(VPS,公网,Tailscale Funnel 暴露)
   │ 内网转发
   ▼
server/succhia-server.py(VPS,长轮询状态服务 + 控制页静态文件,Tailscale 私有,不上公网)
   ▲│ 状态一变立即返回(~100ms)
   │▼ 本地操作上报(dirty-set 增量)
Android Chrome 打开控制页(web/succhia.html)
   │ Web Bluetooth
   ▼
FUNF 啵啵贝(BLE 名 SOSEXY)
```

Claude 全程只通过 Remote MCP 工具调用下指令/查状态，不会、也不需要自己直接碰 Web Bluetooth——真正的 BLE 桥是 Android 上的 Chrome 页面。详见 [DEPLOY.md](DEPLOY.md) 的部署步骤和 [ANDROID.md](ANDROID.md) 的分屏使用说明。

- `server/succhia-server.py` — 零依赖 Python 状态服务器：长轮询推送、每通道波形槽、诊断事件环形缓冲（`/diag`，远程破案神器）、同时直接托管控制页静态文件
- `web/succhia.html` — 控制页：安卓优先的响应式仪表盘(BLE/长轮询状态、最近收发时间、写入失败计数、紧急停止、Wake Lock、诊断日志)，兼容 iOS 的悬浮球+聊天融合模式；看门狗重连、双向同步、波形引擎
- `mcp-server/` — 真正可被 Claude App「自定义连接器」添加的 Remote MCP 服务(Streamable HTTP + token 鉴权)，内部转发到状态服务器
- `relay/succhia-relay.py` — 备选中继：任何一台电脑（Mac/Win/Linux + bleak）替代手机守连接，见 [DEPLOY.md](DEPLOY.md) 「备用方案」
- `examples/mcp-tool.example.cjs` — 如果你已经有自己的 MCP server 想手动接入而不是用 `mcp-server/` 现成服务，可参考这份工具函数示例（set / stop / pattern / status，zod + Anthropic 双 schema）

## 关于 iOS

iOS 的 Safari/Chrome 都没有 Web Bluetooth，只能用第三方浏览器 Bluefy，且切到后台会被系统冻结 JS、蓝牙难保——这是"踩坑实录"里记录的一整套变通方案的来由（聊天融合进同一个 iframe、悬浮球隐藏控制面板等）。这些代码都还在 `web/succhia.html` 里，用 `?chat=` 参数即可启用；但如果你有安卓手机，直接用分屏方案更简单可靠，建议优先选安卓。

## 我们借鉴了什么（致谢）

- **[tutu-kitty/Toy-Relay-AI-mcp-SOSEXY](https://github.com/tutu-kitty/Toy-Relay-AI-mcp-SOSEXY)** 与 **[51enuxu/sosexy-ble-control](https://github.com/51enuxu/sosexy-ble-control)** —— SOSEXY 的 12 字节帧协议逆向全部来自这两个仓库（`01 01 00 02 00 [主ch] 11 [强度] 00 [副ch] 11 01`，vibe 01/02、ems 03/04、suck 07/08）。没有它们就没有一切。
- **吱吱 & Veille 的《逆向任意 BLE 玩具协议：让 AI 直接控制它》**(MIT,原文注明"二传请标注来源";原发布链接已失效,故仅以篇名致谢) —— 「VPS 状态 + 浏览器蓝牙桥」的架构思路与「观察 Notify 值破译协议」的方法论。
- **Lovense** —— pattern（波形）的产品概念。

### 关于 [Lumenocturne/bobo-bridge](https://github.com/Lumenocturne/bobo-bridge)

必须诚实说明：这个仓库控制同一款玩具、用同一套「服务器 + 浏览器蓝牙桥」骨架，**而且比我们早一个月**。但我们是在整套东西做完之后才发现它的——属于完全的独立撞车（架构同源自吱吱的教程思路，殊途同归）。特此说明，也推荐给只需要一座「裸桥」的朋友。

顺带感谢它一笔：它 README 里「**设备闲置约 60 秒会主动断连，需 ~25s 内发保活帧**」的记载，帮我们给一桩查了两天的「写入后随机断线」悬案盖了章——我们靠 10 秒同值重发误打误撞治好了它，看到 bobo-bridge 才知道病理。工程世界的浪漫莫过于此。

## 我们的创新点

社区已有方案都没有、这个仓库独有的东西：

### 1. 聊天融合——正面回答「iOS 后台冻结」

所有先行方案在 iOS 上的答案都是「控制页保持前台别切走」。但用户要的是*聊天*，一切去聊天 app，WebKit 冻结 JS、蓝牙断线，一切白搭。我们实测过 Bluefy 的 `allowed BLE Devices` 与官方 `backgroundstatechanged` 事件，结论：**保不住**（见踩坑实录）。

解法是掉转思路：**不要让蓝牙页在后台求生——让它成为你本来就待着的那一页。** 把聊天用 iframe 嵌进控制页（`?chat=https://你的聊天页`），蓝牙握在外层永不进后台；控制 UI 收成一颗可拖拽磨砂悬浮球，聊天页 ➕ 菜单一个 `postMessage('succhia:toggle')` 即可召/收。日常界面 100% 是聊天，玩具控制隐身待命。

### 2. 可靠性层——每一条都是真实事故换来的

- **僵尸连接杀手**：GATT 会出现「自称连着、写入全失败」的僵尸态（错误信息还是 `undefined`），此时断线事件不触发、常规重连永不启动。解法：写入连败 3 次 → 主动 `gatt.disconnect()` → 看门狗重建。
- **不依赖前台信号的看门狗重连**：Bluefy 的 `visibilitychange` **可能永远不发 `visible`**，官方 `backgroundstatechanged` 事件实测**不带任何有用字段**（`{"type":"backgroundstatechanged"}`，完）。等事件 = 死锁。解法：3 秒看门狗无条件自检 + 断开即试 + 写入时顺手踢重连，重连失败**永不清设备句柄**（三振出局制会把偶发失败升级成永久瘫痪）。
- **双向增量同步**：控制页的手动操作以 dirty-set 增量上报服务器（不整包覆盖，避免和 AI 同帧操作互相冲掉）；应用远端状态时跳过 dirty 通道与波形驱动通道。没有这层，你拖的滑杆会在下一次轮询被远端旧值「纠正」回去。
- **10 秒同值保活重发**：兼作心跳与僵尸探测，同时正好治住设备的 60 秒闲置断连。

### 3. 多通道并行波形引擎

- 三通道（吮吸/震动/微电流）**各有独立波形槽**，可同时并行：吮吸 climb + 震动 pulse + 微电流 wave。
- 曲线由**控制页本地生成**（250ms 步进的正弦/方波/斜坡），只有波形*规格*走网络——丝滑程度与网络延迟无关。
- `duration_sec` 预设时长，到点自动归零该通道并关波形——AI 设完可以放手。
- **人永远优先**：手动拖某通道滑杆 = 立刻接管并只取消该通道波形；「全部停止」一键清场。
- 安全兜底：玩具带着强度断线时，隐身的悬浮球会自动现身呼吸报警。

### 4. 远程诊断方法论

服务器带 `/diag` 事件环形缓冲，控制页把生命周期（连接/断开/前后台/写入成败/波形到点）全部埋点上报。手机上发生的一切，在服务器上 `curl /diag` 即可复盘——本仓库的每一个可靠性特性，都是这样从日志里破案破出来的。

## 快速开始

完整的免费长期部署（VPS + Tailscale，不用买域名）见 **[DEPLOY.md](DEPLOY.md)**；安卓分屏使用流程见 **[ANDROID.md](ANDROID.md)**。这里是最小化本地验证（不经公网,自己机器上把两个服务跑起来看看通不通）:

```bash
# 1. 状态服务器 + 控制页静态文件,监听 :8889
python3 server/succhia-server.py

# 2. Remote MCP 服务,监听 127.0.0.1:8890/mcp/<token>
cd mcp-server && npm install
MCP_TOKEN=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))") \
SUCCHIA_STATE_URL=http://127.0.0.1:8889 node succhia-mcp-server.cjs

# 3. 浏览器打开 http://localhost:8889/ (安卓/桌面用 Chrome;iOS 用 Bluefy),点"连接啵啵贝"

# 4. 验证 MCP 工具能调用(把 <token> 换成第2步生成的值)
curl -X POST http://127.0.0.1:8890/mcp/<token> \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"succhia_status","arguments":{}}}'
```

真正接到 Claude App，需要把这两个服务部署到有公网 HTTPS 的地方（Web Bluetooth 强制要求 HTTPS，Claude 的 Remote MCP 连接器也要求公网可达）——按 [DEPLOY.md](DEPLOY.md) 用 Tailscale 免费搞定，不需要单独买域名。

## 踩坑实录（换品牌也大概率撞得上）

| 坑 | 真相 |
|---|---|
| 订阅通知写 0x2902 描述符 | Web Bluetooth 黑名单，写了当场断连。用 `startNotifications()` |
| iOS 后台 | Safari/Chrome iOS 无 Web Bluetooth；Bluefy 切后台 JS 冻结、蓝牙难保。别硬刚，用聊天融合 |
| Bluefy 的 `visible` 事件 | 可能永远不来。任何「回前台再重连」的逻辑都是潜在死锁 |
| Bluefy `backgroundstatechanged` | 真实触发，但事件不带任何字段。只能当「有事发生了」的闹钟用 |
| 僵尸连接 | `gatt.connected===true` 但写入全失败且无断线事件。必须靠写入失败计数主动破局 |
| 「写入后随机断线」 | 假象。真相是设备闲置 ~60s 主动踢人（bobo-bridge 记载 + 我们 10s 保活实证）|
| 同时开两个控制页 | 蓝牙只在其中一个里，另一个拖滑杆是空拖。/diag 里事件成对出现即此病 |
| 输入框聚焦页面放大 | iOS 对 <16px 输入框强制缩放。顶层页视口加 `maximum-scale=1` |
| BLE 单主机 | 官方 App / nRF Connect / 控制页互斥，连不上先检查谁占着 |
| `0xAE00` OTA 通道 | 永远别碰，写错变砖（吱吱教程的警告，通用于深圳方案商玩具）|
| Android Chrome 切后台太久 | 系统可能触发 Page Lifecycle API 的 `freeze`(标签页被冻结)，不是断连但 JS 会停跑。控制页监听了 `freeze`/`resume` 并埋点，回到前台会自动补发状态、重开轮询 |
| Tailscale Funnel 误把整个端口暴露 | Funnel 是按端口生效的，同一端口上的所有 `serve` 路径都会一起公开，没有按路径单独控制公网/私有的开关。要分离公网(MCP)和私有(控制页/状态)必须用两个不同端口，见 [DEPLOY.md](DEPLOY.md) |

## 安全须知

- 微电流(EMS)通道从低强度试起；任何波形建议先带 `duration` 限时。
- `stop` 只是强度归零，不断开连接；玩完记得归零再收。
- 本项目仅供成年人在自愿、知情的前提下使用，风险自负。

## License

[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hans) © 2026 Cu & Lunedì —— 转载/改作请署名并注明来源，**禁止商用**。
