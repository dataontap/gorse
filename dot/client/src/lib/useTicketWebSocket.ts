import { useEffect } from "react";

// Subscribes the page to one or more /ws topics for the lifetime of the
// component. The handler is invoked for every message received on the
// underlying socket, but the topic-level fan-out is enforced by the server.
export function useTicketWebSocket(
  topics: string[],
  onMessage: (message: { type: string; data: any }) => void,
): void {
  useEffect(() => {
    if (topics.length === 0) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    let ws: WebSocket | null = null;
    let cancelled = false;

    const connect = () => {
      ws = new WebSocket(url);
      ws.onopen = () => {
        topics.forEach((t) => {
          try {
            ws?.send(JSON.stringify({ type: "subscribe", topic: t }));
          } catch {
            /* socket may have closed between open and send */
          }
        });
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          onMessage(msg);
        } catch {
          /* ignore non-JSON frames */
        }
      };
      ws.onclose = () => {
        if (cancelled) return;
        // Reconnect with a small backoff so a transient network hiccup
        // doesn't permanently break the live updates.
        setTimeout(connect, 2000);
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          /* close may throw on already-closed sockets */
        }
      };
    };
    connect();

    return () => {
      cancelled = true;
      try {
        ws?.close();
      } catch {
        /* close may throw on already-closed sockets */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topics.join("|")]);
}
