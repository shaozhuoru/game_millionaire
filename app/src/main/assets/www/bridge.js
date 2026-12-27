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
//   AiBridge.chat(messages, temp, timeoutMs) -> Promise<string>
//     timeoutMs 可选：本次调用的超时毫秒数，不传用默认的 300 秒。
//     game.js 里所有调用都显式传 10 秒（见 AI_TIMEOUT_MS）。
//
// ⚠ 语法约束：本文件与 game.js 都不得使用 async/await。
//   部分安卓电视盒子的 WebView 停在 Chromium 52，async 函数是
//   Chrome 55 才有的语法，解析阶段就会抛 SyntaxError，整个脚本
//   一行都不会执行（页面看着正常，点什么都没反应）。
//   改用 Promise 链，行为完全等价。
// ============================================================

(function () {
  "use strict";

  /** 浏览器调试模式下配置的存放位置（安卓上存原生 SharedPreferences） */
  const BROWSER_CFG_KEY = "mw_ai_config";

  /** 默认超时（毫秒），与原生 AiBridge 的 READ_TIMEOUT 对应 */
  const DEFAULT_TIMEOUT_MS = 300000;

  /**
   * 兜底超时的余量。正常由原生先超时并回调，这里只防「原生压根没回调」
   * 那种情况 —— 否则加载层会一直转下去。
   */
  const TIMEOUT_MARGIN_MS = 15000;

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
  function chatNative(messages, temperature, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const limit = timeoutMs || DEFAULT_TIMEOUT_MS;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("AI 响应超时"));
      }, limit + TIMEOUT_MARGIN_MS);
      pending.set(id, { resolve, reject, timer });

      // 只在调用方显式指定时传下去。不传的话原生会用自己的默认值
      // （连接 20 秒 / 读取 300 秒）—— 别把连接超时也一起放宽成 300 秒。
      const payload = { id: id, messages: messages, temperature: temperature };
      if (timeoutMs) payload.timeoutMs = timeoutMs;

      try {
        window.AndroidBridge.chat(JSON.stringify(payload));
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("桥接调用失败：" + e.message));
      }
    });
  }

  /** 浏览器直连通道（仅用于本地调试）。注意没有实现超时，timeoutMs 对它无效 */
  function chatDirect(cfg, messages, temperature) {
    const body = { model: cfg.model, messages: messages, stream: false };
    if (temperature != null) body.temperature = temperature;
    if (cfg.enableThinking === false) {
      body.chat_template_kwargs = { enable_thinking: false };
    }
    if (cfg.extraBody) {
      try {
        Object.assign(body, JSON.parse(cfg.extraBody));
      } catch (e) {
        return Promise.reject(new Error("附加参数不是合法的 JSON 对象"));
      }
    }

    const headers = { "Content-Type": "application/json" };
    if (cfg.apiKey) headers["Authorization"] = "Bearer " + cfg.apiKey;

    return fetch(cfg.url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body),
    })
      // fetch 本身的失败（连不上、DNS 等）统一换成可读的提示
      .catch(function (e) {
        throw new Error("无法连接 AI 接口：" + e.message);
      })
      .then(function (resp) {
        // resp.text() 也是 Promise，一并串进来
        return resp.text().then(function (text) {
          return { ok: resp.ok, status: resp.status, text: text };
        });
      })
      .then(function (r) {
        if (!r.ok) throw new Error("AI 接口返回 " + r.status + "：" + r.text.slice(0, 300));

        let data;
        try {
          data = JSON.parse(r.text);
        } catch (e) {
          throw new Error("AI 返回的不是合法 JSON");
        }
        const content =
          data && data.choices && data.choices[0] &&
          data.choices[0].message && data.choices[0].message.content;
        if (!content) throw new Error("AI 返回内容为空");
        return String(content);
      });
  }

  function chat(messages, temperature, timeoutMs) {
    const cfg = getConfig();
    if (!cfg.url || !cfg.model) {
      return Promise.reject(
        new Error("尚未配置 AI 接口，请先在设置里填写接口地址和模型名称")
      );
    }
    return native()
      ? chatNative(messages, temperature, timeoutMs)
      : chatDirect(cfg, messages, temperature);
  }

  window.AiBridge = {
    available: native,
    getConfig: getConfig,
    saveConfig: saveConfig,
    isConfigured: isConfigured,
    chat: chat,
  };
})();