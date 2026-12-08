export type BankImportDefinition = {
  delimiter: "," | ";" | "\t";
  dateFormat: "ISO" | "DMY" | "MDY";
  decimal: "." | ",";
  date: string;
  description: string;
  reference: string;
  mode: "signed" | "split";
  amount: string;
  debit: string;
  credit: string;
  invert: boolean;
};

export const defaultDefinition: BankImportDefinition = {
  delimiter: ",", dateFormat: "DMY", decimal: ".", date: "", description: "", reference: "",
  mode: "split", amount: "", debit: "", credit: "", invert: false,
};

export function readBankCsv(text: string, delimiter: BankImportDefinition["delimiter"]) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const finishCell = () => { row.push(cell.trim()); cell = ""; closed = false; };
  const finishRow = () => { finishCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === delimiter) finishCell();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[index + 1] === "\n") index++;
      finishRow();
    } else if (char === '"' && !cell && !closed) quoted = true;
    else if (closed || char === '"') throw new Error("Unexpected characters after a quoted CSV field.");
    else cell += char;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quote.");
  if (row.length || cell || closed) finishRow();
  const [headers = [], ...body] = rows;
  if (!headers.length || headers.some((header) => !header) || new Set(headers).size !== headers.length) {
    throw new Error("The first CSV row must contain unique, non-empty column names.");
  }
  if (body.length > 2000) throw new Error("Import a statement with up to 2,000 rows.");
  return { headers, body };
}

function parseDate(value: string, format: BankImportDefinition["dateFormat"]) {
  const parts = value.split(/[-/.]/);
  const [first, middle, last] = parts;
  const [year, month, day] = format === "ISO" ? [first, middle, last] : [last, format === "DMY" ? middle : first, format === "DMY" ? first : middle];
  if (parts.length !== 3 || !/^\d{4}$/.test(year ?? "") || !/^\d{1,2}$/.test(month ?? "") || !/^\d{1,2}$/.test(day ?? "")) {
    throw new Error("Invalid date for the selected format.");
  }
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw new Error("Invalid transaction date.");
  return iso;
}

function amountInCents(raw: string, decimal: BankImportDefinition["decimal"]) {
  const value = raw.trim().replace(/^[+-]?(?:N\$|NAD|ZAR|R)\s*/i, (prefix) => /^[+-]/.test(prefix) ? prefix[0] : "")
    .replace(/\s+/g, "").replace(/^\((.+)\)$/, "-$1");
  if (!value) return 0;
  const pattern = decimal === "." ? /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/ : /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/;
  if (!pattern.test(value)) throw new Error("Invalid amount for the selected decimal format.");
  const normalized = decimal === "." ? value.replaceAll(",", "") : value.replaceAll(".", "").replace(",", ".");
  const cents = Math.round(Number(normalized) * 100);
  if (!Number.isSafeInteger(cents)) throw new Error("Amount is too large.");
  return cents;
}

export function mapBankCsv(text: string, definition: BankImportDefinition) {
  const { headers, body } = readBankCsv(text, definition.delimiter);
  const mapped = [definition.date, definition.description, ...(definition.reference ? [definition.reference] : []),
    ...(definition.mode === "signed" ? [definition.amount] : [definition.debit, definition.credit])];
  if (mapped.some((column) => !headers.includes(column)) || new Set(mapped).size !== mapped.length) {
    throw new Error("Map each required field to a different CSV column.");
  }
  return body.map((row, index) => {
    try {
      if (row.length !== headers.length) throw new Error("Column count differs from the header.");
      const cell = (column: string) => row[headers.indexOf(column)] ?? "";
      const debit = definition.mode === "split" ? amountInCents(cell(definition.debit), definition.decimal) : 0;
      const credit = definition.mode === "split" ? amountInCents(cell(definition.credit), definition.decimal) : 0;
      if (debit && credit) throw new Error("Both withdrawal and deposit columns contain an amount.");
      const cents = definition.mode === "signed"
        ? amountInCents(cell(definition.amount), definition.decimal) * (definition.invert ? -1 : 1)
        : Math.abs(credit) - Math.abs(debit);
      if (!cents || !cell(definition.description)) throw new Error("A description and a nonzero movement are required.");
      return { transaction_date: parseDate(cell(definition.date), definition.dateFormat),
        description: cell(definition.description), bank_reference: cell(definition.reference) || null, amount: cents / 100 };
    } catch (error) {
      throw new Error(`CSV record ${index + 2}: ${(error as Error).message}`);
    }
  });
}
