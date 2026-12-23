import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

const url = "/api/admin/inbox";
const select = "rounded-md border bg-background p-2 text-sm max-w-full";
type Rule = {
  id?: string;
  title: string;
  body: string;
  scope: string;
  enabled: boolean;
};
type Thread = {
  handler: string | null;
  mine: boolean | null;
  expires_at: string | null;
  failed: boolean;
  ack_failed: boolean;
  thread: string;
  address: string;
  subject: string;
  status: string;
  stamp: string;
  needs: boolean;
  category: string;
};
type Message = {
  id: string;
  body: string;
  direction: string;
  automated: boolean;
  created_at: string;
  state: string;
  address: string;
  attempts: number;
};
type Data = {
  sending: string;
  receiving: string;
  last: string;
  rules: Rule[];
  threads: Thread[];
};
const date = (d: string) => new Date(d).toLocaleString();
function useAction(key: string, onSuccess: () => void) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ path, data }: { path: string; data: unknown }) =>
      apiRequest("POST", `${url}/${path}`, data),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [url, key] });
      onSuccess();
    },
    onError: (e: Error) => {
      void queryClient.invalidateQueries({ queryKey: [url, key] });
      toast({
        title: "Could not complete action",
        description: e.message,
        variant: "destructive",
      });
    },
  });
}
function Rules({ rules, account }: { rules: Rule[]; account: string }) {
  const empty = { title: "", body: "", scope: "app", enabled: false };
  const [r, set] = useState<Rule>(empty);
  const save = useAction(account, () => set(empty));
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">
        Saved replies & automatic acknowledgments ({rules.length})
      </summary>
      <div className="grid md:grid-cols-2 gap-5 mt-4">
        <div className="space-y-2">
          {rules.map((item) => (
            <button
              className="flex justify-between w-full text-left border rounded-md p-3 gap-2 hover:bg-muted break-all"
              key={item.id}
              onClick={() => set(item)}
            >
              {item.title}
              <Badge variant={item.enabled ? "default" : "outline"}>
                {item.enabled ? `Auto · ${item.scope}` : "Manual"}
              </Badge>
            </button>
          ))}
          <Button variant="outline" onClick={() => set(empty)}>
            New saved reply
          </Button>
          <p className="text-sm text-muted-foreground">
            One automatic reply per new conversation. A topic takes priority
            over the in-app default. Email replies go to external senders. Never
            include private information.
          </p>
        </div>
        <div className="space-y-3">
          <Input
            placeholder="Reply name"
            aria-label="Reply name"
            value={r.title}
            maxLength={100}
            onChange={(e) => set({ ...r, title: e.target.value })}
          />
          <Textarea
            placeholder="Response text"
            aria-label="Response text"
            maxLength={8000}
            value={r.body}
            onChange={(e) => set({ ...r, body: e.target.value })}
          />
          <select
            className={select}
            aria-label="Match channel or topic"
            value={r.scope}
            onChange={(e) => set({ ...r, scope: e.target.value })}
          >
            {[
              "app",
              "email",
              "general",
              "account",
              "billing",
              "device",
              "technical",
              "activation",
              "network",
            ].map((s) => (
              <option key={s} value={s}>
                {s === "app"
                  ? "All in-app topics"
                  : s === "email"
                    ? "Incoming email"
                    : `In-app · ${s}`}
              </option>
            ))}
          </select>
          <label className="block">
            <input
              type="checkbox"
              checked={r.enabled}
              onChange={(e) => set({ ...r, enabled: e.target.checked })}
            />{" "}
            Enable automatic acknowledgment
          </label>
          <div className="bg-muted p-3 rounded-md whitespace-pre-wrap break-words">
            <strong>Preview</strong>
            {r.enabled ? " · Automated acknowledgment" : ""}
            <br />
            {r.body}
          </div>
          <Button
            disabled={save.isPending || !r.title.trim() || !r.body.trim()}
            onClick={() => save.mutate({ path: "rules", data: r })}
          >
            Save reply & rule
          </Button>
        </div>
      </div>
    </details>
  );
}
function handling(t: Thread) {
  return t.expires_at
    ? `Handling: ${t.mine ? "You" : t.handler || "Staff"}`
    : "Unclaimed";
}
function Conversation({
  thread: t,
  rules,
  account,
}: {
  thread: Thread;
  rules: Rule[];
  account: string;
}) {
  const [body, set] = useState(""),
    [base, setBase] = useState<string | null>(null),
    [copy, setCopy] = useState(false),
    [id, renew] = useState(() => crypto.randomUUID());
  const q = useQuery<{ messages: Message[]; revision: string }>({
    queryKey: [url, account, t.thread],
    queryFn: async () => (await apiRequest("GET", `${url}/${t.thread}`)).json(),
    refetchInterval: 15000,
    gcTime: 0,
  });
  const reply = useAction(account, () => {
    set("");
    setBase(null);
    setCopy(false);
    renew(crypto.randomUUID());
  });
  const retry = useAction(account, () => {});
  const claim = useAction(account, () => {});
  const close = useAction(account, () => {
    set("");
    setBase(null);
  });
  const busy = reply.isPending || claim.isPending || close.isPending;
  const email = t.thread.startsWith("email:");
  if (q.isError && !q.data) return <p role="alert">Could not load messages.</p>;
  if (!q.data) return <p>Loading messages…</p>;
  const { messages, revision } = q.data;
  const inbound = messages.filter((m) => m.direction === "in").at(-1);
  const stale = base !== null && base !== revision;
  function edit(text: string) {
    set(text);
    setBase(text ? (base ?? revision) : null);
  }
  return (
    <Card className="min-w-0 p-4 space-y-4 break-words">
      <div>
        <h3 className="font-semibold text-lg">{t.subject}</h3>
        <p>
          {t.address} · {t.category} · {t.status}
        </p>
        {email && (
          <p className="text-muted-foreground text-xs">
            Email only · Sender identity not verified. Do not disclose account
            details.
          </p>
        )}
      </div>
      {t.status !== "closed" && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3">
          <span className="mr-auto" role="status">
            {handling(t)}
            {t.expires_at && ` · Until ${date(t.expires_at)}`}
          </span>
          {(!t.expires_at || t.mine) && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                claim.mutate({ path: "claim", data: { thread: t.thread } })
              }
            >
              {t.mine ? "Renew" : "Claim"} for 15 minutes
            </Button>
          )}
          {t.mine && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                claim.mutate({ path: "release", data: { thread: t.thread } })
              }
            >
              Release
            </Button>
          )}
        </div>
      )}
      <div className="space-y-3 max-h-[55vh] overflow-y-auto">
        {messages.map((m, i) => (
          <article
            key={i}
            className={`rounded-lg p-3 ${m.direction === "in" ? "bg-muted mr-5" : "border ml-5"}`}
          >
            <div className="text-xs text-muted-foreground mb-2">
              {m.direction === "in" ? t.address : "Dot"}{" "}
              {m.automated && "· Automated"} · {date(m.created_at)}
            </div>
            <p className="whitespace-pre-wrap">{m.body}</p>
            {email && m.state === "no-reply-needed" && (
              <Badge variant="outline">No reply needed</Badge>
            )}
            {m.direction === "out" && (
              <div className="text-xs mt-2 flex gap-2 flex-wrap items-center">
                <Badge
                  variant={
                    /failed|bounced|suppressed/.test(m.state)
                      ? "destructive"
                      : "outline"
                  }
                >
                  {m.state || "in-app"}
                </Badge>
                {m.address && ` ${m.address} · ${m.attempts} attempt(s)`}
                {m.state &&
                  /^(failed:|queued|sending)/.test(m.state) &&
                  (Date.now() - Date.parse(m.created_at) < 23 * 3600000 &&
                  m.attempts < 8 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={retry.isPending}
                      onClick={() =>
                        retry.mutate({ path: "retry", data: { id: m.id } })
                      }
                    >
                      Retry email
                    </Button>
                  ) : (
                    "Retry window closed"
                  ))}
              </div>
            )}
          </article>
        ))}
      </div>
      {q.isError && (
        <p role="alert">Could not refresh messages. Sending paused.</p>
      )}
      {stale && (
        <div role="alert" className="space-y-2 rounded-md border p-3">
          <p>
            New messages arrived. Review them above before sending your draft.
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || q.isError}
            onClick={() => setBase(revision)}
          >
            I’ve reviewed the new messages
          </Button>
        </div>
      )}
      {t.status !== "closed" && (t.mine || body) && (
        <fieldset className="space-y-3" disabled={busy || !t.mine}>
          <select
            aria-label="Insert saved reply"
            value=""
            className={select}
            onChange={(e) =>
              edit(rules.find((r) => r.id === e.target.value)?.body || "")
            }
          >
            <option value="">Insert saved reply…</option>
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
          <Textarea
            aria-label="Public reply"
            placeholder="Write a public reply…"
            rows={4}
            maxLength={8000}
            value={body}
            onChange={(e) => edit(e.target.value)}
          />
          {!email && (
            <label className="block">
              <input
                type="checkbox"
                checked={copy}
                onChange={(e) => setCopy(e.target.checked)}
              />{" "}
              Also email a copy to the verified account address
            </label>
          )}
          <Button
            disabled={
              stale ||
              q.isError ||
              !body.trim() ||
              t.address === "(invalid sender)" ||
              (email && t.address === "rbm@dotmobile.app")
            }
            onClick={() =>
              reply.mutate({
                path: "reply",
                data: { body, id, copy, thread: t.thread, revision: base },
              })
            }
          >
            {email ? "Reply by email" : "Reply in app"}
          </Button>
          {email && t.needs && inbound?.state === "received" && (
            <Button
              type="button"
              className="ml-2"
              disabled={stale || q.isError}
              variant="outline"
              onClick={() =>
                close.mutate({
                  path: "no-reply-needed",
                  data: { thread: t.thread, id: inbound.id },
                })
              }
            >
              No reply needed
            </Button>
          )}
        </fieldset>
      )}
    </Card>
  );
}
export function SharedInbox({ account }: { account: string }) {
  const [selected, open] = useState(""),
    [needs, filter] = useState(false);
  const q = useQuery<Data>({
    queryKey: [url, account],
    queryFn: async () => (await apiRequest("GET", url)).json(),
    refetchInterval: 15000,
    gcTime: 0,
  });
  if (q.isError && !q.data)
    return (
      <p role="alert">Inbox unavailable. Check access and database setup.</p>
    );
  const data = q.data;
  if (!data) return <p>Loading inbox…</p>;
  const t = data.threads.find((t) => t.thread === selected);
  return (
    <section className="space-y-4 text-sm">
      <h2 className="text-xl font-semibold">rbm@dotmobile.app</h2>
      {q.isError && (
        <p role="alert">
          Could not refresh the inbox. Claims may be out of date.
        </p>
      )}
      <p>
        Sending: {data.sending} · Receiving: {data.receiving}{" "}
        {data.last && `· Last received ${date(data.last)}`}
      </p>
      <Rules rules={data.rules} account={account} />
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card className="p-3 min-w-0">
          <label className="block p-2">
            <input
              type="checkbox"
              checked={needs}
              onChange={(e) => filter(e.target.checked)}
            />{" "}
            Needs reply ({data.threads.filter((x) => x.needs).length})
          </label>
          <div className="max-h-64 lg:max-h-[70vh] overflow-y-auto">
            {data.threads
              .filter((x) => !needs || x.needs)
              .map((x) => (
                <button
                  key={x.thread}
                  onClick={() => open(x.thread)}
                  className={`w-full p-3 border-t text-left hover:bg-muted ${selected === x.thread ? "bg-accent" : ""}`}
                >
                  <div className="text-xs text-muted-foreground">
                    {x.thread.startsWith("email:") ? "Email" : "In app"} ·{" "}
                    {date(x.stamp)}
                  </div>
                  <div className="truncate font-semibold">{x.subject}</div>
                  <div className="truncate">{x.address}</div>
                  {x.status !== "closed" && (
                    <div className="truncate text-xs font-medium my-1">
                      {handling(x)}
                    </div>
                  )}
                  {x.failed && (
                    <Badge variant="destructive">Check delivery</Badge>
                  )}
                  {x.ack_failed && (
                    <Badge variant="destructive">Acknowledgment failed</Badge>
                  )}
                  {x.needs && <Badge variant="secondary">Needs reply</Badge>}
                  {x.category === "email" && x.status === "closed" && (
                    <Badge variant="outline">No reply needed</Badge>
                  )}
                </button>
              ))}
            {!data.threads.some((x) => !needs || x.needs) && (
              <p className="p-3">No conversations.</p>
            )}
          </div>
        </Card>
        {t ? (
          <Conversation
            key={`${account}:${t.thread}`}
            thread={t}
            rules={data.rules}
            account={account}
          />
        ) : (
          <Card className="p-10 text-center text-muted-foreground">
            Select a conversation to read and reply.
          </Card>
        )}
      </div>
    </section>
  );
}
