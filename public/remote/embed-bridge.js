(function () {
  "use strict";

  const ORIGIN = window.location.origin;
  const EMBED_SOURCE = "crossdesk-embed";
  const HOST_SOURCE = "crossdesk-host";

  const state = {
    requestId: null,
    attempted: false,
    connected: false,
    everConnected: false,
    failureSent: false,
    waitingTimer: null,
    connectTimer: null,
    disposed: false,
  };

  function post(type, payload) {
    if (window.parent === window) return;
    try {
      window.parent.postMessage(
        Object.assign({ source: EMBED_SOURCE, type: type }, payload || {}),
        ORIGIN
      );
    } catch (_) {
      /* The host may have closed the frame. */
    }
  }

  function status(value, message) {
    post("status", {
      status: value,
      message: message || "",
      requestId: state.requestId || undefined,
    });
  }

  function clearTimers() {
    if (state.waitingTimer) {
      window.clearTimeout(state.waitingTimer);
      state.waitingTimer = null;
    }
    if (state.connectTimer) {
      window.clearTimeout(state.connectTimer);
      state.connectTimer = null;
    }
  }

  function feedbackText() {
    const node = document.getElementById("connection-feedback");
    return node && node.textContent ? node.textContent.trim() : "";
  }

  function resetAttempt() {
    clearTimers();
    state.requestId = null;
    state.attempted = false;
    state.connected = false;
    state.everConnected = false;
    state.failureSent = false;
  }

  function installControlsHook() {
    const controls = window.CrossDeskSessionControls;
    if (!controls || controls.__helpdeskEmbedHooked) return;
    const original = controls.setConnected;
    if (typeof original !== "function") return;
    controls.setConnected = function (enabled) {
      const result = original.apply(this, arguments);
      onDataChannel(Boolean(enabled));
      return result;
    };
    controls.__helpdeskEmbedHooked = true;
  }

  function onDataChannel(enabled) {
    if (state.disposed) return;
    if (enabled) {
      const first = !state.everConnected;
      clearTimers();
      state.connected = true;
      state.everConnected = true;
      state.attempted = false;
      if (first) status("connected", "远程桌面已连接");
      return;
    }

    if (state.connected) {
      state.connected = false;
      state.attempted = false;
      clearTimers();
      status("disconnected", "远程会话已断开");
      return;
    }

    if (!state.attempted || state.failureSent) return;
    const attemptedId = state.requestId;
    window.setTimeout(function () {
      if (
        state.disposed ||
        state.connected ||
        !state.attempted ||
        state.requestId !== attemptedId
      ) {
        return;
      }
      state.attempted = false;
      state.failureSent = true;
      clearTimers();
      status(
        "error",
        feedbackText() || "无法建立远程连接，请检查求助端 CrossDesk 状态后重试。"
      );
    }, 220);
  }

  function fillCredentials(deviceId, password) {
    const idInput = document.getElementById("transmission-id");
    const passwordInput = document.getElementById("transmission-pwd");
    if (!idInput || !passwordInput) {
      throw new Error("CrossDesk 连接表单尚未就绪。");
    }
    idInput.value = deviceId;
    passwordInput.value = password;
    idInput.dispatchEvent(new Event("input", { bubbles: true }));
    passwordInput.dispatchEvent(new Event("input", { bubbles: true }));
    idInput.dispatchEvent(new Event("change", { bubbles: true }));
    passwordInput.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function waitForSignaling(requestId) {
    return new Promise(function (resolve, reject) {
      const startedAt = Date.now();
      const limit = 28000;

      function check() {
        if (state.disposed || state.requestId !== requestId) {
          reject(new Error("连接请求已取消。"));
          return;
        }
        const button = document.getElementById("connect");
        if (button && !button.disabled) {
          resolve();
          return;
        }
        if (Date.now() - startedAt > limit) {
          reject(
            new Error(
              feedbackText() ||
                "CrossDesk 信令服务尚未就绪，请稍后重试。"
            )
          );
          return;
        }
        state.waitingTimer = window.setTimeout(check, 120);
      }

      check();
    });
  }

  async function startConnection(message) {
    const deviceId = String(message.deviceId || "").trim();
    const password = String(message.password || "").trim();
    const requestId = String(message.requestId || "");

    if (!/^\d{9}$/.test(deviceId) || !password) {
      resetAttempt();
      status("error", "远程设备信息不完整，请重新分配该请求。");
      return;
    }

    installControlsHook();
    if (state.everConnected || state.attempted) {
      state.connected = false;
      state.everConnected = false;
      state.attempted = false;
      try {
        window.disconnect();
      } catch (_) {
        /* Start from the form regardless. */
      }
    }

    resetAttempt();
    state.requestId = requestId || "request";
    state.attempted = true;
    status("connecting", "正在连接 CrossDesk 远程设备…");

    try {
      fillCredentials(deviceId, password);
    } catch (error) {
      state.attempted = false;
      status("error", error.message);
      return;
    }

    try {
      await waitForSignaling(state.requestId);
    } catch (error) {
      if (state.requestId && state.attempted) {
        state.attempted = false;
        status("error", error.message);
      }
      return;
    }

    if (state.disposed || !state.attempted) return;

    state.connectTimer = window.setTimeout(function () {
      if (state.connected || state.disposed) return;
      const attemptedId = state.requestId;
      if (state.requestId !== attemptedId) return;
      state.attempted = false;
      state.failureSent = true;
      try {
        window.disconnect();
      } catch (_) {
        /* Ignore a late client-side teardown. */
      }
      status(
        "error",
        feedbackText() || "远程连接超时，请确认求助端在线后重试。"
      );
    }, 42000);

    try {
      window.connect();
    } catch (error) {
      clearTimers();
      state.attempted = false;
      status("error", error.message || "启动远程连接失败。");
    }
  }

  function endConnection() {
    clearTimers();
    const requestId = state.requestId;
    state.connected = false;
    state.everConnected = false;
    state.attempted = false;
    try {
      if (typeof window.disconnect === "function") window.disconnect();
    } catch (_) {
      /* Nothing to tear down. */
    }
    state.requestId = null;
    post("status", {
      status: "disconnected",
      message: "远程会话已由客服端关闭",
      requestId: requestId || undefined,
    });
  }

  window.addEventListener("message", function (event) {
    if (event.origin !== ORIGIN) return;
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.source !== HOST_SOURCE || typeof data.type !== "string") {
      return;
    }
    if (data.type === "connect") {
      void startConnection(data);
    } else if (data.type === "disconnect") {
      endConnection();
    }
  });

  function announceReady() {
    if (state.disposed) return;
    installControlsHook();
    post("ready", {
      mock: Boolean(window.CROSSDESK_EMBED && window.CROSSDESK_EMBED.mock),
      title: document.title,
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", announceReady, { once: true });
  } else {
    announceReady();
  }

  window.addEventListener("pagehide", function () {
    state.disposed = true;
    clearTimers();
  });

  window.addEventListener("pageshow", function (event) {
    if (!event.persisted) return;
    state.disposed = false;
    announceReady();
  });
})();
