import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";

/**
 * Own only this path's upgrades. WebSocketServer({ server, path }) rejects
 * other paths itself, which breaks other upgrade listeners such as Vite HMR.
 */
export function createScopedWebSocketServer(server: Server, path: string) {
  const wss = new WebSocketServer({ noServer: true });
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url?.split("?")[0] !== path) return;
    wss.handleUpgrade(req, socket, head, (client) => {
      wss.emit("connection", client, req);
    });
  };
  server.on("upgrade", upgrade);
  wss.once("close", () => server.off("upgrade", upgrade));
  return wss;
}