"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { supabase } from "@/src/lib/supabase";
import { defaultDefinition, mapBankCsv, readBankCsv, type BankImportDefinition } from "@/src/lib/bankImport";
import type { FinanceEntry } from "@/src/lib/financeLedger";
import styles from "./accounting.module.css";

type Profile = { name: string; definition: BankImportDefinition };
type Statement = { id: string; starts_on: string; ends_on: string; opening_balance: number; closing_balance: number; closed_at: string | null };
type BankLine = { id: string; transaction_date: string; description: string; amount: number; finance_entry_id: string | null };
type Position = { book_balance: number; adjusted_bank_balance: number; outstanding: number; difference: number; unmatched_count: number };
type Property = { id: string; name: string };
type LedgerCode = { code: string; name: string };
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Windhoek" }).format(new Date());
const monthStart = () => today().slice(0, 7) + "-01";
const pageSize = 50;

export default function BankReconciliation({ accountId, currency, entries, properties, reloadBooks }: {
  accountId: string; currency: string; entries: FinanceEntry[]; properties: Property[]; reloadBooks: () => Promise<void>;
}) {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [statements, setStatements] = useState<Statement[]>([]);
  const [statementId, setStatementId] = useState("");
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("all");
  const [lines, setLines] = useState<BankLine[]>([]);
  const [position, setPosition] = useState<Position | null>(null);
  const [definition, setDefinition] = useState<BankImportDefinition>(defaultDefinition);
  const [profileName, setProfileName] = useState("");
  const [carryPrior, setCarryPrior] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const [bal, setBal] = useState({ start: monthStart(), end: today(), opening: "", closing: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [adjustment, setAdjustment] = useState("");
  const [property, setProperty] = useState("");
  const [ledgerCode, setLedgerCode] = useState("");
  const [codes, setCodes] = useState<LedgerCode[]>([]);
  const shown = lines.filter((line) => filter === "all" || Boolean(line.finance_entry_id) === (filter === "matched"));
  const pageIndex = Math.max(0, Math.min(page, Math.ceil(shown.length / pageSize) - 1));
  const statement = statements.find((item) => item.id === statementId);
  const money = (amount: number) => new Intl.NumberFormat("en-NA", { style: "currency", currency }).format(Number(amount));

  useEffect(() => {
    let current = true;
    void Promise.all([
      supabase.from("bank_import_profiles").select("name,definition").eq("account_id", accountId).order("name"),
      supabase.from("bank_statements").select("id,starts_on,ends_on,opening_balance,closing_balance,closed_at").eq("account_id", accountId).order("ends_on", { ascending: false }),
    ]).then(([profileResult, statementResult]) => {
      if (!current) return;
      const failure = profileResult.error ?? statementResult.error;
      if (failure) { setError(failure.message); return; }
      setProfiles((profileResult.data ?? []) as Profile[]);
      const rows = (statementResult.data ?? []) as Statement[];
      setStatements(rows);
      setStatementId((id) => rows.some((item) => item.id === id) ? id : rows[0]?.id ?? "");
      setReady(true);
    });
    return () => { current = false; };
  }, [accountId, revision]);

  useEffect(() => {
    if (!statementId) return;
    let current = true;
    async function load() {
      setDetailLoading(true);
      const [summary, first, second] = await Promise.all([
        supabase.rpc("netpos_bank_reconciliation", { statement_key: statementId }).single(),
        supabase.from("bank_statement_lines").select("id,transaction_date,description,amount,finance_entry_id").eq("statement_id", statementId).order("row_number").range(0, 999),
        supabase.from("bank_statement_lines").select("id,transaction_date,description,amount,finance_entry_id").eq("statement_id", statementId).order("row_number").range(1000, 1999),
      ]);
      if (!current) return;
      const failure = summary.error ?? first.error ?? second.error;
      if (failure) { setError(failure.message); setPosition(null); setLines([]); }
      else {
        setPosition(summary.data as Position);
        setLines([...(first.data ?? []), ...(second.data ?? [])] as BankLine[]);
      }
      setDetailLoading(false);
    }
    void load();
    return () => { current = false; };
  }, [statementId, revision]);

  useEffect(() => {
    if (!property) return;
    let current = true;
    void supabase.from("gl_accounts").select("code,name").eq("property_id", property).eq("is_active", true).eq("is_control", false).order("code")
      .then(({ data, error }) => {
        if (!current) return;
        if (error) setError(error.message);
        else setCodes(data ?? []);
      });
    return () => { current = false; };
  }, [property]);

  const parsed = useMemo(() => {
    if (file === null) return { headers: [] as string[], rows: [] as ReturnType<typeof mapBankCsv>, error: "" };
    let headers: string[] = [];
    try {
      headers = readBankCsv(file, definition.delimiter).headers;
      return { headers, rows: mapBankCsv(file, definition), error: "" };
    } catch (error) {
      return { headers, rows: [], error: (error as Error).message };
    }
  }, [file, definition]);

  const opening = bal.opening.trim() ? Number(bal.opening) : NaN;
  const closing = bal.closing.trim() ? Number(bal.closing) : NaN;
  const expectedClosing = (Math.round(opening * 100) + parsed.rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0)) / 100;
  const canImport = ready && file !== null && !parsed.error && Number.isFinite(expectedClosing) && Number.isFinite(closing)
    && Math.round((expectedClosing - closing) * 100) === 0 && bal.start <= bal.end;
  const eligible = useMemo(() => {
    const byAmount = new Map<number, FinanceEntry[]>();
    const used = new Set(lines.flatMap((line) => line.finance_entry_id ? [line.finance_entry_id] : []));
    for (const entry of entries) {
      const incoming = entry.destination_account_id === accountId;
      if ((!incoming && entry.account_id !== accountId) || entry.entry_date > (statement?.ends_on ?? "") || used.has(entry.id)) continue;
      const cents = Math.round(Number(entry.amount) * 100) * (incoming || entry.entry_type === "income" ? 1 : -1);
      const candidates = byAmount.get(cents) ?? [];
      candidates.push(entry);
      byAmount.set(cents, candidates);
    }
    return byAmount;
  }, [entries, lines, statement?.ends_on, accountId]);

  async function act(operation: () => Promise<{ error: { message: string } | null }>, refreshBooks = false) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await operation();
      if (result.error) setError(result.error.message);
      else {
        setRevision((value) => value + 1);
        if (refreshBooks) await reloadBooks();
      }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  function importStatement(event: FormEvent) {
    event.preventDefault();
    if (!canImport) return;
    void act(async () => {
      const result = await supabase.rpc("netpos_import_bank_statement", {
        bank: accountId, start_day: bal.start, end_day: bal.end, opening, closing, movements: parsed.rows, carry_prior: !statements.length && carryPrior,
      });
      if (!result.error) { setStatementId(result.data as string); setFile(null); }
      return result;
    });
  }

  function source(label: string, field: "date" | "description" | "reference" | "amount" | "debit" | "credit") {
    return <label>{label}<select value={definition[field]} onChange={(event) => setDefinition({ ...definition, [field]: event.target.value })}>
      <option value="">Select column</option>
      {parsed.headers.map((column) => <option key={column}>{column}</option>)}
    </select></label>;
  }

  return <section className={styles.panel}>
    <h2>Bank statement reconciliation</h2>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.fields}>
      <label>Statement<select value={statementId} onChange={(event) => { setPosition(null); setLines([]); setStatementId(event.target.value); setAdjustment(""); setPage(0); }} disabled={busy || !ready}>
        <option value="" disabled>Select statement</option>
        {statements.map((item) => <option key={item.id} value={item.id}>{item.starts_on} to {item.ends_on} · {item.closed_at ? "Closed" : "Open"}</option>)}
      </select></label>
    </div>
    <details>
      <summary>Import bank CSV and manage definitions</summary>
      <form onSubmit={importStatement}>
        <div className={styles.fields}>
          <label>CSV file<input type="file" accept=".csv,.tsv,text/csv" onChange={async (event) => {
            const selected = event.target.files?.[0]; setError("");
            if (!selected) { setFile(null); return; }
            if (selected.size > 4_000_000) { setFile(null); setError("Use a CSV under 4 MB."); return; }
            try { setFile(await selected.text()); } catch { setFile(null); setError("The CSV could not be opened."); }
          }} /></label>
          <label>Saved definition<select value={profiles.some((item) => item.name === profileName) ? profileName : ""} onChange={(event) => {
            const item = profiles.find((profile) => profile.name === event.target.value);
            if (item) { setProfileName(item.name); setDefinition(item.definition); }
          }}><option value="">Select definition</option>{profiles.map((item) => <option key={item.name}>{item.name}</option>)}</select></label>
          <label>Delimiter<select value={definition.delimiter} onChange={(event) => setDefinition({ ...definition, delimiter: event.target.value as BankImportDefinition["delimiter"] })}>
            <option value=",">Comma</option><option value=";">Semicolon</option><option value={"\t"}>Tab</option>
          </select></label>
          <label>Date format<select value={definition.dateFormat} onChange={(event) => setDefinition({ ...definition, dateFormat: event.target.value as BankImportDefinition["dateFormat"] })}>
            <option value="DMY">DD/MM/YYYY</option><option value="ISO">YYYY-MM-DD</option><option value="MDY">MM/DD/YYYY</option>
          </select></label>
          <label>Decimal separator<select value={definition.decimal} onChange={(event) => setDefinition({ ...definition, decimal: event.target.value as BankImportDefinition["decimal"] })}>
            <option value=".">Point</option><option value=",">Comma</option>
          </select></label>
          <label>Amount layout<select value={definition.mode} onChange={(event) => setDefinition({ ...definition, mode: event.target.value as BankImportDefinition["mode"] })}>
            <option value="split">Separate withdrawals and deposits</option><option value="signed">One signed transaction amount</option>
          </select></label>
        </div>
        <div className={styles.fields}>
          {source("Transaction date", "date")}{source("Description", "description")}{source("Reference (optional)", "reference")}
          {definition.mode === "signed" ? <>{source("Movement amount", "amount")}<label><input type="checkbox" checked={definition.invert} onChange={(event) => setDefinition({ ...definition, invert: event.target.checked })} />Reverse amount signs</label></> : <>{source("Withdrawal / debit", "debit")}{source("Deposit / credit", "credit")}</>}
          <label>Definition name<input maxLength={80} value={profileName} onChange={(event) => setProfileName(event.target.value)} /></label>
          <button type="button" disabled={busy || !profileName.trim() || !file || Boolean(parsed.error)} onClick={() => void act(async () =>
            supabase.from("bank_import_profiles").upsert({ account_id: accountId, name: profileName.trim(), definition }))}>Save definition</button>
        </div>
        <p className={styles.note}>Map the transaction amounts. Leave the running balance column unmapped.</p>
        {parsed.error && <p role="alert" className={styles.error}>{parsed.error}</p>}
        {parsed.rows.length > 0 && <div className={styles.scroll}><table><thead><tr><th>Date</th><th>Description</th><th>Movement</th></tr></thead>
          <tbody>{parsed.rows.slice(0, 8).map((row, index) => <tr key={index}><td>{row.transaction_date}</td><td>{row.description}</td><td className={styles.number}>{money(row.amount)}</td></tr>)}</tbody></table></div>}
        <div className={styles.fields}>
          <label>Statement from<input type="date" required value={bal.start} onChange={(event) => setBal({ ...bal, start: event.target.value })} /></label>
          <label>Statement to<input type="date" required value={bal.end} onChange={(event) => setBal({ ...bal, end: event.target.value })} /></label>
          <label>Opening statement balance<input type="number" step=".01" required value={bal.opening} onChange={(event) => setBal({ ...bal, opening: event.target.value })} /></label>
          <label>Closing statement balance<input type="number" step=".01" required value={bal.closing} onChange={(event) => setBal({ ...bal, closing: event.target.value })} /></label>
          {!statements.length && <label><input type="checkbox" checked={carryPrior} onChange={(event) => setCarryPrior(event.target.checked)} />
            Earlier cashbook movements were already reconciled</label>}
          <button className={styles.primary} disabled={busy || !canImport}>Import statement</button>
        </div>
        {file !== null && !parsed.error && Number.isFinite(expectedClosing) && <p role="status">{parsed.rows.length} movements · Calculated closing {money(expectedClosing)}{Number.isFinite(closing) ? ` · Difference ${money(expectedClosing - closing)}` : ""}</p>}
      </form>
    </details>
    {detailLoading && <p role="status">Loading statement movements…</p>}
    {statement && position && !detailLoading && <>
      {!statement.closed_at && !lines.some((line) => line.finance_entry_id) && <button type="button" disabled={busy}
        onClick={() => { if (window.confirm("Discard this unprocessed statement import?"))
          void act(async () => supabase.rpc("netpos_discard_bank_statement", { statement_key: statementId })); }}>Discard import</button>}
      <div className={styles.metrics}>
        <div>Statement closing<strong>{money(statement.closing_balance)}</strong></div>
        <div>Outstanding book movements<strong>{money(position.outstanding)}</strong></div>
        <div>Adjusted bank balance<strong>{money(position.adjusted_bank_balance)}</strong></div>
        <div>Book closing balance<strong>{money(position.book_balance)}</strong></div>
        <div>Difference<strong>{money(position.difference)}</strong></div>
        <div>Unmatched statement lines<strong>{position.unmatched_count}</strong></div>
      </div>
      {!statement.closed_at && <button className={styles.primary} disabled={busy || Number(position.difference) !== 0 || Number(position.unmatched_count) !== 0}
        onClick={() => { if (window.confirm("Close reconciliation and lock bank posting dates through this statement?"))
          void act(async () => supabase.rpc("netpos_close_bank_reconciliation", { statement_key: statementId })); }}>Close reconciliation</button>}
      <div className={styles.fields}><label>Statement movements<select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }}>
        <option value="all">All</option><option value="unmatched">Unmatched</option><option value="matched">Matched</option>
      </select></label></div>
      <div className={styles.scroll}><table><thead><tr><th>Date</th><th>Description</th><th>Movement</th><th>Cashbook match</th></tr></thead><tbody>
        {!shown.length && <tr><td colSpan={4}>No movements for this selection.</td></tr>}
        {shown.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize).map((line) => <tr key={line.id}>
          <td>{line.transaction_date}</td><td>{line.description}</td><td className={styles.number}>{money(line.amount)}</td>
          <td>{line.finance_entry_id ? <>
            {entries.find((entry) => entry.id === line.finance_entry_id)?.description ?? "Matched"}
            {!statement.closed_at && <button type="button" disabled={busy} onClick={() => void act(async () =>
              supabase.rpc("netpos_match_bank_line", { statement_line: line.id, book_entry: null }))}>Unmatch</button>}
          </> : statement.closed_at ? "Unmatched" : <>
            <select aria-label={`Match ${line.description}`} value="" disabled={busy} onChange={(event) => {
              const bookEntry = event.target.value;
              if (bookEntry) void act(async () => supabase.rpc("netpos_match_bank_line", { statement_line: line.id, book_entry: bookEntry }));
            }}>
              <option value="">Select matching entry</option>
              {(eligible.get(Math.round(Number(line.amount) * 100)) ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.entry_date} · {entry.description} · {entry.reference ?? "No reference"}</option>)}
            </select>{" "}
            <button type="button" disabled={busy} onClick={() => { setAdjustment(line.id); setProperty(properties.length === 1 ? properties[0].id : ""); setLedgerCode(""); setCodes([]); }}>Post missing entry</button>
            {adjustment === line.id && <div className={styles.fields}>
              <label>Posting property<select value={property} onChange={(event) => { setProperty(event.target.value); setLedgerCode(""); setCodes([]); }}>
                <option value="">Select property</option>{properties.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              <label>Ledger account<select value={ledgerCode} onChange={(event) => setLedgerCode(event.target.value)}>
                <option value="">Select account</option>{codes.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
              </select></label>
              <button type="button" disabled={busy || !property || !ledgerCode} onClick={() => {
                if (!window.confirm(`Post ${money(line.amount)} to the cashbook and match this line with zero VAT?`)) return;
                void act(async () => {
                  const result = await supabase.rpc("netpos_post_bank_adjustment", { statement_line: line.id, target_property: property, ledger_code: ledgerCode });
                  if (!result.error) setAdjustment("");
                  return result;
                }, true);
              }}>Post and match</button>
            </div>}
          </>}</td>
        </tr>)}
      </tbody></table></div>
      {shown.length > pageSize && <div className={styles.fields}>
        <button disabled={!pageIndex} onClick={() => setPage(pageIndex - 1)}>Previous</button>
        <span>Page {pageIndex + 1} of {Math.ceil(shown.length / pageSize)}</span>
        <button disabled={(pageIndex + 1) * pageSize >= shown.length} onClick={() => setPage(pageIndex + 1)}>Next</button>
      </div>}
    </>}
  </section>;
}
