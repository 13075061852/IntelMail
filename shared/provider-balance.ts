export type ProviderBalance = {
  providerId: string;
  accountId?: string;
  status:
    | "ok"
    | "unsupported"
    | "subscription"
    | "unconfigured"
    | "error"
    | "preview";
  amounts?: { currency: string; amount: string }[];
  message?: string;
  checkedAt: number;
};
export function balanceAmount(currency: string, amount: string) {
  const symbol =
    currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `;
  // Preserve vendor precision rather than rounding a small real balance to zero.
  return `${symbol}${amount}`;
}
