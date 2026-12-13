(function () {
  "use strict";

  const UI = window.HelpdeskUI;
  if (!UI || UI.isStaticPreview) return;

  const {
    api,
    clear,
    closeReasonLabel,
    el,
    errorMessage,
    formatClock,
    formatDateTime,
    formatDuration,
    formatTime,
    initials,
    initPasswordToggle,
    roleLabel,
    setBusy,
    show,
    statusLabel,
    toast,
  } = UI;

  const ACTIVE_STATUSES = new Set(["assigned", "connected"]);
  const KICK_MESSAGES = {
    replaced_by_new_login: "你的账号已在另一台设备登录，本端已下线。",
    password_changed: "登录密码已修改，请使用新密码重新登录。",
    password_reset: "管理员重置了你的密码，请使用新密码重新登录。",
    account_disabled: "该客服账号已被管理员禁用。",
    logged_out: "登录会话已结束，请重新登录。",
  };

  const state = {
    agent: null,
    csrf: null,
    snapshot: null,
    activeRequest: null,
    claimingId: null,
    finishing: null,
    clockOffset: 0,
    clockTimer: null,
    eventSource: null,
    revalidateTimer: null,
    sseErrors: 0,
    remote: null,
    autoResume: false,
    claimedAt: 0,
    historyLoading: false,
    agentsLoading: false,
    settingsLoading: false,
    disableArmedId: null,
    disableTimer: null,
  };

  const els = {};
  const $ = (id) => document.getElementById(id);

  function cacheElements() {
    [
      "login-view", "login-form", "login-username", "login-password",
      "login-toggle-password", "login-error", "login-button", "login-notice",
      "console-view", "sse-status", "sse-label", "agent-avatar", "agent-name",
      "agent-role", "change-password-button", "logout-button", "refresh-button",
      "heading-subtitle", "stat-waiting", "stat-assigned", "stat-offline",
      "stat-online", "active-banner", "active-banner-title", "active-banner-meta",
      "active-resume-button", "active-complete-button", "tab-button-queue",
      "tab-button-history", "tab-button-admin", "tab-button-settings", "tab-queue",
      "tab-history", "tab-admin", "tab-settings", "settings-form",
      "setting-signaling-url", "setting-ice-servers", "setting-signaling-source",
      "setting-ice-source", "settings-error", "settings-save-button",
      "settings-reset-button", "settings-base-url", "settings-version",
      "settings-mock", "settings-updated",
      "queue-list", "queue-empty", "queue-count", "offline-section",
      "offline-list", "offline-count", "history-body", "history-refresh-button",
      "agents-body", "create-agent-form", "new-agent-name", "new-agent-username",
      "new-agent-password", "new-agent-role", "create-agent-button",
      "create-agent-error", "password-modal", "password-form", "current-password",
      "new-password", "confirm-password", "password-error", "password-submit",
      "reset-modal", "reset-form", "reset-agent-id", "reset-password",
      "reset-error", "reset-submit", "reset-modal-subtitle",
      "remote-modal", "remote-name", "remote-meta", "remote-state",
      "remote-state-text", "remote-timer", "remote-retry-button",
      "remote-close-button", "remote-placeholder", "remote-loading",
      "remote-loading-title", "remote-loading-text", "remote-frame",
      "remote-manual", "manual-device-id", "manual-password",
      "remote-connected-button", "remote-release-button", "remote-complete-button",
    ].forEach((id) => {
      els[id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = $(id);
    });
  }

  function isActive(request) {
    return Boolean(request && ACTIVE_STATUSES.has(request.status));
  }

  function serverNow() {
    return Date.now() + state.clockOffset;
  }

  function shortId(id) {
    return String(id || "").slice(0, 8).toUpperCase();
  }

  function setText(node, value) {
    if (node) node.textContent = value == null ? "" : String(value);
  }

  function tableMessage(body, columns, message) {
    clear(body);
    const row = el("tr");
    const cell = el("td", "table-empty", message);
    cell.colSpan = columns;
    row.appendChild(cell);
    body.appendChild(row);
  }

  function setSse(status, label) {
    if (!els.sseStatus) return;
    els.sseStatus.classList.toggle("reconnecting", status === "reconnecting");
    els.sseStatus.classList.toggle("offline", status === "offline");
    setText(els.sseLabel, label);
  }

  function setRemoteState(text, kind) {
    if (!els.remoteState) return;
    els.remoteState.classList.toggle("connected", kind === "connected");
    els.remoteState.classList.toggle("error", kind === "error");
    setText(els.remoteStateText, text);
  }

  function setRemoteLoading(title, text) {
    setText(els.remoteLoadingTitle, title);
    setText(els.remoteLoadingText, text);
  }

  function setActiveLoading(title, text) {
    setRemoteLoading(title, text);
    show(els.remoteLoading, true);
    show(els.remotePlaceholder, false);
  }

  function resetPlaceholder() {
    const strong = els.remotePlaceholder.querySelector("strong");
    const paragraph = els.remotePlaceholder.querySelector("p");
    setText(strong, "正在准备远程会话");
    setText(paragraph, "客服工作台正在向 CrossDesk Web 客户端发送连接信息。请保持此窗口打开。");
  }

  function showLogin(options = {}) {
    const message = options.message || "";
    closeEventSource();
    stopClock();
    if (state.remote) destroyRemote();

    state.agent = null;
    state.csrf = null;
    state.snapshot = null;
    state.activeRequest = null;
    state.claimingId = null;
    state.finishing = null;
    state.autoResume = false;
    state.clockOffset = 0;
    state.claimedAt = 0;

    show(els.consoleView, false);
    show(els.loginView, true);
    show(els.loginNotice, Boolean(message));
    setText(els.loginNotice, message);
    setText(els.loginError, "");
    els.loginPassword.value = "";
    setBusy(els.loginButton, false);
    if (els.tabButtonAdmin) show(els.tabButtonAdmin, false);
    closeModal(els.passwordModal);
    closeModal(els.resetModal);
    setText(els.queueCount, "0");
    clear(els.queueList);
    clear(els.offlineList);
    show(els.queueEmpty, true);
    show(els.offlineSection, false);
    show(els.activeBanner, false);
    ["stat-waiting", "stat-assigned", "stat-offline", "stat-online"].forEach((id) => {
      const node = $(id);
      if (node) node.textContent = "0";
    });
    try {
      window.history.replaceState(null, "", window.location.pathname);
    } catch {
      /* History is optional when the page is served from an unusual origin. */
    }
    window.setTimeout(() => els.loginUsername.focus(), 50);
  }

  function establishSession(data) {
    state.agent = data.agent;
    state.csrf = data.csrf;
    state.snapshot = null;
    state.activeRequest = null;
    state.claimedAt = 0;

    setText(els.agentName, state.agent.displayName || state.agent.username);
    setText(els.agentAvatar, initials(state.agent.displayName || state.agent.username));
    setText(els.agentRole, roleLabel(state.agent.role));

    const isAdmin = state.agent.role === "admin";
    show(els.tabButtonAdmin, isAdmin);
    show(els.tabButtonSettings, isAdmin);
    show(els.loginView, false);
    show(els.consoleView, true);
    show(els.loginNotice, false);
    setText(els.loginError, "");
    els.loginPassword.value = "";

    const params = new URLSearchParams(window.location.search);
    state.autoResume = params.get("next") === "remote";
    if (state.autoResume) {
      try {
        window.history.replaceState(null, "", window.location.pathname + window.location.hash);
      } catch {
        /* Ignore history API restrictions. */
      }
    }

    startClock();
    connectEventSource();
    activateTab(UI.selectedTabId("queue"), { persist: false });
    refreshSnapshot({ silent: true });
  }

  async function restoreSession() {
    try {
      const data = await api("/api/auth/me");
      establishSession(data);
    } catch (error) {
      const message = error.status === 0
        ? "暂时无法连接服务端，请检查服务是否启动后刷新页面。"
        : "";
      showLogin({ message });
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    if (state.agent) return;

    const username = els.loginUsername.value.trim();
    const password = els.loginPassword.value;
    setText(els.loginError, "");
    show(els.loginNotice, false);
    if (!username) {
      setText(els.loginError, "请输入用户名");
      els.loginUsername.focus();
      return;
    }
    if (!password) {
      setText(els.loginError, "请输入密码");
      els.loginPassword.focus();
      return;
    }

    setBusy(els.loginButton, true, "正在登录…");
    try {
      const data = await api("/api/auth/login", {
        method: "POST",
        body: { username, password },
      });
      establishSession(data);
      if (data.kickedPrevious > 0) {
        toast(`登录成功，已结束其他设备上的 ${data.kickedPrevious} 个旧会话`, "success", 5000);
      }
    } catch (error) {
      setText(els.loginError, errorMessage(error));
      els.loginPassword.select();
    } finally {
      setBusy(els.loginButton, false);
    }
  }

  async function handleLogout() {
    if (!state.agent) return;
    setBusy(els.logoutButton, true, "退出中…");
    try {
      await api("/api/auth/logout", { method: "POST", csrf: state.csrf });
      showLogin({ message: "已安全退出登录。" });
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效。" });
      } else {
        toast(errorMessage(error), "error");
      }
    } finally {
      setBusy(els.logoutButton, false);
    }
  }

  function closeEventSource() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    if (state.revalidateTimer) {
      window.clearTimeout(state.revalidateTimer);
      state.revalidateTimer = null;
    }
    state.sseErrors = 0;
  }

  function connectEventSource() {
    closeEventSource();
    setSse("connecting", "正在连接实时队列");

    let source;
    try {
      source = new EventSource(window.HelpdeskUI.helpdeskUrl("/api/agent/events"));
    } catch {
      setSse("offline", "实时连接不可用");
      return;
    }
    state.eventSource = source;

    source.addEventListener("open", () => {
      state.sseErrors = 0;
      if (state.revalidateTimer) {
        window.clearTimeout(state.revalidateTimer);
        state.revalidateTimer = null;
      }
      setSse("online", "实时队列已连接");
    });

    source.addEventListener("snapshot", (event) => {
      let snapshot;
      try {
        snapshot = JSON.parse(event.data);
      } catch {
        return;
      }
      state.sseErrors = 0;
      setSse("online", "实时队列已连接");
      applySnapshot(snapshot);
    });

    source.addEventListener("session_revoked", (event) => {
      let reason = "";
      try {
        reason = JSON.parse(event.data).reason || "";
      } catch {
        reason = "";
      }
      if (!state.agent) return;
      showLogin({ message: KICK_MESSAGES[reason] || "登录会话已失效，请重新登录。" });
    });

    source.onerror = () => {
      if (!state.agent) return;
      state.sseErrors += 1;
      if (source.readyState === EventSource.CLOSED) {
        setSse("offline", "实时连接已断开");
      } else {
        setSse("reconnecting", "实时连接重试中");
      }
      scheduleSessionCheck();
    };
  }

  function scheduleSessionCheck() {
    if (state.revalidateTimer || !state.agent) return;
    state.revalidateTimer = window.setTimeout(async () => {
      state.revalidateTimer = null;
      if (!state.agent) return;
      try {
        await api("/api/auth/me");
      } catch (error) {
        if (error.status === 401) {
          showLogin({ message: "登录会话已失效，请重新登录。" });
        }
      }
    }, 3000);
  }

  function applySnapshot(snapshot) {
    if (!snapshot || !state.agent) return;
    state.snapshot = snapshot;
    const serverTime = Number(snapshot.serverTime);
    if (Number.isFinite(serverTime)) {
      state.clockOffset = serverTime - Date.now();
    }

    const waiting = Array.isArray(snapshot.waiting) ? snapshot.waiting : [];
    const offline = Array.isArray(snapshot.offline) ? snapshot.offline : [];
    const assigned = Array.isArray(snapshot.assigned) ? snapshot.assigned : [];
    const myAssigned = Array.isArray(snapshot.myAssigned) ? snapshot.myAssigned : null;

    renderStats(snapshot.stats || {}, waiting, offline, assigned);
    renderQueue(waiting);
    renderOffline(offline);

    const candidates = myAssigned && myAssigned.length
      ? myAssigned
      : assigned.filter((request) => request.assignedAgentId === state.agent.id);
    const active = candidates.find(isActive) || null;

    if (active) {
      state.activeRequest = active;
      if (state.remote && state.remote.requestId === active.id) {
        state.remote.request = active;
      }
    } else if (state.activeRequest) {
      const gracePeriod = state.claimedAt && Date.now() - state.claimedAt < 4500;
      if (!gracePeriod) {
        const hadRemote = Boolean(state.remote);
        state.activeRequest = null;
        state.claimedAt = 0;
        if (hadRemote) {
          destroyRemote();
          toast("当前远程请求已结束", "info");
        }
      }
    }

    updateActiveBanner();
    tick();

    if (!state.activeRequest && state.remote) {
      destroyRemote();
    }

    if (state.autoResume) {
      state.autoResume = false;
      if (state.activeRequest) {
        openRemote(state.activeRequest);
      }
    }

    if (state.remote && state.activeRequest && state.remote.requestId !== state.activeRequest.id) {
      destroyRemote();
    }
  }

  function renderStats(stats, waiting, offline, assigned) {
    setText(els.statWaiting, stats.waiting ?? waiting.length);
    setText(els.statAssigned, stats.assigned ?? assigned.length);
    setText(els.statOffline, stats.offline ?? offline.length);
    setText(els.statOnline, stats.onlineAgents ?? 0);
    if (els.headingSubtitle) {
      const count = Number(stats.waiting ?? waiting.length);
      setText(
        els.headingSubtitle,
        count > 0
          ? `当前有 ${count} 位用户在等待，队列通过实时连接自动更新。`
          : "队列会通过实时连接自动更新，无需手动刷新。",
      );
    }
  }

  function renderQueue(waiting) {
    clear(els.queueList);
    setText(els.queueCount, waiting.length);
    show(els.queueEmpty, waiting.length === 0);

    waiting.forEach((request, index) => {
      const waitedMs = Math.max(0, serverNow() - Number(request.createdAt || 0));
      const card = el("article", "request-card");
      card.dataset.createdAt = String(request.createdAt || 0);

      const rank = el("span", "request-rank", String(index + 1).padStart(2, "0"));
      card.appendChild(rank);

      const main = el("div", "request-main");
      const nameRow = el("div", "request-name-row");
      nameRow.appendChild(el("strong", "", request.displayName || "未命名用户"));
      if (waitedMs > 5 * 60 * 1000) {
        nameRow.appendChild(el("span", "mini-badge amber", "等待较久"));
      } else if (waitedMs < 90 * 1000) {
        nameRow.appendChild(el("span", "mini-badge teal", "新请求"));
      }
      main.appendChild(nameRow);

      const note = el("p", "request-note", request.note || "未填写问题描述");
      note.title = request.note || "未填写问题描述";
      main.appendChild(note);

      const meta = el("div", "request-meta");
      meta.appendChild(el("span", "", `设备尾号 ${request.deviceIdLast4 || "—"}`));
      meta.appendChild(el("span", "meta-dot", "·"));
      meta.appendChild(el("span", "", `提交于 ${formatTime(request.createdAt)}`));
      main.appendChild(meta);
      card.appendChild(main);

      const side = el("div", "request-side");
      const wait = el("div", "wait-block");
      const waitValue = el("strong", "", formatClock(waitedMs));
      waitValue.dataset.waitFor = String(request.createdAt || 0);
      wait.appendChild(waitValue);
      wait.appendChild(el("span", "", "已等待"));
      side.appendChild(wait);

      const blocked = Boolean(state.activeRequest || state.claimingId);
      const claiming = state.claimingId === request.id;
      const button = el(
        "button",
        "claim-btn",
        claiming ? "接入中…" : state.activeRequest ? "处理中" : "接入",
      );
      button.type = "button";
      button.disabled = blocked;
      button.setAttribute("aria-label", `接入 ${request.displayName || "用户"} 的远程请求`);
      button.addEventListener("click", () => claimRequest(request));
      side.appendChild(button);
      card.appendChild(side);
      els.queueList.appendChild(card);
    });
  }

  function renderOffline(offline) {
    clear(els.offlineList);
    setText(els.offlineCount, offline.length);
    show(els.offlineSection, offline.length > 0);

    offline.forEach((request) => {
      const row = el("div", "offline-row");
      const main = el("div");
      main.appendChild(el("strong", "", request.displayName || "未命名用户"));
      const lastSeen = request.lastSeenAt
        ? `最后心跳 ${formatTime(request.lastSeenAt)}`
        : "尚未收到心跳";
      main.appendChild(el("span", "", ` · 设备尾号 ${request.deviceIdLast4 || "—"} · ${lastSeen}`));
      row.appendChild(main);
      row.appendChild(el("span", "offline-time", `已等待 ${formatDuration(Math.max(0, serverNow() - Number(request.createdAt || 0)))}`));
      els.offlineList.appendChild(row);
    });
  }

  function updateActiveBanner() {
    const active = state.activeRequest;
    if (!els.activeBanner) return;
    show(els.activeBanner, Boolean(active));
    if (!active) return;

    setText(els.activeBannerTitle, `正在处理：${active.displayName || "未命名用户"}`);
    setText(els.activeBannerMeta, activeBannerMeta(active));
    setText(els.activeResumeButton, state.remote?.requestId === active.id ? "返回远程窗口" : "继续处理");
    setText(els.activeCompleteButton, state.finishing ? "处理中…" : "结束会话");
    els.activeCompleteButton.disabled = Boolean(state.finishing);
    els.activeResumeButton.disabled = Boolean(state.finishing);
  }

  function activeBannerMeta(request) {
    const base = request.connectedAt || request.createdAt;
    const verb = request.connectedAt ? "已处理" : "已等待";
    return `#${shortId(request.id)} · 设备尾号 ${request.deviceIdLast4 || "—"} · ${statusLabel(request.status)} · ${verb} ${formatDuration(Math.max(0, serverNow() - Number(base || 0)))}`;
  }

  function tick() {
    const now = serverNow();
    document.querySelectorAll("[data-wait-for]").forEach((node) => {
      const started = Number(node.dataset.waitFor);
      if (Number.isFinite(started)) {
        node.textContent = formatClock(Math.max(0, now - started));
      }
    });

    if (state.activeRequest) {
      setText(els.activeBannerMeta, activeBannerMeta(state.activeRequest));
    }

    if (state.remote) {
      const base = state.remote.connectedAt || state.remote.openedAt;
      setText(els.remoteTimer, formatClock(Math.max(0, now - Number(base || now))));
    }
  }

  function startClock() {
    stopClock();
    tick();
    state.clockTimer = window.setInterval(tick, 1000);
  }

  function stopClock() {
    if (state.clockTimer) {
      window.clearInterval(state.clockTimer);
      state.clockTimer = null;
    }
  }

  async function refreshSnapshot(options = {}) {
    if (!state.agent) return;
    try {
      const snapshot = await api("/api/agent/queue");
      applySnapshot(snapshot);
      if (!options.silent) toast("队列已刷新", "success", 1800);
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
      } else if (!options.silent) {
        toast(errorMessage(error), "error");
      }
    }
  }

  async function claimRequest(request) {
    if (!state.agent || state.activeRequest || state.claimingId) {
      if (state.activeRequest) toast("请先结束当前会话，再接入新的请求", "info");
      return;
    }

    state.claimingId = request.id;
    renderQueue(state.snapshot?.waiting || []);
    try {
      const data = await api(`/api/agent/requests/${request.id}/claim`, {
        method: "POST",
        csrf: state.csrf,
      });
      state.activeRequest = data.request;
      state.claimedAt = Date.now();
      state.claimingId = null;
      renderQueue(state.snapshot?.waiting || []);
      updateActiveBanner();
      toast(`已接入 ${data.request.displayName || "用户"} 的请求`, "success");
      openRemote(data.request);
    } catch (error) {
      state.claimingId = null;
      if (state.agent) renderQueue(state.snapshot?.waiting || []);
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      toast(errorMessage(error), "error");
      if (error.status === 409) refreshSnapshot({ silent: true });
    }
  }

  function openRemote(request) {
    if (!state.agent || !request) return;
    if (state.remote && state.remote.requestId === request.id) {
      show(els.remoteModal, true);
      return;
    }
    if (state.remote) destroyRemote();

    state.activeRequest = state.activeRequest || request;
    state.remote = {
      requestId: request.id,
      request,
      credentials: null,
      embedReady: false,
      sentConnect: false,
      connected: false,
      marking: false,
      connectedAt: 0,
      openedAt: Date.now(),
      timeout: null,
      error: "",
    };

    setText(els.remoteName, request.displayName || "远程协助");
    setText(els.remoteMeta, `#${shortId(request.id)} · 设备尾号 ${request.deviceIdLast4 || "—"}`);
    setText(els.manualDeviceId, "—");
    setText(els.manualPassword, "—");
    setText(els.remoteTimer, "00:00");
    setRemoteState("准备连接", "");
    resetPlaceholder();
    show(els.remotePlaceholder, false);
    show(els.remoteFrame, false);
    setActiveLoading("正在读取会话信息", "正在为本次远程协助准备一次性连接参数。");
    show(els.remoteModal, true);
    els.remoteManual.open = false;

    loadRemoteCredentials(request.id);
  }

  async function loadRemoteCredentials(requestId) {
    try {
      const credentials = await api(`/api/agent/requests/${requestId}/credentials`, {
        method: "POST",
        csrf: state.csrf,
      });
      const remote = state.remote;
      if (!remote || remote.requestId !== requestId || !state.agent) return;

      remote.credentials = credentials;
      setText(els.manualDeviceId, credentials.deviceId || "—");
      setText(els.manualPassword, credentials.password || "—");
      setText(
        els.remoteMeta,
        `#${shortId(remote.request.id)} · 设备尾号 ${remote.request.deviceIdLast4 || "—"}${credentials.mockRemote ? " · 演示模式" : ""}`,
      );
      setRemoteState("正在连接", "connecting");
      setRemoteLoading("正在启动远程客户端", "客户端会自动填入设备 ID 和连接密码。");
      show(els.remoteFrame, true);
      els.remoteFrame.src = `/remote/?request=${encodeURIComponent(requestId)}&v=${Date.now()}`;
      remote.timeout = window.setTimeout(() => {
        if (state.remote === remote && !remote.connected && !remote.embedReady) {
          failRemote("远程客户端加载超时，请检查服务地址与网络后重试。");
        }
      }, 25000);
    } catch (error) {
      if (!state.agent) return;
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      failRemote(errorMessage(error));
      if (error.status === 409) refreshSnapshot({ silent: true });
    }
  }

  function failRemote(message) {
    const remote = state.remote;
    if (!remote) return;
    remote.error = message;
    if (remote.timeout) {
      window.clearTimeout(remote.timeout);
      remote.timeout = null;
    }
    show(els.remoteLoading, false);
    show(els.remotePlaceholder, true);
    const strong = els.remotePlaceholder.querySelector("strong");
    const paragraph = els.remotePlaceholder.querySelector("p");
    setText(strong, "自动连接未成功");
    setText(paragraph, `${message} 可展开下方手动连接信息，或点击「重新连接」再试一次。`);
    setRemoteState("连接失败", "error");
    els.remoteManual.open = true;
    if (remote.error !== message || !remote.warned) {
      remote.warned = true;
      toast(message, "error", 6000);
    }
  }

  function sendEmbedCredentials() {
    const remote = state.remote;
    if (!remote || !remote.embedReady || !remote.credentials || remote.sentConnect) return;
    const target = els.remoteFrame.contentWindow;
    if (!target) return;
    remote.sentConnect = true;
    target.postMessage(
      {
        source: "crossdesk-host",
        type: "connect",
        requestId: remote.requestId,
        deviceId: remote.credentials.deviceId,
        password: remote.credentials.password,
      },
      window.location.origin,
    );
    setRemoteLoading("正在建立远程会话", "正在通过 CrossDesk 信令建立点对点连接…");
    setRemoteState("正在建立会话", "connecting");
    if (remote.timeout) window.clearTimeout(remote.timeout);
    remote.timeout = window.setTimeout(() => {
      if (state.remote === remote && !remote.connected) {
        failRemote("建立远程连接超时，请确认求助端 CrossDesk 在线且密码正确。");
      }
    }, 50000);
  }

  function handleEmbedMessage(event) {
    if (event.origin !== window.location.origin) return;
    const remote = state.remote;
    if (!remote || !els.remoteFrame.contentWindow || event.source !== els.remoteFrame.contentWindow) return;
    const data = event.data;
    if (!data || data.source !== "crossdesk-embed" || typeof data.type !== "string") return;

    if (data.type === "ready") {
      remote.embedReady = true;
      remote.mock = Boolean(data.mock);
      remote.error = "";
      remote.warned = false;
      setRemoteState("正在连接", "connecting");
      setRemoteLoading("正在自动连接", "连接信息已发送，正在等待 CrossDesk 建立会话…");
      sendEmbedCredentials();
      return;
    }

    if (data.type === "status") {
      const status = data.status;
      if (status === "connecting") {
        setRemoteState("正在建立会话", "connecting");
        if (data.message) setRemoteLoading("正在建立远程会话", data.message);
      } else if (status === "connected") {
        confirmConnected();
      } else if (status === "disconnected") {
        remoteDisconnected(data.message || "远程会话已断开。");
      } else if (status === "error") {
        failRemote(data.message || "远程客户端报告连接失败，请稍后重试。");
      }
    }
  }

  async function confirmConnected() {
    const remote = state.remote;
    if (!remote || remote.connected || remote.marking || !state.agent) return;
    remote.marking = true;
    try {
      const data = await api(`/api/agent/requests/${remote.requestId}/connected`, {
        method: "POST",
        csrf: state.csrf,
      });
      if (!state.remote || state.remote.requestId !== remote.requestId) return;
      remote.connected = true;
      remote.connectedAt = Date.now();
      remote.error = "";
      if (remote.timeout) {
        window.clearTimeout(remote.timeout);
        remote.timeout = null;
      }
      if (data.request) {
        state.activeRequest = data.request;
        remote.request = data.request;
      }
      if (remote.embedReady && !remote.error) {
        show(els.remoteLoading, false);
        show(els.remotePlaceholder, false);
        show(els.remoteFrame, true);
        setRemoteState("已连接", "connected");
      } else {
        show(els.remoteLoading, false);
        show(els.remotePlaceholder, true);
        const strong = els.remotePlaceholder.querySelector("strong");
        const paragraph = els.remotePlaceholder.querySelector("p");
        setText(strong, "已标记为协助中");
        setText(paragraph, "服务端已记录连接状态；内嵌画面尚未就绪时，可使用下方手动连接信息。");
        setRemoteState("已标记连接", "connected");
      }
      updateActiveBanner();
      toast("远程会话已连接", "success");
    } catch (error) {
      if (!state.agent) return;
      if (error.status === 409) {
        handleRemoteEnded("这个请求已经结束。");
      } else {
        failRemote(`无法确认连接状态：${errorMessage(error)}`);
      }
    } finally {
      if (state.remote === remote) remote.marking = false;
    }
  }

  function remoteDisconnected(message) {
    const remote = state.remote;
    if (!remote) return;
    if (remote.timeout) {
      window.clearTimeout(remote.timeout);
      remote.timeout = null;
    }
    show(els.remoteLoading, false);
    show(els.remotePlaceholder, true);
    const strong = els.remotePlaceholder.querySelector("strong");
    const paragraph = els.remotePlaceholder.querySelector("p");
    setText(strong, "远程会话已断开");
    setText(paragraph, `${message} 点击「重新连接」可以重建视频会话；服务端仍保留本次请求。`);
    setRemoteState("连接已断开", "error");
    toast(message, "error", 6000);
  }

  function handleRemoteEnded(message) {
    if (!state.agent) return;
    state.activeRequest = null;
    state.claimedAt = 0;
    destroyRemote();
    updateActiveBanner();
    toast(message || "当前远程请求已结束", "info");
    refreshSnapshot({ silent: true });
  }

  function hideRemoteModal() {
    show(els.remoteModal, false);
  }

  async function retryRemote() {
    if (!state.agent) return;
    const request = state.remote?.request || state.activeRequest;
    if (!request) {
      toast("当前没有可重试的远程请求", "info");
      return;
    }
    if (state.remote?.connected) {
      toast("当前远程会话已经连接，无需重新连接", "info");
      return;
    }
    destroyRemote();
    openRemote(request);
  }

  async function finishActive(action) {
    const request = state.activeRequest;
    if (!request || state.finishing) return;
    state.finishing = action;
    updateActiveBanner();
    try {
      await api(`/api/agent/requests/${request.id}/${action === "release" ? "release" : "complete"}`, {
        method: "POST",
        csrf: state.csrf,
      });
      state.activeRequest = null;
      state.claimedAt = 0;
      destroyRemote();
      updateActiveBanner();
      toast(action === "release" ? "已释放会话，用户会重新进入队列" : "会话已结束", "success");
      refreshSnapshot({ silent: true });
      if (window.location.hash === "#history") loadHistory({ silent: true });
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      toast(errorMessage(error), "error");
      if (error.status === 409) {
        handleRemoteEnded("这个请求已经结束。");
      }
    } finally {
      state.finishing = null;
      updateActiveBanner();
    }
  }

  function destroyRemote() {
    const remote = state.remote;
    if (!remote) {
      show(els.remoteModal, false);
      return;
    }
    if (remote.timeout) {
      window.clearTimeout(remote.timeout);
      remote.timeout = null;
    }
    try {
      if (els.remoteFrame.contentWindow) {
        els.remoteFrame.contentWindow.postMessage(
          { source: "crossdesk-host", type: "disconnect" },
          window.location.origin,
        );
      }
    } catch {
      /* The frame may already be detached. */
    }
    els.remoteFrame.src = "about:blank";
    show(els.remoteFrame, false);
    show(els.remoteModal, false);
    show(els.remoteLoading, true);
    show(els.remotePlaceholder, false);
    setText(els.manualDeviceId, "—");
    setText(els.manualPassword, "—");
    setRemoteState("准备连接", "");
    setText(els.remoteTimer, "00:00");
    state.remote = null;
  }

  function activateTab(tabName, options = {}) {
    const isAdmin = state.agent?.role === "admin";
    let tab = tabName;
    if (!["queue", "history", "admin", "settings"].includes(tab)) tab = "queue";
    if ((tab === "admin" || tab === "settings") && !isAdmin) tab = "queue";

    document.querySelectorAll(".tab-btn").forEach((button) => {
      const selected = button.dataset.tab === tab;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-selected", String(selected));
    });
    [
      ["queue", els.tabQueue],
      ["history", els.tabHistory],
      ["admin", els.tabAdmin],
      ["settings", els.tabSettings],
    ].forEach(([name, panel]) => show(panel, name === tab));

    if (options.persist !== false) {
      const base = window.location.pathname + window.location.search;
      const next = tab === "queue" ? base : `${base}#${tab}`;
      try {
        window.history.replaceState(null, "", next);
      } catch {
        /* Ignore history API restrictions. */
      }
    }

    if (tab === "history") loadHistory();
    if (tab === "admin") loadAgents();
    if (tab === "settings") loadSettings();
  }

  async function loadHistory(options = {}) {
    if (!state.agent || state.historyLoading) return;
    state.historyLoading = true;
    setBusy(els.historyRefreshButton, true, "刷新中…");
    tableMessage(els.historyBody, 6, "加载中…");
    try {
      const data = await api("/api/agent/history?limit=50");
      if (!state.agent) return;
      renderHistory(Array.isArray(data.requests) ? data.requests : []);
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      tableMessage(els.historyBody, 6, errorMessage(error));
      if (!options.silent) toast(errorMessage(error), "error");
    } finally {
      state.historyLoading = false;
      setBusy(els.historyRefreshButton, false);
    }
  }

  function renderHistory(requests) {
    clear(els.historyBody);
    if (!requests.length) {
      tableMessage(els.historyBody, 6, "暂无历史会话");
      return;
    }

    requests.forEach((request) => {
      const row = el("tr");

      const user = el("td");
      user.appendChild(el("strong", "", request.displayName || "未命名用户"));
      if (request.note) {
        user.title = request.note;
      }
      row.appendChild(user);

      row.appendChild(el("td", "", request.deviceIdLast4 ? `尾号 ${request.deviceIdLast4}` : "—"));

      const statusCell = el("td");
      const badge = el("span", `status-badge ${request.status || ""}`, statusLabel(request.status));
      statusCell.appendChild(badge);
      const reason = closeReasonLabel(request.closeReason);
      if (reason) {
        const reasonNode = el("div", "", reason);
        reasonNode.title = request.closeReason || "";
        statusCell.appendChild(reasonNode);
      }
      row.appendChild(statusCell);

      row.appendChild(el("td", "", request.assignedAgentName || "—"));

      const end = request.closedAt || request.updatedAt || request.createdAt;
      const duration = Math.max(0, Number(end || 0) - Number(request.createdAt || 0));
      row.appendChild(el("td", "", formatDuration(duration)));

      row.appendChild(el("td", "", formatDateTime(request.closedAt || request.updatedAt)));
      els.historyBody.appendChild(row);
    });
  }

  async function loadAgents(options = {}) {
    if (!state.agent || state.agent.role !== "admin" || state.agentsLoading) return;
    state.agentsLoading = true;
    tableMessage(els.agentsBody, 5, "加载中…");
    try {
      const data = await api("/api/admin/agents");
      if (!state.agent) return;
      renderAgents(Array.isArray(data.agents) ? data.agents : []);
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      if (error.status === 403) {
        activateTab("queue");
        toast("当前账号没有账号管理权限", "error");
        return;
      }
      tableMessage(els.agentsBody, 5, errorMessage(error));
      if (!options.silent) toast(errorMessage(error), "error");
    } finally {
      state.agentsLoading = false;
    }
  }

  function renderAgents(agents) {
    resetDisableButtons();
    clear(els.agentsBody);
    if (!agents.length) {
      tableMessage(els.agentsBody, 5, "暂无客服账号");
      return;
    }

    agents.forEach((agent) => {
      const row = el("tr");

      row.appendChild(el("td", "", agent.displayName || agent.username));
      row.appendChild(el("td", "", `@${agent.username}`));

      const roleCell = el("td");
      roleCell.appendChild(el("span", `role-chip ${agent.role === "admin" ? "admin" : ""}`, roleLabel(agent.role)));
      row.appendChild(roleCell);

      const online = el("td");
      const pill = el(
        "span",
        `online-pill ${agent.activeSessions > 0 ? "online" : ""}`,
        agent.activeSessions > 0 ? `在线 · ${agent.activeSessions} 个会话` : "离线",
      );
      online.appendChild(pill);
      if (agent.disabled) {
        online.appendChild(el("span", "role-chip", "已禁用"));
      }
      row.appendChild(online);

      const actions = el("td");
      const wrap = el("div", "table-actions");
      const reset = el("button", "mini-btn", "重置密码");
      reset.type = "button";
      reset.dataset.action = "reset";
      reset.addEventListener("click", () => openResetModal(agent));
      wrap.appendChild(reset);

      if (agent.disabled) {
        const disabled = el("button", "mini-btn", "已禁用");
        disabled.type = "button";
        disabled.disabled = true;
        wrap.appendChild(disabled);
      } else if (agent.role === "admin") {
        const protectedButton = el("button", "mini-btn", "管理员保护");
        protectedButton.type = "button";
        protectedButton.disabled = true;
        protectedButton.title = "管理员账号不能被禁用";
        wrap.appendChild(protectedButton);
      } else {
        const disable = el("button", "mini-btn danger", "禁用");
        disable.type = "button";
        disable.dataset.action = "disable";
        disable.dataset.agentId = agent.id;
        disable.addEventListener("click", () => armDisable(agent, disable));
        wrap.appendChild(disable);
      }

      actions.appendChild(wrap);
      row.appendChild(actions);
      els.agentsBody.appendChild(row);
    });
  }

  async function loadSettings(options = {}) {
    if (!state.agent || state.agent.role !== "admin" || state.settingsLoading) return;
    state.settingsLoading = true;
    setText(els.settingsError, "");
    try {
      const data = await api("/api/admin/settings");
      if (!state.agent) return;
      applySettings(data.settings);
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      if (error.status === 403) {
        activateTab("queue");
        toast("当前账号没有高级连接设置权限", "error");
        return;
      }
      setText(els.settingsError, errorMessage(error));
      if (!options.silent) toast(errorMessage(error), "error");
    } finally {
      state.settingsLoading = false;
    }
  }

  function applySettings(settings) {
    if (!settings) return;
    els.settingSignalingUrl.value = settings.signalingUrl || "";
    els.settingIceServers.value = settings.iceServers
      ? JSON.stringify(settings.iceServers, null, 2)
      : "";
    setText(
      els.settingSignalingSource,
      settings.signalingUrlSource === "database"
        ? "当前来源：本实例保存的配置"
        : "当前来源：环境变量默认值",
    );
    setText(
      els.settingIceSource,
      settings.iceServers
        ? settings.iceServersSource === "database"
          ? "当前来源：本实例保存的配置"
          : "当前来源：环境变量默认值"
        : "未配置，使用 CrossDesk 网页客户端内置默认值。",
    );
    const instance = settings.instance || {};
    setText(els.settingsBaseUrl, instance.baseUrl || "—");
    setText(els.settingsVersion, instance.version ? `v${instance.version}` : "—");
    setText(els.settingsMock, instance.mockRemote ? "本地模拟（MOCK_REMOTE）" : "真实 CrossDesk 服务器");
    setText(
      els.settingsUpdated,
      settings.updatedAt
        ? `${formatDateTime(settings.updatedAt)}${settings.updatedBy ? `（${settings.updatedBy}）` : ""}`
        : "使用环境变量默认值",
    );
  }

  async function handleSettingsSave(event) {
    event.preventDefault();
    if (!state.agent || state.agent.role !== "admin") return;
    const signalingUrl = els.settingSignalingUrl.value.trim();
    const iceServers = els.settingIceServers.value.trim();
    setText(els.settingsError, "");
    if (!signalingUrl) {
      setText(els.settingsError, "信令地址不能为空；要恢复默认请点「恢复环境变量默认」。");
      els.settingSignalingUrl.focus();
      return;
    }
    setBusy(els.settingsSaveButton, true, "保存中…");
    try {
      const data = await api("/api/admin/settings", {
        method: "POST",
        csrf: state.csrf,
        body: { signalingUrl, iceServers },
      });
      applySettings(data.settings);
      toast("配置已保存，新会话立即生效", "success");
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      setText(els.settingsError, errorMessage(error));
      toast(errorMessage(error), "error");
    } finally {
      setBusy(els.settingsSaveButton, false);
    }
  }

  async function handleSettingsReset() {
    if (!state.agent || state.agent.role !== "admin") return;
    setText(els.settingsError, "");
    setBusy(els.settingsResetButton, true, "恢复中…");
    try {
      const data = await api("/api/admin/settings", {
        method: "POST",
        csrf: state.csrf,
        body: { signalingUrl: "", iceServers: "" },
      });
      applySettings(data.settings);
      toast("已恢复为环境变量默认配置", "success");
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
        return;
      }
      setText(els.settingsError, errorMessage(error));
    } finally {
      setBusy(els.settingsResetButton, false);
    }
  }

  function resetDisableButtons() {
    document.querySelectorAll('#agents-body [data-action="disable"]').forEach((button) => {
      button.classList.remove("confirm");
      button.textContent = "禁用";
    });
    state.disableArmedId = null;
    if (state.disableTimer) {
      window.clearTimeout(state.disableTimer);
      state.disableTimer = null;
    }
  }

  function armDisable(agent, button) {
    if (state.disableArmedId !== agent.id) {
      resetDisableButtons();
      state.disableArmedId = agent.id;
      button.classList.add("confirm");
      button.textContent = "确认禁用";
      state.disableTimer = window.setTimeout(() => {
        resetDisableButtons();
      }, 4000);
      return;
    }

    resetDisableButtons();
    button.disabled = true;
    button.textContent = "禁用中…";
    api(`/api/admin/agents/${agent.id}/disable`, {
      method: "POST",
      csrf: state.csrf,
    })
      .then(() => {
        toast(`已禁用 ${agent.displayName || agent.username}`, "success");
        loadAgents({ silent: true });
      })
      .catch((error) => {
        if (error.status === 401) {
          showLogin({ message: "登录会话已失效，请重新登录。" });
        } else {
          toast(errorMessage(error), "error");
          loadAgents({ silent: true });
        }
      });
  }

  function openResetModal(agent) {
    state.resetAgent = agent;
    els.resetAgentId.value = agent.id;
    els.resetPassword.value = "";
    setText(els.resetError, "");
    setText(els.resetModalSubtitle, `为 ${agent.displayName || agent.username}（@${agent.username}）设置一个新密码。`);
    openModal(els.resetModal);
  }

  async function handleReset(event) {
    event.preventDefault();
    const agentId = els.resetAgentId.value;
    const password = els.resetPassword.value;
    setText(els.resetError, "");
    if (!agentId) {
      setText(els.resetError, "账号信息已失效，请关闭后重试");
      return;
    }
    if (password.length < 8) {
      setText(els.resetError, "新密码至少需要 8 位");
      els.resetPassword.focus();
      return;
    }

    setBusy(els.resetSubmit, true, "正在重置…");
    try {
      await api(`/api/admin/agents/${agentId}/reset-password`, {
        method: "POST",
        csrf: state.csrf,
        body: { password },
      });
      closeModal(els.resetModal);
      toast("密码已重置，该账号的在线会话已下线", "success");
      loadAgents({ silent: true });
    } catch (error) {
      if (error.status === 401) {
        closeModal(els.resetModal);
        showLogin({ message: "登录会话已失效，请重新登录。" });
      } else {
        setText(els.resetError, errorMessage(error));
      }
    } finally {
      setBusy(els.resetSubmit, false);
    }
  }

  async function handleCreateAgent(event) {
    event.preventDefault();
    setText(els.createAgentError, "");
    const displayName = els.newAgentName.value.trim();
    const username = els.newAgentUsername.value.trim();
    const password = els.newAgentPassword.value;
    const role = els.newAgentRole.value === "admin" ? "admin" : "agent";

    if (!displayName) {
      setText(els.createAgentError, "请输入显示名称");
      els.newAgentName.focus();
      return;
    }
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
      setText(els.createAgentError, "用户名需为 3–32 位字母、数字、下划线、点或短横线");
      els.newAgentUsername.focus();
      return;
    }
    if (password.length < 8) {
      setText(els.createAgentError, "初始密码至少需要 8 位");
      els.newAgentPassword.focus();
      return;
    }

    setBusy(els.createAgentButton, true, "正在创建…");
    try {
      await api("/api/admin/agents", {
        method: "POST",
        csrf: state.csrf,
        body: { displayName, username, password, role },
      });
      els.createAgentForm.reset();
      toast(`已创建账号 @${username}`, "success");
      loadAgents({ silent: true });
    } catch (error) {
      if (error.status === 401) {
        showLogin({ message: "登录会话已失效，请重新登录。" });
      } else {
        setText(els.createAgentError, errorMessage(error));
      }
    } finally {
      setBusy(els.createAgentButton, false);
    }
  }

  function openPasswordModal() {
    setText(els.passwordError, "");
    els.currentPassword.value = "";
    els.newPassword.value = "";
    els.confirmPassword.value = "";
    openModal(els.passwordModal);
  }

  async function handlePasswordChange(event) {
    event.preventDefault();
    setText(els.passwordError, "");
    const currentPassword = els.currentPassword.value;
    const newPassword = els.newPassword.value;
    const confirmPassword = els.confirmPassword.value;

    if (!currentPassword) {
      setText(els.passwordError, "请输入当前密码");
      els.currentPassword.focus();
      return;
    }
    if (newPassword.length < 8) {
      setText(els.passwordError, "新密码至少需要 8 位");
      els.newPassword.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      setText(els.passwordError, "两次输入的新密码不一致");
      els.confirmPassword.focus();
      return;
    }
    if (newPassword === currentPassword) {
      setText(els.passwordError, "新密码不能与当前密码相同");
      els.newPassword.focus();
      return;
    }

    setBusy(els.passwordSubmit, true, "正在更新…");
    try {
      await api("/api/auth/change-password", {
        method: "POST",
        csrf: state.csrf,
        body: { currentPassword, newPassword },
      });
      closeModal(els.passwordModal);
      showLogin({ message: "密码已更新，请使用新密码重新登录。" });
    } catch (error) {
      if (error.status === 401) {
        closeModal(els.passwordModal);
        showLogin({ message: "登录会话已失效，请重新登录。" });
      } else {
        setText(els.passwordError, errorMessage(error));
      }
    } finally {
      setBusy(els.passwordSubmit, false);
    }
  }

  function openModal(modal) {
    show(modal, true);
    window.setTimeout(() => {
      const input = modal.querySelector('input:not([type="hidden"]), select');
      if (input) input.focus();
    }, 40);
  }

  function closeModal(modal) {
    if (modal) show(modal, false);
  }

  function bindEvents() {
    els.loginForm.addEventListener("submit", handleLogin);
    els.logoutButton.addEventListener("click", handleLogout);
    els.changePasswordButton.addEventListener("click", openPasswordModal);
    els.refreshButton.addEventListener("click", () => {
      setBusy(els.refreshButton, true, "刷新中…");
      refreshSnapshot().finally(() => setBusy(els.refreshButton, false));
    });
    els.historyRefreshButton.addEventListener("click", () => loadHistory());
    els.passwordForm.addEventListener("submit", handlePasswordChange);
    els.resetForm.addEventListener("submit", handleReset);
    els.createAgentForm.addEventListener("submit", handleCreateAgent);
    els.settingsForm.addEventListener("submit", handleSettingsSave);
    els.settingsResetButton.addEventListener("click", handleSettingsReset);
    els.activeResumeButton.addEventListener("click", () => {
      if (state.activeRequest) openRemote(state.activeRequest);
    });
    els.activeCompleteButton.addEventListener("click", () => finishActive("complete"));
    els.remoteCloseButton.addEventListener("click", hideRemoteModal);
    els.remoteRetryButton.addEventListener("click", retryRemote);
    els.remoteReleaseButton.addEventListener("click", () => finishActive("release"));
    els.remoteCompleteButton.addEventListener("click", () => finishActive("complete"));
    els.remoteConnectedButton.addEventListener("click", () => {
      if (!state.remote) return;
      if (state.remote.connected) {
        toast("当前会话已经标记为已连接", "info");
        return;
      }
      confirmConnected();
    });

    document.querySelectorAll(".tab-btn").forEach((button) => {
      button.addEventListener("click", () => activateTab(button.dataset.tab));
    });

    document.querySelectorAll("[data-close]").forEach((button) => {
      button.addEventListener("click", () => closeModal($(button.dataset.close)));
    });
    [els.passwordModal, els.resetModal].forEach((modal) => {
      modal.addEventListener("click", (event) => {
        if (event.target === modal) closeModal(modal);
      });
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (els.passwordModal && !els.passwordModal.hidden) {
        closeModal(els.passwordModal);
      } else if (els.resetModal && !els.resetModal.hidden) {
        closeModal(els.resetModal);
      }
    });

    window.addEventListener("message", handleEmbedMessage);
    initPasswordToggle(els.loginTogglePassword, els.loginPassword);
  }

  async function init() {
    cacheElements();
    bindEvents();
    await restoreSession();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
