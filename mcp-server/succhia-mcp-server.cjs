#!/usr/bin/env node
// succhia-mcp-server.cjs — 真正能被 Claude App「自定义连接器 / Remote MCP」发现的 MCP 服务。
// 只做一件事:把 succhia_set / succhia_stop / succhia_pattern / succhia_status 四个工具经
// Streamable HTTP 暴露出去,内部转发到 succhia-server.py 的 HTTP API(SUCCHIA_STATE_URL)。
//
// 链路: Claude App --(公网 HTTPS,本服务)--> 这里 --(127.0.0.1 内网)--> succhia-server.py(状态服务)
//       <--(局域网/Tailscale,私有)-- Android Chrome 控制页 --Web Bluetooth--> 玩具
//
// 鉴权: URL 路径带一段随机 token(MCP_TOKEN 环境变量),可选再叠加 Authorization: Bearer(MCP_BEARER)。
// 本进程只监听 127.0.0.1,不直接对公网开放 —— 对外暴露由 Tailscale Funnel 代理完成,见 ../DEPLOY.md。

const crypto = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createMcpExpressApp } = require('@modelcontextprotocol/sdk/server/express.js');

const STATE_URL = (process.env.SUCCHIA_STATE_URL || 'http://127.0.0.1:8889').replace(/\/+$/, '');
const PORT = parseInt(process.env.MCP_PORT || '8890', 10);
const TOKEN = process.env.MCP_TOKEN;
const BEARER = process.env.MCP_BEARER || '';
// hostHeaderValidation 是"端口无关"的,只比较主机名——这里统一去掉用户误填的端口号
const EXTRA_HOSTS = (process.env.MCP_ALLOWED_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean)
  .map(h => h.replace(/:\d+$/, ''));

if (!TOKEN) {
  console.error('缺少 MCP_TOKEN 环境变量。生成一个随机值:');
  console.error('  node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'hex\'))"');
  process.exit(1);
}
if (!EXTRA_HOSTS.length) {
  console.warn('[警告] 未设置 MCP_ALLOWED_HOSTS —— 通过 Tailscale Funnel 域名访问时,Host 头校验会拒绝请求。');
  console.warn('       部署到公网前请设置,例如: MCP_ALLOWED_HOSTS=你的机器名.你的tailnet.ts.net:8443');
}

