import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../client/src/components/LanguageProvider';
import { PhoneStorePreview } from '../client/src/components/PhoneStorePreview';
import { products, categories } from '../client/src/lib/store-preview';
import { en } from '../client/src/lib/translations/en';
import { es } from '../client/src/lib/translations/es';
import { fr } from '../client/src/lib/translations/fr';
import { examplePayments, phones, terms } from '../client/src/lib/phone-preview';

test('Store uses the subscriber guard and follows Plans in both menus', () => {
  const src = (file: string) => readFileSync(new URL(`../client/src/${file}.tsx`, import.meta.url), 'utf8');
  assert.match(src('App'), /path="\/me\/store">\s*<SubscriberRoute>\s*<MeStore \/>/);
  const menu = src('components/SubscriberLayout');
  assert.match(menu, /href: "\/me\/plans"[^\n]*\s+\{ href: "\/me\/store"/);
  assert.match(menu, /<aside[^]*?\{SidebarBody\}[^]*?<\/aside>[^]*?<SheetContent[^]*?\{SidebarBody\}/);
});

test('compare, review, edit and browse without checkout or requests', (ctx) => {
  const dom = new JSDOM('<main></main>', { url: 'https://example.org/me/store' });
  const { window } = dom;
  const { document, localStorage } = window;
  window.scrollTo = () => {};
  Object.assign(globalThis, { window, document, localStorage, IS_REACT_ACT_ENVIRONMENT: true });
  const requests = ctx.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected request'); });
  const main = document.querySelector('main')!;
  const click = (selector: string, i = 0) => act(() => main.querySelectorAll<HTMLElement>(selector)[i].click());
  assert.deepEqual(terms, [1, 12, 24, 36, 48]);
  for (const lang of ['en', 'fr', 'es'] as const) {
    localStorage.setItem('portalLanguage', lang);
    const root = createRoot(main);
    act(() => root.render(createElement(LanguageProvider, null, createElement(PhoneStorePreview))));
    const money = (n: number) => new Intl.NumberFormat(lang, {style:'currency', currency:'USD'}).format(n/100);
    const copy = { en, fr, es }[lang];
    const selected = () => main.querySelector<HTMLInputElement>('input[name="category"]:checked')?.value;
    const filter = (category: string) => {
      const radio = main.querySelector<HTMLInputElement>(`input[name="category"][value="${category}"]`)!;
      radio.focus();
      assert.equal(document.activeElement, radio);
      assert.equal(radio.labels![0].textContent, copy[`subscriber.store.category.${category}`]);
      act(() => radio.click());
      assert.equal(selected(), category);
    };
    const count = () => main.querySelectorAll('svg[role="img"]').length;
    assert.equal(selected(), 'all');
    assert.equal(count(), 9);
    assert.equal(main.querySelectorAll('input[type="radio"]').length, 7);
    assert.equal(main.querySelector('header p')!.textContent, copy['subscriber.store.notice']);
    assert.doesNotMatch(main.textContent!, /subscriber\.|\{\w+\}/);
    for (const category of categories.slice(2)) {
      filter(category);
      assert.equal(count(), category === 'power' ? 2 : 1);
      products.filter(item => item.category === category).forEach((item, i) => {
        assert.notEqual(item.category, 'phones');
        if (item.category === 'phones') throw Error('Unexpected phone');
        const key = `subscriber.store.${item.id}`;
        const billing = ['screen', 'vpn'].includes(item.id) ? 'monthly' : 'single';
        const price = copy[`subscriber.store.${billing}`].replace('{price}', money(item.cents));
        assert.equal(main.querySelectorAll('h2')[i].textContent, copy[`${key}.name`]);
        assert.ok(main.textContent!.includes(price));
        click('button', i);
        assert.equal(document.activeElement, main.querySelector('h1'));
        assert.equal(count(), 1);
        assert.equal(main.querySelector('form, a, input, button:not([type="button"])'), null);
        assert.equal(main.querySelectorAll('button').length, 1);
        for (const field of ['name', 'use', 'spec', 'limit']) assert.ok(main.textContent!.includes(copy[`${key}.${field}`]));
        assert.ok(main.textContent!.includes(price));
        click('button');
        assert.equal(selected(), category);
      });
    }
    filter('all');
    assert.equal(count(), products.length);
    filter('phones');
    assert.equal(main.querySelectorAll('svg[role="img"]').length, phones.length);
    phones.forEach(({model, cents}, i) => {
      assert.ok(main.textContent!.includes(money(cents)));
      click('button', i);
      for (const term of terms) {
        click(`input[value="${term}"]`);
        const { regular, adjustment, final } = examplePayments(cents, term);
        assert.equal(regular, Math.round(cents / term));
        assert.equal(regular * (term - 1) + final, cents);
        const summary = () => main.querySelector('[aria-atomic]')!.textContent!;
        const before = summary();
        for (const value of [regular, final, cents]) assert.ok(before.includes(money(value)));
        if (adjustment) assert.ok(before.includes(money(adjustment)));
        click('button');
        assert.equal(summary(), before);
        assert.ok(main.textContent!.includes(model));
        assert.doesNotMatch(main.textContent!, /subscriber\.|\{\w+\}/);
        assert.equal(main.querySelector('form, a, input, button:not([type="button"])'), null);
        click('button');
        assert.equal(main.querySelector<HTMLInputElement>('input:checked')!.value, String(term));
      }
      click('button');
      click('button', 1);
      assert.equal(selected(), 'phones');
      assert.equal(main.querySelectorAll('button').length, phones.length);
    });
    act(() => root.unmount());
  }
  assert.equal(requests.mock.callCount(), 0);
  window.close();
});
