export type Account = {
  id: string;
  account_name: string;
  bank_name: string;
  account_kind: "bank" | "petty_cash" | "cash_on_hand";
  currency_code: string;
  opening_balance: number | string;
  is_active: boolean;
  created_at: string;
};

export type PostingType = "income" | "expense" | "payout";
export type MatchStatus = "unmatched" | "matched" | "excluded";

export type FinanceEntry = {
  id: string;
  property_id: string;
  entry_date: string;
  created_at: string;
  entry_type: PostingType | "transfer";
  category: string;
  description: string;
  payment_method: string;
  reference: string | null;
  amount: number;
  vat_amount: number;
  bank_status: MatchStatus;
  bank_reference: string | null;
  account_id: string | null;
  destination_account_id: string | null;
  destination_bank_status: MatchStatus;
  destination_bank_reference: string | null;
  guestCash?: boolean;
  reversal_of?: string | null;
};

export function buildAccountStatement(
  entries: FinanceEntry[],
  account: Account | undefined,
  from: string,
  to: string
) {
  let balance = Math.round(Number(account?.opening_balance ?? 0) * 100);
  let openingBalance = balance;
  let moneyIn = 0;
  let moneyOut = 0;
  const lines = [];

  const relevant = account
    ? entries.filter((entry) => entry.account_id === account.id || entry.destination_account_id === account.id)
    : [];
  relevant.sort((a, b) =>
    a.entry_date.localeCompare(b.entry_date) ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );

  for (const entry of relevant) {
    if (entry.entry_date > to) break;
    const destination = entry.destination_account_id === account?.id;
    const incoming = destination || entry.entry_type === "income";
    const cents = Math.round(Number(entry.amount) * 100);
    balance += incoming ? cents : -cents;
    if (entry.entry_date < from) {
      openingBalance = balance;
      continue;
    }
    if (incoming) moneyIn += cents;
    else moneyOut += cents;

    lines.push({
      entry,
      destination,
      signedAmount: (incoming ? cents : -cents) / 100,
      runningBalance: balance / 100,
      status: destination ? entry.destination_bank_status : entry.bank_status,
      reference: destination ? entry.destination_bank_reference : entry.bank_reference,
      otherAccountId: destination ? entry.account_id : entry.destination_account_id,
    });
  }

  return {
    openingBalance: openingBalance / 100,
    closingBalance: balance / 100,
    moneyIn: moneyIn / 100,
    moneyOut: moneyOut / 100,
    lines,
  };
}

export type StatementLine = ReturnType<typeof buildAccountStatement>["lines"][number];