function timingSafeEq(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function clamp(v) { return Math.max(0, Math.min(100, Math.round(Number(v)))); }

async function getStatus() {
  const r = await fetch(STATE_URL + '/status', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error('状态服务返回 ' + r.status);
  return r.json();
}

const CH_CN = { suck: '吮吸', vibe: '震动', ems: '微电流' };
const TYPE_CN = { wave: '波浪', pulse: '脉冲', climb: '攀升' };

function fmtState(s) {
  let out = '吮吸 ' + s.suck_intensity + '/100 · 震动 ' + s.vibe_intensity + '/100 · 微电流 ' + s.ems_intensity + '/100';
  const pats = s.patterns || {};
  const act = ['suck', 'vibe', 'ems'].filter(c => pats[c]);
  if (act.length) out += '\n在跑的波形:' + act.map(c => CH_CN[c] + '·' + TYPE_CN[pats[c].type] + (pats[c].duration ? '(' + pats[c].duration + 's限时)' : '')).join(' / ');
  return out;
}

function listeningNote(st) {
  if (st.page_listening) return '控制页面在线(刚刚还在轮询),指令会在 1 秒内送达设备。';
  if (st.page_last_poll_sec_ago == null) return '⚠️ 控制页面目前没在轮询——可能还没在 Android Chrome 里打开控制页连接设备。指令已存好,页面一连上就会生效。';
  return '⚠️ 页面最后一次轮询是 ' + Math.round(st.page_last_poll_sec_ago) + ' 秒前,现在可能已断开(检查分屏里的 Chrome 是否还在前台、有没有被系统杀掉)。指令已存好,页面重连后会生效。';
}

async function postSet(body) {
  const r = await fetch(STATE_URL + '/set', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(4000)
  });
  return r.json();
}

function buildServer() {
  const server = new McpServer({ name: 'succhia', version: '1.0.0' }, { capabilities: {} });

  const SET_DESC =
    '遥控啵啵贝(succhia,FUNF 吮吸震动玩具)。三个马达强度各 0-100:suck=吮吸,vibe=震动,ems=微电流。' +
    '只传想改的通道,没传的保持不变。前提:用户已经在 Android 手机 Chrome 里打开控制页并通过 Web Bluetooth 连上设备' +
    '(工具回执会告诉你控制页在不在线)。指令经 VPS 状态服务长轮询转发,约 1 秒内生效。';
  const PATTERN_DESC =
    '给啵啵贝某个通道开一段自动波形(类似 Lovense pattern):wave 波浪起伏/pulse 脉冲跳变/climb 慢慢攀升,可预设 duration_sec 到点自动归零。' +
    '三个通道各有独立波形槽、可同时并行(如吮吸 climb+震动 pulse),新调用只覆盖同通道的旧波形。' +
    'type=off 带 channel 只停该通道,不带 channel 全停。曲线由控制页面本地生成(250ms 步进),丝滑不吃网络。' +
    '用户手动拖某通道滑杆=立刻接管并取消该通道波形。前提同 succhia_set:控制页面要在线。';

  server.registerTool(
    'succhia_set',
    {
      title: 'Succhia · 设置强度',
      description: SET_DESC,
      inputSchema: {
        suck: z.number().int().min(0).max(100).optional().describe('吮吸强度 0-100(0=停)'),
        vibe: z.number().int().min(0).max(100).optional().describe('震动强度 0-100(0=停)'),
        ems: z.number().int().min(0).max(100).optional().describe('微电流强度 0-100(0=停)')
      }
    },
    async ({ suck, vibe, ems }) => {
      const payload = {};
      if (suck != null) payload.suck_intensity = clamp(suck);
      if (vibe != null) payload.vibe_intensity = clamp(vibe);
      if (ems != null) payload.ems_intensity = clamp(ems);
      if (!Object.keys(payload).length)
        return { content: [{ type: 'text', text: '什么都没设——至少给 suck/vibe/ems 里的一个强度值(0-100)。' }] };
      try {
        const d = await postSet(payload);
        if (!d.ok) return { content: [{ type: 'text', text: '设置失败:' + (d.error || '未知错误') }], isError: true };
        const st = await getStatus().catch(() => null);
        return { content: [{ type: 'text', text: '已设置:' + fmtState(d.state) + (st ? '\n' + listeningNote(st) : '') }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'succhia 状态服务没响应:' + e.message + '。检查 VPS 上 succhia-server.py 是否在跑。' }], isError: true };
      }
    }
  );

  server.registerTool(
    'succhia_stop',
    {
      title: 'Succhia · 全部停止',
      description: '立即把啵啵贝三个通道(吮吸/震动/微电流)全部归零停止(同时清掉波形)。不会断开 BLE 连接。',
      inputSchema: {}
    },
    async () => {
      try {
        const d = await postSet({ suck_intensity: 0, vibe_intensity: 0, ems_intensity: 0, patterns: { suck: null, vibe: null, ems: null } });
        if (!d.ok) return { content: [{ type: 'text', text: '停止指令下发失败:' + (d.error || '未知错误') }], isError: true };
        const st = await getStatus().catch(() => null);
        return { content: [{ type: 'text', text: '已全部归零。' + (st ? listeningNote(st) : '') }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'succhia 状态服务没响应:' + e.message + '。设备侧不受影响,控制页上的滑块和 emergency stop 按钮都能手动停。' }], isError: true };
      }
    }
  );

  server.registerTool(
    'succhia_pattern',
    {
      title: 'Succhia · 波形',
      description: PATTERN_DESC,
      inputSchema: {
        type: z.enum(['wave', 'pulse', 'climb', 'off']).describe('wave=波浪 pulse=脉冲 climb=攀升 off=关闭'),
        channel: z.enum(['suck', 'vibe', 'ems']).optional().describe('作用通道;三通道波形独立并行。off+channel=只停该通道,off 不带=全停'),
        high: z.number().int().min(0).max(100).optional().describe('峰值强度,默认 60'),
        low: z.number().int().min(0).max(100).optional().describe('谷值强度,默认 wave/pulse=high-45,climb=5'),
        period_sec: z.number().min(0.5).max(60).optional().describe('一个周期几秒,默认 wave 4/pulse 1.6/climb 8'),
        duration_sec: z.number().int().min(3).max(3600).optional().describe('持续几秒后自动归零并关波形;不传=一直跑到被手动接管/关闭')
      }
    },
    async ({ type, channel, high, low, period_sec, duration_sec }) => {
      try {
        if (type === 'off') {
          const body = channel ? { patterns: { [channel]: null } } : { patterns: { suck: null, vibe: null, ems: null } };
          const d0 = await postSet(body);
          if (!d0.ok) return { content: [{ type: 'text', text: '关闭波形失败:' + (d0.error || '未知错误') }], isError: true };
          return { content: [{ type: 'text', text: (channel ? CH_CN[channel] + '的波形已关' : '全部波形已关') + '(通道保持当前强度,想归零用 succhia_stop)。' }] };
        }
        if (!channel) return { content: [{ type: 'text', text: '开波形要指定 channel(suck/vibe/ems)。' }], isError: true };
        const defaults = { wave: 4, pulse: 1.6, climb: 8 };
        const h = clamp(high != null ? high : 60);
        const l = low != null ? Math.min(clamp(low), h) : (type === 'climb' ? 5 : Math.max(0, h - 45));
        const period = Math.round(1000 * Math.max(0.5, Math.min(60, Number(period_sec) || defaults[type])));
        const pattern = { type, high: h, low: l, period };
        if (duration_sec != null) pattern.duration = Math.max(3, Math.min(3600, Math.round(Number(duration_sec))));
        const d = await postSet({ patterns: { [channel]: pattern } });
        if (!d.ok) return { content: [{ type: 'text', text: '波形设置失败:' + (d.error || '未知错误') }], isError: true };
        const st = await getStatus().catch(() => null);
        return {
          content: [{
            type: 'text',
            text: '波形已开:' + CH_CN[channel] + ' · ' + TYPE_CN[pattern.type] + ' · ' + l + '↔' + h + ' · 周期 ' + (period / 1000) + 's' +
              (pattern.duration ? ' · ' + pattern.duration + 's 后自动归零' : '(不限时,记得收尾)') +
              (st ? '\n' + listeningNote(st) : '')
          }]
        };
      } catch (e) {
        return { content: [{ type: 'text', text: 'succhia 状态服务没响应:' + e.message + '。检查 VPS 上 succhia-server.py 是否在跑。' }], isError: true };
      }
    }
  );

  server.registerTool(
    'succhia_status',
    {
      title: 'Succhia · 状态',
      description: '查看啵啵贝当前设定强度,以及 Android 控制页面是否在线(在线=指令能送达设备)。建议每次操作前先调用一次。',
      inputSchema: {}
    },
    async () => {
      try {
        const st = await getStatus();
        return { content: [{ type: 'text', text: '当前设定:' + fmtState(st.state) + '\n' + listeningNote(st) }] };
      } catch (e) {
        return { content: [{ type: 'text', text: 'succhia 状态服务没响应:' + e.message + '。检查 VPS 上 succhia-server.py 是否在跑。' }], isError: true };
      }
    }
  );

  return server;
}

