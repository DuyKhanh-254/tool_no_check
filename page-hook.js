/**
 * Privacy Guard — page-hook.js
 *
 * Injected into the page's main world at document_start.
 * Implements maximum-blocking spoofing of visibility / focus signals
 * while keeping element-level events (input blur, dropdown, etc.) intact.
 *
 * All overrides are guarded by a live DOM flag:
 *   document.documentElement.dataset.privacyGuardActive === "true"
 *
 * If the flag is absent or "false" every hook falls back to native behaviour.
 */
(() => {
  /* ─── Guard: run once per main frame ─────────────────────────────────── */
  if (window.__privacyGuardHookInstalled) return;
  window.__privacyGuardHookInstalled = true;

  /* ─── 0. Dispatch a fake "focus" event immediately ───────────────────── */
  /**
   * Fires a synthetic focus event on window & document right after injection.
   * This makes the page believe it just received focus, so any initialization
   * code that runs once on first-focus (e.g. exam proctoring tools) sees the
   * page as active. Runs unconditionally so it fires before settings load.
   */
  function dispatchFakeFocus() {
    try {
      const opts = { bubbles: false, cancelable: false };
      window.dispatchEvent(new FocusEvent("focus", opts));
      document.dispatchEvent(new FocusEvent("focus", opts));

      // Also fire a fake "pageshow" in case the page relies on it
      window.dispatchEvent(new PageTransitionEvent("pageshow", { bubbles: false, cancelable: false, persisted: false }));
    } catch (_) {}
  }

  // Fire immediately (document_start — DOM may not be ready yet)
  dispatchFakeFocus();

  // Fire again once DOM is ready, in case page sets up listeners in DOMContentLoaded
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", dispatchFakeFocus, { once: true, capture: true });
  }

  /* ─── Helpers ─────────────────────────────────────────────────────────── */
  const isActive = () =>
    document.documentElement?.dataset?.privacyGuardActive === "true";

  /**
   * Returns true only when the event target is the global window / document.
   * Input fields, canvases, buttons, etc. are exempted so UI remains intact.
   */
  const isGlobalTarget = (target) =>
    target === window || target === document || target === document.documentElement;

  /* ─── Events to intercept at the capture phase ───────────────────────── */
  const BLOCKED_EVENT_TYPES = [
    "visibilitychange",
    "webkitvisibilitychange",
    "blur",
    "focus",
    "pagehide",
    "freeze",
    "mouseleave",
    "mouseout",
    "fullscreenchange",
    "webkitfullscreenchange",
    "fullscreenerror",
    "webkitfullscreenerror",
    /* ── Clipboard & context-menu events ──────────────────────────────── */
    "copy",
    "cut",
    "paste",
    "contextmenu",
  ];

  /* ─── 1. Document.prototype property spoofing ────────────────────────── */
  try {
    const docProto = Document.prototype;

    /* -- visibilityState -------------------------------------------------- */
    const vsDesc = Object.getOwnPropertyDescriptor(docProto, "visibilityState")
      ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(docProto), "visibilityState");
    const nativeVisibilityState = vsDesc?.get;

    if (vsDesc && vsDesc.configurable && nativeVisibilityState) {
      Object.defineProperty(docProto, "visibilityState", {
        configurable: true,
        enumerable: vsDesc.enumerable ?? true,
        get() {
          if (isActive()) return "visible";
          return nativeVisibilityState.call(this);
        },
      });
    }

    /* -- hidden ------------------------------------------------------------ */
    const hidDesc = Object.getOwnPropertyDescriptor(docProto, "hidden")
      ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(docProto), "hidden");
    const nativeHidden = hidDesc?.get;

    if (hidDesc && hidDesc.configurable && nativeHidden) {
      Object.defineProperty(docProto, "hidden", {
        configurable: true,
        enumerable: hidDesc.enumerable ?? true,
        get() {
          if (isActive()) return false;
          return nativeHidden.call(this);
        },
      });
    }

    /* -- webkitVisibilityState (legacy) ------------------------------------ */
    const wvsDesc = Object.getOwnPropertyDescriptor(docProto, "webkitVisibilityState");
    const nativeWVS = wvsDesc?.get;
    if (wvsDesc && wvsDesc.configurable && nativeWVS) {
      Object.defineProperty(docProto, "webkitVisibilityState", {
        configurable: true,
        enumerable: wvsDesc.enumerable ?? true,
        get() {
          if (isActive()) return "visible";
          return nativeWVS.call(this);
        },
      });
    }

    /* -- webkitHidden (legacy) --------------------------------------------- */
    const whDesc = Object.getOwnPropertyDescriptor(docProto, "webkitHidden");
    const nativeWH = whDesc?.get;
    if (whDesc && whDesc.configurable && nativeWH) {
      Object.defineProperty(docProto, "webkitHidden", {
        configurable: true,
        enumerable: whDesc.enumerable ?? true,
        get() {
          if (isActive()) return false;
          return nativeWH.call(this);
        },
      });
    }
  } catch (err) {
    // Fail-safe: property spoofing failed, fall through to native.
    console.debug("[Privacy Guard] Property spoofing init error (safe):", err);
  }

  /* ─── 1b. Fullscreen API spoofing ──────────────────────────────────── */
  /**
   * Some exam pages force fullscreen and detect when the user exits.
   * We spoof all Fullscreen API properties so the page always believes
   * it is still in fullscreen mode, even after the user presses Escape.
   *
   * Spoofed properties:
   *   - document.fullscreenElement      → always document.documentElement
   *   - document.webkitFullscreenElement → always document.documentElement
   *   - document.fullscreenEnabled      → always true
   *   - document.webkitFullscreenEnabled → always true
   *   - document.exitFullscreen()       → silent no-op (resolved promise)
   *   - document.webkitExitFullscreen()  → silent no-op
   *   - document.webkitCancelFullScreen()→ silent no-op
   */
  try {
    /* -- Track the last element that entered fullscreen ------------------- */
    let _lastFullscreenElement = null;

    // Monitor requestFullscreen calls to track which element entered FS
    const nativeRequestFS = Element.prototype.requestFullscreen;
    if (nativeRequestFS) {
      Element.prototype.requestFullscreen = function patchedRequestFS(options) {
        _lastFullscreenElement = this;
        return nativeRequestFS.call(this, options);
      };
    }
    // webkit variant
    const nativeWebkitRequestFS = Element.prototype.webkitRequestFullscreen
      || Element.prototype.webkitRequestFullScreen;
    if (nativeWebkitRequestFS) {
      Element.prototype.webkitRequestFullscreen =
      Element.prototype.webkitRequestFullScreen = function patchedWKRequestFS() {
        _lastFullscreenElement = this;
        return nativeWebkitRequestFS.call(this);
      };
    }

    /* -- fullscreenElement ------------------------------------------------ */
    const fseDesc = Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenElement")
      ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Document.prototype), "fullscreenElement");
    const nativeFSE = fseDesc?.get;
    if (fseDesc && fseDesc.configurable) {
      Object.defineProperty(Document.prototype, "fullscreenElement", {
        configurable: true,
        enumerable: fseDesc.enumerable ?? true,
        get() {
          if (isActive() && _lastFullscreenElement) {
            return _lastFullscreenElement;
          }
          return nativeFSE ? nativeFSE.call(this) : null;
        },
      });
    }

    /* -- webkitFullscreenElement ------------------------------------------ */
    const wfseDesc = Object.getOwnPropertyDescriptor(Document.prototype, "webkitFullscreenElement");
    const nativeWFSE = wfseDesc?.get;
    if (wfseDesc && wfseDesc.configurable) {
      Object.defineProperty(Document.prototype, "webkitFullscreenElement", {
        configurable: true,
        enumerable: wfseDesc.enumerable ?? true,
        get() {
          if (isActive() && _lastFullscreenElement) {
            return _lastFullscreenElement;
          }
          return nativeWFSE ? nativeWFSE.call(this) : null;
        },
      });
    }

    /* -- fullscreenEnabled ------------------------------------------------ */
    const fsenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "fullscreenEnabled")
      ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Document.prototype), "fullscreenEnabled");
    const nativeFSEN = fsenDesc?.get;
    if (fsenDesc && fsenDesc.configurable) {
      Object.defineProperty(Document.prototype, "fullscreenEnabled", {
        configurable: true,
        enumerable: fsenDesc.enumerable ?? true,
        get() {
          if (isActive()) return true;
          return nativeFSEN ? nativeFSEN.call(this) : true;
        },
      });
    }

    /* -- webkitFullscreenEnabled ------------------------------------------ */
    const wfsenDesc = Object.getOwnPropertyDescriptor(Document.prototype, "webkitFullscreenEnabled");
    const nativeWFSEN = wfsenDesc?.get;
    if (wfsenDesc && wfsenDesc.configurable) {
      Object.defineProperty(Document.prototype, "webkitFullscreenEnabled", {
        configurable: true,
        enumerable: wfsenDesc.enumerable ?? true,
        get() {
          if (isActive()) return true;
          return nativeWFSEN ? nativeWFSEN.call(this) : true;
        },
      });
    }

    /* -- exitFullscreen() → silent no-op ---------------------------------- */
    const nativeExitFS = Document.prototype.exitFullscreen;
    if (typeof nativeExitFS === "function") {
      Document.prototype.exitFullscreen = function patchedExitFS() {
        if (isActive()) return Promise.resolve();
        return nativeExitFS.call(this);
      };
    }

    /* -- webkitExitFullscreen / webkitCancelFullScreen → silent no-op ----- */
    const nativeWKExitFS = Document.prototype.webkitExitFullscreen
      || Document.prototype.webkitCancelFullScreen;
    if (typeof nativeWKExitFS === "function") {
      Document.prototype.webkitExitFullscreen =
      Document.prototype.webkitCancelFullScreen = function patchedWKExitFS() {
        if (isActive()) return;
        return nativeWKExitFS.call(this);
      };
    }
  } catch (err) {
    console.debug("[Privacy Guard] Fullscreen spoofing init error (safe):", err);
  }

  /* ─── 2. document.hasFocus() spoofing ───────────────────────────────── */
  try {
    const nativeHasFocus = Document.prototype.hasFocus;
    if (typeof nativeHasFocus === "function") {
      Document.prototype.hasFocus = function patchedHasFocus() {
        if (isActive()) return true;
        return nativeHasFocus.call(this);
      };
    }
  } catch (err) {
    console.debug("[Privacy Guard] hasFocus patch error (safe):", err);
  }

  /* ─── 3. Capture-phase event blocking ───────────────────────────────── */
  /**
   * Runs in the CAPTURE phase (before any listener on the page).
   * Only blocks events whose target is window or document — never UI elements.
   */
  function captureBlocker(event) {
    if (!isActive()) return;
    if (!isGlobalTarget(event.target)) return;
    event.stopImmediatePropagation();
  }

  try {
    const targets = [window, document];
    for (const target of targets) {
      for (const type of BLOCKED_EVENT_TYPES) {
        // { capture: true } ensures we run first, before any page listener.
        target.addEventListener(type, captureBlocker, { capture: true });
      }
    }
  } catch (err) {
    console.debug("[Privacy Guard] Capture-phase block init error (safe):", err);
  }

  /* ─── 3b. Override document.addEventListener to block visibilitychange ─ */
  /**
   * Some pages add visibilitychange listeners AFTER document_start.
   * We wrap document.addEventListener so that any new visibilitychange
   * listener is silently swapped with a no-op when spoofing is active.
   * The original listener is still stored (so removeEventListener works),
   * but it will never fire real hide/blur events.
   */
  try {
    const origDocAEL = Document.prototype.addEventListener;
    Document.prototype.addEventListener = function pgDocAEL(type, listener, options) {
      if (typeof type === "string" && BLOCKED_EVENT_TYPES.includes(type.toLowerCase())) {
        // Wrap listener: only call it if the event looks like a focus/show event
        const wrappedListener = function(event) {
          if (!isActive()) return listener.call(this, event);
          // Allow "focus" and "pageshow" to pass through (they're positive signals)
          if (event.type === "focus" || event.type === "pageshow") {
            return listener.call(this, event);
          }
          // Block blur/visibilitychange/pagehide/freeze/mouseleave/mouseout
        };
        // Store mapping so removeEventListener can find the wrapped version
        listener.__pgWrapped = wrappedListener;
        return origDocAEL.call(this, type, wrappedListener, options);
      }
      return origDocAEL.call(this, type, listener, options);
    };
  } catch (err) {
    console.debug("[Privacy Guard] document.addEventListener patch error (safe):", err);
  }

  /* ─── 3c. Keep a heartbeat: re-dispatch focus every 2s if active ──────── */
  /**
   * Some proctoring / inactivity-detection tools poll focus state on an
   * interval. Sending a periodic synthetic focus event keeps the page
   * refreshed with the "you are active" signal continuously.
   */
  let _heartbeatTimer = null;
  function startHeartbeat() {
    if (_heartbeatTimer) return;
    _heartbeatTimer = setInterval(() => {
      if (!isActive()) return;
      try {
        window.dispatchEvent(new FocusEvent("focus", { bubbles: false, cancelable: false }));
      } catch (_) {}
    }, 2000);
  }
  function stopHeartbeat() {
    if (_heartbeatTimer) { clearInterval(_heartbeatTimer); _heartbeatTimer = null; }
  }

  // Start heartbeat immediately; it checks isActive() each tick so it's safe
  startHeartbeat();

  // Watch the DOM flag to start/stop heartbeat dynamically
  try {
    const observer = new MutationObserver(() => {
      if (isActive()) { startHeartbeat(); }
      else { stopHeartbeat(); }
    });
    const startObserving = () => {
      if (document.documentElement) {
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-privacy-guard-active"] });
      }
    };
    if (document.documentElement) startObserving();
    else document.addEventListener("DOMContentLoaded", startObserving, { once: true });
  } catch (err) {
    console.debug("[Privacy Guard] MutationObserver init error (safe):", err);
  }

  /* ─── 4. Patch addEventListener to BLOCK + log on global targets ─────── */
  /**
   * Intercepts EventTarget.prototype.addEventListener so that ANY listener
   * registered on window / document / documentElement for a blocked event
   * (blur, visibilitychange, etc.) is wrapped in a guard.
   *
   * When spoofing is active the wrapped listener silently drops
   * blur / visibilitychange / pagehide / freeze / mouseleave / mouseout
   * but still allows focus / pageshow through (positive signals).
   *
   * When spoofing is inactive the original listener runs unmodified.
   *
   * The popup monitoring layer is preserved: every registration is still
   * reported via postMessage so the popup badge counts remain accurate.
   */
  const SOURCE = "__privacy_guard__";
  const MONITORED_EVENTS = new Set(BLOCKED_EVENT_TYPES);

  function report(type, payload) {
    try {
      window.postMessage({ source: SOURCE, type, ...payload }, "*");
    } catch (_) {}
  }

  function describeTarget(target) {
    if (target === window) return "window";
    if (target === document) return "document";
    if (target === document.documentElement) return "documentElement";
    if (target === document.body) return "body";
    return target?.constructor?.name ?? "unknown";
  }

  try {
    const originalAEL = EventTarget.prototype.addEventListener;

    EventTarget.prototype.addEventListener = function patchedAEL(type, listener, options) {
      /* Report to popup regardless of whether we block */
      if (MONITORED_EVENTS.has(type) && isGlobalTarget(this)) {
        report("listener-added", { eventName: type, target: describeTarget(this) });

        /* Wrap the listener so it is silently dropped when spoofing is on */
        if (typeof listener === "function") {
          const wrappedListener = function (event) {
            if (!isActive()) return listener.call(this, event);
            // Positive signals (focus, pageshow) always pass through
            if (event.type === "focus" || event.type === "pageshow") {
              return listener.call(this, event);
            }
            // Negative signals (blur, visibilitychange, …) → silently dropped
          };
          listener.__pgWrapped = wrappedListener;
          return originalAEL.call(this, type, wrappedListener, options);
        }
      }
      return originalAEL.call(this, type, listener, options);
    };

    /* Patch removeEventListener so pages can still un-register their own
       listeners even though we swapped them for wrapped versions. */
    const originalREL = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.removeEventListener = function patchedREL(type, listener, options) {
      if (listener && listener.__pgWrapped) {
        return originalREL.call(this, type, listener.__pgWrapped, options);
      }
      return originalREL.call(this, type, listener, options);
    };
  } catch (err) {
    console.debug("[Privacy Guard] addEventListener patch error (safe):", err);
  }

  /* ─── 5. Patch inline-handler properties (onblur, onfocus, etc.) ─────── */
  function patchInlineHandler(target, propertyName) {
    try {
      const proto = target === window ? Window.prototype : Document.prototype;
      const baseDesc =
        Object.getOwnPropertyDescriptor(proto, propertyName) ??
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(proto), propertyName);

      if (!baseDesc || !baseDesc.configurable) return;

      const eventName = propertyName.slice(2); // "onblur" → "blur"

      Object.defineProperty(target === window ? window : Document.prototype, propertyName, {
        configurable: true,
        enumerable: baseDesc.enumerable ?? true,
        get() {
          return baseDesc.get ? baseDesc.get.call(this) : this[`__pg_${propertyName}`];
        },
        set(value) {
          report("handler-set", { eventName, target: describeTarget(target) });
          if (baseDesc.set) {
            baseDesc.set.call(this, value);
          } else {
            Object.defineProperty(this, `__pg_${propertyName}`, {
              configurable: true,
              writable: true,
              value,
            });
          }
        },
      });
    } catch (err) {
      console.debug(`[Privacy Guard] patchInlineHandler(${propertyName}) error (safe):`, err);
    }
  }

  patchInlineHandler(window, "onblur");
  patchInlineHandler(window, "onfocus");
  patchInlineHandler(window, "onpagehide");
  patchInlineHandler(document, "onvisibilitychange");
  patchInlineHandler(document, "onfullscreenchange");
  patchInlineHandler(document, "onwebkitfullscreenchange");
  
  const MOUSE_BOUNDARY_EVENTS = ["mouseleave", "mouseout", "pointerleave", "pointerout"];

  try {
    /* --- 6a. Patch HTMLBodyElement.prototype.addEventListener --------------- */
    /* Đây là lớp phòng thủ chính: wrap callback TRƯỚC KHI nó được đăng ký.   */
    /* Chạy ở document_start nên sẽ patch TRƯỚC khi app.js load.              */
    const nativeBodyAEL = HTMLBodyElement.prototype.addEventListener;
    HTMLBodyElement.prototype.addEventListener = function patchedBodyAEL(type, listener, options) {
      if (typeof type === "string" && MOUSE_BOUNDARY_EVENTS.includes(type.toLowerCase())) {
        if (typeof listener === "function") {
          const wrappedListener = function (event) {
            if (isActive()) return; // ← chặn hoàn toàn khi spoofing bật
            return listener.call(this, event);
          };
          listener.__pgWrapped = wrappedListener;
          return nativeBodyAEL.call(this, type, wrappedListener, options);
        }
      }
      return nativeBodyAEL.call(this, type, listener, options);
    };

    /* --- 6b. Patch HTMLElement.prototype.addEventListener (bổ sung) -------- */
    /* Một số framework có thể gọi addEventListener thông qua HTMLElement      */
    /* prototype thay vì HTMLBodyElement prototype.                            */
    const nativeHtmlElAEL = HTMLElement.prototype.addEventListener;
    HTMLElement.prototype.addEventListener = function patchedHtmlElAEL(type, listener, options) {
      if (this === document.body || this.tagName === "BODY") {
        if (typeof type === "string" && MOUSE_BOUNDARY_EVENTS.includes(type.toLowerCase())) {
          if (typeof listener === "function") {
            const wrappedListener = function (event) {
              if (isActive()) return; // ← chặn hoàn toàn khi spoofing bật
              return listener.call(this, event);
            };
            listener.__pgWrapped = wrappedListener;
            return nativeHtmlElAEL.call(this, type, wrappedListener, options);
          }
        }
      }
      return nativeHtmlElAEL.call(this, type, listener, options);
    };

    /* --- 6c. Đăng ký capture-phase blocker trực tiếp trên body ------------ */
    /* Dùng MutationObserver để chờ body xuất hiện (vì ở document_start body   */
    /* chưa tồn tại), rồi đăng ký capture-phase mouseout/mouseleave blocker. */
    function installBodyMouseBlocker(body) {
      const bodyMouseBlocker = function(event) {
        if (!isActive()) return;
        event.stopImmediatePropagation();
        event.stopPropagation();
        event.preventDefault();
      };
      // Dùng nativeBodyAEL để tránh bị wrap lại bởi patch 6a
      for (const evType of MOUSE_BOUNDARY_EVENTS) {
        nativeBodyAEL.call(body, evType, bodyMouseBlocker, { capture: true });
      }
    }

    if (document.body) {
      installBodyMouseBlocker(document.body);
    } else {
      // Chờ body xuất hiện
      const bodyObserver = new MutationObserver((mutations, obs) => {
        if (document.body) {
          installBodyMouseBlocker(document.body);
          obs.disconnect();
        }
      });
      bodyObserver.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
      });
    }

    /* --- 6d. Chặn inline handlers trên body (onmouseleave, onmouseout) ---- */
    function patchBodyInlineHandlers() {
      if (!document.body) return;
      for (const evName of MOUSE_BOUNDARY_EVENTS) {
        const prop = "on" + evName;
        try {
          Object.defineProperty(document.body, prop, {
            configurable: true,
            enumerable: true,
            get() { return this["__pg_body_" + prop] || null; },
            set(fn) {
              this["__pg_body_" + prop] = fn;
              // no-op: don't actually set the handler — block it
            },
          });
        } catch (_) {}
      }
    }

    if (document.body) {
      patchBodyInlineHandlers();
    } else {
      document.addEventListener("DOMContentLoaded", patchBodyInlineHandlers, { once: true });
    }

  } catch (err) {
    console.debug("[Privacy Guard] Mouse fixed feature init error (safe):", err);
  }

  /* ─── 7. Keyboard shortcut anti-detection ─────────────────────────────── */
  /**
   * Trang thi (app.js) dùng document.addEventListener('keydown', ...) để:
   *   - Chặn phím F1-F12 → logViolation('KEY_SHORTCUT', ..., true)
   *   - Chặn Ctrl/Meta/Alt + C/V/X/S/P → logViolation('KEY_SHORTCUT', ..., false)
   *
   * Giải pháp: Đăng ký capture-phase keydown listener chạy TRƯỚC anti-cheat.
   * Chỉ chặn propagation cho CÁC PHÍM CỤ THỂ mà anti-cheat quan tâm.
   * Các phím thường (gõ text, Tab, Enter, v.v.) vẫn hoạt động bình thường.
   *
   * LƯU Ý: KHÔNG thêm 'keydown' vào BLOCKED_EVENT_TYPES vì điều đó sẽ
   * chặn MỌI keydown event, khiến người dùng không gõ được bài.
   */
  try {
    const BLOCKED_FKEYS = new Set([
      "F1","F2","F3","F4","F5","F6","F7","F8","F9","F10","F11","F12"
    ]);
    const BLOCKED_COMBO_KEYS = new Set(["c","v","x","s","p"]);

    function keydownBlocker(event) {
      if (!isActive()) return;

      // Chặn F1-F12 (anti-cheat log warning cho các phím này)
      if (BLOCKED_FKEYS.has(event.key)) {
        event.stopImmediatePropagation();
        return;
      }

      // Chặn Ctrl/Meta/Alt/Shift + C/V/X/S/P (anti-cheat log violation nặng)
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        if (BLOCKED_COMBO_KEYS.has(event.key.toLowerCase())) {
          event.stopImmediatePropagation();
          return;
        }
      }
    }

    // Capture phase trên cả document và window → chạy trước mọi listener khác
    document.addEventListener("keydown", keydownBlocker, { capture: true });
    window.addEventListener("keydown", keydownBlocker, { capture: true });
  } catch (err) {
    console.debug("[Privacy Guard] Keyboard shortcut bypass error (safe):", err);
  }

  /* ─── 8. DevTools timing attack bypass (performance.now spoofing) ────── */
  /**
   * Anti-cheat dùng kỹ thuật timing attack trong setInterval mỗi 1 giây:
   *
   *   const start = performance.now();
   *   debugger;  // ← nếu DevTools mở, execution pause tại đây
   *   const end = performance.now();
   *   if (end - start > 100) → logViolation('DEVTOOLS_DETECTED', ...)
   *
   * Khi DevTools đóng: debugger là no-op, delta ~0ms → không phát hiện.
   * Khi DevTools mở: debugger pause execution, delta > 100ms → bị phát hiện.
   *
   * Giải pháp: Patch Performance.prototype.now() để theo dõi "offset tích lũy".
   * Mỗi khi phát hiện khoảng nhảy bất thường (>80ms giữa 2 lần gọi liên tiếp
   * — chỉ xảy ra khi debugger pause), trừ khoảng nhảy đó vào offset.
   * Giá trị trả về = realTime - offset → timing luôn mượt mà.
   *
   * Tại sao 80ms là ngưỡng an toàn:
   *   - Giữa 2 lần performance.now() liên tiếp trong cùng sync block: <1ms
   *   - setTimeout/setInterval callback jitter: thường <50ms
   *   - Debugger pause: >100ms (thường vài giây)
   *   → 80ms phân tách rõ ràng giữa normal jitter và debugger pause
   */
  try {
    const _nativePerfNow = Performance.prototype.now;
    let _perfOffset = 0;
    let _lastRealTime = 0;
    const DEBUGGER_GAP_THRESHOLD = 80; // ms

    Performance.prototype.now = function patchedPerfNow() {
      const real = _nativePerfNow.call(this);
      if (!isActive()) return real;

      if (_lastRealTime > 0) {
        const gap = real - _lastRealTime;
        if (gap > DEBUGGER_GAP_THRESHOLD) {
          // Nén khoảng dừng debugger xuống ~1ms
          _perfOffset += (gap - 1);
        }
      }
      _lastRealTime = real;
      return real - _perfOffset;
    };
  } catch (err) {
    console.debug("[Privacy Guard] performance.now patch error (safe):", err);
  }
})();
