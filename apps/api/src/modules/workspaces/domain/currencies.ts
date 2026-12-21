export const currencyDigits = { RUB: 2, KZT: 2, USD: 2 } as const;
export type Currency = keyof typeof currencyDigits;
