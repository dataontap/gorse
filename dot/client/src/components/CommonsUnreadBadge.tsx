// Commons unread indicator (Task #612) — a header entry point shown outside
// /commons that lights up when the signed-in staffer has unread DMs or
// @mentions waiting in Commons. Clicking it deep-links into the workspace.

import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface CommonsUnreads {
  totalUnread: number;
  dmUnread: number;
  mentionUnread: number;
  conversations: number;
}

/** Poll the cross-conversation unread summary (staff only). */
export function useCommonsUnreads(enabled = true) {
  return useQuery<CommonsUnreads>({
    queryKey: ["/api/commons/unreads"],
    refetchInterval: 15000,
    enabled,
  });
}

/** Mentions + DMs are the "someone needs you" signal; plain channel chatter isn't. */
export function commonsAlertCount(u?: CommonsUnreads): number {
  if (!u) return 0;
  // Mentions inside DMs are part of dmUnread already; take the max of the two
  // signals per bucket to avoid double counting.
  return Math.max(u.dmUnread + Math.max(u.mentionUnread - u.dmUnread, 0), 0);
}

export function CommonsUnreadBadge() {
  const { data } = useCommonsUnreads();
  const count = commonsAlertCount(data);
  return (
    <Link href="/commons">
      <Button
        variant="ghost"
        size="icon"
        className="relative h-10 w-10"
        title={count > 0 ? `${count} unread Commons mention${count === 1 ? "" : "s"}/DM${count === 1 ? "" : "s"}` : "Commons"}
        data-testid="button-commons-unread"
      >
        <MessagesSquare className="h-4 w-4" />
        {count > 0 && (
          <span
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-none text-white"
            data-testid="badge-commons-unread"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Button>
    </Link>
  );
}
