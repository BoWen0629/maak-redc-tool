(function () {
  "use strict";

  const isStaticPreview =
    window.location.protocol === "file:" ||
    /\/public\//.test(window.location.pathname);

  const STATUS_LABELS = {
    waiting: "排队中",
    offline: "连接中断",
    assigned: "已分配",
    connected: "协助中",
    completed: "已完成",
    cancelled: "已取消",
    expired: "已过期",
  };

  const ROLE_LABELS = {
    admin: "管理员",
    agent: "客服",
  };

  const CLOSE_REASON_LABELS = {
    customer_cancelled: "用户取消",
    cancelled_by_customer: "用户取消",
    agent_completed: "客服完成",
    agent_released: "客服释放",
    claim_timeout: "客服接入超时",
    heartbeat_timeout: "连接心跳超时",
    superseded: "同一设备发起了新的求助",
    expired: "排队超时",
    account_disabled: "账号被禁用",
  };

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.data = data;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(node, visible = true) {
    if (node) node.hidden = !visible;
  }

  // 实例挂在反向代理子路径下时，页面绝对路径需要补前缀（static.js 注入）。
  function helpdeskUrl(path) {
    const base = window.__HELPDESK_BASE__ || "";
    return base + path;
  }

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body !== undefined && !(options.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
      if (typeof options.body !== "string") {
        options.body = JSON.stringify(options.body);
      }
    }
    if (options.csrf) {
      headers.set("X-CSRF-Token", options.csrf);
    }
    headers.set("Accept", "application/json");

    let response;
    try {
      response = await fetch(helpdeskUrl(path), {
        method: options.method || "GET",
        headers,
        body: options.body,
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch (error) {
      throw new ApiError("网络连接失败，请检查网络后重试", 0, { cause: error });
    }

    if (response.status === 204) return null;
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: text.slice(0, 200) };
      }
    }
    if (!response.ok) {
      const message = (data && (data.error || data.message)) || `请求失败（${response.status}）`;
      throw new ApiError(message, response.status, data);
    }
    return data;
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) {
      return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    if (total < 60) return `${total} 秒`;
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) {
      return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
    }
    return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  }

  function formatDateTime(timestamp) {
    if (!timestamp) return "—";
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "—";
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    if (sameDay) return `今天 ${time}`;
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${time}`;
  }

  function formatTime(timestamp) {
    if (!timestamp) return "—";
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return "—";
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }

  function initials(name) {
    const value = String(name || "").trim();
    if (!value) return "客";
    return Array.from(value)[0].toUpperCase();
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] || status || "未知状态";
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || role || "客服";
  }

  function closeReasonLabel(reason) {
    return CLOSE_REASON_LABELS[reason] || "";
  }

  function setBusy(button, busy, busyText) {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalText) button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      if (busyText) button.textContent = busyText;
    } else {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      if (button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
        delete button.dataset.originalText;
      }
    }
  }

  function toast(message, type = "info", timeout = 3800) {
    const region = document.getElementById("toast-region");
    if (!region) return;
    const item = el("div", `toast ${type}`);
    item.setAttribute("role", type === "error" ? "alert" : "status");
    item.appendChild(el("span", "", message));
    region.appendChild(item);
    while (region.children.length > 4) region.removeChild(region.firstChild);
    window.setTimeout(() => {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, timeout);
  }

  function errorMessage(error) {
    if (error instanceof ApiError) return error.message;
    if (error && error.message) return error.message;
    return "操作失败，请稍后重试";
  }

  function initPasswordToggle(button, input) {
    if (!button || !input) return;
    button.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      button.textContent = showing ? "显示" : "隐藏";
      button.setAttribute("aria-pressed", String(!showing));
      input.focus({ preventScroll: true });
    });
  }

  function selectedTabId(fallback) {
    const hash = (window.location.hash || "").replace(/^#/, "");
    return hash || fallback;
  }

  function installStaticPreviewNotice() {
    if (!isStaticPreview || document.getElementById("static-preview-notice")) return;

    const notice = el("div", "static-preview-notice");
    notice.id = "static-preview-notice";
    notice.setAttribute("role", "status");

    const title = el("strong", "static-preview-title", "静态预览");
    const copy = el(
      "span",
      "static-preview-copy",
      "当前只加载了界面样式；登录、排队和远程协助需要启动本地服务。"
    );
    const command = el("code", "static-preview-command", "npm start");
    const hint = el("span", "static-preview-hint", "后访问 http://127.0.0.1:8787/");
    const close = el("button", "static-preview-close", "关闭");
    close.type = "button";
    close.setAttribute("aria-label", "关闭静态预览提示");

    close.addEventListener("click", () => {
      notice.remove();
      document.body.classList.remove("has-static-preview");
    });

    notice.append(title, copy, command, hint, close);
    document.body.classList.add("has-static-preview");
    document.body.insertBefore(notice, document.body.firstChild);

    document.addEventListener(
      "submit",
      (event) => {
        if (isStaticPreview) event.preventDefault();
      },
      true
    );
  }

  window.HelpdeskUI = {
    ApiError,
    api,
    clear,
    closeReasonLabel,
    el,
    errorMessage,
    formatClock,
    formatDateTime,
    formatDuration,
    formatTime,
    helpdeskUrl,
    initials,
    initPasswordToggle,
    isStaticPreview,
    roleLabel,
    selectedTabId,
    setBusy,
    show,
    statusLabel,
    toast,
  };

  installStaticPreviewNotice();
})();
