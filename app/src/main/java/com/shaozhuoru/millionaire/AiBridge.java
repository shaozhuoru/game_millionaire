package com.shaozhuoru.millionaire;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.Iterator;

/**
 * 网页与原生之间的桥接层，替代原网页版里 server.py 的 /api/chat 代理。
 *
 * 职责：
 *   1. 读写 AI 接口配置（url / api_key / model / enable_thinking / extra_body），
 *      存放在本应用的 SharedPreferences 里；
 *   2. 代发 AI 请求（OpenAI 兼容的 /v1/chat/completions 格式）。
 *
 * 之所以放在原生层而不是让网页直接 fetch：
 *   - 避开跨域（CORS）限制——很多本地推理服务不发 CORS 头；
 *   - 请求在后台线程执行，不会卡住 WebView 的 UI；
 *   - 超时可以设得很长（思考型模型可能要几分钟）。
 *
 * 调用约定（见 assets/www/bridge.js）：
 *   AndroidBridge.getConfig()            -> JSON 字符串（同步）
 *   AndroidBridge.saveConfig(json)       -> "ok" 或 "错误说明"（同步）
 *   AndroidBridge.chat(json)             -> 立即返回，结果通过
 *                                           window.__aiOnResult(json) 回调
 *   AndroidBridge.exitApp()              -> 退出应用
 *   AndroidBridge.setTextInputActive(b)  -> 告知网页焦点是否落在文本框上
 *                                           （电视遥控器据此放行方向键给输入法）
 */
public class AiBridge {

    private static final String PREFS = "ai_config";
    private static final String K_URL = "ai_url";
    private static final String K_KEY = "ai_api_key";
    private static final String K_MODEL = "ai_model";
    private static final String K_THINKING = "ai_enable_thinking";
    private static final String K_EXTRA = "ai_extra_body";

    /**
     * 默认的连接与读取超时（毫秒）。思考型模型可能很慢，读取给足时间。
     * 单次请求可以在请求 JSON 里带 timeoutMs 把这两个值一起覆盖掉
     * —— AI 出题要求尽快出结果，用的就是短超时。
     */
    private static final int CONNECT_TIMEOUT = 20_000;
    private static final int READ_TIMEOUT = 300_000;

    private final Context context;
    private final Activity activity;
    private final WebView webView;

    /**
     * 网页上的文本框是否正持有焦点。
     * @JavascriptInterface 方法运行在 JavaBridge 线程，所以用 volatile。
     */
    private volatile boolean textInputActive = false;

    public AiBridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.context = activity.getApplicationContext();
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------
    // 配置读写
    // ------------------------------------------------------------

    /** 同步返回当前配置，供网页启动时读取。 */
    @JavascriptInterface
    public String getConfig() {
        SharedPreferences p = prefs();
        JSONObject o = new JSONObject();
        try {
            o.put("url", p.getString(K_URL, ""));
            o.put("apiKey", p.getString(K_KEY, ""));
            o.put("model", p.getString(K_MODEL, ""));
            o.put("enableThinking", p.getBoolean(K_THINKING, false));
            o.put("extraBody", p.getString(K_EXTRA, ""));
        } catch (Exception e) {
            // JSONObject 只在 put 受检异常时抛，这里理论上不会发生
            return "{}";
        }
        return o.toString();
    }

    /**
     * 保存配置。字段缺省时保留原值，传空字符串表示清空。
     *
     * @return "ok"，或一段以 "错误:" 开头的说明
     */
    @JavascriptInterface
    public String saveConfig(String json) {
        SharedPreferences.Editor ed = prefs().edit();
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);

