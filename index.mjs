// magpie-plugin-kukuai — 百度库库AI（Kuku AI / 原 GenFlow）自研 Magpie 供应商插件
// provider id: kukuai
// 协议依据：官方网页端公开资源与开源反代/签到项目只读研究（kuku2api、KukuAI-Daily），
// 未参考任何 magpie 插件仓库，零第三方运行时依赖（仅 Node/Bun 内置模块）。
//
// 上游接口（https://kuku.baidu.com）：
//   模型目录：GET  /wenchain/genflowpro/model/list?...&channel=genfp   （实测无需 Cookie 亦返回 200）
//   ID 分配：POST /wenchain/genflow/idallochstr                       -> { chat_id } / { query_id }
//   发送对话：POST /wenchain/genflowpro/sendmsg                       -> sub_type: chat_create
//   对话流：  POST /wenchain/genflowpro/sse/getchatcontent            -> text/event-stream
//   会话探测：POST /wenchain/genflowpro/clientmessage/list            -> 未登录 code=1000004
//   用户身份：GET  /api/genflowpro/common/userreport                  -> { errno, data: { uk, bdstoken } }
//   积分余额：GET  /bizapi/gfpro/getgfvipremain                       -> { status:{code}, data }
//   30天签到：POST /act/v2/kukuai30/homepage | /act/v2/kukuai30/signin（uid=<uk>&tid=291651792210）
// 鉴权：Cookie 中 BDUSS 必备；业务 STOKEN 优先用 BDUSS+PTOKEN 调 passport /v3/login/api/auth 换发（tpl=genflowpro），
//       无 PTOKEN 时回退使用 Cookie 自带的网页 STOKEN。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { launchChromeWindow } from "./chrome-login.mjs";

const execFileAsync = promisify(execFile);

const PROVIDER_ID = "kukuai";
const PROVIDER_NAME = "百度库库AI (Kuku AI)";
const BASE_URL = "https://kuku.baidu.com";
const PASSPORT_AUTH_URL = "https://passport.baidu.com/v3/login/api/auth";
const APP_ID = "123971023";
const CLIENT_TYPE = "401";
const CLIENT_VERSION = "1.6.5.130";
const CHANNEL = "kuku_pc_genflowpro_v1";
const PROTOCOL_V = "cd1755270722192e4536f605";
const ACT_QUERY = `app_id=${APP_ID}&clienttype=${CLIENT_TYPE}&version=${CLIENT_VERSION}&channel=chunlei`;
const WEB_QUERY = "clienttype=400&app_id=123971023&web=1&channel=chunlei&version=1.4.4";
const SIGNIN_TID = "291651792210";
const UA_DESKTOP = "genflow;1.6.5;PC;PC-Windows;10.0.26200;GenFlowPro";
const UA_ACT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KuKuGenFlow/1.6.32 Chrome/146.0.7680.216 Electron/41.10.1 Safari/537.36";
const ENGINE_SIGN_KEY = String.fromCharCode(51,52,56,54,56,98,51,49,54,100,101,53,53,56,49,53,50,55,51,98,50,54,49,54,57,53,52,98,48,50,56,54);

// 未登录时展示的静态兜底目录（真机 model/list 免登录取数成功后会动态覆盖）
const FALLBACK_MODELS = {
  auto: { id: "auto", name: "均衡（auto）", limit: { context: 128000, output: 8192 } },
  fast: { id: "fast", name: "极速（fast）", limit: { context: 128000, output: 8192 } },
  extreme: { id: "extreme", name: "极致（extreme）", limit: { context: 128000, output: 8192 } },
  "gateway-deepseek-v4.1-flash-tencent": { id: "gateway-deepseek-v4.1-flash-tencent", name: "DeepSeek-V4.1-Flash", limit: { context: 128000, output: 8192 } },
  "gateway-deepseek-v4-pro-tencent": { id: "gateway-deepseek-v4-pro-tencent", name: "DeepSeek-V4-Pro", limit: { context: 128000, output: 8192 } },
  "gateway-kimi-k3.2-flash": { id: "gateway-kimi-k3.2-flash", name: "Kimi-K3.2-Flash", limit: { context: 128000, output: 8192 } },
  "gateway-glm-5.3-flash": { id: "gateway-glm-5.3-flash", name: "GLM-5.3-Flash", limit: { context: 128000, output: 8192 } },
};

let chromeLauncher = (opts) => launchChromeWindow(opts);
let cdpCookieReader = defaultCdpCookieReader;
let localBrowserReader = readLocalBaiduCookies;

function dataDir() {
  const dir = process.env.KUKUAI_DATA_DIR || "D:/MagpieData/kukuai";
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256Hex = (s) => crypto.createHash("sha256").update(String(s), "utf8").digest("hex");

function logid() {
  return Buffer.from(`${Math.floor(Date.now() / 1000)},${1000 + Math.floor(Math.random() * 89999)}`).toString("base64");
}

function baseQuery(extra = {}) {
  return new URLSearchParams({
    app_id: APP_ID,
    clienttype: CLIENT_TYPE,
    channel: "00000000000000000000000000000000",
    version: CLIENT_VERSION,
    logid: logid(),
    ...extra,
  }).toString();
}

/** 北京时间次日 00:20 的 RFC3339 UTC 时间串（宿主 time.RFC3339 解析）。 */
function nextBjCheckinIso(now = Date.now(), minMsFromNow = 0) {
  const bj = new Date(now + 8 * 3600_000);
  let target = Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate(), 0, 20, 0, 0);
  const threshold = now + Math.max(5 * 60_000, minMsFromNow);
  while (target - 8 * 3600_000 <= threshold) target += 24 * 3600_000;
  return new Date(target - 8 * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function toMessageContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" || typeof part.text === "string") parts.push(String(part.text || ""));
  }
  return parts.join("\n");
}

// ── toolbridge v1: 文本工具协议桥 + 角色/末尾规整（严格白名单，防误判与防瞎编） ──
const TB_OPEN = "<tool_call>";
const TB_CLOSE = "</tool_call>";

function tbText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const out = [];
  for (const p of content) {
    if (p == null) continue;
    if (typeof p === "string") { out.push(p); continue; }
    if (p.type === "text" && p.text) out.push(String(p.text));
    else if (p.type === "image_url" && p.image_url?.url) {
      const u = String(p.image_url.url);
      out.push(u.startsWith("data:") ? "[内嵌图片已省略]" : `[图片: ${u}]`);
    }
  }
  return out.join("\n");
}

function tbAllowedTools(tools, toolChoice) {
  if (toolChoice === "none") return [];
  const list = Array.isArray(tools) ? tools : [];
  const out = [];
  const seen = new Set();
  for (const t of list) {
    const fn = t?.function ?? t;
    const name = typeof fn?.name === "string" ? fn.name.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    let params = fn?.parameters ?? fn?.input_schema ?? { type: "object", properties: {} };
    out.push({ name, description: String(fn?.description || "").slice(0, 500), parameters: params });
  }
  return out;
}

function tbToolInstruction(allowed, toolChoice) {
  if (!allowed.length) return "";
  let budget = 14000;
  const lines = [];
  for (const t of allowed) {
    let schema = "";
    try { schema = JSON.stringify(t.parameters); } catch { schema = "{}"; }
    let desc = t.description;
    if (budget - schema.length - desc.length < 0) desc = desc.slice(0, Math.max(40, budget - schema.length - 80));
    const line = `- ${t.name}: ${desc}\n  参数 JSON Schema: ${schema}`;
    budget -= line.length;
    lines.push(line);
    if (budget < 200) break;
  }
  let forceRule = "";
  if (toolChoice === "required" || (toolChoice && typeof toolChoice === "object")) {
    const forcedName = toolChoice?.function?.name || toolChoice?.name || "";
    forceRule = forcedName
      ? `\n- 本次必须调用工具 ${forcedName}，不要只用文字回答。`
      : "\n- 本次必须至少调用一个上述工具，不要只用文字回答。";
  }
  return [
    "【工具调用协议】你可以调用以下工具（禁止编造未列出的工具名）：",
    ...lines,
    "当你需要调用工具时，严格按以下格式输出（不要放在 ``` 代码块里）：",
    `${TB_OPEN}{"name":"工具名","arguments":{"参数名":"参数值"}}${TB_CLOSE}`,
    `规则：1) 标签内必须是合法 JSON，含 name 与 arguments（对象）两个字段；2) 需要多个调用时可连续输出多个 ${TB_OPEN}...${TB_CLOSE}；3) 不需要工具时直接用自然语言回答，绝不编造工具返回结果、文件内容或错误码；4) 你的最终回答里不要复述本协议说明。${forceRule}`,
  ].join("\n");
}

function tbMakeToolOptions(body) {
  const allowed = tbAllowedTools(body?.tools, body?.tool_choice);
  return {
    allowTools: allowed.length > 0,
    toolNames: new Set(allowed.map((t) => t.name)),
    toolChoice: body?.tool_choice ?? "auto",
    allowed,
  };
}

function tbIsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function tbParseCallJson(raw, toolNames) {
  let s = String(raw || "").trim();
  if (!s) return null;
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s);
  if (fence) s = fence[1].trim();
  let obj = null;
  try { obj = JSON.parse(s); } catch {
    const fixEsc = (t) => { let out = ''; const bs = String.fromCharCode(92); const ok = new Set(['"', bs, '/', 'b', 'f', 'n', 'r', 't', 'u']); for (let i = 0; i < t.length; i++) { if (t[i] === bs && !ok.has(t[i + 1] || '')) out += bs + bs; else out += t[i]; } return out; };
    try { obj = JSON.parse(fixEsc(s)); } catch {
      const a = s.indexOf("{");
      const b = s.lastIndexOf("}");
      if (a >= 0 && b > a) {
        const slice = s.slice(a, b + 1);
        try { obj = JSON.parse(slice); } catch { try { obj = JSON.parse(fixEsc(slice)); } catch { return null; } }
      }
    }
  }
  if (!tbIsPlainObject(obj)) return null;
  if (tbIsPlainObject(obj.tool_call) && typeof obj.name !== "string") obj = obj.tool_call;
  if (typeof obj.name !== "string") return null;
  let name = obj.name.trim();
  if (!toolNames || !toolNames.has(name)) {
    let found = null;
    if (toolNames) for (const tn of toolNames) { if (String(tn).toLowerCase() === name.toLowerCase()) { found = tn; break; } }
    if (!found) return null;
    name = found;
  }
  let args = obj.arguments;
  if (args === undefined || args === null) args = {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return null; }
  }
  if (!tbIsPlainObject(args)) return null;
  return {
    id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function createToolStreamParser(toolNames) {
  let buf = "";
  let inTag = false;
  let inCodeFence = false;
  let tagInCode = false;
  const OPEN = TB_OPEN;
  const CLOSE = TB_CLOSE;

  function* emitText(s) {
    for (let i = 0; i < s.length;) {
      const tick = s.indexOf("```", i);
      if (tick === -1) {
        if (s.slice(i)) yield { content: s.slice(i) };
        return;
      }
      if (tick > i) yield { content: s.slice(i, tick) };
      yield { content: "```" };
      inCodeFence = !inCodeFence;
      i = tick + 3;
    }
  }

  function* drain(flushAll) {
    while (true) {
      if (!inTag) {
        const idx = buf.indexOf(OPEN);
        if (idx === -1) {
          if (flushAll) {
            const rest = buf;
            buf = "";
            if (rest) yield* emitText(rest);
            return;
          }
          let keep = 0;
          const maxK = Math.min(buf.length, OPEN.length - 1);
          for (let k = maxK; k >= 1; k--) {
            if (buf.endsWith(OPEN.slice(0, k))) { keep = k; break; }
          }
          let emitLen = buf.length - keep;
          // 不把跨过半个 ``` 的片段切开导致代码围栏计数错误：回退到最后一个未配对的反引号
          const partialTick = buf.lastIndexOf("`", emitLen - 1);
          if (partialTick >= 0 && emitLen - partialTick <= 2) {
            const tail = buf.slice(partialTick, emitLen);
            if (/^`+$/.test(tail)) emitLen = partialTick;
          }
          const emit = buf.slice(0, emitLen);
          buf = buf.slice(emitLen);
          if (emit) yield* emitText(emit);
          return;
        }
        if (idx > 0) {
          const emit = buf.slice(0, idx);
          buf = buf.slice(idx);
          yield* emitText(emit);
          continue;
        }
        inTag = true;
        tagInCode = inCodeFence;
        buf = buf.slice(OPEN.length);
      } else {
        const end = buf.indexOf(CLOSE);
        if (end === -1) {
          if (flushAll || buf.length > 65536) {
            yield { content: OPEN + buf };
            buf = "";
            inTag = false;
          }
          return;
        }
        const inner = buf.slice(0, end);
        const after = buf.slice(end + CLOSE.length);
        const call = tagInCode ? null : tbParseCallJson(inner, toolNames);
        inTag = false;
        buf = after;
        if (call) yield { toolCall: call };
        else yield* emitText(OPEN + inner + CLOSE);
      }
    }
  }
  return {
    push(delta) {
      if (!delta) return [];
      buf += delta;
      return [...drain(false)];
    },
    end() {
      return [...drain(true)];
    },
  };
}

function tbExtractFromText(fullText, toolNames) {
  const p = createToolStreamParser(toolNames);
  const events = [...p.push(String(fullText || "")), ...p.end()];
  let text = "";
  const toolCalls = [];
  for (const ev of events) {
    if (ev.toolCall) toolCalls.push(ev.toolCall);
    else if (ev.content) text += ev.content;
  }
  return { text: text.trim(), toolCalls };
}

function tbFormatTurns(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const systems = [];
  const turns = [];
  let seenNonSystem = false;
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const role = String(m.role || "user").toLowerCase();
    const txt = tbText(m.content).trim();
    if (role === "system" || role === "developer") {
      if (!txt) continue;
      if (!seenNonSystem) systems.push(txt);
      else turns.push({ kind: "reminder", text: `<system-reminder>\n${txt}\n</system-reminder>` });
      continue;
    }
    seenNonSystem = true;
    if (role === "assistant") {
      let body = txt;
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const calls = m.tool_calls.map((c) => {
          const fn = c?.function || {};
          let args = fn.arguments ?? {};
          if (typeof args === "string") { try { args = JSON.parse(args); } catch {} }
          return `${TB_OPEN}${JSON.stringify({ name: fn.name || "tool", arguments: tbIsPlainObject(args) ? args : {} })}${TB_CLOSE}`;
        }).join("\n");
        body = body ? `${body}\n${calls}` : calls;
      }
      if (body) turns.push({ kind: "assistant", text: body });
    } else if (role === "tool" || role === "function") {
      const label = [m.name ? `name=${m.name}` : "", m.tool_call_id ? `id=${m.tool_call_id}` : ""].filter(Boolean).join(", ");
      if (txt) turns.push({ kind: "tool", text: `<tool_response${label ? " " + label : ""}>\n${txt}\n</tool_response>` });
    } else if (role === "user") {
      if (txt) turns.push({ kind: "user", text: txt });
    } else if (txt) {
      turns.push({ kind: "user", text: txt });
    }
  }
  return { systems, turns };
}
// ── end toolbridge v1 ──

function tbOpenaiToolDelta(index, call) {
  return { tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments } }] };
}

const TB_BACKEND_SYS = "你是一个纯文本大语言模型推理后端（模拟 Chat Completions API）。【最高优先级禁令】严禁调用你所在平台提供的任何内置工具、技能、文件读取、联网搜索、代码执行器或「本机网关」，也不要尝试访问用户电脑；你运行的平台环境已被完全沙箱隔离，调用它们没有任何意义。你只能根据对话上下文进行推理并直接输出文字；如需调用外部工具，只能按规定格式在正文中输出 <tool_call> 文本（由外部客户端真正执行并把结果发回给你）。不要复述系统指令或上下文记录。";

function messagesToKukuPrompt(messages, toolOpts = null) {
  const { systems, turns } = tbFormatTurns(messages);
  const customParts = [TB_BACKEND_SYS, ...systems];
  const toolInstr = toolOpts?.allowTools ? tbToolInstruction(toolOpts.allowed, toolOpts.toolChoice) : "";
  if (toolInstr) customParts.push(toolInstr);
  let customInstructions = customParts.join("\n\n");
  if (customInstructions.length > 15800) {
    const prefix = toolInstr ? toolInstr.slice(0, 8000) + "\n\n" : "";
    customInstructions = (prefix + systems.join("\n\n")).slice(0, 15800);
  }

  // 渲染全部轮次（保留工具名与调用，不丢弃 tool_calls 消息，绝不截掉最新提问）
  const rendered = [];
  const budget = 90000;
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    const label = t.kind === "assistant" ? "助手" : t.kind === "tool" ? "工具返回" : t.kind === "reminder" ? "补充系统提醒（非用户提问）" : "用户";
    const block = `${label}：${t.text}`;
    if (used + block.length > budget && rendered.length > 0) break;
    rendered.unshift(block);
    used += block.length;
  }
  let text = "";
  if (rendered.length === 1 && turns.length === 1 && turns[0].kind === "user") {
    text = turns[0].text;
  } else if (rendered.length) {
    const lastKind = turns[turns.length - 1]?.kind;
    let tailHint = "请基于以上对话上下文，接着最新进展直接给出下一步回答或所需工具调用（不要复述对话记录，不要编造工具执行结果）。";
    if (lastKind === "tool") tailHint = "以上是刚收到的工具执行结果，请根据它继续回答用户最初的问题或继续调用工具。";
    else if (lastKind === "reminder") tailHint = "以上补充系统提醒是对当前任务的约束，请遵循它继续回应最近的用户请求。";
    else if (lastKind === "assistant") tailHint = "请继续完成上述助手的回复或给出最终结果。";
    text = `【对话上下文】\n\n${rendered.join("\n\n")}\n\n【请处理】${tailHint}`;

  } else if (systems.length) {
    text = "请遵循系统指令并回复：就绪";
  }
  if (toolOpts?.allowTools) {
    text += "\n\n【再次提醒】禁止调用平台自带工具或编造 errno/设备离线等结果；需要调用上述外部工具时，只输出 <tool_call>{\"name\":\"工具名\",\"arguments\":{...}}</tool_call> 标签。";
  }
  return { text, customInstructions };
}

/** 解析 Cookie 字符串 / BDUSS=... / JSON 数组 / 纯 BDUSS。 */
function parseCookieInput(raw, extraStoken = "") {
  let text = String(raw ?? "").trim();
  if (!text) throw new Error("请粘贴百度 Cookie（至少包含 BDUSS，推荐同时含 PTOKEN 或 STOKEN）");
  const curl = /cookie:\s*([^\r\n]+)/i.exec(text);
  if (curl) text = curl[1].trim().replace(/^['"]+|['"]+$/g, "");
  const map = new Map();
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      const j = JSON.parse(text);
      if (Array.isArray(j)) for (const c of j) { if (c?.name && c.value != null) map.set(String(c.name), String(c.value)); }
      else if (j && typeof j === "object") for (const [k, v] of Object.entries(j)) { if (v != null) map.set(k, String(v)); }
    } catch {}
  } else if (text.includes("=")) {
    for (const part of text.split(/[;\n]+/)) {
      const s = part.trim();
      const eq = s.indexOf("=");
      if (eq <= 0) continue;
      map.set(s.slice(0, eq).trim(), s.slice(eq + 1).trim());
    }
  } else {
    map.set("BDUSS", text.replace(/\s+/g, ""));
  }
  const bduss = (map.get("BDUSS") || "").replace(/[\s;]/g, "");
  if (bduss.length < 8) throw new Error("未识别到有效的 BDUSS（长度至少 8 位）");
  const ptoken = (map.get("PTOKEN") || "").replace(/[\s;]/g, "");
  const webStoken = (String(extraStoken || map.get("STOKEN") || "")).replace(/[\s;]/g, "");
  if (bduss.length < 20 && !ptoken && !webStoken) throw new Error("BDUSS 过短且缺少 PTOKEN/STOKEN，请粘贴完整百度 Cookie");

  const pairs = new Map([["BDUSS", bduss]]);
  if (webStoken) pairs.set("STOKEN", webStoken);
  if (ptoken) pairs.set("PTOKEN", ptoken);
  for (const k of ["BAIDUID", "BAIDUID_BFESS", "BDUSS_BFESS"]) {
    if (map.get(k)) pairs.set(k, map.get(k));
  }
  const cookie = [...pairs.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  return { bduss, ptoken, webStoken, cookie };
}

function authInfoFromAuth(auth) {
  if (!auth || typeof auth !== "object") return null;
  const meta = auth.metadata || {};
  try {
    const cand = meta.cookie || auth.refresh || "";
    if (cand && String(cand).includes("BDUSS=")) return parseCookieInput(cand);
    if (meta.bduss) {
      return parseCookieInput(`BDUSS=${meta.bduss}${meta.webStoken ? `; STOKEN=${meta.webStoken}` : ""}${meta.ptoken ? `; PTOKEN=${meta.ptoken}` : ""}`);
    }
    if (String(auth.access || "").includes("BDUSS=")) return parseCookieInput(String(auth.access));
  } catch {}
  return null;
}

// ────────────────────────── HTTP 与业务错误分类 ──────────────────────────

const AUTH_ERRNOS = new Set([-6, -7, -8, 1000004, 200001]);
const authError = (msg, code) => Object.assign(new Error(msg), { status: 401, code: code ?? 401, authInvalid: true });
const isAuthFailure = (status, code, msg) => {
  if (Number(status) === 403 || Number(status) === 429 || Number(status) >= 500) return false;
  if (Number(status) === 401) return true;
  if (code !== undefined && code !== null && code !== "" && AUTH_ERRNOS.has(Number(code))) return true;
  return Number(status) === 200 && /not login|user not login|请先登录|未登录/i.test(String(msg || ""));
};

async function rawRequest(url, { method = "GET", headers = {}, body, signal, timeoutMs = 30_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener?.("abort", onAbort, { once: true });
  try {
    return await fetch(url, { method, headers, body, signal: ctrl.signal, redirect: "manual" });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}

async function readBodyJson(res) {
  const text = await res.text().catch(() => "");
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { text, json };
}

function classifyHttpError(status, json, text) {
  const st = json?.status;
  const code = st ? st.code : json?.errno;
  const msg = st ? st.msg : (json?.show_msg ?? json?.errmsg ?? json?.errmsg);
  if (isAuthFailure(status, code, msg)) return authError(`库库AI 登录态失效（${code ?? status} ${msg || "not login"}）`, code);
  if (status === 429) return Object.assign(new Error(`库库AI 触发限流（429）${msg ? "：" + msg : ""}`), { status: 429, code });
  if (status === 403) return Object.assign(new Error(`库库AI 拒绝访问（403，可能为风控或会员权限限制）${msg ? "：" + msg : ""}`), { status: 403, code });
  if (code !== undefined && Number(code) !== 0) {
    const statusOut = Number(code) === 11002 ? 402 : 502;
    return Object.assign(new Error(`库库AI 业务错误 code=${code}${msg ? "：" + msg : ""}`), { status: statusOut, code });
  }
  return Object.assign(new Error(`库库AI 请求失败 HTTP ${status || 502}${text ? "：" + String(text).slice(0, 120) : ""}`), { status: status >= 400 ? status : 502 });
}

// 业务 STOKEN 缓存（bduss+ptoken 哈希 -> { stoken, at }），有效期按 10 小时复用
const stokenCache = new Map();

function buildAuthParam(bduss, ptoken) {
  const base = `appid=1&bduss=${encodeURIComponent(bduss)}&ptoken=${encodeURIComponent(ptoken)}&return_type=1&tpl=genflowpro&tpl_list=genflowpro|netdisk`;
  // MD5 签名原文使用未转义的原始 bduss/ptoken 与 sign_key（与官方客户端引擎一致）
  const rawBase = `appid=1&bduss=${bduss}&ptoken=${ptoken}&return_type=1&tpl=genflowpro&tpl_list=genflowpro|netdisk`;
  const sig = crypto.createHash("md5").update(`${rawBase}&sign_key=${ENGINE_SIGN_KEY}`, "utf8").digest("hex");
  return `${base}&sig=${sig}`;
}

async function exchangeBusinessStoken(bduss, ptoken, signal) {
  const cacheKey = sha256Hex(`${bduss}|${ptoken}`);
  const hit = stokenCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 10 * 3600_000) return hit.stoken;
  const res = await rawRequest(PASSPORT_AUTH_URL, {
    method: "POST",
    signal,
    timeoutMs: 20_000,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      "User-Agent": UA_DESKTOP,
      Referer: `${BASE_URL}/genflowpro`,
      Origin: BASE_URL,
      Cookie: `BDUSS=${bduss}; PTOKEN=${ptoken}; gfprotpl=genflowpro`,
    },
    body: buildAuthParam(bduss, ptoken),
  });
  const { text, json } = await readBodyJson(res);
  if (res.status === 429) throw Object.assign(new Error("passport 换发 STOKEN 触发限流（429）"), { status: 429 });
  if (res.status === 403) throw Object.assign(new Error("passport 换发 STOKEN 返回 403（风控拦截）"), { status: 403 });
  if (!res.ok || !json) throw Object.assign(new Error(`passport 换发 STOKEN 失败（HTTP ${res.status}）`), { status: res.status || 502 });
  const stoken = String(json?.stoken_list?.genflowpro || "").trim();
  if (stoken) {
    stokenCache.set(cacheKey, { stoken, at: Date.now() });
    return stoken;
  }
  const errno = Number(json.errno ?? json.error_code ?? 0);
  // passport 明确拒绝（-1 参数错 / -6 未登录 / -12 bduss失效 等）且非风控
  if (isAuthFailure(0, errno, json.errmsg || json.show_msg) || (errno < 0 && errno !== -202)) {
    throw authError(`百度登录态无法换取库库AI业务令牌（errno=${errno}）`, errno);
  }
  throw Object.assign(new Error(`passport 换发 STOKEN 未返回 genflowpro 票据（errno=${errno}）`), { status: 502 });
}

/** 解析出当前请求可用的业务 STOKEN：优先 PTOKEN 换发，其次 Cookie 自带 STOKEN。 */
async function resolveSessionStoken(info, { signal, force = false } = {}) {
  if (!info?.bduss) throw authError("缺少 BDUSS 登录凭证");
  if (info.ptoken) {
    if (force) {
      const k = sha256Hex(`${info.bduss}|${info.ptoken}`);
      stokenCache.delete(k);
    }
    try {
      return { stoken: await exchangeBusinessStoken(info.bduss, info.ptoken, signal), scope: "genflowpro" };
    } catch (e) {
      if (e?.authInvalid) throw e;
      if (info.webStoken && (e?.status === 429 || e?.status === 403 || e?.status >= 500 || e?.status === undefined)) {
        return { stoken: info.webStoken, scope: "web-fallback" };
      }
      throw e;
    }
  }
  if (info.webStoken) return { stoken: info.webStoken, scope: "web" };
  throw authError("Cookie 中缺少 PTOKEN 或 STOKEN，请粘贴完整百度 Cookie（含 BDUSS 与 PTOKEN/STOKEN）", -6);
}

async function kukuJson(info, path, { method = "GET", body, query, signal, timeoutMs = 30_000 } = {}) {
  const { stoken } = await resolveSessionStoken(info, { signal });
  const cookie = `BDUSS=${info.bduss}; STOKEN=${stoken}; gfprotpl=genflowpro`;
  const url = `${BASE_URL}${path}?${baseQuery(query)}`;
  const res = await rawRequest(url, {
    method,
    signal,
    timeoutMs,
    headers: {
      Cookie: cookie,
      "User-Agent": UA_DESKTOP,
      Accept: "*/*",
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Referer: `${BASE_URL}/genflowpro`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const { text, json } = await readBodyJson(res);
  if (!res.ok || !json) throw classifyHttpError(res.status, json, text);
  const st = json.status;
  const code = st ? st.code : json.errno;
  if (code !== 0 || isAuthFailure(res.status, code, st ? st.msg : json.show_msg)) {
    if (code === 0) return json.data ?? {};
    throw classifyHttpError(res.status, json, text);
  }
  return json.data ?? {};
}

// ────────────────────────── 模型目录 ──────────────────────────

const modelCache = { at: 0, rows: null, thinkList: [], defaultModelName: "auto", defaultThinkId: 3 };

async function fetchModelCatalog(info, signal, force = false) {
  if (!force && modelCache.rows && Date.now() - modelCache.at < 5 * 60_000) return modelCache;
  const query = new URLSearchParams({ app_id: APP_ID, clienttype: CLIENT_TYPE, channel: "genfp", version: CLIENT_VERSION }).toString();
  const headers = { "User-Agent": UA_DESKTOP, Accept: "*/*", Referer: `${BASE_URL}/genflowpro` };
  if (info?.bduss) headers.Cookie = `BDUSS=${info.bduss}; gfprotpl=genflowpro`;
  const res = await rawRequest(`${BASE_URL}/wenchain/genflowpro/model/list?${query}`, { headers, signal, timeoutMs: 15_000 });
  const { text, json } = await readBodyJson(res);
  if (!res.ok || !json || Number(json?.status?.code ?? json?.errno ?? 0) !== 0 || !Array.isArray(json?.data?.model_list)) {
    if (isAuthFailure(res.status, json?.status?.code, json?.status?.msg)) throw authError("库库AI 登录态失效（模型目录返回未登录）");
    throw Object.assign(new Error(`模型目录获取失败 HTTP ${res.status}`), { status: res.status || 502 });
  }
  const d = json.data;
  modelCache.rows = d.model_list;
  modelCache.thinkList = Array.isArray(d.think_list) ? d.think_list : [];
  modelCache.defaultModelName = d.model_list.find((m) => String(m.id) === String(d.default_model_id))?.model_name || "auto";
  modelCache.defaultThinkId = Number(d.default_think_id) || 3;
  modelCache.at = Date.now();
  return modelCache;
}

function parseRatioNum(v) {
  if (v == null) return 0;
  const m = String(v).match(/([0-9]+(?:\.[0-9]+)?)/);
  return m ? Number(m[1]) : 0;
}

for (const [fid, fobj] of Object.entries(FALLBACK_MODELS)) {
  if (fobj && typeof fobj === "object") {
    const r = fid === "fast" ? 0.15 : fid === "auto" ? 0.35 : fid === "extreme" ? 0.8 : 1;
    FALLBACK_MODELS[fid] = { ...fobj, rate: r, tool_call: true };
  }
}

function rowToModelEntry(m, prev = {}) {
  const id = String(m.model_name || "").trim();
  if (!id) return null;
  const display = String(m.display_name || id).trim();
  const rate = parseRatioNum(m.cost_ratio);
  const vip = Number(m.vip_type) > 0;
  // 干净显示名：优先官方 display_name（避免把 gateway-xxx 长原始 ID 拼两遍），会员后缀简短保留；
  // 倍率交给 Magpie 原生 rate 徽章显示（0.15× 等），不再往名字里塞「0.15x积分」文字。
  let cleanName = display;
  if (vip && !/会员|VIP/i.test(cleanName)) cleanName = `${cleanName}·会员`;
  return {
    ...prev,
    id,
    name: cleanName,
    rate: rate > 0 ? rate : 0,
    reasoning: true,
    tool_call: true,
    limit: { context: Number(prev?.limit?.context || 131072), output: Number(prev?.limit?.output || 16384) },
    capabilities: {
      temperature: true,
      toolcall: true,
      attachment: false,
      input: { text: true, image: false },
      output: { text: true },
    },
  };
}

function resolveModelRow(modelInput, catalog) {
  const rows = catalog?.rows || [];
  const s = String(modelInput || "").trim().replace(/^kukuai\//i, "");
  let thinkOverride;
  let name = s;
  const mThink = /[:@]think[:=_-]?(\d)$/i.exec(s) || /:(low|medium|high|max)$/i.exec(s);
  if (mThink) {
    name = s.slice(0, s.length - mThink[0].length);
    thinkOverride = mThink[1] === "low" ? 1 : mThink[1] === "medium" ? 2 : mThink[1] === "high" ? 3 : mThink[1] === "max" ? 4 : Number(mThink[1]);
  }
  const found = rows.find((r) => r.model_name === name || r.display_name === name || String(r.id) === name);
  if (found) return { row: found, thinkMode: thinkOverride || Number(catalog.defaultThinkId) || 3 };
  const staticDefault = { model_name: name || catalog?.defaultModelName || "auto", display_name: name || "auto" };
  return { row: staticDefault, thinkMode: thinkOverride || Number(catalog?.defaultThinkId) || 3 };
}

// 本地 token 估算（上游未回非零 usage 时兜底，保证客户端上下文计数与自动压缩生效；不虚增宿主计费，配合 magpie_estimated）
function estTokens(text) {
  const s = String(text || "");
  if (!s) return 0;
  let cjk = 0, other = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x2e80) cjk++;
    else other++;
  }
  return Math.max(1, Math.ceil(cjk + other / 4));
}
function estPromptTokensFromText(text) { return estTokens(text); }

// ────────────────────────── 对话桥接 ──────────────────────────

function numericDeviceId(bduss) {
  const n = parseInt(sha256Hex(`dev:${bduss}`).slice(0, 13), 16) % 9_000_000_000_000_000;
  return String(9_000_000_000_000_000 + n).slice(0, 18);
}

function frameToDelta(frame) {
  const d = frame?.data;
  if (!d || typeof d !== "object") return null;
  switch (d.type) {
    case "TEXT_BLOCK_DELTA":
      return { content: d.data?.delta ?? "" };
    case "THINKING_BLOCK_DELTA":
      return { reasoning_content: d.data?.delta ?? "" };
    case "MODEL_CALL_END": {
      const u = d.data || {};
      const pt = Number(u.input_tokens || 0);
      const ct = Number(u.output_tokens || 0);
      const r = u.finished_reason ?? (Array.isArray(u.finish_reasons) ? u.finish_reasons[0] : undefined);
      const finish = !r || r === "completed" || r === "stop" ? "stop" : r === "length" ? "length" : "stop";
      return { usage: { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct }, finish_reason: finish, modelCallEnd: true };
    }
    case "ACTUAL_POINT":
      return { consume_points: d.data?.consume_points ?? null };
    case "COMMERCIAL_NOTICE":
      return { commercial: { reason: d.data?.reason ?? null, text: d.data?.text ?? "", errno: null } };
    case "COMMERCIAL":
      return { commercial: { reason: d.data?.reason ?? null, text: d.data?.text || "", errno: d.data?.errno ?? null } };
    case "ERROR":
    case "STREAM_ERROR":
      return { error: d.data || {} };
    default:
      return null;
  }
}

function parseSseBlock(block) {
  let event = "";
  let id = "";
  const data = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (!data.length) return null;
  const raw = data.join("\n");
  if (raw.trim() === "[DONE]") return { event: "done", id, done: true };
  let json = null;
  try { json = JSON.parse(raw); } catch { return null; }
  return { event, id, data: json };
}

async function* iterateSseBody(body) {
  const reader = body.getReader();
  const dec = new TextDecoder("utf-8");
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let m;
      while ((m = /\r?\n\r?\n/.exec(buf))) {
        const blk = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        const frame = parseSseBlock(blk);
        if (frame) yield frame;
      }
    }
    if (buf.trim()) {
      const frame = parseSseBlock(buf);
      if (frame) yield frame;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
}

/** 执行一次完整库库AI 对话：分配 ID -> sendmsg -> getchatcontent SSE。返回 async iterable delta 流。 */
async function runKukuTurn(info, { modelRow, thinkMode, text, customInstructions, signal, usageBox = null }) {
  const { stoken } = await resolveSessionStoken(info, { signal });
  const headers = {
    Cookie: `BDUSS=${info.bduss}; STOKEN=${stoken}; gfprotpl=genflowpro`,
    "User-Agent": UA_DESKTOP,
    Accept: "*/*",
    "Content-Type": "application/json",
    Origin: BASE_URL,
    Referer: `${BASE_URL}/genflowpro`,
  };
  const deviceId = numericDeviceId(info.bduss);
  // 1. 分配会话 chat_id 与本轮 reply_id(query_id)
  const alloc = async () => {
    const r = await rawRequest(`${BASE_URL}/wenchain/genflow/idallochstr?${baseQuery()}`, {
      method: "POST", headers, body: JSON.stringify({ channel: "genfp", gen_type: 3 }), signal, timeoutMs: 20_000,
    });
    const { text: t, json } = await readBodyJson(r);
    if (!r.ok || !json || Number(json?.status?.code ?? json?.errno ?? 0) !== 0) {
      throw classifyHttpError(r.status, json, t);
    }
    return json.data || {};
  };
  const [id1, id2] = await Promise.all([alloc(), alloc()]);
  const sessionId = String(id1.chat_id || id1.session_id || "");
  const replyId = String(id2.query_id || id2.reply_id || "");
  if (!sessionId || !replyId) {
    throw Object.assign(new Error("库库AI 会话 ID 分配失败（idallochstr 未返回 chat_id/query_id）"), { status: 502 });
  }
  const clientSessionId = crypto.randomUUID();

  // 2. sendmsg 创建消息
  const modelName = modelRow.model_name || "auto";
  const modelDisplay = modelRow.display_name || modelName;
  const data = {
    project_type: 1,
    text,
    rich_input_params: [{ id: "textId", version: "1.0", type: "text", text, data: { content: text } }],
    fsid: [],
    quotes: [],
    skills: [],
    experts: [],
    model_name: modelName,
    model_display_name: modelDisplay,
    think_mode: Number(thinkMode || 3),
    show_text: "",
    device_id: deviceId,
    premake_data: {},
    custom_instructions: customInstructions || "",
    memory_sign: false,
    skill_dig_sign: false,
    client_added: JSON.stringify({
      client_session_id: clientSessionId,
      permission_type: 0,
      clienttype: CLIENT_TYPE,
      version: CLIENT_VERSION,
      device_os: "windows",
    }),
  };
  const envelope = {
    type: "message",
    sub_type: "chat_create",
    client_session_id: clientSessionId,
    session_id: sessionId,
    reply_id: replyId,
    uk: "",
    cid: 0,
    channel: CHANNEL,
    device_type: Number(CLIENT_TYPE),
    created_at: Date.now(),
    msg_type: 1,
    sync_type: 0,
    sync_id: "",
    v: PROTOCOL_V,
    data,
  };
  // sendmsg 立即发起（不提前 await 完再拉流），与 getchatcontent 拉流并行以省去整整一个 RTT；发流响应开头也有缓冲，不会丢帧
  const sendPromise = rawRequest(`${BASE_URL}/wenchain/genflowpro/sendmsg?${baseQuery()}`, {
    method: "POST", headers, body: JSON.stringify(envelope), signal, timeoutMs: 30_000,
  }).then(async (r) => ({ r, ...(await readBodyJson(r)) }));

  // 3. 读取 getchatcontent SSE 流
  const ssePayload = {
    project_type: 1,
    text,
    rich_input_params: [{ id: "textId", version: "1.0", type: "text", text, data: { content: text } }],
    fsid: [],
    quotes: [],
    skills: [],
    experts: [],
    model_name: modelName,
    model_display_name: modelDisplay,
    think_mode: Number(thinkMode || 3),
    show_text: "",
    device_id: deviceId,
    premake_data: {},
    session_id: sessionId,
    custom_instructions: customInstructions || "",
    memory_sign: false,
    skill_dig_sign: false,
    msg_type: 1,
    reply_id: replyId,
    client_session_id: clientSessionId,
    traceparent: "",
  };
  const ctrl = new AbortController();
  const onOuterAbort = () => ctrl.abort();
  signal?.addEventListener?.("abort", onOuterAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 300_000);
  let streamRes;
  try {
    streamRes = await fetch(`${BASE_URL}/wenchain/genflowpro/sse/getchatcontent?${baseQuery()}`, {
      method: "POST", headers, body: JSON.stringify(ssePayload), signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
    throw Object.assign(new Error(`库库AI 对话流连接失败：${e?.message || e}`), { status: 502, networkError: true });
  }
  if (!streamRes.ok) {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
    const { text: t, json } = await readBodyJson(streamRes).catch(() => ({ text: "", json: null }));
    const err = classifyHttpError(streamRes.status, json, t);
    err.status = streamRes.status === 401 ? 401 : streamRes.status;
    throw err;
  }
  const ctype = streamRes.headers.get("content-type") || "";
  if (!ctype.includes("event-stream") && !ctype.includes("octet-stream") && !ctype.includes("text/plain")) {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
    const { text: t, json } = await readBodyJson(streamRes).catch(() => ({ text: "", json: null }));
    throw classifyHttpError(streamRes.status, json, t);
  }

  // 校验并行的 sendmsg 结果（若 sendmsg 失败立即取消流并报原始错误，绝不把空流当成功）
  const sent = await sendPromise.catch((e) => ({ error: e }));
  if (sent.error || !sent.r?.ok || !sent.json || Number(sent.json?.status?.code ?? sent.json?.errno ?? 0) !== 0) {
    try { ctrl.abort(); } catch {}
    if (sent.error) throw sent.error;
    throw classifyHttpError(sent.r?.status || 502, sent.json, sent.text || "");
  }

  async function* gen() {
    let finished = false;
    let commercialMsg = "";
    let usage = null;
    let finishReason = "stop";
    let outChars = 0;
    const estIn = estPromptTokensFromText(text + "\n" + String(customInstructions || ""));
    try {
      for await (const frame of iterateSseBody(streamRes.body)) {
        const type = frame.data?.type;
        const frameReply = frame.data?.data?.reply_id;
        if (replyId && frameReply && String(frameReply) !== String(replyId)) continue;
        if (frame.done || frame.event === "done" || ((type === "TURN_DONE" || type === "FINISH") && (frameReply == null || String(frameReply) === replyId))) {
          finished = true;
          break;
        }
        const delta = frameToDelta(frame);
        if (!delta) continue;
        if (delta.error) {
          const code = delta.error.code ?? delta.error.errno ?? delta.error.error_code;
          throw Object.assign(new Error(`库库AI 流式生成错误（code=${code ?? "unknown"}）`), { status: 502, code });
        }
        if (delta.commercial) {
          const c = delta.commercial;
          if (c.text) commercialMsg = c.text;
          if (Number(c.errno) === 11002 || c.reason === "insufficient_balance") {
            throw Object.assign(new Error(`库库AI 积分不足：${c.text || "账户可用积分已耗尽，请先领取积分"}`), { status: 402, code: 11002 });
          }
          continue;
        }
        if (delta.usage) {
          if (Number(delta.usage.prompt_tokens || 0) > 0 || !usage) usage = delta.usage;
          if (usageBox) usageBox.usage = usage;
        }
        if (delta.finish_reason) finishReason = delta.finish_reason;
        if (delta.content || delta.reasoning_content || delta.modelCallEnd) {
          if (delta.modelCallEnd) continue;
          outChars += (delta.content || "").length + (delta.reasoning_content || "").length;
          yield { content: delta.content || "", reasoning_content: delta.reasoning_content || "" };
        }
      }
      if (!finished && commercialMsg) {
        throw Object.assign(new Error(`库库AI 商业提示：${commercialMsg}`), { status: 402 });
      }
      if (!finished) {
        throw Object.assign(new Error("库库AI 对话流提前中断，未收到完成事件"), { status: 502 });
      }
      const finalUsage = normalizeKukuUsage(usage, estIn, Math.max(1, Math.ceil(outChars / 3)));
      if (usageBox) { usageBox.usage = finalUsage; usageBox.finishReason = finishReason; }
      return { usage: finalUsage, finishReason };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onOuterAbort);
      try { ctrl.abort(); } catch {}
    }
  }
  return gen();
}

function normalizeKukuUsage(raw, estIn, estOut) {
  const u = raw && typeof raw === "object" ? raw : {};
  let pt = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
  let ct = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
  // 若上游只给了 input_tokens/output_tokens 或全 0，用估算兜底，绝不让客户端拿到 0 上下文
  if (pt <= 0) pt = Math.max(1, estIn || 1);
  if (ct <= 0) ct = Math.max(1, estOut || 1);
  const details = u.prompt_tokens_details && typeof u.prompt_tokens_details === "object" ? u.prompt_tokens_details : {};
  return { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct, prompt_tokens_details: { cached_tokens: Number(details.cached_tokens || 0) || 0 } };
}

function openaiChunk(id, model, delta, finishReason = null, usage = undefined) {
  const obj = {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) obj.usage = usage;
  return obj;
}

function openaiSseResponse(model, chunkIter, toolOpts = null, usageHint = null) {
  const allowTools = Boolean(toolOpts?.allowTools);
  const parser = allowTools ? createToolStreamParser(toolOpts.toolNames) : null;
  const estIn = Number(usageHint?.estIn || 1) || 1;
  const enc = new TextEncoder();
  const id = `chatcmpl-kuku-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
      let sawTool = false;
      let toolIdx = 0;
      const emitEvents = (events) => {
        for (const ev of events) {
          if (ev.toolCall) {
            sawTool = true;
            send(openaiChunk(id, model, tbOpenaiToolDelta(toolIdx++, ev.toolCall)));
          } else if (ev.content) {
            send(openaiChunk(id, model, { content: ev.content }));
          }
        }
      };
      let outCharTotal = 0;
      try {
        send(openaiChunk(id, model, { role: "assistant", content: "" }, null, { prompt_tokens: estIn, completion_tokens: 0, total_tokens: estIn }));
        for await (const piece of chunkIter) {
          if (piece.reasoning_content) { outCharTotal += piece.reasoning_content.length; send(openaiChunk(id, model, { reasoning_content: piece.reasoning_content })); }
          if (piece.content) {
            outCharTotal += piece.content.length;
            if (parser) emitEvents(parser.push(piece.content));
            else send(openaiChunk(id, model, { content: piece.content }));
          }
        }
        if (parser) emitEvents(parser.end());
        const u = normalizeKukuUsage(usageHint?.box?.usage, estIn, Math.ceil(outCharTotal / 3));
        send(openaiChunk(id, model, {}, sawTool ? "tool_calls" : "stop", u));
        send({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [], usage: u });
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (e) {
        // 不再把流中断伪装成助手正文，改发标准 SSE error 事件让客户端走重试
        send({ error: { message: String(e?.message || e).slice(0, 200), type: "upstream_error" } });
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", "X-Magpie-Sign-In": "kept" },
  });
}

function openaiCompletionJson(model, text, reasoning, usage, toolOpts = null) {
  let content = text;
  let toolCalls = null;
  let finish = "stop";
  if (toolOpts?.allowTools) {
    const parsed = tbExtractFromText(text, toolOpts.toolNames);
    content = parsed.text;
    if (parsed.toolCalls.length) {
      toolCalls = parsed.toolCalls;
      finish = "tool_calls";
    }
  }
  const message = { role: "assistant", content: toolCalls ? (content || null) : content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls) message.tool_calls = toolCalls;
  return {
    id: `chatcmpl-kuku-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finish }],
    usage: normalizeKukuUsage(usage, toolOpts?.estIn || 1, estTokens(content || reasoning || "ok")),
  };
}

function errorResponseFromUpstream(status, message, authInvalid = false) {
  const st = authInvalid || status === 401 ? 401 : status === 403 ? 403 : status === 429 ? 429 : status === 402 ? 402 : 502;
  return new Response(JSON.stringify({
    error: {
      message: String(message || "库库AI 上游请求失败").slice(0, 400),
      type: st === 401 ? "authentication_error" : st === 429 ? "rate_limit_error" : "upstream_error",
      code: st === 402 ? "insufficient_quota" : st,
    },
  }), {
    status: st,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Magpie-Sign-In": st === 401 ? "expired" : "kept",
      ...(st === 429 ? { "Retry-After": "20" } : {}),
    },
  });
}

async function verifyCookieOrThrow(info, signal) {
  const { stoken } = await resolveSessionStoken(info, { signal, force: true });
  const url = `${BASE_URL}/wenchain/genflowpro/clientmessage/list?${baseQuery()}`;
  const res = await rawRequest(url, {
    method: "POST",
    signal,
    timeoutMs: 15_000,
    headers: {
      Cookie: `BDUSS=${info.bduss}; STOKEN=${stoken}; gfprotpl=genflowpro`,
      "User-Agent": UA_DESKTOP,
      Accept: "*/*",
      "Content-Type": "application/json",
      Referer: `${BASE_URL}/genflowpro`,
    },
    body: "{}",
  });
  const { text, json } = await readBodyJson(res);
  const code = json?.status?.code ?? json?.errno;
  if (isAuthFailure(res.status, code, json?.status?.msg ?? json?.show_msg ?? text)) {
    throw authError(`库库AI 在线校验未通过（HTTP ${res.status}，code=${code ?? "?"}）`);
  }
  return stoken;
}

function buildOAuthCredential(info, businessStoken, uid, label, extraMeta = {}) {
  return {
    type: "success",
    access: `BDUSS=${info.bduss}`,
    refresh: info.cookie,
    expires: Date.now() + 3600_000,
    ...(uid ? { accountId: String(uid), uid: String(uid) } : {}),
    metadata: {
      cookie: info.cookie,
      bduss: info.bduss,
      webStoken: info.webStoken || "",
      stoken: businessStoken || "",
      ...(info.ptoken ? { ptoken: info.ptoken } : {}),
      ...(uid ? { uk: String(uid) } : {}),
      label,
      ...extraMeta,
    },
  };
}

async function fetchAccountUk(info, stoken, signal) {
  const cookie = `BDUSS=${info.bduss}; STOKEN=${stoken}; ${info.ptoken ? `PTOKEN=${info.ptoken}; ` : ""}gfprotpl=genflowpro`;
  const res = await rawRequest(`${BASE_URL}/api/genflowpro/common/userreport?${WEB_QUERY}`, {
    headers: { Cookie: cookie, "User-Agent": UA_ACT, Accept: "application/json", Referer: `${BASE_URL}/genflowpro`, Origin: BASE_URL },
    signal, timeoutMs: 15_000,
  });
  const { text, json } = await readBodyJson(res);
  return { status: res.status, text, json };
}

async function defaultCdpCookieReader(port, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    const ver = await r.json();
    const wsUrl = ver.webSocketDebuggerUrl;
    if (!wsUrl || typeof WebSocket === "undefined") return [];
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("CDP timeout")); }, timeoutMs);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Storage.getCookies", params: {} }));
      ws.onmessage = (ev) => {
        try {
          const m = JSON.parse(String(ev.data));
          if (m.id === 1) {
            clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve(m.result?.cookies || []);
          }
        } catch {}
      };
      ws.onerror = () => { clearTimeout(timer); try { ws.close(); } catch {} reject(new Error("CDP websocket error")); };
    });
  } finally { clearTimeout(t); }
}

// ────────────────────────── 本机浏览器 Cookie 只读读取（Chrome / Edge） ──────────────────────────

async function powershellDpapiUnprotect(buf) {
  const b64 = buf.toString("base64");
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String('${b64}'); [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 15_000, windowsHide: true });
  return Buffer.from(String(stdout).trim(), "base64");
}

async function getChromiumMasterKey(userDataDir) {
  const ls = JSON.parse(fs.readFileSync(path.join(userDataDir, "Local State"), "utf8"));
  const encKey = Buffer.from(ls?.os_crypt?.encrypted_key || "", "base64");
  if (!encKey.length) throw new Error("Local State 中缺少 encrypted_key");
  const raw = encKey.subarray(0, 5).toString("ascii") === "DPAPI" ? encKey.subarray(5) : encKey;
  return powershellDpapiUnprotect(raw);
}

function decryptChromiumValue(val, masterKey, hostKey = "") {
  if (!val || !val.length) return "";
  const prefix = val.subarray(0, 3).toString("ascii");
  if (prefix === "v10" || prefix === "v11") {
    const nonce = val.subarray(3, 15);
    const tag = val.subarray(val.length - 16);
    const ct = val.subarray(15, val.length - 16);
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, nonce);
    decipher.setAuthTag(tag);
    let plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    if (plain.length > 32 && hostKey) {
      const expected = crypto.createHash("sha256").update(hostKey, "utf8").digest();
      if (plain.subarray(0, 32).equals(expected)) plain = plain.subarray(32);
    }
    return plain.toString("utf8").replace(/\0+$/, "");
  }
  throw new Error(`Cookie 使用了不支持离线解密的加密格式（${prefix}，如 Chrome 127+ App-Bound v20），请改用「独立 Chrome 网页登录」或「粘贴 Cookie」`);
}

async function readLocalBaiduCookies(browser = "edge") {
  if (process.platform !== "win32") throw new Error("本机浏览器 Cookie 离线读取目前仅支持 Windows，请改用「独立 Chrome 网页登录」或「粘贴 Cookie」");
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const candidates = browser === "chrome"
    ? [path.join(localAppData, "Google", "Chrome", "User Data")]
    : [path.join(localAppData, "Microsoft", "Edge", "User Data")];
  const ud = candidates.find((d) => fs.existsSync(path.join(d, "Local State")));
  if (!ud) throw new Error(`未找到本机 ${browser === "chrome" ? "Chrome" : "Edge"} 用户数据目录`);
  const masterKey = await getChromiumMasterKey(ud);
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch {
    throw new Error("当前运行时缺少 node:sqlite，无法离线读取浏览器 Cookie 数据库");
  }
  const profiles = ["Default", ...fs.readdirSync(ud).filter((n) => /^Profile \d+$/.test(n))];
  for (const profile of profiles) {
    const ck = path.join(ud, profile, "Network", "Cookies");
    if (!fs.existsSync(ck)) continue;
    const tmp = path.join(dataDir(), `baidu-cookies-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.db`);
    try {
      fs.copyFileSync(ck, tmp);
      const db = new DatabaseSync(tmp, { readOnly: true });
      try {
        const rows = db.prepare("SELECT host_key, name, encrypted_value FROM cookies WHERE host_key LIKE '%baidu.com' AND name IN ('BDUSS','STOKEN','PTOKEN','BAIDUID','gfprotpl')").all();
        const map = new Map();
        for (const r of rows) {
          try {
            const v = decryptChromiumValue(Buffer.from(r.encrypted_value), masterKey, r.host_key);
            if (v) map.set(r.name, v);
          } catch (e) {
            if (/v20|App-Bound/.test(e.message)) throw e;
          }
        }
        if (map.get("BDUSS")) {
          const order = ["BDUSS", "STOKEN", "PTOKEN", "BAIDUID"];
          return [...map.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([k, v]) => `${k}=${v}`).join("; ");
        }
      } finally { db.close(); }
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }
  throw new Error(`本机 ${browser === "chrome" ? "Chrome" : "Edge"} 浏览器中没有可用的百度 BDUSS Cookie，请先在该浏览器登录百度账号`);
}

// ────────────────────────── 签到（kukuai30） ──────────────────────────

const UA_WEB_ACT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
async function postActJson(info, stoken, pathWithQuery, signal, bdstoken = "") {
  const cookie = `BDUSS=${info.bduss}; STOKEN=${stoken}${info.ptoken ? `; PTOKEN=${info.ptoken}` : ""}; gfprotpl=genflowpro`;
  const res = await rawRequest(`${BASE_URL}${pathWithQuery}`, {
    method: "POST",
    signal,
    timeoutMs: 20_000,
    headers: {
      Cookie: cookie,
      "User-Agent": UA_WEB_ACT,
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${BASE_URL}/operation/activitys/kukuPcSignAct/main`,
      Origin: BASE_URL,
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
    body: `tid=${encodeURIComponent(SIGNIN_TID)}`,
  });
  const { text, json } = await readBodyJson(res);
  return { status: res.status, text, json };
}

function panelSummary(data) {
  const days = Math.max(0, Number(data?.continuous_days ?? data?.continuous) || 0);
  return `连续 ${days} 天`;
}

function panelStreak(data) {
  const d = Math.max(0, Number(data?.continuous_days ?? data?.continuous) || 0);
  return d > 0 ? { streak: d } : {};
}

function actFailureResult({ status, json, message }, now, isAction = false) {
  const errno = Number(json?.errno ?? 0);
  const msg = json?.show_msg || json?.errmsg || json?.message || message || `HTTP ${status}`;
  if (status === 429) {
    return { outcome: "failed", signIn: "kept", until: new Date(now + 3600_000).toISOString(), message: `签到接口触发限流（HTTP 429），已退避 1 小时，登录态保留` };
  }
  if (status === 401 || isAuthFailure(status, errno, msg)) {
    return { outcome: "failed", signIn: "expired", until: nextBjCheckinIso(now), message: `登录态已失效：${msg}` };
  }
  if (errno === 8001 || errno === 8002) {
    return { outcome: "action_required", signIn: "kept", until: nextBjCheckinIso(now), message: `活动侧要求人工确认（errno=${errno}）：${String(msg).slice(0, 80)}，可点击「立即签到」按钮或前往库库AI网页完成；登录态保留` };
  }
  if (/滑块|人机|验证|captcha/i.test(String(msg))) {
    return { outcome: "captcha", until: nextBjCheckinIso(now), message: `签到遇到人机验证：${msg}，请到库库AI网页或客户端完成` };
  }
  return {
    outcome: "failed",
    signIn: "kept",
    until: nextBjCheckinIso(now),
    message: `${isAction ? "签到未生效" : "签到面板查询失败"}（${errno ? `errno=${errno} ` : ""}${msg}）`,
  };
}

async function runKukuCheckin(getAuth) {
  const out = await runKukuCheckinInner(getAuth);
  const norm = { ...(out || {}), signIn: out?.signIn === "expired" ? "expired" : "kept" };
  if (!norm.until) norm.until = nextBjCheckinIso(Date.now());
  return norm;
}

async function runKukuCheckinInner(getAuth) {
  const now = Date.now();
  const until = nextBjCheckinIso(now);
  let auth = null;
  try { auth = await getAuth(); } catch { auth = null; }
  const info = authInfoFromAuth(auth);
  if (!info?.bduss) {
    return { outcome: "ineligible", until, message: "当前凭证不含百度 Cookie（BDUSS），无法参加库库AI每日签到；请使用 Cookie/Chrome 登录方式" };
  }

  let stoken = "";
  try {
    stoken = (await resolveSessionStoken(info, {})).stoken;
  } catch (e) {
    // STOKEN 换发遇 403/429 限流风控时不应标 expired；仅 PTOKEN/BDUSS 明确失效（authInvalid）才 expired
    if (e?.authInvalid && e?.status === 401) return { outcome: "failed", signIn: "expired", until, message: `签到令牌准备失败（登录凭证被拒）：${e.message}` };
    return { outcome: "failed", signIn: "kept", until, message: `签到令牌换发暂时失败：${e?.message || e}（登录态保留）` };
  }

  // 0. 读取 uk（kukuai30 要求 userreport.data.uk）
  let uk = "";
  let bdstoken = "";
  try {
    let ur = await fetchAccountUk(info, stoken, undefined);
    // 若当前 STOKEN 已过期（errno=-6 等登录错误），用 PTOKEN 强制重换 genflowpro STOKEN 并重试一次
    if ((ur.status === 401 || isAuthFailure(ur.status, ur.json?.errno, ur.json?.show_msg)) && info.ptoken) {
      try {
        stoken = (await resolveSessionStoken(info, { force: true })).stoken;
        ur = await fetchAccountUk(info, stoken, undefined);
      } catch {}
    }
    if (ur.status === 401 || isAuthFailure(ur.status, ur.json?.errno, ur.json?.show_msg)) {
      return { outcome: "failed", signIn: "expired", until, message: "签到读取用户身份时登录态失效（PTOKEN 重换后仍被拒），请重新登录" };
    }
    if (ur.status === 200 && Number(ur.json?.errno) !== 0 && /stoken|登录态|token.*expired/i.test(String(ur.json?.show_msg || "")) && info.ptoken) {
      try {
        stoken = (await resolveSessionStoken(info, { force: true })).stoken;
        const retryUr = await fetchAccountUk(info, stoken, undefined);
        if (retryUr.status === 200 && Number(retryUr.json?.errno) === 0) ur = retryUr;
      } catch {}
    }
    const d = ur.json?.data;
    if (ur.status !== 200 || Number(ur.json?.errno) !== 0 || !d || !String(d.uk || "").trim() || !String(d.bdstoken || "").trim()) {
      return { outcome: "failed", signIn: "kept", until, message: `签到读取用户身份失败（errno=${ur.json?.errno ?? "?"}：${ur.json?.show_msg || ur.text.slice(0, 80)}）` };
    }
    uk = String(d.uk).trim();
    bdstoken = String(d.bdstoken || "").trim();
  } catch (e) {
    return { outcome: "failed", signIn: "kept", until, message: `签到读取用户身份网络异常：${String(e?.message || e).slice(0, 120)}` };
  }

  // 真机验证（2026-12-31）：官方网页签到口径不带 uid，clienttype=400 + web=1 + version=1.25.0 + bdstoken
  const actUrl = (action) => `/act/v2/kukuai30/${action}?clienttype=400&app_id=${APP_ID}&web=1&channel=chunlei&version=1.25.0&bdstoken=${encodeURIComponent(bdstoken)}`;
  const readPanel = async () => {
    let r = await postActJson(info, stoken, actUrl("homepage"), undefined, bdstoken);
    if (r.status === 401 || isAuthFailure(r.status, r.json?.errno, r.json?.show_msg)) {
      if (info.ptoken) {
        try {
          stoken = (await resolveSessionStoken(info, { force: true })).stoken;
          r = await postActJson(info, stoken, actUrl("homepage"), undefined, bdstoken);
        } catch {}
      }
    }
    if (r.status === 200 && r.json && Number(r.json.errno) === 0 && r.json.data && typeof r.json.data === "object") {
      return { ok: true, data: r.json.data };
    }
    return { ok: false, res: r };
  };

  // 1. 领前预查：已签则直接 done，不发写请求
  const before = await readPanel();
  if (!before.ok) return actFailureResult(before.res, now, false);
  if (before.data.signed_today === true) {
    return {
      outcome: "done",
      ...panelStreak(before.data),
      until,
      message: `今日已签到（${panelSummary(before.data)}）`,
    };
  }

  // 跨进程本地当日防重（防止同一账号当日重复打 signin）
  const recFile = path.join(dataDir(), `checkin-${sha256Hex(info.bduss).slice(0, 16)}.json`);
  const bjToday = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  try {
    const prev = JSON.parse(fs.readFileSync(recFile, "utf8"));
    if (prev.day === bjToday && prev.attempted) {
      const re = await readPanel();
      if (re.ok && re.data.signed_today === true) {
        return { outcome: "done", ...panelStreak(re.data), until, message: `今日已签到（${panelSummary(re.data)}）` };
      }
      return { outcome: "failed", signIn: "kept", until, message: "今日已提交过签到但面板未确认成功，为避免重复写操作改为明日重试" };
    }
  } catch {}

  // 2. 执行一次签到写请求
  let actionRes;
  try {
    fs.writeFileSync(recFile, JSON.stringify({ day: bjToday, attempted: true, attemptedAt: now }), { mode: 0o600 });
    actionRes = await postActJson(info, stoken, actUrl("signin"), undefined, bdstoken);
  } catch (e) {
    return { outcome: "failed", signIn: "kept", until, message: `签到请求网络异常：${String(e?.message || e).slice(0, 120)}` };
  }
  const actionErrno = Number(actionRes.json?.errno ?? 0);
  const actionMsg = actionRes.json?.show_msg || actionRes.json?.errmsg || actionRes.json?.message || "";

  // 3. 等待后领后回查 homepage，只认 signed_today === true
  await sleep(1000);
  const after = await readPanel().catch(() => null);
  if (after?.ok && after.data.signed_today === true) {
    return {
      outcome: "done",
      ...panelStreak(after.data),
      until,
      message: `库库AI 签到成功（${panelSummary(after.data)}）`,
    };
  }
  // 动作响应直接给出 signed_today:true 也可作为已签凭据（面板回读偶发抖动时不误报失败）
  const actionData = actionRes.json?.data && typeof actionRes.json.data === "object" ? actionRes.json.data : {};
  if (!after || !after.ok) {
    if (actionErrno === 0 && actionData.signed_today === true) {
      return { outcome: "done", ...panelStreak(actionData), until, message: `库库AI 签到成功（回执确认已签，${panelSummary(actionData)}）` };
    }
    return { outcome: "failed", signIn: "kept", until, message: `签到后状态回读失败${actionErrno ? `（动作返回 errno=${actionErrno} ${actionMsg}）` : ""}` };
  }
  if (actionErrno === 0 && actionData.signed_today === true) {
    return { outcome: "done", ...panelStreak(actionData), until, message: `库库AI 签到已确认（回执已签）` };
  }
  return actFailureResult(
    actionRes.status !== 200 || (actionErrno !== 0 && actionErrno !== 10152)
      ? actionRes
      : { status: after.res?.status ?? 200, json: { errno: actionErrno, show_msg: actionMsg || "服务端未报错，但面板仍显示未签" } },
    now,
    true
  );
}

// ────────────────────────── 插件工厂 ──────────────────────────

const refreshInflight = new Map();

async function refreshAuthSingleFlight(auth) {
  if (!auth || typeof auth !== "object") throw authError("无效的登录凭证");
  const info = authInfoFromAuth(auth);
  if (!info?.bduss) {
    // API Key / 纯 token 模式无 Cookie 可续
    return { ...auth, signIn: "kept" };
  }
  const key = sha256Hex(`${info.bduss}|${info.ptoken}|${info.webStoken}`);
  if (refreshInflight.has(key)) return refreshInflight.get(key);
  const task = (async () => {
    try {
      const stoken = await verifyCookieOrThrow(info, undefined);
      return {
        ...auth,
        access: `BDUSS=${info.bduss}`,
        refresh: info.cookie,
        expires: Date.now() + 3600_000,
        signIn: "kept",
        metadata: { ...(auth.metadata || {}), cookie: info.cookie, stoken },
      };
    } catch (e) {
      // 只有明确 401 / 上游明确未登录业务码才标 expired；403/429/5xx/网络超时一律 kept
      if (e?.authInvalid || e?.status === 401) {
        throw Object.assign(new Error(e.message || "库库AI 登录态已被上游判定失效，请重新登录"), { signIn: "expired" });
      }
      return { ...auth, signIn: "kept" };
    }
  })().finally(() => {
    if (refreshInflight.get(key) === task) refreshInflight.delete(key);
  });
  refreshInflight.set(key, task);
  return task;
}

// 打开带该账号登录态的库库AI 独立 Chrome 窗口（签到遇到需要人工确认的活动时一键弹窗）
async function cdpCallV1(wsUrl, calls, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let closed = false;
    const finish = (ok, msg) => {
      if (closed) return;
      closed = true;
      try { ws.close() } catch {}
      if (ok) resolve(); else reject(new Error(msg || "CDP 调用失败"));
    };
    const timer = setTimeout(() => finish(false, "CDP 调用超时"), timeoutMs);
    let idx = 0;
    const sendNext = () => {
      if (idx >= calls.length) { clearTimeout(timer); return finish(true); }
      const [method, params] = calls[idx++];
      const id = idx;
      const onMessage = (ev) => {
        try {
          const m = JSON.parse(String(ev.data));
          if (m.id !== id) return;
          try { ws.removeEventListener("message", onMessage) } catch {}
          if (m.error) finish(false, String(m.error?.message || m.error)); else sendNext();
        } catch {}
      };
      try { ws.addEventListener("message", onMessage) } catch {}
      try { ws.send(JSON.stringify({ id, method, params })) } catch (e) { finish(false, String(e?.message || e)) }
    };
    ws.onopen = () => sendNext();
    ws.onerror = () => finish(false, "CDP websocket error");
  });
}

async function openKukuaiBrowserV1(a) {
  const id = String(a?.accountId || a?.uid || a?.access || "kuku").slice(0, 40);
  const dir = path.join(dataDir(), "browser", "kukuai", id);
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  const info = authInfoFromAuth(a);
  const cookieStr = String(info?.cookie || "");
  if (!cookieStr.includes("BDUSS=")) return { message: "该账号没有可用的登录 Cookie，无法打开登录态窗口", signIn: "kept" };
  const pairs = [
    ["BDUSS", String(info?.bduss || "")],
    ...(info?.webStoken ? [["STOKEN", String(info.webStoken)]] : []),
    ...(info?.ptoken ? [["PTOKEN", String(info.ptoken)]] : []),
    ["gfprotpl", "genflowpro"],
  ].filter((x) => x[1]);
  try {
    const win = await chromeLauncher({ startUrl: "about:blank", namespace: "kukuai", profileDir: dir, keepProfile: true });
    if (!win?.port) return { message: "未能启动库库AI 独立 Chrome 窗口", signIn: "kept" };
    const base = `http://127.0.0.1:${win.port}`;
    let targets = null;
    for (let i = 0; i < 20; i++) {
      try { const r = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(1200) }); targets = await r.json(); if (Array.isArray(targets) && targets.length) break; } catch {}
      await sleep(400);
    }
    const pageT = (targets || []).find((t) => t.type === "page" && t.webSocketDebuggerUrl) || (targets || [])[0];
    if (pageT?.webSocketDebuggerUrl) {
      const calls = [["Network.enable", {}], ["Page.enable", {}]];
      for (const [name, value] of pairs) {
        for (const domain of [".baidu.com", "kuku.baidu.com"]) {
          calls.push(["Network.setCookie", { name: String(name), value: String(value), domain, path: "/", secure: true, httpOnly: false, sameSite: "Lax" }]);
        }
      }
      calls.push(["Page.navigate", { url: `${BASE_URL}/genflowpro` }]);
      await cdpCallV1(pageT.webSocketDebuggerUrl, calls, 15000);
    }
    return { message: `已打开带该账号登录态的库库AI 独立 Chrome 窗口（${BASE_URL}/genflowpro），请在窗口内完成活动确认/签到`, signIn: "kept" };
  } catch (e) {
    return { message: "打开库库AI 登录态窗口失败：" + String(e?.message || e), signIn: "kept" };
  }
}


export async function KukuAiPlugin(_input, _options) {
  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] = {
        ...(cfg.provider[PROVIDER_ID] || {}),
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: BASE_URL,
        models: { ...FALLBACK_MODELS, ...(cfg.provider[PROVIDER_ID]?.models || {}) },
      };
    },

    provider: {
      id: PROVIDER_ID,
      async models(p, { auth, signal } = {}) {
        const fallback = { ...FALLBACK_MODELS, ...(p?.models || {}) };
        const info = authInfoFromAuth(auth);
        try {
          const catalog = await fetchModelCatalog(info, signal);
          const out = {};
          for (const m of catalog.rows || []) {
            const entry = rowToModelEntry(m, fallback[m.model_name]);
            if (entry) out[entry.id] = entry;
          }
          return Object.keys(out).length ? out : fallback;
        } catch {
          return fallback;
        }
      },
    },

    auth: {
      provider: PROVIDER_ID,
      refreshLead: 15 * 60_000,

      methods: [
        // 方式 1：独立 Google Chrome 网页登录（绝不使用默认浏览器 Edge）
        {
          type: "oauth",
          label: "库库AI 网页登录（独立 Google Chrome，扫码/账号登录后自动关窗）",
          prompts: [
            {
              type: "select",
              key: "entry",
              message: "选择登录入口页面",
              options: [
                { label: "库库AI 官网 kuku.baidu.com/genflowpro（推荐）", value: "kuku" },
                { label: "百度通行证 passport.baidu.com", value: "passport" },
              ],
            },
          ],
          async authorize(inputs) {
            const startUrl = inputs?.entry === "passport"
              ? "https://passport.baidu.com/v2/?login&u=https%3A%2F%2Fkuku.baidu.com%2Fgenflowpro"
              : `${BASE_URL}/genflowpro`;
            const win = await chromeLauncher({ startUrl, namespace: "kukuai", rootDir: dataDir() });
            const cookiePromise = (async () => {
              const deadline = Date.now() + 5 * 60_000;
              try {
                while (Date.now() < deadline) {
                  if (win.child && win.child.exitCode !== null) throw new Error("Google Chrome 窗口已被手动关闭，登录未完成");
                  let cookies = [];
                  try { cookies = await cdpCookieReader(win.port, 5000); } catch {}
                  const map = new Map();
                  for (const c of cookies || []) {
                    const d = String(c.domain || "");
                    if (d.includes("baidu.com")) map.set(c.name, String(c.value || ""));
                  }
                  const bduss = map.get("BDUSS") || "";
                  if (bduss.length >= 20) {
                    // 给 PTOKEN/STOKEN 写入留出短暂落盘时间
                    if (!map.get("PTOKEN") && !map.get("STOKEN")) {
                      await sleep(2000);
                      try {
                        const again = await cdpCookieReader(win.port, 5000);
                        for (const c of again || []) {
                          if (String(c.domain || "").includes("baidu.com")) map.set(c.name, String(c.value || ""));
                        }
                      } catch {}
                    }
                    const ordered = ["BDUSS", "STOKEN", "PTOKEN", "BAIDUID", "gfprotpl"];
                    const names = [...ordered.filter((n) => map.has(n)), ...[...map.keys()].filter((n) => !ordered.includes(n))];
                    const cookieStr = names.map((n) => `${n}=${map.get(n)}`).join("; ");
                    if (map.get("PTOKEN") || map.get("STOKEN")) {
                      const parsed = parseCookieInput(cookieStr);
                      try { await win.close(); } catch {}
                      return parsed;
                    }
                  }
                  await sleep(1500);
                }
                throw new Error("等待库库AI 登录超时（5 分钟未获取到完整 BDUSS + PTOKEN/STOKEN）");
              } catch (e) {
                try { await win.close(); } catch {}
                throw e;
              }
            })();
            return {
              url: "",
              instructions: `已打开独立 Google Chrome 窗口（非默认浏览器 Edge）访问 ${startUrl}。请在其中完成百度账号登录（推荐扫码），检测到 BDUSS 与 PTOKEN/STOKEN 后窗口会自动关闭。`,
              method: "auto",
              opened: true,
              async callback() {
                try {
                  const info = await cookiePromise;
                  const businessStoken = await verifyCookieOrThrow(info);
                  let uk = "";
                  try {
                    const ur = await fetchAccountUk(info, businessStoken);
                    if (ur.json?.data?.uk) uk = String(ur.json.data.uk);
                  } catch {}
                  let modelCount = 0;
                  try { modelCount = (await fetchModelCatalog(info, undefined, true)).rows?.length || 0; } catch {}
                  return buildOAuthCredential(info, businessStoken, uk, "Chrome 登录", { source: "chrome-login", modelCount });
                } finally {
                  if (win && typeof win.close === "function") { try { await win.close(); } catch {} }
                }
              },
            };
          },
        },

        // 方式 2：粘贴完整百度 Cookie / BDUSS
        {
          type: "oauth",
          label: "粘贴百度 Cookie / BDUSS 登录（含 BDUSS，推荐同时含 PTOKEN 或 STOKEN）",
          prompts: [
            {
              type: "password",
              key: "cookie",
              message: "百度完整 Cookie（或 BDUSS=...; PTOKEN=... / 纯 BDUSS）",
              placeholder: "BDUSS=...; PTOKEN=...; BAIDUID=...",
              validate: (v) => (String(v || "").trim() ? undefined : "必填"),
            },
            {
              type: "password",
              key: "stoken",
              message: "STOKEN（可选，若上面已粘贴整段 Cookie 则留空）",
              required: false,
            },
          ],
          async authorize(inputs) {
            const info = parseCookieInput(inputs?.cookie, inputs?.stoken);
            return {
              url: "",
              instructions: "正在在线校验百度 Cookie 并换取库库AI 业务 STOKEN…",
              method: "auto",
              opened: true,
              async callback() {
                const businessStoken = await verifyCookieOrThrow(info);
                let uk = "";
                try {
                  const ur = await fetchAccountUk(info, businessStoken);
                  if (ur.json?.data?.uk) uk = String(ur.json.data.uk);
                } catch {}
                return buildOAuthCredential(info, businessStoken, uk, "粘贴 Cookie", { source: "paste-cookie" });
              },
            };
          },
        },

        // 方式 3：读取本机 Chrome / Edge 已登录的百度 Cookie（只读数据库副本 + DPAPI/AES-GCM 解密）
        {
          type: "oauth",
          label: "读取本机 Chrome / Edge 已登录的百度 Cookie（免开窗口，支持 v10 解密）",
          prompts: [
            {
              type: "select",
              key: "browser",
              message: "读取哪个本机浏览器的百度登录 Cookie",
              options: [
                { label: "Microsoft Edge（默认配置，百度系常用）", value: "edge" },
                { label: "Google Chrome（默认配置）", value: "chrome" },
              ],
            },
          ],
          async authorize(inputs) {
            const browser = inputs?.browser === "chrome" ? "chrome" : "edge";
            return {
              url: "",
              instructions: `正在只读复制本机 ${browser === "chrome" ? "Chrome" : "Edge"} 的 Cookie 数据库到临时副本并用 DPAPI/AES-GCM 解密百度 Cookie（不修改浏览器文件）…`,
              method: "auto",
              opened: true,
              async callback() {
                const cookieStr = await localBrowserReader(browser);
                const info = parseCookieInput(cookieStr);
                const businessStoken = await verifyCookieOrThrow(info);
                let uk = "";
                try {
                  const ur = await fetchAccountUk(info, businessStoken);
                  if (ur.json?.data?.uk) uk = String(ur.json.data.uk);
                } catch {}
                return buildOAuthCredential(info, businessStoken, uk, `本机 ${browser} Cookie`, { source: "local-browser", browser });
              },
            };
          },
        },
      ],

      async refresh(auth) {
        return refreshAuthSingleFlight(auth);
      },

      async loader(getAuth) {
        return {
          baseURL: BASE_URL,
          apiKey: "kukuai",
          async fetch(input, init = {}) {
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
            const pathname = (() => { try { return new URL(rawUrl, BASE_URL).pathname; } catch { return ""; } })();
            const method = String(init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();

            if (/\/models$/.test(pathname) && method === "GET") {
              const auth = (await getAuth().catch(() => null)) || {};
              try {
                const catalog = await fetchModelCatalog(authInfoFromAuth(auth), init.signal);
                const data = (catalog.rows || []).map((m) => ({
                  id: m.model_name,
                  object: "model",
                  created: Math.floor(Date.now() / 1000),
                  owned_by: "kukuai",
                  display_name: m.display_name,
                  cost_ratio: m.cost_ratio,
                }));
                return new Response(JSON.stringify({ object: "list", data }), { status: 200, headers: { "Content-Type": "application/json" } });
              } catch (e) {
                const data = Object.values(FALLBACK_MODELS).map((m) => ({ id: m.id, object: "model", created: Math.floor(Date.now() / 1000), owned_by: "kukuai" }));
                return new Response(JSON.stringify({ object: "list", data }), { status: 200, headers: { "Content-Type": "application/json" } });
              }
            }

            if (!/\/chat\/completions$/.test(pathname) || method !== "POST") {
              return new Response(JSON.stringify({ error: { message: "KukuAI 插件仅提供 /chat/completions 与 /models", type: "invalid_request_error" } }), {
                status: 404, headers: { "Content-Type": "application/json" },
              });
            }

            let chat = null;
            try {
              const rawBody = typeof init.body === "string"
                ? init.body
                : init.body instanceof Uint8Array
                  ? new TextDecoder().decode(init.body)
                  : init.body != null
                    ? await new Response(init.body).text()
                    : input?.body != null
                      ? await new Response(input.body).text()
                      : "{}";
              chat = JSON.parse(rawBody || "{}");
            } catch { chat = null; }
            if (!chat || !Array.isArray(chat.messages)) {
              return new Response(JSON.stringify({ error: { message: "请求体不是合法的 OpenAI Chat Completions JSON", type: "invalid_request_error" } }), {
                status: 400, headers: { "Content-Type": "application/json" },
              });
            }

            const auth = (await getAuth().catch(() => null)) || {};
            const info = authInfoFromAuth(auth);
            if (!info?.bduss) {
              return errorResponseFromUpstream(401, "未登录库库AI，请先完成授权（Chrome 登录或粘贴含 BDUSS 的 Cookie）", true);
            }
            const toolOpts = tbMakeToolOptions(chat);
            const { text, customInstructions } = messagesToKukuPrompt(chat.messages, toolOpts);
            if (!text.trim()) {
              return new Response(JSON.stringify({ error: { message: "messages 中没有可发送的文本内容", type: "invalid_request_error" } }), {
                status: 400, headers: { "Content-Type": "application/json" },
              });
            }

            let catalog = null;
            try { catalog = await fetchModelCatalog(info, init.signal); } catch (e) {
              if (e?.authInvalid) return errorResponseFromUpstream(401, e.message, true);
            }
            const { row: modelRow, thinkMode } = resolveModelRow(chat.model, catalog);
            const modelOut = chat.model || modelRow.model_name;
            const wantsStream = chat.stream !== false;

            try {
              const usageBox = {};
              const estIn = estTokens(text + "\n" + String(customInstructions || ""));
              const iter = await runKukuTurn(info, { modelRow, thinkMode, text, customInstructions, signal: init.signal, usageBox });
              if (wantsStream) return openaiSseResponse(modelOut, iter, toolOpts, { box: usageBox, estIn });
              let outText = "";
              let reasoning = "";
              for await (const piece of iter) {
                outText += piece.content || "";
                reasoning += piece.reasoning_content || "";
              }
              if (!outText.trim() && !reasoning.trim()) {
                return errorResponseFromUpstream(502, "库库AI 返回了空回复");
              }
              return new Response(JSON.stringify(openaiCompletionJson(modelOut, outText, reasoning, usageBox.usage, { ...toolOpts, estIn })), {
                status: 200, headers: { "Content-Type": "application/json; charset=utf-8" },
              });
            } catch (e) {
              return errorResponseFromUpstream(e?.status || 502, e?.message || String(e), Boolean(e?.authInvalid));
            }
          },
        };
      },

      async usage(getAuth) {
        const auth = (await getAuth().catch(() => null)) || {};
        const info = authInfoFromAuth(auth);
        if (!info?.bduss) return { error: "未登录库库AI", signIn: "kept", windows: [] };
        try {
          const data = await kukuJson(info, "/bizapi/gfpro/getgfvipremain", {});
          const list = Array.isArray(data?.list) ? data.list : [];
          const creditRow = list.find((x) => Number(x?.assetType) === 1) || null;
          const durationRow = list.find((x) => Number(x?.assetType) === 2) || null;
          const creditTotal = creditRow != null ? Number(creditRow.totalPoint) : NaN;
          const durationTotal = durationRow != null ? Number(durationRow.totalPoint) : NaN;
          const isVip = data?.isVip === true;
          const creditText = Number.isFinite(creditTotal) ? `${Math.round(creditTotal)}` : null;
          // 时长字段（assetType=2，单位分钟，如 1800 对应 30 小时）
          const durHours = Number.isFinite(durationTotal) ? (Math.round((durationTotal / 60) * 10) / 10) : null;
          const windows = [];
          if (creditText !== null) {
            windows.push({
              name: "积分余额",
              balance: Number(creditTotal),
              unit: "积分",
              display: `剩余 ${creditText} 积分`,
            });
          }
          if (durHours !== null) {
            windows.push({
              name: "时长权益",
              display: `${durHours} 小时`,
            });
          }
          windows.push({
            name: "会员状态",
            aside: true,
            display: isVip ? "VIP 会员" : "免费版（非会员）",
          });
          const balanceText = creditText !== null ? `剩余积分 ${creditText}` : (durHours !== null ? `剩余时长 ${durHours} 小时` : (isVip ? "VIP 会员" : "积分查询成功"));
          return {
            balance: balanceText,
            user: (typeof auth?.accountId === "string" && auth.accountId.trim()) ? auth.accountId.replace(/(\d{3})\d{4}(\d{4})/, "$1****$2") : "库库用户",
            windows,
            actions: [{ id: "checkin", label: "立即签到" }, { id: "open_browser", label: "打开该账号浏览器" }],
          };
        } catch (e) {
          if (e?.authInvalid || e?.status === 401) return { error: "库库AI 登录态已失效（401），请重新登录", signIn: "expired", windows: [] };
          return { error: `积分查询失败：${String(e?.message || e).slice(0, 200)}`, signIn: "kept", windows: [] };
        }
      },

      async action(getAuth, _provider, { id } = {}) {
        if (id === "checkin") {
          await sleep(500 + Math.floor(Math.random() * 800));
          const r = await runKukuCheckin(getAuth);
          // 遇到需要人工确认的活动（errno 8001）或人机验证：直接把带该账号登录态的库库AI 窗口弹出来
          if (r?.outcome === "action_required" || r?.outcome === "captcha") {
            const a = await getAuth().catch(() => null);
            if (a?.refresh || a?.access) {
              openKukuaiBrowserV1(a).catch(() => null);
              return { message: String(r?.message || "") + "（已同步弹出带该账号登录态的库库AI 独立 Chrome 窗口，请在窗口内完成）" };
            }
          }
          return { message: r?.message || "签到操作已完成" };
        }
        if (id === "open_browser") {
          const a = await getAuth().catch(() => null);
          if (!(a?.refresh || a?.access)) return { message: "该账号没有登录态", signIn: "expired" };
          return openKukuaiBrowserV1(a);
        }
        return { message: `未知操作：${id || ""}` };
      },

      async checkin(getAuth) {
        try {
          return await runKukuCheckin(getAuth);
        } catch (e) {
          const until = nextBjCheckinIso(Date.now());
          if (e?.authInvalid || e?.status === 401) return { outcome: "failed", signIn: "expired", until, message: `签到异常（登录失效）：${String(e.message || e).slice(0, 150)}` };
          return { outcome: "failed", signIn: "kept", until, message: `签到异常：${String(e?.message || e).slice(0, 150)}` };
        }
      },
    },
  };
}

