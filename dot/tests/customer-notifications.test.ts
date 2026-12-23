import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { browse, defaults, examples } from '../client/src/lib/notification-browser';
import { createElement, act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useNotificationHistory } from '../client/src/lib/notification-history';
import { DemoHistory } from '../client/src/components/NotificationList';

const dom = new JSDOM('<div id="root"></div>');
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import('react-dom/client');
const container = document.getElementById('root')!;

test('orders the entire filtered set before paging, including date ties', () => {
  const data = examples.flatMap(n => [n, { ...n, id: n.id + '-2' }]);
  for (const priority of ['read', 'unread']) {
    const f = { ...defaults, category: 'network_alert', date: 'oldest', priority };
    const rows = [1, 2].flatMap(i => browse(data, f, i).rows);
    assert.equal(new Set(rows.map(n => n.id)).size, 10);
    assert.ok(rows.every(n => n.category === 'network_alert'));
    assert.equal(rows[0].isRead, priority === 'read');
    assert.equal(rows.at(-1)?.isRead, priority !== 'read');
    for (const [i, n] of rows.entries()) {
      const prev = rows[i - 1];
      if (prev?.isRead === n.isRead) assert.ok(prev.createdAt < n.createdAt || (prev.createdAt === n.createdAt && prev.id < n.id));
    }
  }
});

test('demo reads stay local, show the transcript and clamp a shrinking unread page', async () => {
  const root = createRoot(container);
  const original = global.fetch;
  let requests = 0;
  global.fetch = async () => { requests++; throw Error('unexpected request'); };
  try {
    await act(async () => root.render(createElement(DemoHistory)));
    const click = (button: Element) => act(() => (button as HTMLButtonElement).click());
    function select(i: number, value: string) {
      const el = container.querySelectorAll('select')[i];
      el.value = value;
      act(() => { el.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
    }
    assert.equal(container.querySelectorAll('article').length, 5);
    assert.match(container.textContent!, /Page 1 of 3/);
    for (const item of container.querySelectorAll('article')) {
      if (item.textContent?.includes('Cell Broadcast')) assert.match(item.textContent, /DEMO — Not a real alert/);
    }
    await click(container.querySelector('article button')!);
    const audio = container.querySelector('audio')!;
    assert.ok(audio.controls && !audio.autoplay);
    assert.equal(audio.getAttribute('src'), examples[0].audio);
    assert.ok(container.textContent?.includes(examples[0].message));
    assert.equal(examples[0].isRead, false);
    await click(container.querySelector('nav button:last-child')!);
    assert.match(container.textContent!, /Page 2 of 3/);
    select(0, 'unread');
    assert.match(container.textContent!, /Page 1 of 1/);
    select(1, 'public_safety');
    assert.match(container.textContent!, /No messages match/);
    select(1, '');
    await act(async () => root.render(createElement(DemoHistory, { key: 'fresh' })));
    select(0, 'unread');
    await click(container.querySelector('nav button:last-child')!);
    assert.match(container.textContent!, /Page 2 of 2/);
    await click(container.querySelector('article button')!);
    assert.match(container.textContent!, /Page 1 of 1/);
    assert.match(container.textContent!, /now outside this page/);
    assert.equal(requests, 0);
  } finally { act(() => root.unmount()); global.fetch = original; }
});

test('account changes never display cached history from the previous user', async () => {
  const original = global.fetch;
  const cache = new QueryClient();
  const root = createRoot(container);
  global.fetch = async () => Response.json([{ userId: 'a', title: 'First', dismissedAt: '2026-01-01' }, { userId: 'b', title: 'Second' }]);
  function History({ id }: { id: string }) {
    const { data } = useNotificationHistory(id);
    return createElement('div', null, data?.map(n => n.title).join(','));
  }
  try {
    for (const id of ['a', 'b']) {
      act(() => root.render(createElement(QueryClientProvider, { client: cache }, createElement(History, { id }))));
      assert.equal(container.textContent, '');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      assert.equal(container.textContent, id === 'a' ? 'First' : 'Second');
    }
  } finally { act(() => root.unmount()); cache.clear(); global.fetch = original; }
});
