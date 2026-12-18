import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import type { AppContext, AppOptions } from './app.js';
import { WebSocketService } from './services/websocket.service.js';

/** The largest real frame is a card update of about 3 KB; anything bigger is refused. */
export const WS_MAX_PAYLOAD = 32 * 1024;

/** How long in-flight requests get to finish after a close begins before their sockets are cut. */
export const DRAIN_MS = 5000;

export interface RunningServer extends AppContext {
  server: http.Server;
  wss: WebSocketServer;
  ws: WebSocketService;
  close: () => Promise<void>;
}

/** HTTP API, WebSocket endpoint at /ws and the built client on one server. */
export function createServer(options: AppOptions = {}): RunningServer {
  const ctx = createApp(options);
  const server = http.createServer(ctx.app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: WS_MAX_PAYLOAD });
  const ws = new WebSocketService(wss, ctx.hub, ctx.logger);
  ctx.publisher.publish = ws.deliver;

  let closing: Promise<void> | undefined;
  // Marks the server not ready, stops accepting connections, drops idle keep-alive sockets
  // and WebSocket clients, lets running requests finish, then closes the database.
  const close = (): Promise<void> => {
    closing ??= new Promise<void>((resolve) => {
      ctx.lifecycle.shuttingDown = true;
      for (const client of wss.clients) client.terminate();
      wss.close(() => {
        const cut = setTimeout(() => server.closeAllConnections(), DRAIN_MS);
        cut.unref();
        server.close(() => {
          clearTimeout(cut);
          ctx.db.close();
          resolve();
        });
        server.closeIdleConnections();
      });
    });
    return closing;
  };

  return { ...ctx, server, wss, ws, close };
}
