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

  /* ─── 4. Patch addEventListener to log (keep monitoring intact) ──────── */
  /**
   * We keep the monitoring / reporting layer from the original design so
   * the popup can still show which hooks the page tries to register.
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
      if (MONITORED_EVENTS.has(type) && isGlobalTarget(this)) {
        report("listener-added", { eventName: type, target: describeTarget(this) });
      }
      return originalAEL.call(this, type, listener, options);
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
})();
