// The live line to the app (Settings > Instagram inbox > Receiving). An open app holds a WebSocket
// here; when the Workflow queues a place, note or Reel sheet it calls notify(), and every open app
// gets a nudge and pulls /queue at once instead of at its next 10-minute check. The queue in KV stays
// the only store: a nudge carries no data, so a missed one costs nothing but the wait.
//
// One object for the one inbox. Hibernation keeps the sockets open while the object sleeps (no
// duration charges), and the app's "ping" every 30 s is answered by the runtime without waking it.
import { DurableObject } from 'cloudflare:workers';

export const LIVE_PROTOCOL = 'bn-live';
export const LIVE_NAME = 'inbox';

export class LiveHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // The Worker has already checked the sync token (see /live in index.js).
  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': LIVE_PROTOCOL } });
  }

  // Called by the Workflow after it queues something. Returns how many apps were told.
  async notify(what = {}) {
    const msg = JSON.stringify({ type: 'queue', ...what });
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); sent++; } catch { /* closing; the app pulls on reconnect */ }
    }
    return sent;
  }

  async connections() { return this.ctx.getWebSockets().length; }

  async webSocketMessage(ws, message) {
    if (message === 'status') ws.send(JSON.stringify({ type: 'status', connections: this.ctx.getWebSockets().length }));
  }

  async webSocketClose(ws, code, reason) {
    // Finish the closing handshake (the runtime may already have; then close() throws).
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(); } catch { /* already closed */ }
  }
}

// The open apps' count, for /health; never throws.
export async function liveConnections(env) {
  try { return await env.LIVE_HUB.getByName(LIVE_NAME).connections(); } catch { return null; }
}

// Nudge the open apps; never throws (they also pull at launch, on focus and every 10 minutes).
export async function notifyApps(env, what) {
  try { return await env.LIVE_HUB.getByName(LIVE_NAME).notify(what); }
  catch (e) { console.warn('live notify failed', String(e)); return 0; }
}
