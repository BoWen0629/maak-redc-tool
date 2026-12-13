(function () {
  "use strict";

  const UI = window.HelpdeskUI;
  const ACTIVE = new Set(["waiting", "offline", "assigned", "connected"]);
  const FINAL = new Set(["completed", "cancelled", "expired"]);
  const POLL_MS = 5000;

  const state = {
    request: null,
    heartbeatMs: 5000,
    pollTimer: null,
    heartbeatTimer: null,
    tickTimer: null,
    cancelTimer: null,
    cancelArmed: false,
    submitting: false,
    elapsed: { baseMs: 0, at: 0 },
  };

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function cache() {
    [
      "help-form-panel", "help-form", "display-name", "device-id", "device-password",
      "toggle-password", "note", "form-error", "submit-button", "queue-view",
      "queue-badge", "queue-id", "queue-running", "queue-final", "final-mark",
      "final-title", "final-message", "restart-button", "queue-live", "wait-timer",
      "queue-position", "queue-agent", "queue-status-label", "queue-warning",
      "queue-warning-title", "queue-warning-text", "request-device",
      "cancel-button", "request-summary", "read-identity",
    ].forEach((id) => {
      els[id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = $(id);
    });
  }

  function setText(node, value) {
    if (node) node.textContent = value == null ? "" : String(value);
  }

  function setError(message) {
    if (!els.formError) return;
    els.formError.textContent = message || "";
    els.formError.classList.toggle("visible", Boolean(message));
  }

  function clearTimers() {
    clearInterval(state.pollTimer);
    clearInterval(state.heartbeatTimer);
    clearInterval(state.tickTimer);
    clearTimeout(state.cancelTimer);
    state.pollTimer = null;
    state.heartbeatTimer = null;
    state.tickTimer = null;
    state.cancelTimer = null;
  }

  // Elapsed time is anchored to the server clock (waitMs in the snapshot) so a
  // skewed client clock (common in VMs) can no longer make the timer disagree
  // with the agent console.
  function setRequest(request) {
    state.request = request;
    state.elapsed = {
      baseMs: request && Number.isFinite(request.waitMs) ? request.waitMs : 0,
      at: Date.now(),
    };
  }

  function isActive() {
    return state.request && ACTIVE.has(state.request.status);
  }

  function isFinal() {
    return state.request && FINAL.has(state.request.status);
  }

  function showForm() {
    clearTimers();
    state.request = null;
    if (els.helpFormPanel) els.helpFormPanel.hidden = false;
    if (els.queueView) els.queueView.hidden = true;
    if (els.submitButton) els.submitButton.disabled = false;
    setError("");
  }

  function showQueue() {
    if (els.helpFormPanel) els.helpFormPanel.hidden = true;
    if (els.queueView) els.queueView.hidden = false;
  }

  function render() {
    if (!state.request) return;
    showQueue();
    const request = state.request;
    const final = FINAL.has(request.status);

    if (els.queueBadge) {
      els.queueBadge.className = `status-pill ${request.status}`;
      setText(els.queueBadge, UI.statusLabel(request.status));
    }
    setText(els.queueId, String(request.id || "").slice(0, 8).toUpperCase());
    setText(els.requestDevice, request.deviceIdLast4 ? `•••• ${request.deviceIdLast4}` : "—");

    if (els.queueRunning) els.queueRunning.hidden = final;
    if (els.queueFinal) els.queueFinal.hidden = !final;
    if (els.queueLive) els.queueLive.hidden = final;

    if (final) {
      setText(els.finalTitle, request.status === "completed" ? "本次协助已完成" : "本次求助已结束");
      setText(els.finalMessage, finalMessage(request));
      if (els.finalMark) {
        els.finalMark.className = `final-mark ${request.status === "completed" ? "success" : ""}`;
        setText(els.finalMark, request.status === "completed" ? "✓" : "·");
      }
      setText(els.waitTimer, UI.formatClock(duration(request)));
      return;
    }

    const status = request.status;
    if (status === "assigned") {
      setText(els.queueTitle, "客服已接入");
      setText(els.queueSubtitle, `${request.assignedAgentName || "客服"} 正在准备远程连接，请保持页面打开。`);
    } else if (status === "connected") {
      setText(els.queueTitle, "客服正在协助你");
      setText(els.queueSubtitle, "远程会话已建立。如需结束，可以点击下方“取消本次求助”。");
    } else if (status === "offline") {
      setText(els.queueTitle, "连接暂时中断");
      setText(els.queueSubtitle, "正在等待你的页面恢复在线，恢复后会自动回到队列。");
    } else {
      setText(els.queueTitle, "正在为你寻找客服");
      setText(els.queueSubtitle, "请保持页面打开，轮到你时客服会主动接入。");
    }

    const position = request.position;
    setText(els.queuePosition, position == null ? "—" : `${Math.max(0, position - 1)} 位`);
    setText(els.queueAgent, request.assignedAgentName || "等待分配");
    setText(els.queueStatusLabel, UI.statusLabel(status));

    if (status === "assigned") {
      setText(els.queueWarningTitle, "客服已接入，请保持页面打开");
      setText(els.queueWarningText, "客服会在工作台打开远程会话，本页无需操作。");
    } else if (status === "connected") {
      setText(els.queueWarningTitle, "远程协助进行中");
      setText(els.queueWarningText, "请勿关闭窗口。客服可以结束会话，你也可以随时取消。");
    } else if (status === "offline") {
      setText(els.queueWarningTitle, "网络连接已中断");
      setText(els.queueWarningText, "恢复网络后本页会自动重新排队，请不要关闭窗口。");
    } else {
      setText(els.queueWarningTitle, "排队中请勿关闭窗口");
      setText(els.queueWarningText, "关闭页面会中断在线状态。客服接入后，本页会自动更新并提示你。");
    }

    setText(els.waitTimer, UI.formatClock(duration(request)));
    setText(els.requestSummary, request.note
      ? `提交于 ${UI.formatTime(request.createdAt)} · ${request.note}`
      : `提交于 ${UI.formatTime(request.createdAt)}`);
  }

  function duration(request) {
    if (!request) return 0;
    const end = request.closedAt || request.connectedAt;
    if (end) return Math.max(0, end - request.createdAt);
    if (!state.elapsed.at) return 0;
    return Math.max(0, state.elapsed.baseMs + (Date.now() - state.elapsed.at));
  }

  function finalMessage(request) {
    if (request.status === "completed") {
      return "客服已结束本次远程会话。如果问题仍未解决，可以重新发起求助。";
    }
    if (request.status === "expired") {
      return "本次请求等待时间过长，已自动结束。请重新发起求助。";
    }
    return UI.closeReasonLabel(request.closeReason) === "用户取消"
      ? "本次求助已取消，可以重新发起。"
      : `本次求助已结束（${UI.closeReasonLabel(request.closeReason) || "已结束"}）。`;
  }

  function startTimers() {
    clearTimers();
    if (!isActive()) return;
    state.pollTimer = setInterval(sync, POLL_MS);
    state.heartbeatTimer = setInterval(heartbeat, Math.max(2000, state.heartbeatMs));
    state.tickTimer = setInterval(() => {
      if (!state.request) return;
      setText(els.waitTimer, UI.formatClock(duration(state.request)));
    }, 1000);
  }

  async function sync() {
    try {
      const data = await UI.api("/api/requests/current");
      state.heartbeatMs = data.heartbeatMs || state.heartbeatMs;
      setRequest(data.request);
      render();
      if (isActive()) startTimers();
      else clearTimers();
    } catch (error) {
      if (error.status === 404) {
        if (state.request && isActive()) {
          showForm();
          UI.toast("请求已结束或已失效，请重新发起。", "error");
        } else if (!state.request) {
          showForm();
        }
        return;
      }
      if (error.status === 401) {
        showForm();
        return;
      }
      if (state.request) UI.toast(UI.errorMessage(error), "error");
    }
  }

  async function heartbeat() {
    if (!state.request || !isActive()) return;
    try {
      const data = await UI.api(`/api/requests/${state.request.id}/heartbeat`, { method: "POST" });
      state.heartbeatMs = data.heartbeatMs || state.heartbeatMs;
      setRequest(data.request);
      render();
    } catch (error) {
      if (error.status === 404 || error.status === 401) {
        showForm();
        UI.toast("请求已结束，请重新发起。", "error");
        return;
      }
      if (error.status !== 429) UI.toast(UI.errorMessage(error), "error");
    }
  }

  function resetCancelButton() {
    state.cancelArmed = false;
    if (!els.cancelButton) return;
    els.cancelButton.textContent = "取消本次求助";
    els.cancelButton.classList.remove("danger");
    clearTimeout(state.cancelTimer);
  }

  async function handleCancel() {
    if (!state.request || !isActive()) return;
    if (!state.cancelArmed) {
      state.cancelArmed = true;
      els.cancelButton.textContent = "确认取消";
      els.cancelButton.classList.add("danger");
      state.cancelTimer = setTimeout(resetCancelButton, 4000);
      return;
    }

    resetCancelButton();
    UI.setBusy(els.cancelButton, true, "取消中…");
    try {
      await UI.api(`/api/requests/${state.request.id}/cancel`, { method: "POST" });
      state.request = {
        ...state.request,
        status: "cancelled",
        closeReason: "cancelled_by_customer",
        closedAt: Date.now(),
      };
      render();
      clearTimers();
      UI.toast("本次求助已取消。", "info");
    } catch (error) {
      UI.toast(UI.errorMessage(error), "error");
    } finally {
      UI.setBusy(els.cancelButton, false);
    }
  }

  function validate() {
    const displayName = els.displayName.value.trim();
    const deviceId = els.deviceId.value.replace(/\D/g, "");
    const password = els.devicePassword.value.trim();
    const note = els.note.value.trim();

    if (!displayName) {
      setError("请填写怎么称呼你。");
      els.displayName.focus();
      return null;
    }
    if (displayName.length > 40) {
      setError("称呼不能超过 40 个字。");
      els.displayName.focus();
      return null;
    }
    if (!/^\d{9}$/.test(deviceId)) {
      setError("CrossDesk 设备 ID 必须是 9 位数字。");
      els.deviceId.focus();
      return null;
    }
    if (!/^\S{6}$/.test(password)) {
      setError("连接密码必须是 6 位，且不能包含空格。");
      els.devicePassword.focus();
      return null;
    }
    if (note.length > 300) {
      setError("问题描述不能超过 300 个字。");
      els.note.focus();
      return null;
    }
    return { displayName, deviceId, password, note };
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (state.submitting) return;
    const payload = validate();
    if (!payload) return;

    state.submitting = true;
    setError("");
    UI.setBusy(els.submitButton, true, "正在排队…");
    try {
      const data = await UI.api("/api/requests", { method: "POST", body: payload });
      setRequest(data.request);
      state.heartbeatMs = data.heartbeatMs || state.heartbeatMs;
      els.devicePassword.value = "";
      if (data.resumed) UI.toast("已恢复你当前的排队请求。", "info");
      else UI.toast("已进入客服队列，请保持页面打开。", "success");
      render();
      startTimers();
    } catch (error) {
      setError(UI.errorMessage(error));
    } finally {
      state.submitting = false;
      UI.setBusy(els.submitButton, false);
    }
  }

  function handleRestart() {
    state.request = null;
    clearTimers();
    resetCancelButton();
    els.helpForm.reset();
    els.devicePassword.value = "";
    if (els.displayName.value.trim()) els.displayName.focus();
    showForm();
  }

  async function readIdentity() {
    if (!window.helpdeskDesktop || typeof window.helpdeskDesktop.readIdentity !== "function") return;
    const button = els.readIdentity;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "正在读取…";
    setError("");
    try {
      const result = await window.helpdeskDesktop.readIdentity();
      if (!result || !result.ok) {
        setError((result && result.error) || "无法读取 CrossDesk 信息");
        return;
      }
      els.deviceId.value = String(result.deviceId || "").replace(/\D/g, "").slice(0, 9);
      els.devicePassword.value = String(result.password || "").slice(0, 6);
      const selfHosted = result.selfHosted || {};
      if (selfHosted.known && selfHosted.enabled) {
        const server = selfHosted.host ? `（${selfHosted.host}${selfHosted.port ? `:${selfHosted.port}` : ""}）` : "";
        UI.toast(
          `CrossDesk 当前使用自建服务器${server}，客服端连接的是 CrossDesk 官方服务器。` +
            "请在 CrossDesk「设置 → 自托管配置」中关闭后重新读取。",
          "warning"
        );
      } else if (result.field === "self-hosted") {
        UI.toast("读取到的是自建服务器身份，若连接失败请在 CrossDesk 里切回官方服务器。", "warning");
      } else {
        UI.toast("已读取本机 CrossDesk 设备信息。", "success");
      }
    } catch (error) {
      setError(UI.errorMessage(error));
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  function bind() {
    if (els.helpForm) els.helpForm.addEventListener("submit", handleSubmit);
    if (els.readIdentity) {
      if (window.helpdeskDesktop && typeof window.helpdeskDesktop.readIdentity === "function") {
        els.readIdentity.hidden = false;
        els.readIdentity.addEventListener("click", readIdentity);
      } else {
        els.readIdentity.hidden = true;
      }
    }
    if (els.cancelButton) els.cancelButton.addEventListener("click", handleCancel);
    if (els.restartButton) els.restartButton.addEventListener("click", handleRestart);
    if (els.deviceId) {
      els.deviceId.addEventListener("input", (event) => {
        event.target.value = event.target.value.replace(/\D/g, "").slice(0, 9);
      });
    }
    if (els.displayName) {
      els.displayName.addEventListener("input", () => setError(""));
    }
    if (els.devicePassword) {
      els.devicePassword.addEventListener("input", () => setError(""));
    }
    if (els.note) els.note.addEventListener("input", () => setError(""));
    UI.initPasswordToggle(els.togglePassword, els.devicePassword);
    window.addEventListener("beforeunload", (event) => {
      if (!isActive()) return;
      event.preventDefault();
      event.returnValue = "";
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.request && isActive()) sync();
    });
    window.addEventListener("online", () => {
      if (state.request && isActive()) sync();
    });
  }

  async function init() {
    cache();
    bind();
    const fresh = new URLSearchParams(window.location.search).get("fresh") === "1";
    // If this browser already has an anonymous queue cookie, resume it.
    await sync();
    // 桌面端每次启动要求回到表单：只有仍在排队/已接入的请求才继续显示队列页。
    if (fresh && state.request && !isActive()) {
      showForm();
      return;
    }
    if (!state.request) showForm();
  }

  if (UI.isStaticPreview) {
    cache();
    bind();
    showForm();
    return;
  }

  init().catch((error) => {
    showForm();
    setError(UI.errorMessage(error));
  });
})();
