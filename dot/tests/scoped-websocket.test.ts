import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { WebSocket } from "ws";
import { createScopedWebSocketServer } from "../server/scoped-websocket";

test("application sockets leave other upgrade paths available for hot reload", async () => {
  const server = createServer();
  const application = createScopedWebSocketServer(server, "/ws");
  const hotReload = createScopedWebSocketServer(server, "/vite-hmr");
  application.on("connection", client => client.send("application"));
  hotReload.on("connection", client => client.send("hot-reload"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  try {
    for (const [path, expected] of [["/ws?topic=test", "application"], ["/vite-hmr", "hot-reload"]]) {
      const client = new WebSocket(`ws://127.0.0.1:${address.port}${path}`);
      try {
        const [message] = await once(client, "message");
        assert.equal(message.toString(), expected);
      } finally {
        client.close();
        await once(client, "close");
      }
    }
  } finally {
    application.close();
    hotReload.close();
    server.close();
    await once(server, "close");
  }
});