            if (o.has("url")) {
                String url = o.optString("url", "").trim();
                if (!url.isEmpty() && !url.startsWith("http://") && !url.startsWith("https://")) {
                    return "错误: 接口地址必须以 http:// 或 https:// 开头";
                }
                ed.putString(K_URL, url);
            }
            if (o.has("apiKey")) ed.putString(K_KEY, o.optString("apiKey", "").trim());
            if (o.has("model")) ed.putString(K_MODEL, o.optString("model", "").trim());
            if (o.has("enableThinking")) ed.putBoolean(K_THINKING, o.optBoolean("enableThinking", false));
            if (o.has("extraBody")) {
                String extra = o.optString("extraBody", "").trim();
                if (!extra.isEmpty()) {
                    // 先验证是合法 JSON 对象，避免把坏配置存进去
                    new JSONObject(extra);
                }
                ed.putString(K_EXTRA, extra);
            }
            ed.apply();
            return "ok";
        } catch (org.json.JSONException e) {
            return "错误: " + e.getMessage();
        }
    }

    // ------------------------------------------------------------
    // AI 调用
    // ------------------------------------------------------------

    /**
     * 异步发起一次对话请求。入参形如：
     * {"id":1,"messages":[{"role":"system","content":"..."}],"temperature":0.9}
     *
     * 可选字段 timeoutMs：本次请求的超时毫秒数，连接与读取共用同一个值；
     * 不传（或传 0）就用 CONNECT_TIMEOUT / READ_TIMEOUT。
     *
     * 结果（无论成败）通过 window.__aiOnResult(json) 回调，
     * 其中 json 形如 {"id":1,"ok":true,"content":"..."} 或 {"id":1,"ok":false,"error":"..."}。
     */
    @JavascriptInterface
    public void chat(String requestJson) {
        final int id;
        final JSONArray messages;
        final Double temperature;
        final int timeoutMs;

        try {
            JSONObject req = new JSONObject(requestJson == null ? "{}" : requestJson);
            id = req.optInt("id", 0);
            messages = req.optJSONArray("messages");
            temperature = req.has("temperature") && !req.isNull("temperature")
                    ? req.optDouble("temperature", 0.0)
                    : null;
            int tout = req.optInt("timeoutMs", 0);
            timeoutMs = tout > 0 ? tout : 0;
            if (messages == null || messages.length() == 0) {
                throw new IllegalArgumentException("请求缺少 messages");
            }
        } catch (Exception e) {
            settle(0, false, null, "请求格式错误: " + e.getMessage());
            return;
        }

        // 每次请求都重新读配置：用户在设置页改了之后立即生效，无需重启
        final SharedPreferences p = prefs();
        final String url = p.getString(K_URL, "").trim();
        final String model = p.getString(K_MODEL, "").trim();
        final String apiKey = p.getString(K_KEY, "").trim();
        final boolean enableThinking = p.getBoolean(K_THINKING, false);
        final String extraBody = p.getString(K_EXTRA, "").trim();

        if (url.isEmpty() || model.isEmpty()) {
            settle(id, false, null, "尚未配置 AI 接口，请先在设置里填写接口地址和模型名称");
            return;
        }

        final long started = System.currentTimeMillis();
        Thread t = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                JSONObject payload = new JSONObject();
                payload.put("model", model);
                payload.put("messages", messages);
                payload.put("stream", false);
                if (temperature != null) payload.put("temperature", temperature);

                // 与原网页版 server.py 行为一致：关闭 thinking 时附加该参数
                if (!enableThinking) {
                    payload.put("chat_template_kwargs",
                            new JSONObject().put("enable_thinking", false));
                }
                if (!extraBody.isEmpty()) {
                    // 允许自定义附加参数，合并进请求体（可覆盖上面的字段）
                    // 注意：Android 自带的 org.json 没有 keySet()，用 keys() 迭代器
                    JSONObject extra = new JSONObject(extraBody);
                    Iterator<String> keys = extra.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        payload.put(k, extra.get(k));
                    }
                }

                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("POST");
                // 传了 timeoutMs 就整次请求都用它，否则用默认值
                conn.setConnectTimeout(timeoutMs > 0 ? timeoutMs : CONNECT_TIMEOUT);
                conn.setReadTimeout(timeoutMs > 0 ? timeoutMs : READ_TIMEOUT);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setRequestProperty("Accept", "application/json");
                if (!apiKey.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + apiKey);

                byte[] body = payload.toString().getBytes(Charset.forName("UTF-8"));
                conn.setFixedLengthStreamingMode(body.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body);
                }

                int code = conn.getResponseCode();
                String text = readStream(code >= 200 && code < 300 ? conn.getInputStream()
                                                                    : conn.getErrorStream());

                if (code < 200 || code >= 300) {
                    settle(id, false, null, "AI 接口返回 " + code + "：" + truncate(text, 300));
                    return;
                }

                String content = extractContent(text);
                if (content == null) {
                    settle(id, false, null, "AI 返回内容为空或格式不符：" + truncate(text, 300));
                    return;
                }
                settle(id, true, content, null);

            } catch (SocketTimeoutException e) {
                // 连上了但对方迟迟不回话，跟「根本连不上」是两回事，分开报
                settle(id, false, null, "AI 接口响应超时（已等待 "
                        + ((System.currentTimeMillis() - started) / 1000) + " 秒）");
            } catch (IOException e) {
                settle(id, false, null, "无法连接 AI 接口：" + e.getMessage());
            } catch (Exception e) {
                settle(id, false, null, "调用出错：" + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "ai-chat");
        t.setDaemon(true);
        t.start();
    }

    /** 从 OpenAI 兼容响应里取出回复正文 */
    private static String extractContent(String body) throws Exception {
        JSONObject o = new JSONObject(body);
        JSONArray choices = o.optJSONArray("choices");
        if (choices == null || choices.length() == 0) return null;
        JSONObject msg = choices.getJSONObject(0).optJSONObject("message");
        if (msg == null) return null;
        String content = msg.optString("content", null);
        return (content == null || content.trim().isEmpty()) ? null : content;
    }

    private static String readStream(InputStream in) throws IOException {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, Charset.forName("UTF-8")))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line).append('\n');
        }
        return sb.toString();
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        String oneLine = s.replaceAll("\\s+", " ").trim();
        return oneLine.length() <= max ? oneLine : oneLine.substring(0, max) + "…";
    }

    /** 把结果回送给网页。必须在主线程执行 evaluateJavascript。 */
    private void settle(int id, boolean ok, String content, String error) {
        try {
            JSONObject out = new JSONObject();
            out.put("id", id);
            out.put("ok", ok);
            if (ok) out.put("content", content == null ? "" : content);
            else out.put("error", error == null ? "未知错误" : error);

            final String js = "window.__aiOnResult && window.__aiOnResult("
                    + JSONObject.quote(out.toString()) + ");";

            activity.runOnUiThread(() -> {
                if (webView != null) webView.evaluateJavascript(js, null);
            });
        } catch (Exception e) {
            // 回调本身失败时只能放弃，网页侧有超时兜底
        }
    }

    // ------------------------------------------------------------
    // 退出应用（网页返回键按到底时调用）
    // ------------------------------------------------------------
    @JavascriptInterface
    public void exitApp() {
        activity.runOnUiThread(activity::finish);
    }

    // ------------------------------------------------------------
    // 遥控器：文本框焦点状态
    // 网页在 focusin/focusout 时同步过来，
    // MainActivity 据此决定要不要拦截方向键（见 dpad.js）。
    // ------------------------------------------------------------
    @JavascriptInterface
    public void setTextInputActive(boolean active) {
        textInputActive = active;
    }

    public boolean isTextInputActive() {
        return textInputActive;
    }
}