(function () {
  "use strict";

  const ORIGIN = window.location.origin;
  const EMBED_SOURCE = "crossdesk-embed";
  const HOST_SOURCE = "crossdesk-host";

  const els = {
    dot: document.getElementById("status-dot"),
    chip: document.getElementById("connection-chip"),
    time: document.getElementById("desktop-time"),
    notice: document.getElementById("notice"),
    sig: document.getElementById("sig"),
    connecting: document.getElementById("connecting"),
    connectTitle: document.getElementById("connect-title"),
    connectCopy: document.getElementById("connect-copy"),
    connectDevice: document.getElementById("connect-device"),
    cursor: document.getElementById("fake-cursor"),
  };

  const state = {
    requestId: null,
    deviceId: null,
    connected: false,
    connectTimer: null,
    clockTimer: null,
    cursorTimer: null,
  };

  function post(type, payload) {
    if (window.parent === window) return;
    try {
      window.parent.postMessage(
        Object.assign({ source: EMBED_SOURCE, type: type }, payload || {}),
        ORIGIN
      );
    } catch (_) {
      /* Parent frame may be gone. */
    }
  }

  function setClock() {
    const now = new Date();
    els.time.textContent = now.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function setConnecting(on) {
    els.connecting.classList.toggle("done", !on);
  }

  function setConnectedUi() {
    state.connected = true;
    els.dot.classList.add("live");
    els.chip.textContent = "模拟已连接";
    els.sig.textContent = "SIMULATED SESSION / CONNECTED";
    els.notice.textContent =
      "示例数据 · 这是本地模拟的远程桌面。真实环境会在此显示 CrossDesk 画面。";
    els.connectTitle.textContent = "模拟连接已建立";
    els.connectCopy.textContent = "客服端现在可以体验远程协助界面。";
    setConnecting(false);
  }

  function setIdleUi() {
    state.connected = false;
    els.dot.classList.remove("live");
    els.chip.textContent = "等待连接";
    els.sig.textContent = "SIMULATED / NO REAL SESSION";
    els.notice.textContent =
      "示例数据 · 当前为本地模拟远程桌面，未连接任何真实设备。";
    els.connectTitle.textContent = "正在建立远程连接";
    els.connectCopy.textContent = "正在协商加密画面，请稍候…";
    setConnecting(true);
  }

  function stopMotion() {
    if (state.cursorTimer) {
      window.clearInterval(state.cursorTimer);
      state.cursorTimer = null;
    }
  }

  function startMotion() {
    stopMotion();
    let index = 0;
    const points = [
      [52, 38],
      [62, 48],
      [70, 34],
      [46, 58],
      [58, 66],
    ];
    state.cursorTimer = window.setInterval(function () {
      if (!state.connected) return;
      index = (index + 1) % points.length;
      const point = points[index];
      els.cursor.style.left = point[0] + "%";
      els.cursor.style.top = point[1] + "%";
    }, 2400);
  }

  function clearTimers() {
    if (state.connectTimer) {
      window.clearTimeout(state.connectTimer);
      state.connectTimer = null;
    }
    stopMotion();
  }

  function connect(message) {
    const requestId = String(message.requestId || "");
    const deviceId = String(message.deviceId || "").trim();
    if (!/^\d{9}$/.test(deviceId)) {
      post("status", {
        status: "error",
        message: "模拟连接缺少有效的 9 位设备 ID。",
        requestId: requestId || undefined,
      });
      return;
    }

    clearTimers();
    state.requestId = requestId || null;
    state.deviceId = deviceId;
    setIdleUi();
    els.connectDevice.textContent = "设备 " + deviceId.slice(0, 3) + " " + deviceId.slice(3, 6) + " " + deviceId.slice(6);
    post("status", {
      status: "connecting",
      message: "正在建立模拟远程连接…",
      requestId: requestId || undefined,
    });

    state.connectTimer = window.setTimeout(function () {
      if (!state.requestId) return;
      setConnectedUi();
      startMotion();
      post("status", {
        status: "connected",
        message: "模拟远程桌面已连接",
        requestId: state.requestId || undefined,
      });
    }, 1100);
  }

  function disconnect() {
    clearTimers();
    const requestId = state.requestId;
    state.requestId = null;
    state.deviceId = null;
    setIdleUi();
    post("status", {
      status: "disconnected",
      message: "模拟远程会话已断开",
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
      connect(data);
    } else if (data.type === "disconnect") {
      disconnect();
    }
  });

  const stage = document.querySelector(".stage");
  if (stage) {
    stage.addEventListener("pointermove", function (event) {
      if (!state.connected) return;
      const rect = stage.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * 100;
      const y = ((event.clientY - rect.top) / rect.height) * 100;
      els.cursor.style.left = Math.max(4, Math.min(96, x)) + "%";
      els.cursor.style.top = Math.max(4, Math.min(96, y)) + "%";
    });
  }

  state.clockTimer = window.setInterval(setClock, 1000);
  setClock();
  setIdleUi();

  window.addEventListener("pagehide", function () {
    clearTimers();
    if (state.clockTimer) window.clearInterval(state.clockTimer);
  });

  post("ready", {
    mock: true,
    title: document.title,
  });
})();
