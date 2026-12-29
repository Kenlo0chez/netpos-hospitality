export type QuoteRoomLine = {
  room_type_id: string;
  room_id: string | null;
  rate_plan_id: string | null;
  adults: number;
  children: number;
  nightly_rate: number;
  room_type_name?: string;
  room_label?: string;
  meal_label?: string;
};

type QuoteRoomSource = {
  room_lines?: QuoteRoomLine[] | null;
  room_type_id: string;
  room_id: string | null;
  rate_plan_id: string | null;
  adults: number;
  children: number;
  nightly_rate: number;
  rate_plans?: { name: string } | null;
};

export function getQuotationRooms(quote: QuoteRoomSource): QuoteRoomLine[] {
  if (Array.isArray(quote.room_lines) && quote.room_lines.length > 0) {
    return quote.room_lines.map((line) => ({
      ...line,
      adults: Number(line.adults),
      children: Number(line.children),
      nightly_rate: Number(line.nightly_rate),
    }));
  }
  // Historical single-room quotations have no room_lines value.
  return [{
    room_type_id: quote.room_type_id,
    room_id: quote.room_id,
    rate_plan_id: quote.rate_plan_id,
    adults: Number(quote.adults),
    children: Number(quote.children),
    nightly_rate: Number(quote.nightly_rate),
    meal_label: quote.rate_plans?.name,
  }];
}

export const toCents = (amount: number) => Math.round(Number(amount) * 100);

export function quotationTotals(lines: QuoteRoomLine[], nights: number, discount: number, vatRate: number) {
  const nightlyCents = lines.reduce((sum, line) => sum + toCents(line.nightly_rate), 0);
  const grossCents = nightlyCents * nights;
  const discountCents = Math.min(grossCents, Math.max(0, toCents(discount)));
  const totalCents = grossCents - discountCents;
  const vatCents = vatRate > 0 ? Math.round(totalCents - totalCents / (1 + vatRate / 100)) : 0;
  return {
    nightlyRate: nightlyCents / 100,
    gross: grossCents / 100,
    discount: discountCents / 100,
    total: totalCents / 100,
    vat: vatCents / 100,
    adults: lines.reduce((sum, line) => sum + Number(line.adults), 0),
    children: lines.reduce((sum, line) => sum + Number(line.children), 0),
  };
}

export function hasDuplicateRooms(lines: { room_id: string | null }[]): boolean {
  const ids = lines.flatMap((line) => line.room_id ? [line.room_id] : []);
  return new Set(ids).size !== ids.length;
}

