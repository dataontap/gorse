import { Link } from 'wouter';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Sparkles } from 'lucide-react';
import { SubscriberLayout } from '@/components/SubscriberLayout';
import { DemoHistory, NotificationList } from '@/components/NotificationList';
import { apiRequest } from '@/lib/queryClient';
import { useNotificationHistory } from '@/lib/notification-history';

export default function MeNotifications() {
  const { data: user } = useQuery<{ id: string }>({ queryKey: ['/api/auth/user'] });
  return <SubscriberLayout>{user && <Inbox key={user.id} userId={user.id} />}</SubscriberLayout>;
}

function Inbox({ userId }: { userId: string }) {
  const [demo, setDemo] = useState(false);
  const history = useNotificationHistory(userId);
  const cache = useQueryClient();
  const read = useMutation({
    mutationFn: (id: string) => apiRequest('PATCH', `/api/notifications/${encodeURIComponent(id)}/read`),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['/api/notifications'] });
      void cache.invalidateQueries({ queryKey: ['/api/notifications/unread-count'] });
    },
  });
  return <div className="mx-auto max-w-4xl space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-bold">Notifications</h1>
      <Link href="/me/notifications?inbox=1" className="text-sm font-medium underline underline-offset-4">Search history &amp; message Dot</Link>
    </header>
    <div className="flex gap-5 border-b">
      {['My history', 'Demo examples'].map((label, i) => <button key={label} aria-pressed={demo === !!i}
        className="flex items-center gap-2 border-b-2 border-transparent pb-3 text-sm font-medium text-muted-foreground aria-pressed:border-primary aria-pressed:text-foreground"
        onClick={() => setDemo(!!i)}>{i ? <Sparkles size={16} /> : <Bell size={16} />}{label}</button>)}
    </div>
    {demo ? <DemoHistory /> : <>
      <p className="text-sm text-muted-foreground">Includes messages dismissed from the bell. Opening a message marks it as read.</p>
      {history.isError && <p role="alert">Could not refresh your history. <button className="underline" onClick={() => history.refetch()}>Retry</button></p>}
      {read.isError && <p role="alert">Could not mark the message as read. Reopen it to retry.</p>}
      {history.isLoading && <p role="status">Loading notifications…</p>}
      {history.data && <NotificationList items={history.data} onRead={read.mutate} />}
    </>}
  </div>;
}
