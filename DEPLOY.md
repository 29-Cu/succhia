# 部署方案:Tailscale(免域名,长期稳定,推荐)

不用买域名、不用管证书续期。原理:

- 你的 VPS 加入你已经在用的 Tailscale 账号(手机、电脑都已登录同一个)。
- **控制页 + 状态服务(succhia-server.py)只挂在 tailnet 内网** —— 只有你自己 Tailscale 里的设备能访问,外人在公网上完全看不到、连不上,这是本方案比"随便找个域名开公网"更安全的地方。
- **只有 MCP 工具端点(succhia-mcp-server.cjs)需要挂公网**,因为 Claude 的服务器要能主动调用它。这一个端口用 Tailscale Funnel 单独开放,并用随机 token 保护。
- 域名形如 `你的机器名.你的tailnet名.ts.net`,证书由 Tailscale 自动签发续期(基于 Let's Encrypt),只要不重命名设备/离开 tailnet 就不会变,不需要手动维护。

架构:

```
Claude App(公网)
   │ HTTPS + token,只走这一条
   ▼
:8443  Tailscale Funnel(公网可达) ──▶ 127.0.0.1:8890  succhia-mcp-server.cjs
                                              │ 内网 HTTP
                                              ▼
                                      127.0.0.1:8889  succhia-server.py(状态+控制页静态文件)
                                              ▲
   │ HTTPS,仅 tailnet 内可达                  │ 长轮询
:443   Tailscale Serve(私有,不对公网) ────────┘
   ▲
   │ 手机 Tailscale 已连接(后台 VPN)
Android Chrome 打开 https://你的机器名.你的tailnet名.ts.net/
```

## 0. 前提

- VPS:任意能装 systemd 的 Linux(Ubuntu/Debian 最省心),有公网 IP。
- VPS 上装好 `python3`(自带即可,succhia-server.py 零依赖)和 `node >= 18.17` + `npm`。
- 手机、电脑已经用同一个账号登录 Tailscale ——按你说的,这一步你已经有了。

```bash
# 装 node(如果 VPS 上还没有,Debian/Ubuntu 示例,按需换成你发行版的方式)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # 应 >= 18.17
```

## 1. VPS 加入 Tailscale

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

命令会打印一个登录链接,在手机/电脑浏览器里打开,用你已有的 Tailscale 账号确认——这台 VPS 就加入了和手机同一个 tailnet。

```bash
tailscale status   # 确认能看到你的手机、电脑也在列表里
```

### 打开 HTTPS 证书 + Funnel(一次性,在 Tailscale 后台)

1. 打开 <https://login.tailscale.com/admin/dns>,把 **HTTPS Certificates** 开关打开(免费个人账号也有)。
2. 在 VPS 上先试跑一次:
   ```bash
   sudo tailscale funnel 8443 on
   ```
   如果提示需要到后台启用 Funnel,命令会打印一个链接,打开确认一下(免费账号同样支持,只是需要手动点一次)。看到类似输出:
   ```
   Available on the internet:
   https://你的机器名.你的tailnet名.ts.net:8443/
   ```
   **把这行里的域名(`你的机器名.你的tailnet名.ts.net`,不带 `https://` 和端口)记下来**,后面反复要用,下文记作 `TS_HOST`。
3. 先关掉这个临时测试,后面按正式配置重新开:
   ```bash
   sudo tailscale funnel 8443 off
   ```

## 2. 部署代码

```bash
# 在 VPS 上,选个目录
git clone https://github.com/29-Cu/succhia.git
cd succhia/mcp-server
npm install

# 生成一个随机 token,给 MCP 端点当"密码"(写进 URL 路径,别泄露给不信任的人)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
# 把输出记下来,下文记作 MCP_TOKEN
```

## 3. systemd 常驻两个服务

`/etc/systemd/system/succhia-state.service`:

```ini
[Unit]
Description=succhia state server
After=network.target

[Service]
Type=simple
WorkingDirectory=/root/succhia/server
ExecStart=/usr/bin/python3 /root/succhia/server/succhia-server.py
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/succhia-mcp.service`(把 `TS_HOST` / `MCP_TOKEN` 换成你自己的值,`MCP_BEARER` 可选,见第 5 节):

```ini
[Unit]
Description=succhia remote MCP server
After=network.target succhia-state.service
Requires=succhia-state.service

[Service]
Type=simple
WorkingDirectory=/root/succhia/mcp-server
Environment=SUCCHIA_STATE_URL=http://127.0.0.1:8889
Environment=MCP_PORT=8890
Environment=MCP_TOKEN=把你生成的token填这里
Environment=MCP_ALLOWED_HOSTS=TS_HOST
ExecStart=/usr/bin/node /root/succhia/mcp-server/succhia-mcp-server.cjs
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
```

（路径按你实际克隆的位置改;不想用 root 跑就建个专用用户,两个服务同理。)

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now succhia-state succhia-mcp
sudo systemctl status succhia-state succhia-mcp   # 都应是 active (running)
```

## 4. 配置 Tailscale serve / funnel

```bash
# 443:控制页 + 状态服务,只在 tailnet 内可见(不加 funnel!)
sudo tailscale serve --bg --https=443 http://127.0.0.1:8889

