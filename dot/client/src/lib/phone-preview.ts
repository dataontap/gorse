export const phones = [
  { model: "Luma Air", storage: 128, cents: 39900, light: "#99f6e4", dark: "#075985", lenses: 2 },
  { model: "Orbit S", storage: 256, cents: 64800, light: "#fed7aa", dark: "#9f1239", lenses: 1 },
  { model: "Nova Pro", storage: 512, cents: 99900, light: "#c4b5fd", dark: "#312e81", lenses: 3 },
] as const;
export type Phone = typeof phones[number];
export const terms = [1, 12, 24, 36, 48] as const;
export type Term = typeof terms[number];

// Keep all amounts in USD cents; only the last payment absorbs rounding.
export function examplePayments(cents: number, term: Term) {
  const regular = Math.round(cents / term);
  const adjustment = cents - regular * term;
  return { regular, adjustment, final: regular + adjustment };
}
