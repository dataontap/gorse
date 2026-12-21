import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle, DialogDescription, DialogContent } from "@/components/ui/dialog";
import {
  choosePlan,
  matchingLines,
  draftKey,
  shareSummary,
  type Scope,
  type Subscription,
} from "@/lib/subscriber-plan-draft";
import { Save, Share2 } from "lucide-react";

export type SubscriberContext = {
  key: string;
  sub: Subscription;
  line?: Scope;
  options: { label: string; url: string; selected: boolean }[];
  warning?: string;
};
async function load(path: string) {
  const res = await fetch(path, { credentials: "include", cache: "no-store" });
  if (!res.ok) throw Error("Could not load your subscription.");
  return res.json();
}
export function SubscriberPlan({ children }: { children: (context: SubscriberContext) => React.ReactNode }) {
  const params = new URLSearchParams(useSearch());
  const user = useQuery<any>({ queryKey: ["/api/auth/user"] });
  const account = user.data?.id ?? user.data?.userId;
  const query = useQuery({
    queryKey: ["subscriber-plan-options", account],
    enabled: !!account,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    queryFn: async () => {
      const [rows, scopes] = await Promise.all([
        load("/api/v1/me/subscriptions"),
        load("/api/v1/me/communications/scopes").catch(() => null),
      ]);
      return { rows: rows as Subscription[], scopes: scopes?.scopes as Scope[] | undefined };
    },
  });
  if (!query.data)
    return (
      <div className="p-6">
        {user.isLoading || query.isLoading ? (
          "Loading your subscription…"
        ) : (
          <>
            Could not load your subscription. <Button onClick={() => location.reload()}>Retry</Button>
          </>
        )}
      </div>
    );
  const { active, chosen } = choosePlan(query.data.rows, params);
  if (!chosen)
    return (
      <div className="p-6">
        No active wireless subscription found.{" "}
        <a className="underline" href="/me/plans">
          My plans
        </a>
      </div>
    );
  const entries = active.flatMap((sub) => {
    const lines = matchingLines(query.data.scopes ?? [], sub);
    return (lines.length ? lines : [undefined]).map((line, i) => ({
      sub,
      line,
      index: i + 1,
      multiple: lines.length > 1,
    }));
  });
  const selected =
    entries.find((e) => e.sub === chosen && e.index === Number(params.get("line"))) ??
    entries.find((e) => e.sub === chosen)!;
  const options = entries.map((e) => {
    const url = new URLSearchParams(params);
    url.set("id", e.sub.planId);
    url.set("subscriptionId", String(e.sub.id));
    url.set("line", String(e.index));
    return {
      label: `${e.sub.planName || "Wireless plan"} · #${e.sub.id}${e.multiple ? " · Line " + e.index : ""}`,
      url: "/create-plan?" + url,
      selected: e === selected,
    };
  });
  return children({
    key: draftKey(String(account), chosen, selected.line),
    sub: chosen,
    line: selected.line,
    options,
    warning: !query.data.scopes ? "Line preferences unavailable. Showing plan defaults." : undefined,
  });
}
export function DraftBar({
  context,
  dirty,
  save,
  open,
  hasDraft,
  navigate,
  values,
  warning,
}: {
  context: SubscriberContext;
  dirty: boolean;
  save: () => boolean;
  open: () => void;
  hasDraft: boolean;
  navigate: (url: string) => void;
  values: () => Record<string, unknown>;
  warning?: string;
}) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");
  const selected = context.options.find((o) => o.selected)!;
  return (
    <section className="mb-5 rounded-xl border bg-card p-4 space-y-3">
      <label className="block text-sm font-medium" htmlFor="plan-subscription">
        Your subscription
      </label>
      {context.options.length === 1 ? (
        <div className="break-words font-semibold">{selected.label}</div>
      ) : (
        <select
          id="plan-subscription"
          className="w-full rounded-md border bg-background px-2 py-2 text-sm"
          value={selected.url}
          onChange={(e) => navigate(e.target.value)}
        >
          {context.options.map((o) => (
            <option key={o.url} value={o.url}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      <p className="text-sm text-muted-foreground">
        Explore all six steps. Drafts stay in this browser. Your live plan and bill won’t change.
      </p>
      {(context.warning || warning) && (
        <p role="status" className="text-sm">
          {context.warning || warning}
        </p>
      )}
      <div className="flex gap-2 flex-wrap">
        <Button size="sm" onClick={save}>
          <Save className="mr-2 h-4 w-4" />
          Save draft
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setText(shareSummary(values()));
            setMessage("");
          }}
        >
          <Share2 className="mr-2 h-4 w-4" />
          Share
        </Button>
        {hasDraft && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (!dirty || confirm("Replace unsaved edits with the saved draft?")) open();
            }}
          >
            Open draft
          </Button>
        )}
      </div>
      <Dialog
        open={!!text}
        onOpenChange={(v) => {
          if (!v) setText("");
        }}
      >
        <DialogContent className="max-w-[92vw] sm:max-w-lg">
          <DialogTitle>Share plan configuration</DialogTitle>
          <DialogDescription>
            Only the text below will be shared. It does not grant access to your account or include private routing
            details.
          </DialogDescription>
          <textarea readOnly value={text} className="h-[42vh] rounded-md bg-muted p-3 text-sm" />
          <div className="flex flex-wrap gap-2">
            {typeof navigator.share === "function" && (
              <Button
                onClick={async () => {
                  try {
                    await navigator.share({ text });
                  } catch (e) {
                    if ((e as Error).name !== "AbortError") setMessage("Could not share. Copy the text instead.");
                  }
                }}
              >
                Share copy
              </Button>
            )}
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  setMessage("Copied.");
                } catch {
                  setMessage("Select the text above to copy it manually.");
                }
              }}
            >
              Copy text
            </Button>
          </div>
          <span role="status">{message}</span>
        </DialogContent>
      </Dialog>
    </section>
  );
}