# 8443:MCP 服务后端先挂上……
sudo tailscale serve --bg --https=8443 http://127.0.0.1:8890
# ……再单独把 8443 这个端口开放到公网(443 保持私有,只有这一个口对外)
sudo tailscale funnel --bg 8443 on
```

检查:

```bash
tailscale serve status
tailscale funnel status
```

应该看到 443 只标注为 tailnet 内的 serve,8443 标注为 Funnel(公网)。**如果 443 那行也出现了 Funnel 字样,说明控制页被意外暴露到公网了,执行 `sudo tailscale funnel 443 off` 关掉。**

最终两个地址(`TS_HOST` 替换成你第 1 步记下的域名):

- 控制页(私有,仅 tailnet 内,安卓手机要开着 Tailscale 才能打开):
  `https://TS_HOST/`
- MCP 工具端点(公网,给 Claude App 用):
  `https://TS_HOST:8443/mcp/你的MCP_TOKEN`

浏览器测试(在已连 Tailscale 的手机/电脑上):

```bash
curl https://TS_HOST/status
curl -X POST https://TS_HOST:8443/mcp/你的MCP_TOKEN \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## 5. （可选但建议)再加一层 Bearer token

Claude 的自定义连接器支持在"Request headers"里加 `Authorization: Bearer xxx`(目前是逐步放量的 beta 功能,不一定人人可见)。如果你的 Claude App 里能看到这个选项:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

把结果加进 systemd 单元的 `Environment=MCP_BEARER=xxx`,`sudo systemctl restart succhia-mcp`,然后在 Claude 连接器的 Request headers 里填 `Authorization: Bearer xxx`(注意 `Bearer ` 后有个空格)。

如果你的 Claude App 版本还没有 Request headers 这个入口,不加也可以——URL 路径里 24 字节随机 token 本身已经足够难猜,只是防护层数少一层,后续这个功能出来了再回来加。

## 6. 在 Claude App 里添加连接器

1. Claude App → 设置 → **Connectors**(连接器)→ 点 **+** → **Add custom connector**。
2. URL 填 `https://TS_HOST:8443/mcp/你的MCP_TOKEN`。
3. 如果第 5 步配置了 Bearer,在 Advanced settings / Request headers 里填 `Authorization: Bearer 你的MCP_BEARER`。
4. 保存。之后在对话里点输入框左下角 **+** → **Connectors**,把这个连接器打开,succhia 的四个工具(`succhia_status` / `succhia_set` / `succhia_pattern` / `succhia_stop`)就能被调用了。

具体的安卓端使用流程(分屏、连蓝牙、测试顺序)见 [ANDROID.md](ANDROID.md)。

## 7. 更新代码

```bash
cd /root/succhia && git pull
cd mcp-server && npm install   # 依赖有变化时
sudo systemctl restart succhia-state succhia-mcp
```

`tailscale serve` / `tailscale funnel` 的配置会持久化在 tailscaled 的状态里,重启系统、重启 tailscaled 都不用重新配一遍;只有改端口/改后端地址才需要重新执行第 4 步的命令。

## 8. 备用方案:电脑蓝牙中继(仍保留)

如果哪天不想用手机守连接,可以用一台电脑(装了 Tailscale、加入同一个 tailnet)跑 `relay/succhia-relay.py` 代替 Android Chrome 做蓝牙桥:

```bash
pip install bleak
SUCCHIA_SERVER=https://TS_HOST python3 relay/succhia-relay.py
```

因为状态服务现在是 tailnet 内网限定,这台电脑必须也在同一个 tailnet 里(装 Tailscale 登录同账号)才能访问 `TS_HOST`。电脑蓝牙打开、玩具开机、电脑别休眠(锁屏没关系),Ctrl+C 退出会自动把玩具归零。这条路径不需要 Android 分屏,但也失去了"边聊边控制"的即时性,仅作两台设备都不方便时的后备。

## 安全要点小结

- 控制页 + 状态服务 = tailnet 私有,不会出现在公网,只有你自己的 Tailscale 设备能连。
- MCP 端点 = 公网可达,但需要 URL 里的随机 token(+ 可选 Bearer),不知道 token 的人拿到 URL 也进不去。
- 泄露了 token 想撤销:改 systemd 里的 `MCP_TOKEN`,`systemctl restart succhia-mcp`,旧 token 立刻失效;记得同步更新 Claude App 连接器里的 URL。
