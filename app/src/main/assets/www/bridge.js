// ============================================================
// AI 桥接层
//
// 原网页版（20261224a）把 AI 请求发给本地 server.py 的 /api/chat，
// 由它转发到 config.json 里配置的地址。打包成安卓应用后没有这个
// 服务端，改为：
//   - 在安卓 WebView 中：调用原生 AiBridge，由原生层代发请求
//     （绕开 CORS，且不会阻塞 WebView 的 UI 线程）；
//   - 在普通浏览器中（本地调试用）：退回直接 fetch 配置的地址，
//     此时若服务端不发 CORS 头会失败，属正常现象。
//
// 对外接口：
//   AiBridge.available()              -> 是否运行在安卓应用内
//   AiBridge.getConfig()              -> {url, apiKey, model, enableThinking, extraBody}
//   AiBridge.saveConfig(cfg)          -> {ok:true} 或 {ok:false, error:"..."}
//   AiBridge.isConfigured()           -> 是否已填写接口地址与模型名
//   AiBridge.chat(messages, temp)     -> Promise<string>
// ============================================================

(function () {
  "use strict";

  /** 浏览器调试模式下配置的存放位置（安卓上存原生 SharedPreferences） */
  const BROWSER_CFG_KEY = "mw_ai_config";

  /** 原生读取超时 300 秒，这里给 310 秒兜底，正常由原生先返回错误 */
  const TIMEOUT_MS = 310000;

  const pending = new Map();
  let seq = 0;

  function native() {
    return typeof window.AndroidBridge !== "undefined";
  }

  // ---------- 原生回调入口（由 AiBridge.settle 调用） ----------
  window.__aiOnResult = function (jsonStr) {
    let r;
    try {
      r = JSON.parse(jsonStr);
    } catch (e) {
      return;
    }
    const entry = pending.get(r.id);
    if (!entry) return;
    pending.delete(r.id);
    clearTimeout(entry.timer);
    if (r.ok) entry.resolve(r.content);
    else entry.reject(new Error(r.error || "AI 调用失败"));
  };

  // ---------- 配置 ----------
  function emptyConfig() {
    return { url: "", apiKey: "", model: "", enableThinking: false, extraBody: "" };
  }

  function getConfig() {
    if (native()) {
      try {
        const o = JSON.parse(window.AndroidBridge.getConfig() || "{}");
        return Object.assign(emptyConfig(), o);
      } catch (e) {
        return emptyConfig();
      }
    }
    // 浏览器调试模式
    try {
      const o = JSON.parse(localStorage.getItem(BROWSER_CFG_KEY) || "{}");
      return Object.assign(emptyConfig(), o);
    } catch (e) {
      return emptyConfig();
    }
  }

  function saveConfig(cfg) {
    if (native()) {
      const res = window.AndroidBridge.saveConfig(JSON.stringify(cfg));
      if (res === "ok") return { ok: true };
      return { ok: false, error: String(res).replace(/^错误:\s*/, "") };
    }
    try {
      localStorage.setItem(BROWSER_CFG_KEY, JSON.stringify(cfg));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: "保存失败：" + e.message };
    }
  }

  function isConfigured() {
    const c = getConfig();
    return !!(c.url && c.model);
  }

  // ---------- 调用 ----------

  /** 安卓原生通道 */
  function chatNative(messages, temperature) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("AI 响应超时"));
      }, TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      try {
        window.AndroidBridge.chat(
          JSON.stringify({ id: id, messages: messages, temperature: temperature })
        );
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("桥接调用失败：" + e.message));
      }
    });
  }

  /** 浏览器直连通道（仅用于本地调试） */
  async function chatDirect(cfg, messages, temperature) {
    const body = { model: cfg.model, messages: messages, stream: false };
    if (temperature != null) body.temperature = temperature;
    if (cfg.enableThinking === false) {
      body.chat_template_kwargs = { enable_thinking: false };
    }
    if (cfg.extraBody) {
      try {
        Object.assign(body, JSON.parse(cfg.extraBody));
      } catch (e) {
        throw new Error("附加参数不是合法的 JSON 对象");
      }
    }

    const headers = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers["Authorization"] = "Bearer " + cfg.apiKey;

    let resp;
    try {
      resp = await fetch(cfg.url, {
        method: "POST",
        headers: headers,
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new Error("无法连接 AI 接口：" + e.message);
    }

    const text = await resp.text();
    if (!resp.ok) throw new Error("AI 接口返回 " + resp.status + "：" + text.slice(0, 300));

    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error("AI 返回的不是合法 JSON");
    }
    const content =
      data && data.choices && data.choices[0] &&
      data.choices[0].message && data.choices[0].message.content;
    if (!content) throw new Error("AI 返回内容为空");
    return String(content);
  }

  async function chat(messages, temperature) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.model) {
      throw new Error("尚未配置 AI 接口，请先在设置里填写接口地址和模型名称");
    }
    return native() ? chatNative(messages, temperature) : chatDirect(cfg, messages, temperature);
  }

  window.AiBridge = {
    available: native,
    getConfig: getConfig,
    saveConfig: saveConfig,
    isConfigured: isConfigured,
    chat: chat,
  };
})();