const app = createMcpExpressApp({
  host: '0.0.0.0', // 关闭「只认 127.0.0.1 Host 头」的默认限制,改用下面显式 allowedHosts 白名单(仅主机名,不带端口)
  allowedHosts: ['127.0.0.1', 'localhost', ...EXTRA_HOSTS]
});

function checkAuth(req, res, next) {
  if (!timingSafeEq(req.params.token || '', TOKEN)) {
    return res.status(404).json({ error: 'not found' }); // 不暴露"token 存在但错误"这种信息
  }
  if (BEARER) {
    const h = req.headers['authorization'] || '';
    if (!timingSafeEq(h, 'Bearer ' + BEARER)) return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

app.post('/mcp/:token', checkAuth, async (req, res) => {
  try {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => {
      transport.close();
      server.close();
    });
  } catch (e) {
    console.error('MCP 请求处理出错:', e);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  }
});
app.get('/mcp/:token', checkAuth, (_req, res) => {
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
});
app.delete('/mcp/:token', checkAuth, (_req, res) => {
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
});
// 本地探活,不挂 token —— 只在 127.0.0.1 可达,不经 Funnel 对外暴露
app.get('/healthz', (_req, res) => res.json({ ok: true, state_url: STATE_URL }));

app.listen(PORT, '127.0.0.1', () => {
  console.log(`succhia MCP server 监听 127.0.0.1:${PORT}`);
  console.log(`本地测试 MCP 端点: http://127.0.0.1:${PORT}/mcp/<MCP_TOKEN>`);
  console.log(`状态服务: ${STATE_URL}`);
  console.log('对外暴露请通过 Tailscale Funnel 代理,不要直接把这个端口开放到公网(见 ../DEPLOY.md)。');
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