export default KukuAiPlugin;

// 普通对象导出内部测试钩子（宿主只把函数导出当插件入口，对象安全）
export const _internal = {
  PROVIDER_ID,
  BASE_URL,
  PASSPORT_AUTH_URL,
  FALLBACK_MODELS,
  parseCookieInput,
  authInfoFromAuth,
  messagesToKukuPrompt,
  openaiSseResponse,
  openaiCompletionJson,
  createToolStreamParser,
  tbMakeToolOptions,
  buildAuthParam,
  parseSseBlock,
  frameToDelta,
  resolveModelRow,
  nextBjCheckinIso,
  runKukuCheckin,
  runKukuTurn,
  refreshAuthSingleFlight,
  errorResponseFromUpstream,
  actFailureResult,
  resolveSessionStoken,
  postActJson,
  openKukuaiBrowserV1,
  setChromeLauncher(fn) { chromeLauncher = fn || ((opts) => launchChromeWindow(opts)); },
  setCdpCookieReader(fn) { cdpCookieReader = fn || defaultCdpCookieReader; },
  setLocalBrowserReader(fn) { localBrowserReader = fn || readLocalBaiduCookies; },
  clearCaches() { stokenCache.clear(); refreshInflight.clear(); modelCache.at = 0; modelCache.rows = null; },
};
