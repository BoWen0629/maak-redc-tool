const HEARTBEAT_MS = 20_000;

export function createSseHub() {
  const clients = new Map();
  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      try {
        client.res.write(": keep-alive\n\n");
      } catch {
        clients.delete(client.sessionId);
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  function writeEvent(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    } catch {
      return false;
    }
  }

  function attach(req, res, session, agent) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");

    const existing = clients.get(session.id);
    if (existing) {
      try { existing.res.end(); } catch { /* ignore */ }
    }

    const client = {
      sessionId: session.id,
      agentId: agent.id,
      res,
      connectedAt: Date.now(),
    };
    clients.set(session.id, client);
    req.on("close", () => {
      if (clients.get(session.id) === client) clients.delete(session.id);
    });
    res.on("close", () => {
      if (clients.get(session.id) === client) clients.delete(session.id);
    });
    return {
      send(event, data) {
        if (clients.get(session.id) !== client) return false;
        return writeEvent(res, event, data);
      },
    };
  }

  function broadcast(event, data) {
    for (const client of clients.values()) {
      if (!writeEvent(client.res, event, data)) clients.delete(client.sessionId);
    }
  }

  function broadcastSnapshot(snapshot) {
    broadcast("snapshot", snapshot);
  }

  function closeSession(sessionId, reason = "session_revoked") {
    const client = clients.get(sessionId);
    if (!client) return;
    clients.delete(sessionId);
    writeEvent(client.res, "session_revoked", { reason });
    try { client.res.end(); } catch { /* ignore */ }
  }

  function closeSessions(sessionIds, reason = "session_revoked") {
    for (const id of sessionIds) closeSession(id, reason);
  }

  function notifyAgent(agentId, event, data) {
    for (const client of clients.values()) {
      if (client.agentId === agentId) writeEvent(client.res, event, data);
    }
  }

  function closeAgentSessions(agentId, reason = "session_revoked") {
    for (const client of [...clients.values()]) {
      if (client.agentId !== agentId) continue;
      closeSession(client.sessionId, reason);
    }
  }

  function close() {
    clearInterval(heartbeat);
    for (const client of clients.values()) {
      try { client.res.end(); } catch { /* ignore */ }
    }
    clients.clear();
  }

  return {
    attach,
    broadcast,
    broadcastSnapshot,
    closeSession,
    closeSessions,
    notifyAgent,
    closeAgentSessions,
    close,
    get size() { return clients.size; },
  };
}
