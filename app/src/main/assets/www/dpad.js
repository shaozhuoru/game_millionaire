// ============================================================
// 电视遥控器 / 方向键支持
//
// 安卓电视、电视盒子的遥控器通常只有「上下左右 + 确认 + 返回」。
// 原生层（MainActivity.dispatchKeyEvent）把方向键翻译成字符串后
// 调用 window.__onDpad(key)，处理都在这里；返回键仍走 __androidBack()。
//
// 这里维护一个「遥控器光标」：
//   - 按几何位置找同方向上最近的元素，而不是死板的 DOM 顺序，
//     这样 2×2 的选项、左右分栏的锦囊栏都能自然移动；
//   - 光标用 .dpad-focus 类高亮（样式见 style-android.css）；
//   - 确认键触发 click()，等价于用手指点一下。
//
// 手指或鼠标一碰屏幕就清掉光标，不影响触屏玩法。
// ============================================================

(function () {
  "use strict";

  const FOCUS_CLASS = "dpad-focus";

  const SELECTOR =
    'button, input, textarea, select, summary, [tabindex]:not([tabindex="-1"])';

  const byId = (id) => document.getElementById(id);
  const isOpen = (el) => !!el && !el.classList.contains("hidden");

  // ---------- 当前该接收遥控操作的区域 ----------
  // 弹层盖在页面上时，方向键只应该在弹层里走，不能穿到后面的页面
  function activeRoot() {
    if (isOpen(byId("loading"))) return null; // 加载中没有可操作项
    if (isOpen(byId("modal"))) return byId("modal");
    if (isOpen(byId("confirm-modal"))) return byId("confirm-modal");
    return document.querySelector(".screen.active");
  }

  function usable(el) {
    if (!el || el.disabled) return false;
    if (el.classList.contains("hidden") || el.classList.contains("eliminated")) return false;
    if (el.closest(".hidden")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  function candidates() {
    const root = activeRoot();
    if (!root) return [];
    return Array.prototype.slice.call(root.querySelectorAll(SELECTOR)).filter(usable);
  }

  // ---------- 方向导航 ----------
  function center(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  /** 沿 dir 找最近的可聚焦元素；同方向没有则返回 null */
  function nextIn(dir, list, from) {
    if (!from) return null;
    const c = center(from);
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el === from) continue;
      const p = center(el);
      const dx = p.x - c.x;
      const dy = p.y - c.y;

      let primary, cross;
      if (dir === "left") {
        if (dx > -1) continue;
        primary = -dx; cross = Math.abs(dy);
      } else if (dir === "right") {
        if (dx < 1) continue;
        primary = dx; cross = Math.abs(dy);
      } else if (dir === "up") {
        if (dy > -1) continue;
        primary = -dy; cross = Math.abs(dx);
      } else {
        if (dy < 1) continue;
        primary = dy; cross = Math.abs(dx);
      }

      // 主轴距离为主，偏离主轴的代价给得更高，避免斜着乱跳
      const score = primary + cross * 2;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    return best;
  }

  // ---------- 光标 ----------
  function clearFocus() {
    const els = document.querySelectorAll("." + FOCUS_CLASS);
    for (let i = 0; i < els.length; i++) els[i].classList.remove(FOCUS_CLASS);
  }

  function setFocus(el) {
    clearFocus();
    if (!el) return;
    el.classList.add(FOCUS_CLASS);
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    // block:"nearest" 只滚动真正需要滚的容器，尽量不牵动整页
    try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (e) { /* 老 WebView 不支持参数 */ }
  }

  /** 第一次按方向键时光标落在哪：优先带 data-dpad-default 的元素 */
  function defaultTarget(list) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].hasAttribute("data-dpad-default")) return list[i];
    }
    return list[0] || null;
  }

  /** 清掉光标与 DOM 焦点（切屏、返回键时调用） */
  window.__dpadReset = function () {
    clearFocus();
    const a = document.activeElement;
    if (a && a !== document.body && typeof a.blur === "function") a.blur();
  };

  // ---------- 原生层调用入口 ----------
  window.__onDpad = function (key) {
    const list = candidates();
    if (!list.length) return;

    const cur = document.activeElement;
    const from = list.indexOf(cur) >= 0 ? cur : null;

    if (key === "enter") {
      const t = from || defaultTarget(list);
      if (t) { setFocus(t); t.click(); }
      return;
    }

    if (key === "back") {
      if (window.__androidBack) window.__androidBack();
      return;
    }

    setFocus(nextIn(key, list, from) || defaultTarget(list));
  };

  // 触屏 / 鼠标操作时取消遥控器光标，免得和触屏高亮叠在一起
  ["pointerdown", "touchstart"].forEach(function (evt) {
    document.addEventListener(evt, clearFocus, true);
  });

  // ---------- 把「文本框是否聚焦」告诉原生层 ----------
  // 聚焦文本框时（电视上用遥控器打字）方向键要让给输入法，
  // 原生层据此停止拦截按键。
  let lastTextActive = false;

  function isTextField(el) {
    if (!el) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName !== "INPUT") return false;
    const t = (el.type || "").toLowerCase();
    return t !== "checkbox" && t !== "radio" && t !== "button" && t !== "submit";
  }

  function reportTextInput() {
    const active = isTextField(document.activeElement);
    if (active === lastTextActive) return;
    lastTextActive = active;
    if (window.AndroidBridge && window.AndroidBridge.setTextInputActive) {
      try { window.AndroidBridge.setTextInputActive(active); } catch (e) { /* 忽略 */ }
    }
  }

  document.addEventListener("focusin", reportTextInput, true);
  // focusout 时 activeElement 还没更新，延后一拍再读
  document.addEventListener("focusout", function () { setTimeout(reportTextInput, 0); }, true);
})();