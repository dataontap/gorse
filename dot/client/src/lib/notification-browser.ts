import type { Notification } from './notification-history';

export type Notice = Pick<Notification, 'id' | 'title' | 'message' | 'category' | 'createdAt' | 'isRead'> & {
  dismissedAt?: string | null;
  broadcast?: boolean;
  audio?: string;
};

export const demoLabels: Record<string, string> = {
  amber_alert: 'AMBER Alert', public_safety: 'Public Safety', extreme_weather: 'Extreme Weather',
  local_briefing: 'Local AI Briefing',
};

const transcript = 'This is a demo briefing for fictional Lantern Bay. Morning fog has cleared along your ferry route. Overnight network upgrades improved coverage at the pier. Your recent notifications include a maintenance update and a reminder that the harbor drill has ended.';

// Static examples only. No account identifiers, delivery metadata or API calls.
function example(date: string, category: string, isRead: boolean, title: string, message: string, broadcast = false): Notice {
  return { id: `demo-${date}`, createdAt: `2026-06-${date}:00Z`, category, title, message, broadcast, isRead };
}
export const examples: Notice[] = [
  { ...example('12T09:00', 'local_briefing', false, 'Your morning ferry briefing', transcript), audio: '/lantern-bay-demo.mp3' },
  example('12T08:30', 'network_alert', false, 'Better coverage at Lantern Pier', 'Overnight maintenance is complete. The new antenna covers the ferry waiting area.'),
  example('12T07:15', 'public_safety', true, 'Harbor drill concluded', 'The fictional Lantern Bay harbor exercise has ended. This example shows how a previous notice would appear.', true),
  example('11T17:45', 'amber_alert', false, 'Lantern Bay exercise archive', 'A fictional missing-child exercise was closed. No real person or incident is involved.', true),
  example('11T16:00', 'network_alert', true, 'Pier maintenance scheduled', 'The Lantern Pier antenna upgrade was scheduled for the overnight ferry break.'),
  example('11T09:00', 'local_briefing', true, 'Your day around Glassfin Island', 'Clear skies over your island route today. Yesterday’s update confirms expanded signal coverage on the east trail.'),
  example('10T14:00', 'network_alert', false, 'East trail coverage extended', 'The new Glassfin Island relay covers the trail between the lookout and the ferry stop.'),
  example('10T11:00', 'extreme_weather', true, 'Weather exercise archive', 'This fictional weather drill simulated heavy rain over Glassfin Island. The exercise is over.', true),
  example('09T13:00', 'network_alert', true, 'Marina upgrades complete', 'Extra capacity is available at the Lantern Bay marina for festival weekends.'),
  example('09T08:00', 'local_briefing', false, 'Your festival weekend', 'The breeze has eased in Lantern Bay. Your last network update covered the extra capacity planned for the marina.'),
  example('08T18:00', 'network_alert', false, 'Festival capacity planned', 'The marina network team scheduled additional coverage for the Glassfin festival.'),
  example('08T15:00', 'amber_alert', true, 'Glassfin Island training example', 'This fictional example illustrates a closed AMBER Alert in your history. There is no real case.', true),
];

export const defaults = { status: 'all', category: '', priority: 'date', date: 'newest' };
export function browse(items: Notice[], filters: typeof defaults, requested: number) {
  const size = 5;
  const sorted = items.filter(n => (!filters.category || filters.category === n.category)
    && (filters.status === 'all' || Boolean(n.isRead) === (filters.status === 'read')))
    .sort((a, b) => {
      const state = Number(a.isRead) - Number(b.isRead);
      if (state && filters.priority !== 'date') return filters.priority === 'read' ? -state : state;
      const delta = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return (filters.date === 'oldest' ? delta : -delta) || a.id.localeCompare(b.id);
    });
  const pages = Math.max(1, Math.ceil(sorted.length / size));
  const page = Math.min(requested, pages);
  return { page, pages, total: sorted.length, rows: sorted.slice((page - 1) * size, page * size) };
}
