"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { supabase } from "@/src/lib/supabase";
import styles from "./accounting.module.css";

type LedgerAccount = { code: string; name: string; kind: string; is_control: boolean; is_active: boolean };
type Balance = { code: string; name: string; kind: string; debit: number; credit: number };
type Journal = { id: string; posting_date: string; memo: string; finance_entry_id: string | null; reverses_id: string | null };
type LedgerLine = { journal_id: string; line_number: number; account_code: string; debit: number; credit: number; gl_journals: Journal };
const blankLine = () => ({ key: crypto.randomUUID(), code: "", debit: "", credit: "" });
const kinds = ["asset", "liability", "equity", "income", "expense"];
const pageSize = 100;

export default function GeneralLedger({ propertyId, currency, from, through, onChartChange }: { propertyId: string; currency: string; from: string; through: string; onChartChange: () => Promise<void> }) {
  const [view, setView] = useState<"trial" | "ledger" | "chart" | "journal" | "reports">("trial");
  const [accounts, setAccounts] = useState<LedgerAccount[]>([]);
  const [periodBalances, setPeriodBalances] = useState<Balance[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [lines, setLines] = useState<LedgerLine[]>([]);
  const [ledgerCode, setLedgerCode] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [edit, setEdit] = useState("");
  const [journalDate, setJournalDate] = useState(through);
  const [memo, setMemo] = useState("");
  const [draft, setDraft] = useState<Array<ReturnType<typeof blankLine>>>([]);
  const requestId = useRef<string | null>(null);
  const selectable = accounts.filter((account) => account.is_active && !account.is_control);
  const money = (amount: number) => new Intl.NumberFormat("en-NA", { style: "currency", currency }).format(Number(amount));
  const cents = (amount: number) => Math.round(Number(amount) * 100);
  const total = balances.reduce((sum, row) => ({ debit: sum.debit + cents(row.debit), credit: sum.credit + cents(row.credit) }), { debit: 0, credit: 0 });
  const draftTotal = draft.reduce((sum, row) => ({ debit: sum.debit + cents(Number(row.debit)), credit: sum.credit + cents(Number(row.credit)) }), { debit: 0, credit: 0 });

  useEffect(() => {
    let current = true;
    async function load() {
      setLoading(true);
      const [chart, trial, period] = await Promise.all([
        supabase.from("gl_accounts").select("code,name,kind,is_control,is_active").eq("property_id", propertyId).order("code"),
        supabase.rpc("netpos_trial_balance", { target_property: propertyId, through_day: through }),
        supabase.rpc("netpos_trial_balance", { target_property: propertyId, through_day: through, from_day: from }),
      ]);
      if (!current) return;
      const failure = chart.error ?? trial.error ?? period.error;
      if (failure) setError(failure.message);
      else { setAccounts(chart.data as LedgerAccount[]); setBalances(trial.data as Balance[]); setPeriodBalances(period.data as Balance[]); }
      setLoading(false);
    }
    void load();
    return () => { current = false; };
  }, [propertyId, from, through, revision]);

  useEffect(() => {
    if (view !== "ledger") return;
    let current = true;
    let query = supabase.from("gl_lines")
      .select("journal_id,line_number,account_code,debit,credit,gl_journals!inner(id,posting_date,memo,finance_entry_id,reverses_id)")
      .eq("property_id", propertyId).gte("gl_journals.posting_date", from).lte("gl_journals.posting_date", through);
    if (ledgerCode) query = query.eq("account_code", ledgerCode);
    void query.order("gl_journals(posting_date)", { ascending: false }).order("journal_id").order("line_number")
      .range(page * pageSize, (page + 1) * pageSize - 1).then(({ data, error }) => {
        if (!current) return;
        if (error) setError(error.message);
        else setLines((data ?? []) as unknown as LedgerLine[]);
      });
    return () => { current = false; };
  }, [view, propertyId, from, through, revision, ledgerCode, page]);

  async function act(operation: () => Promise<{ error: { message: string } | null }>, message: string) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await operation();
      if (result.error) setError(result.error.message);
      else { setRevision((value) => value + 1); setNotice(message); }
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  function saveChart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    if (edit) {
      void act(async () => {
        const result = await supabase.from("gl_accounts").update({ name, is_active: form.has("active") })
          .eq("property_id", propertyId).eq("code", edit).select("code").single();
        if (!result.error) { setEdit(""); await onChartChange(); }
        return result;
      }, "Ledger account updated.");
    } else {
      void act(async () => {
        const result = await supabase.from("gl_accounts").insert({
          property_id: propertyId, code: String(form.get("code") ?? "").trim(), name, kind: form.get("kind"),
        });
        if (!result.error) await onChartChange();
        return result;
      }, "Ledger account created.");
    }
  }

  function submitJournal(event: FormEvent) {
    event.preventDefault();
    if (draftTotal.debit <= 0 || draftTotal.debit !== draftTotal.credit || !memo.trim()) return;
    requestId.current ??= crypto.randomUUID();
    void act(async () => {
      const result = await supabase.rpc("netpos_post_gl_journal", { target_property: propertyId, posting_day: journalDate,
        description: memo.trim(), request_id: requestId.current,
        details: draft.map((row) => ({ code: row.code, debit: Number(row.debit || 0), credit: Number(row.credit || 0) })) });
      if (!result.error) { setMemo(""); setDraft([blankLine(), blankLine()]); requestId.current = null; }
      return result;
    }, "Balanced journal posted.");
  }

  return <section className={styles.panel}>
    <h2>General Ledger</h2>
    <div className={styles.fields}>
      {([["trial", "Trial Balance"], ["ledger", "Ledger Entries"], ["chart", "Chart of Accounts"], ["journal", "Post Journal"], ["reports", "Financial Statements"]] as const)
        .map(([key, label]) => <button key={key} type="button" aria-pressed={view === key} className={view === key ? styles.primary : undefined}
          onClick={() => { if (key === "journal" && !draft.length) setDraft([blankLine(), blankLine()]); setView(key); }}>{label}</button>)}
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {loading && <p role="status">Loading general ledger…</p>}
    {view === "trial" && <>
      <p className={styles.note}>Cumulative balances through {through}.</p>
      <div className={styles.metrics}><div>Total debits<strong>{money(total.debit / 100)}</strong></div>
        <div>Total credits<strong>{money(total.credit / 100)}</strong></div><div>Difference<strong>{money((total.debit - total.credit) / 100)}</strong></div></div>
      <div className={styles.scroll}><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th>Debit postings</th><th>Credit postings</th><th>Debit balance</th><th>Credit balance</th></tr></thead>
        <tbody>{balances.map((row) => <tr key={row.code}><td>{row.code}</td><td><button type="button" onClick={() => { setLedgerCode(row.code); setPage(0); setView("ledger"); }}>{row.name}</button></td><td>{row.kind}</td>
          <td className={styles.number}>{money(row.debit)}</td><td className={styles.number}>{money(row.credit)}</td>
          <td className={styles.number}>{money(Math.max(0, cents(row.debit) - cents(row.credit)) / 100)}</td>
          <td className={styles.number}>{money(Math.max(0, cents(row.credit) - cents(row.debit)) / 100)}</td></tr>)}</tbody></table></div>
    </>}
    {view === "ledger" && <>
      <div className={styles.fields}><label>Ledger account<select value={ledgerCode} onChange={(event) => { setLedgerCode(event.target.value); setPage(0); }}>
        <option value="">All accounts</option>{accounts.map((item) => <option key={item.code} value={item.code}>{item.name} · {item.code}</option>)}
      </select></label></div>
      <div className={styles.scroll}><table><thead><tr><th>Date</th><th>Journal memo</th><th>Account</th><th>Debit</th><th>Credit</th><th>Source</th></tr></thead><tbody>
        {lines.map((line) => <tr key={`${line.journal_id}:${line.line_number}`}><td>{line.gl_journals.posting_date}</td><td>{line.gl_journals.memo}</td>
          <td>{accounts.find((account) => account.code === line.account_code)?.name ?? line.account_code}</td>
          <td className={styles.number}>{money(line.debit)}</td><td className={styles.number}>{money(line.credit)}</td>
          <td>{line.gl_journals.finance_entry_id ? "Cashbook" : line.gl_journals.reverses_id ? "Reversal" : "Journal"}
            {!line.gl_journals.finance_entry_id && !line.gl_journals.reverses_id && !accounts.find((account) => account.code === line.account_code)?.is_control &&
              <button type="button" disabled={busy} onClick={() => {
                const date = window.prompt("Reversal posting date (YYYY-MM-DD)", through);
                const reason = date && window.prompt("Reason for reversing this journal");
                if (date && reason?.trim()) void act(async () => supabase.rpc("netpos_reverse_gl_journal",
                  { target_journal: line.journal_id, posting_day: date, reason: reason.trim() }), "Journal reversed.");
              }}>Reverse journal</button>}
          </td></tr>)}
        {!lines.length && <tr><td colSpan={6}>No ledger movements for the selected period.</td></tr>}
      </tbody></table></div>
      <div className={styles.fields}><button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page + 1}</span>
        <button disabled={lines.length < pageSize} onClick={() => setPage(page + 1)}>Next</button></div>
    </>}
    {view === "chart" && <>
      <form key={edit} onSubmit={saveChart} className={styles.fields}>
        {!edit && <label>Account code<input name="code" required pattern="[1-9][0-9]{3,7}" title="A 4–8 digit account code" /></label>}
        <label>Account name<input name="name" maxLength={120} required defaultValue={accounts.find((account) => account.code === edit)?.name ?? ""} /></label>
        {edit ? <label><input type="checkbox" name="active" defaultChecked={accounts.find((account) => account.code === edit)?.is_active} />Active</label> : <label>Account type<select name="kind" defaultValue="expense">{kinds.map((kind) => <option key={kind}>{kind}</option>)}</select></label>}
        <button disabled={busy} className={styles.primary}>{edit ? "Save changes" : "Add ledger account"}</button>
        {edit && <button type="button" onClick={() => setEdit("")}>Cancel</button>}
      </form>
      <div className={styles.scroll}><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th>Status</th><th>Setup</th></tr></thead>
        <tbody>{accounts.map((row) => <tr key={row.code}><td>{row.code}</td><td>{row.name}</td><td>{row.kind}</td><td>{row.is_active ? "Active" : "Inactive"}</td>
          <td>{row.is_control ? "System control" : <button type="button" onClick={() => setEdit(row.code)}>Edit</button>}</td></tr>)}</tbody></table></div>
    </>}
    {view === "reports" && <>
      <h3>Profit and loss · {from} to {through}</h3>
      <FinancialReport rows={periodBalances} kinds={["income", "expense"]} money={money} />
      <h3>Balance sheet · {through}</h3>
      <FinancialReport rows={balances} kinds={["asset", "liability", "equity"]} money={money} />
      <p className={styles.note}>These statements use posted general ledger journals.</p>
    </>}
    {view === "journal" && <form onSubmit={submitJournal}>
      <div className={styles.fields}><label>Posting date<input type="date" required value={journalDate} onChange={(event) => setJournalDate(event.target.value)} /></label>
        <label>Memo<input required maxLength={500} value={memo} onChange={(event) => setMemo(event.target.value)} /></label></div>
      {draft.map((row) => <div className={styles.fields} key={row.key}>
        <label>Account<select required value={row.code} onChange={(event) => setDraft(draft.map((item) => item.key === row.key ? { ...item, code: event.target.value } : item))}>
          <option value="">Select account</option>{selectable.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
        </select></label>
        {(["debit", "credit"] as const).map((side) => <label key={side}>{side === "debit" ? "Debit" : "Credit"}<input type="number" min="0" step=".01" value={row[side]} onChange={(event) => setDraft(draft.map((item) => item.key === row.key ? { ...item, [side]: event.target.value } : item))} /></label>)}
        <button type="button" disabled={draft.length <= 2} onClick={() => setDraft(draft.filter((item) => item.key !== row.key))}>Remove</button>
      </div>)}
      <div className={styles.fields}><button type="button" disabled={draft.length >= 100} onClick={() => setDraft([...draft, blankLine()])}>Add line</button>
        <span>Debits {money(draftTotal.debit / 100)} · Credits {money(draftTotal.credit / 100)}</span>
        <button disabled={busy || draftTotal.debit <= 0 || draftTotal.debit !== draftTotal.credit} className={styles.primary}>Post journal</button></div>
      <p className={styles.note}>Post bank and cash movements through Cashbook so they flow through both the bank register and the ledger.</p>
    </form>}
  </section>;
}

