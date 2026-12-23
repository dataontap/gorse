import React, { useEffect, useState } from 'react';
import { Bell, ChevronDown, Headphones, Radio, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { categoryColors, categoryLabels } from '@/lib/notification-history';
import { browse, defaults, demoLabels, examples, type Notice } from '@/lib/notification-browser';

export function DemoHistory() {
  const [items, setItems] = useState(examples);
  return <>
    <div className="rounded-lg border border-primary/25 bg-primary/5 p-4 text-sm">
      <h2 className="font-semibold">Demo examples</h2>
      <p className="mt-1">These fictional messages use no location data. Opening them won’t change your account or bell count.</p>
    </div>
    <NotificationList demo items={items} onRead={id => setItems(rows => rows.map(n => n.id === id ? { ...n, isRead: true } : n))} />
  </>;
}

const labels = { ...categoryLabels, ...demoLabels };
export function NotificationList({ items, onRead, demo = false }: { items: Notice[]; onRead: (id: string) => void; demo?: boolean }) {
  const [filters, setFilters] = useState(defaults);
  const [requested, setPage] = useState(1);
  const [open, setOpen] = useState<string>();
  const { page, pages, total, rows } = browse(items, filters, requested);
  useEffect(() => { if (page !== requested) setPage(page); }, [page, requested]);
  function navigate(next: number) { setOpen(undefined); setPage(next); }
  function change(key: keyof typeof defaults, value: string) {
    navigate(1);
    setFilters({ ...filters, [key]: value });
  }
  function select(key: keyof typeof defaults, label: string, options: Record<string, string>) {
    return <label className="min-w-0 text-xs font-medium text-muted-foreground">{label}
      <select className="mt-1 block h-10 w-full rounded-md border bg-background px-2 text-sm text-foreground" value={filters[key]} onChange={e => change(key, e.target.value)}>
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>;
  }
  const types = Array.from(new Set(items.map(n => n.category))).sort();
  // Reading can move a message off the current page. Keep it visible until closed.
  const moved = !rows.some(n => n.id === open) && items.find(n => n.id === open);
  function row(n: Notice) {
    const expanded = open === n.id;
    const Icon = n.audio ? Headphones : n.broadcast ? Radio : n.category === 'local_briefing' ? Sparkles : Bell;
    return <article key={n.id} className="[overflow-wrap:anywhere]">
      <button className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/50" aria-expanded={expanded} onClick={() => {
        setOpen(expanded ? undefined : n.id);
        if (!expanded && !n.isRead) onRead(n.id);
      }}>
        <span className={`hidden shrink-0 rounded-full p-2 sm:block ${categoryColors[n.category] || 'bg-primary/10 text-primary'}`}><Icon size={18} /></span>
        <span className="min-w-0 flex-1 space-y-1.5">
          {demo && ['public_safety', 'amber_alert', 'extreme_weather'].includes(n.category) && <strong className="block text-sm">DEMO — Not a real alert</strong>}
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{labels[n.category] || n.category}</span>
            {n.broadcast && <span>Previously sent via Cell Broadcast</span>}
            <time dateTime={n.createdAt}>{new Date(n.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            {n.dismissedAt && <span>Dismissed</span>}
          </span>
          <span className={`block text-sm ${n.isRead ? '' : 'font-semibold'}`}>{n.title}{n.audio && ' · Audio 0:14'}</span>
        </span>
        <span className="flex items-center gap-1.5 text-xs">{!n.isRead && <span className="size-2 rounded-full bg-blue-500" />}{n.isRead ? 'Read' : 'Unread'}</span>
        <ChevronDown size={16} className={`shrink-0 ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {expanded && <div className="space-y-2 px-4 pb-5 text-sm sm:pl-16">
        {n.audio && <>
          <p>Prerecorded synthetic stand-in for a future ElevenLabs briefing.</p>
          <audio className="w-full" controls preload="metadata" aria-label="Lantern Bay demo briefing" src={n.audio} />
          <h3 className="font-semibold">Transcript</h3>
        </>}
        <p className="whitespace-pre-wrap leading-relaxed">{n.message}</p>
      </div>}
    </article>;
  }
  const start = Math.max(1, Math.min(page - 1, pages - 2));
  return <div className="space-y-4">
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {select('status', 'Status', { all: 'All', unread: 'Unread', read: 'Read' })}
      {select('category', 'Type', { '': 'All types', ...Object.fromEntries(types.map(t => [t, labels[t] || t])) })}
      {select('priority', 'Group by', { date: 'Date only', unread: 'Unread first', read: 'Read first' })}
      {select('date', 'Date order', { newest: 'Newest first', oldest: 'Oldest first' })}
    </div>
    {moved && <div className="rounded-xl border bg-card"><p className="px-4 pt-3 text-xs text-muted-foreground">Opened message · now outside this page</p>{row(moved)}</div>}
    <div className="divide-y rounded-xl border bg-card text-card-foreground">
      {rows.length ? rows.map(row) : <p className="p-6 text-center text-sm text-muted-foreground">{items.length ? 'No messages match these filters.' : 'No notifications yet.'}</p>}
    </div>
    <nav aria-label="Notification pages" className="flex flex-wrap items-center justify-center gap-1">
      <span role="status" className="w-full text-center text-xs text-muted-foreground sm:mr-auto sm:w-auto">{total} {demo ? 'examples' : 'notifications'} · Page {page} of {pages}</span>
      <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => navigate(page - 1)}>Previous</Button>
      {Array.from({ length: Math.min(3, pages) }, (_, i) => start + i).map(p => <Button key={p} size="sm" variant={page === p ? 'default' : 'outline'} aria-current={page === p ? 'page' : undefined} onClick={() => navigate(p)}>{p}</Button>)}
      <Button variant="ghost" size="sm" disabled={page === pages} onClick={() => navigate(page + 1)}>Next</Button>
    </nav>
  </div>;
}
