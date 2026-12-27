package com.shaozhuoru.millionaire;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;

/**
 * 《百万富翁》问答游戏 · 安卓横屏版
 *
 * 用 WebView 承载原网页版前端，并做三件事：
 *   1. 强制横屏；
 *   2. 用一个合成的 http origin 提供 assets（这样 localStorage 与 fetch 才可用，
 *      直接用 file:///android_asset 会让 localStorage 失效）；
 *   3. 通过 {@link AiBridge} 把 AI 接口调用交给原生层，替代原网页版的 server.py 代理。
 */
public class MainActivity extends Activity {

    /** 合成的站点地址：仅用于拦截，不会真正发起网络请求 */
    private static final String HOST = "millionaire.local";
    private static final String BASE_URL = "http://" + HOST + "/";
    private static final String ASSET_ROOT = "www/";

    private static final String JS_BRIDGE_NAME = "AndroidBridge";

    /** 遥控器按键节流间隔，防止长按方向键时按键事件刷屏 */
    private static final long KEY_THROTTLE_MS = 70;

    private WebView webView;
    private AiBridge aiBridge;
    private long lastKeyAt = 0;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        aiBridge = new AiBridge(this, webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        // 网页版用 localStorage 记录 AI 出题历史，跨局去重，必须开启
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        // Web Audio 需要能在用户手势之外恢复上下文
        s.setMediaPlaybackRequiresUserGesture(false);

        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setBackgroundColor(Color.parseColor("#050a30"));
        webView.setWebViewClient(new AssetWebViewClient());
        webView.addJavascriptInterface(aiBridge, JS_BRIDGE_NAME);

        applyImmersive();
        webView.loadUrl(BASE_URL + "index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        applyImmersive();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------------------
    // 电视遥控器 / 方向键支持
    //
    // 拦在 dispatchKeyEvent 而不是 onKeyDown：前者是 Activity 收到按键
    // 的第一站，无论 WebView 内部有没有自己的一套方向键导航，
    // 都能保证先经过这里。
    //
    // 文本框聚焦时（电视上用遥控器打字）不拦截，把方向键让给输入法。
    // 返回键 KEYCODE_BACK 不在这里处理，仍走下面的 onBackPressed()。
    // ------------------------------------------------------------
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        String key = dpadKeyOf(event.getKeyCode());
        if (key == null || (aiBridge != null && aiBridge.isTextInputActive())) {
            return super.dispatchKeyEvent(event);
        }

        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            long now = SystemClock.uptimeMillis();
            if (now - lastKeyAt >= KEY_THROTTLE_MS) {
                lastKeyAt = now;
                sendKeyToWeb(key);
            }
        }
        // 一律消费掉，避免 WebView 再按自己的规则处理方向键
        return true;
    }

    private static String dpadKeyOf(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_UP:      return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN:    return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT:    return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT:   return "right";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER: return "enter";
            case KeyEvent.KEYCODE_ESCAPE:       return "back";
            default:                            return null;
        }
    }

    private void sendKeyToWeb(String key) {
        if (webView == null) return;
        // dispatchKeyEvent 本身就在主线程，可以直接调 evaluateJavascript
        webView.evaluateJavascript("window.__onDpad && window.__onDpad('" + key + "');", null);
    }

    // ------------------------------------------------------------
    // 返回键：先让网页决定（回开始页 / 退出），网页没处理则退出
    // ------------------------------------------------------------
    @Override
    public void onBackPressed() {
        webView.evaluateJavascript(
                "window.__androidBack && window.__androidBack();", null);
    }

    /** 供 JS 桥接调用：结束 Activity */
    public void finishApp() {
        runOnUiThread(this::finish);
    }

    // ------------------------------------------------------------
    // 沉浸式全屏（游戏观感；API 30 起该写法已废弃但依然可用）
    // ------------------------------------------------------------
    @SuppressWarnings("deprecation")
    private void applyImmersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        }
    }

    // ------------------------------------------------------------
    // 把 http://millionaire.local/* 映射到 assets/www/*
    // 在后台线程被调用，直接读 asset 即可
    // ------------------------------------------------------------
    private class AssetWebViewClient extends WebViewClient {

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return serve(request.getUrl().getEncodedPath());
        }

        @SuppressWarnings("deprecation")
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
            int q = url.indexOf('?');
            String path = q >= 0 ? url.substring(0, q) : url;
            int i = path.indexOf(HOST);
            return serve(i >= 0 ? path.substring(i + HOST.length()) : path);
        }
    }

    private WebResourceResponse serve(String path) {
        if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";

        // 去掉前导斜杠，并挡掉 ../ 越界
        String rel = path.startsWith("/") ? path.substring(1) : path;
        if (rel.contains("..")) return notFound();

        InputStream in = null;
        try {
            in = getAssets().open(ASSET_ROOT + rel);
            return new WebResourceResponse(mimeOf(rel), "utf-8", in);
        } catch (IOException e) {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { }
            }
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        try {
            return new WebResourceResponse("text/plain", "utf-8",
                    new ByteArrayInputStream("404 Not Found".getBytes("UTF-8")));
        } catch (IOException e) {
            return null;
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".gif")) return "image/gif";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }
}