function FinancialReport({ rows, kinds, money }: {
  rows: Balance[]; kinds: string[]; money: (amount: number) => string;
}) {
  const signed = (row: Balance) => Math.round(Number(row.debit) * 100) - Math.round(Number(row.credit) * 100);
  const profit = -rows.filter((row) => row.kind === "income" || row.kind === "expense").reduce((sum, row) => sum + signed(row), 0);
  const balanceSheet = kinds.includes("asset");
  return <div className={styles.scroll}><table><thead><tr><th>Account</th><th>Balance</th></tr></thead><tbody>
    {kinds.map((kind) => {
      const group = rows.filter((row) => row.kind === kind && signed(row) !== 0);
      const direction = kind === "asset" || kind === "expense" ? 1 : -1;
      return <ReportGroup key={kind} kind={kind} group={group.map((row) => ({ code: row.code, name: row.name, amount: signed(row) * direction }))} money={money} />;
    })}
    {balanceSheet ? <>
      <tr><th>Unclosed earnings</th><td className={styles.number}>{money(profit / 100)}</td></tr>
      <tr><th>Assets less liabilities and equity</th><td className={styles.number}>{money((rows.filter((row) => kinds.includes(row.kind)).reduce((sum, row) => sum + signed(row), 0) - profit) / 100)}</td></tr>
    </> : <tr><th>Net profit / (loss)</th><td className={styles.number}>{money(profit / 100)}</td></tr>}
  </tbody></table></div>;
}

function ReportGroup({ kind, group, money }: {
  kind: string; group: { code: string; name: string; amount: number }[]; money: (amount: number) => string;
}) {
  return <>
    {group.map((row) => <tr key={row.code}><td>{row.name}</td><td className={styles.number}>{money(row.amount / 100)}</td></tr>)}
    <tr><th>{kind === "equity" ? "Equity" : `Total ${kind === "income" ? kind : `${kind}s`}`}</th>
      <td className={styles.number}>{money(group.reduce((sum, row) => sum + row.amount, 0) / 100)}</td></tr>
  </>;
}
