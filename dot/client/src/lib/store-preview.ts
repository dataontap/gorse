import { phones } from './phone-preview';

export const categories = ['all', 'phones', 'digital', 'audio', 'power', 'gaming', 'protection'] as const;
export type Category = typeof categories[number];

const devices = phones.map(phone => ({ ...phone, category: 'phones' as const }));
export const products = [
  devices[0],
  { id: 'headphones', category: 'audio', cents: 7900, billing: 'single', light: '#c4b5fd', dark: '#4338ca' },
  { id: 'vpn', category: 'digital', cents: 499, billing: 'monthly', light: '#7dd3fc', dark: '#155e75' },
  { id: 'travel', category: 'power', cents: 4900, billing: 'single', light: '#fde68a', dark: '#b45309' },
  { id: 'controller', category: 'gaming', cents: 5900, billing: 'single', light: '#fda4af', dark: '#9f1239' },
  { id: 'screen', category: 'protection', cents: 799, billing: 'monthly', light: '#6ee7b7', dark: '#065f46' },
  devices[1],
  { id: 'wall', category: 'power', cents: 2400, billing: 'single', light: '#93c5fd', dark: '#1e40af' },
  ...devices.slice(2),
] as const;
export type Product = typeof products[number];
export type Example = Exclude<Product, { category: 'phones' }>;
