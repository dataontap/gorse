import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import { MessageSquarePlus, Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { categoryLabels } from "@/lib/notification-history";
import MeNotifications from "./me-notifications";
import { TicketDetail, refreshNotifications } from "./me-support";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { SupportTicket, Notification } from "@shared/schema";

const select = "border rounded-md bg-background px-3 py-2 text-sm max-w-full";
const tickets = "/api/v1/me/tickets";
const date = (stamp: Date | null) =>
  stamp ? new Date(stamp).toLocaleString() : "";
function Compose({
  alert,
  close,
  open,
}: {
  alert?: Notification;
  close: () => void;
  open: (id: number) => void;
}) {
  const [subject, setSubject] = useState(alert?.title.slice(0, 250) || ""),
    [description, setText] = useState(""),
    [category, setTopic] = useState("general");
  const send = useMutation({
    mutationFn: async () =>
      (
        await apiRequest("POST", tickets, {
          subject,
          description,
          category,
          notificationId: alert?.id,
        })
      ).json(),
    onSuccess: (ticket) => {
      queryClient.invalidateQueries({ queryKey: [tickets] });
      refreshNotifications();
      open(ticket.id);
    },
  });
  return (
    <Card className="space-y-4 p-5">
      <h2 className="font-semibold text-lg">Message Dot</h2>
      {alert && (
        <p className="text-muted-foreground break-words">
          Included with your message: {alert.title} · {alert.message}
        </p>
      )}
      <Input
        aria-label="Subject"
        placeholder="Subject"
        maxLength={250}
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
      />
      <select
        className={select}
        aria-label="Topic"
        value={category}
        onChange={(e) => setTopic(e.target.value)}
      >
        {[
          "general",
          "billing",
          "account",
          "technical",
          "network",
          "device",
          "activation",
        ].map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
      <Textarea
        aria-label="Message"
        placeholder="How can we help?"
        rows={5}
        value={description}
        maxLength={8000}
        onChange={(e) => setText(e.target.value)}
      />
      {send.isError && (
        <p role="alert">
          Message not sent. Check the notification and try again.
        </p>
      )}
      <div className="flex gap-3">
        <Button
          disabled={send.isPending || !subject.trim() || !description.trim()}
          onClick={() => send.mutate()}
        >
          Send message
        </Button>
        <Button variant="outline" disabled={send.isPending} onClick={close}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}
export function CustomerInbox() {
  const search = useSearch();
  const params = new URLSearchParams(search);
  if (!params.has("ticket") && !params.has("inbox")) return <MeNotifications />;
  return (
    <SubscriberLayout>
      <Link className="inline-block mb-4 text-sm underline" href="/me/notifications">Back to all notifications</Link>
      <History
        key={search}
        initial={Number(params.get("ticket"))}
      />
    </SubscriberLayout>
  );
}
function History({ initial }: { initial: number }) {
  const [ticket, open] = useState(initial),
    [draft, compose] = useState<Notification | null | undefined>();
  const [tab, setTab] = useState(initial ? "Conversations" : "Notifications"),
    [category, filter] = useState(""),
    [order, sort] = useState("Newest first"),
    [page, go] = useState(0),
    [query, search] = useState("");
  const history = useQuery<Notification[]>({
    queryKey: ["/api/notifications", "history"],
    refetchInterval: 15000,
    staleTime: 0,
  });
  const list = useQuery<SupportTicket[]>({
    queryKey: [tickets],
    refetchInterval: 15000,
    staleTime: 0,
  });
  const mark = useMutation({
    mutationFn: ({ id, action }: { id: string; action: string }) =>
      apiRequest(
        action === "read" ? "PATCH" : "POST",
        `/api/notifications/${id}/${action}`,
      ),
    onSuccess: refreshNotifications,
  });
  const all = history.data || [];
  const unread = all.filter((n) => !n.dismissedAt && !n.isRead);
  const messages = tab === "Conversations";
  const items = all.filter(
    (n) =>
      !!n.dismissedAt === (tab === "Archive") &&
      (tab !== "Unread" || !n.isRead) &&
      (!category || category === n.category) &&
      `${n.title} ${n.message}`.toLowerCase().includes(query.toLowerCase()),
  );
  if (order === "Oldest first") items.reverse();
  if (order === "Unread first")
    items.sort((a, b) => Number(a.isRead) - Number(b.isRead));
  const size = 10,
    pages = Math.max(
      1,
      Math.ceil((messages ? list.data?.length || 0 : items.length) / size),
    ),
    current = Math.min(page, pages - 1);
  const slice = <T,>(rows: T[]) =>
    rows.slice(current * size, (current + 1) * size);
  function show(id: number) {
    open(id);
    setTab("Conversations");
    compose(undefined);
    go(0);
  }
  if (ticket)
    return (
      <TicketDetail key={ticket} ticketId={ticket} onBack={() => open(0)} />
    );
  if (draft !== undefined)
    return (
      <Compose
        alert={draft || undefined}
        close={() => compose(undefined)}
        open={show}
      />
    );
  return (
    <div className="space-y-5">
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="font-bold text-3xl tracking-tight">Notifications</h1>
        <Button onClick={() => compose(null)}>
          <MessageSquarePlus className="mr-2 h-4 w-4" />
          Message Dot
        </Button>
      </header>
      <nav className="flex gap-1 flex-wrap">
        {["Notifications", "Unread", "Archive", "Conversations"].map((name) => (
          <Button
            key={name}
            size="sm"
            variant={tab === name ? "default" : "ghost"}
            onClick={() => {
              setTab(name);
              go(0);
            }}
          >
            {name}
            {name === "Unread" ? ` (${unread.length})` : ""}
          </Button>
        ))}
      </nav>
      {!messages && (
        <div className="flex gap-2 flex-wrap">
          <Input
            className="w-full sm:w-60"
            placeholder="Search notifications"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              go(0);
            }}
          />
          <select
            className={select}
            aria-label="Category"
            value={category}
            onChange={(e) => {
              filter(e.target.value);
              go(0);
            }}
          >
            <option value="">All categories</option>
            {Array.from(
              new Set([
                ...Object.keys(categoryLabels),
                ...all.map((n) => n.category),
              ]),
            ).map((k) => (
              <option key={k} value={k}>
                {categoryLabels[k] || k}
              </option>
            ))}
          </select>
          <select
            className={select}
            aria-label="Sort"
            value={order}
            onChange={(e) => {
              sort(e.target.value);
              go(0);
            }}
          >
            {["Newest first", "Oldest first", "Unread first"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
      )}
      {mark.isError && <p role="alert">Could not update notification.</p>}
      <Card className="divide-y">
        {history.isError || (messages && list.isError) ? (
          <p className="p-6" role="alert">
            Could not load history.
          </p>
        ) : history.isLoading || (messages && list.isLoading) ? (
          <p className="p-6">Loading…</p>
        ) : messages ? (
          list.data?.length ? (
            slice(list.data).map((t) => (
              <button
                key={t.id}
                onClick={() => show(t.id)}
                className="block text-left w-full hover:bg-muted p-4 break-words"
              >
                <strong>{t.subject}</strong>{" "}
                {unread.some((n) => (n.metadata as any)?.ticketId === t.id) && (
                  <Badge>Unread</Badge>
                )}
                <p className="text-sm text-muted-foreground">
                  {t.status.replaceAll("_", " ")} · {date(t.createdAt)}
                </p>
              </button>
            ))
          ) : (
            <p className="p-6">No conversations yet.</p>
          )
        ) : !items.length ? (
          <p className="p-6">No matching notifications.</p>
        ) : (
          slice(items).map((n) => {
            const meta = n.metadata as any,
              linked = n.category === "account_support" && meta?.ticketId;
            return (
              <article key={n.id} className="p-4 sm:p-5 space-y-2 break-words">
                <div className="flex flex-wrap gap-2 items-center text-xs text-muted-foreground">
                  <Bell size={14} />
                  {categoryLabels[n.category] || n.category} ·{" "}
                  {date(n.createdAt)}{" "}
                  {!n.dismissedAt && !n.isRead && <Badge>Unread</Badge>}
                </div>
                <h2 className="font-semibold">{n.title}</h2>
                <p className="text-sm whitespace-pre-wrap">{n.message}</p>
                <div className="flex gap-1 flex-wrap">
                  {!meta?.demo && !meta?.isDemo && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => (linked ? show(linked) : compose(n))}
                    >
                      {linked ? "View conversation" : "Ask Dot"}
                    </Button>
                  )}
                  {!n.isRead && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => mark.mutate({ id: n.id, action: "read" })}
                    >
                      Mark read
                    </Button>
                  )}
                  {!n.dismissedAt && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        mark.mutate({ id: n.id, action: "dismiss" })
                      }
                    >
                      Archive
                    </Button>
                  )}
                </div>
              </article>
            );
          })
        )}
      </Card>
      {pages > 1 && (
        <div className="flex gap-3 items-center justify-center text-sm">
          <Button
            variant="outline"
            disabled={!current}
            onClick={() => go(current - 1)}
          >
            Previous
          </Button>
          {current + 1} / {pages}
          <Button
            variant="outline"
            disabled={current + 1 === pages}
            onClick={() => go(current + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
