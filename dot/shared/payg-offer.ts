export const PAYG_CENTS = 2000;
/** The discounts support can give on 10 GB. The customer always pays something. */
export const PAYG_DISCOUNTS = [0, 10, 25, 50] as const;
export const paygCents = (percent: number) => Math.round(PAYG_CENTS * (100 - percent) / 100);
export const paygPriceLabel = (cents: number) => `US$${(cents / 100).toFixed(2)}`;
