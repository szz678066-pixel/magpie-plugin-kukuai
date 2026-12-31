# magpie-plugin-kukuai

百度「库库AI」（Kuku AI，原名 GenFlow / GenFlow Pro，百度文库 + 百度网盘联合推出的通用 AI 办公智能体）的 Magpie 供应商插件。

- **Provider ID**：`kukuai`
- **官网 / 上游域名**：`https://kuku.baidu.com`（网页端工作台 `https://kuku.baidu.com/genflowpro`；`https://kukuai.cn` 为其品牌落地页，跳转 `/home`）
- **包名 / 仓库名**：`magpie-plugin-kukuai`
- **运行时依赖**：零第三方依赖，仅使用 Node / Bun 内置模块；适配 Bun（自带 `node:sqlite`、WebSocket）。

## 协议与鉴权

本插件为干净自研实现，协议来自官方公开前端资源与开源非 Magpie 反代/签到项目（`IKUNHEIHIE/kuku2api`、`L0NE-6/KukuAI-Daily`）的只读研究。

### 接口清单

| 功能 | 方法与路径 | 说明 |
| --- | --- | --- |
| 模型目录 | `GET /wenchain/genflowpro/model/list?channel=genfp&...` | 外层 `{status:{code:0}, data:{model_list, think_list, default_model_id, default_think_id}}`；实测无 Cookie 亦返回 HTTP 200 |
| 会话探测 | `POST /wenchain/genflowpro/clientmessage/list` | 空 JSON `{}`；未登录返回 `status.code=1000004`（HTTP 200） |
| 分配 ID | `POST /wenchain/genflow/idallochstr` | 请求 `{channel:"genfp", gen_type:3}`，返回 `chat_id` 与 `query_id` |
| 创建对话 | `POST /wenchain/genflowpro/sendmsg` | `sub_type:"chat_create"`，`data` 含 `model_name`、`model_display_name`、`think_mode`、`text`、`rich_input_params` 等 |
| 读取流式回复 | `POST /wenchain/genflowpro/sse/getchatcontent` | `text/event-stream`；增量事件 `TEXT_BLOCK_DELTA` / `THINKING_BLOCK_DELTA`（`data.delta`），结束 `TURN_DONE` / `FINISH` / `data:[DONE]` |
| 用户身份 | `GET /api/genflowpro/common/userreport` | 返回 `data.uk`、`data.bdstoken`；未登录 `errno=-6` |
| 积分余额 | `GET /bizapi/gfpro/getgfvipremain` | 未登录 `status.code=200001` |

### Cookie 与 STOKEN

- 必备 Cookie：`BDUSS`。同时强烈建议包含 `PTOKEN`（用于换发业务 STOKEN）或业务 `STOKEN`。
- 业务 STOKEN 换发：有 `PTOKEN` 时调用 `POST https://passport.baidu.com/v3/login/api/auth`（`tpl=genflowpro`，MD5 签名参数，桌面端 UA），从 `stoken_list.genflowpro` 获取；无 `PTOKEN` 时回退使用 Cookie 自带的网页 `STOKEN`。
- 会话 Cookie 头：`BDUSS=<...>; STOKEN=<业务stoken>; gfprotpl=genflowpro`。

### 模型 ID

`/v1/models` 与模型列表返回 `model_list[].model_name`（例如 `fast`、`auto`、`extreme`、`gateway-deepseek-v4.1-flash-tencent`、`gateway-kimi-k3.2-flash` 等 18 个模型）。
可通过 `模型名:1..4` 或 `:low|:medium|:high|:max` 后缀指定思考档位（`think_list` 1~4 档，默认 3）。

### 错误与登录态保护

- 上游明确返回 HTTP 401 或业务码 `-6/-7/-8/1000004/200001` 时：`refresh` 抛出 `signIn:"expired"`，自定义 `fetch` 返回 401 并附 `X-Magpie-Sign-In: expired`。
- `403`（风控/权限）、`429`（限流）、`5xx`、网络异常：`refresh` 一律返回 `signIn:"kept"`；`fetch` 保留原状态码并附 `X-Magpie-Sign-In: kept`。
- `refresh` 使用进程内 `Map` 单飞去重，同一凭证并发续期只发一次上游探测。

## 登录方式（3 种）

1. **库库AI 网页登录（独立 Google Chrome）**：调用 `chrome-login.mjs` 启动带独立临时 profile 的 Google Chrome（绝不调用系统默认浏览器 Edge），CDP `Storage.getCookies` 轮询 `.baidu.com` 的 `BDUSS` 与 `PTOKEN`/`STOKEN`，拿到后自动关窗并在线校验模型目录与账号 `uk`。
2. **粘贴百度 Cookie / BDUSS 登录**：粘贴整段 Cookie 或 `BDUSS=...; PTOKEN=...`（可另填 STOKEN），在线换取业务 STOKEN 并校验。
3. **读取本机 Chrome / Edge 已登录的百度 Cookie**：只读复制本机浏览器 `Cookies` SQLite 到临时文件，使用 `Local State` 主密钥（PowerShell DPAPI）+ AES-256-GCM 解密 `v10/v11` 值（Chrome 130+ 自动剥离 SHA256 host_key 前缀）。不支持 App-Bound `v20` 离线解密，遇到这种情况请改用方式 1 或 2。

## 每日签到（有确凿协议依据）

库库AI 存在 30 天签到活动 `kukuai30`：

1. 读取 `userreport` 获取 `uk` 与 `bdstoken`；
2. 领前预查：`POST /act/v2/kukuai30/homepage?uid=<uk>&tid=291651792210&...`（空 JSON `{}`）。若 `data.signed_today === true` 直接返回 `outcome:"done"`，**不发送** signin；
3. 未签时发送一次 `POST /act/v2/kukuai30/signin?...`（同参数、空 JSON `{}`），并做本机当日防重；
4. 领后回查：约 0.9s 后重新读取 `homepage`，**仅当复读 `signed_today === true` 才判成功**（动作返回的 `errno=0` 或 `10152` 不单独作为成功依据）。

- 风控错误码 `8001` / `8002` 返回 `outcome:"failed"`、`signIn:"kept"`，提示到官方客户端手动完成签到。
- 未登录 / 身份接口明确未登录返回 `signIn:"expired"`；纯无 Cookie 凭证返回 `ineligible`。
- **所有返回分支都带有非空 RFC3339 UTC `until`**（北京时间次日 00:20 对应的 UTC 时间）。

## 数据目录

默认写入 `D:/MagpieData/kukuai`（签到当日防重记录、Chrome 临时 profile），可通过环境变量 `KUKUAI_DATA_DIR` 覆盖。

## 免责声明

本项目为非官方自研插件，与百度公司无隶属关系。使用网页 Cookie 访问内部接口受上游风控与活动规则影响，请合理控制调用频率。
