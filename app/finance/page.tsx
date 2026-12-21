"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { supabase } from "@/src/lib/supabase";
import { useConfirmWorkspaceProperty } from "@/src/components/PropertySwitchDialog";
import { scopeProperties, ALL_PROPERTIES_ID, getWorkspaceProperty } from "@/src/lib/propertyAccess";
import BankReconciliation from "./components/BankReconciliation";
import GeneralLedger from "./components/GeneralLedger";
import { openPrintPreview } from "@/src/lib/printPreview";
import { buildAccountStatement, type Account, type FinanceEntry, type MatchStatus, type PostingType, type StatementLine } from "@/src/lib/financeLedger";

type RegisterAccount = Account & { full_ledger_access: boolean };
type AccountLink = { property_id: string; account_id: string };

type Tab = "cashbook" | "bank-cash" | "cash-overview" | "account-statement" | "reconciliation" | "vat" | "payouts" | "income-statement" | "general-ledger";
type EntryType = PostingType;
type Property = { id: string; name: string; vat_rate: number; currency_code: string };
type BatchRow = {
  id: string; entry_date: string; entry_type: EntryType; reference: string; account_id?: string;
  description: string; category: string; payment_method: string; amount: string; vat_amount: string; gl_account_code?: string;
};
type Invoice = {
  id: string; property_id: string; invoice_number: string; invoice_date: string;
  status: "draft" | "issued" | "part_paid" | "paid" | "void";
  total_amount: number; vat_amount: number;
};

const tabs: { id: Tab; label: string; hint: string }[] = [
  { id: "cashbook", label: "Cashbook", hint: "Batch processing" },
  { id: "cash-overview", label: "Cash Overview", hint: "All account balances" },
  { id: "bank-cash", label: "Bank Cash", hint: "Record a cash deposit" },
  { id: "account-statement", label: "Account Statement", hint: "Bank, petty cash and transfers" },
  { id: "reconciliation", label: "Bank Reconciliation", hint: "Import and match statements" },
  { id: "general-ledger", label: "General Ledger", hint: "Chart, journals and trial balance" },
  { id: "vat", label: "VAT Report", hint: "VAT collected and paid" },
  { id: "payouts", label: "Payouts", hint: "Cash paid out" },
  { id: "income-statement", label: "Income Statement", hint: "Revenue, expenses and profit" },
];
const accountCategories = [
  "Accommodation Revenue", "Other Income", "Food & Beverage Revenue", "Laundry Revenue",
  "Operating Expense", "Utilities", "Cleaning Supplies", "Guest Amenities", "Repairs & Maintenance",
  "Salaries & Wages", "Transport", "Marketing", "Bank Charges", "Insurance", "Security",
  "Office & Administration", "Owner Payout", "Petty Cash Payout",
];

function createRow(): BatchRow {
  return { id: crypto.randomUUID(), entry_date: today(), entry_type: "expense", reference: "",
    description: "", category: "Operating Expense", payment_method: "cash", amount: "", vat_amount: "" };
}
function createRows(count = 5) { return Array.from({ length: count }, createRow); }

export default function FinancePage() {
  const confirmWorkspaceProperty = useConfirmWorkspaceProperty();
  const [activeTab, setActiveTab] = useState<Tab>("cashbook");
  const [properties, setProperties] = useState<Property[]>([]);
  const [propertyId, setPropertyId] = useState("");
  const [postingCodes, setPostingCodes] = useState<{ code: string; name: string }[]>([]);
  const [accounts, setAccounts] = useState<RegisterAccount[]>([]);
  const [accountLinks, setAccountLinks] = useState<AccountLink[]>([]);
  const [accountId, setAccountId] = useState("");
  const transferId = useRef<string | null>(null);
  const [entries, setEntries] = useState<FinanceEntry[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [periodStart, setPeriodStart] = useState(() => monthStart());
  const [periodEnd, setPeriodEnd] = useState(today);
  const unsavedBatches = useRef(new Map<string, BatchRow[]>());
  const [batchRows, setBatchRows] = useState<BatchRow[]>(createRows);
  const [batchNumber] = useState(() => `CB-${today().replaceAll("-", "")}-${String(Date.now()).slice(-4)}`);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const propertyNameFor = (id: string) => properties.find((property) => property.id === id)?.name ?? "Archived property";

  useEffect(() => {
    function openRequestedSection() {
      const requested = window.location.hash.replace("#", "") as Tab;

      if (tabs.some((tab) => tab.id === requested)) {
        setActiveTab(requested);
      }
    }

    openRequestedSection();
    window.addEventListener("hashchange", openRequestedSection);

    return () => window.removeEventListener("hashchange", openRequestedSection);
  }, []);

  function selectFinanceSection(section: Tab) {
    setActiveTab(section);
    window.history.replaceState(null, "", `#${section}`);
  }

  const loadEntries = useCallback(async (selectedProperty: string, background = false) => {
    if (!background) setLoading(true); setError("");
    const financeRows: FinanceEntry[] = [];
    const pageSize = 500;
    const loadFinanceRows = async () => {
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from("finance_entries")
          .select("id,property_id,entry_date,created_at,entry_type,category,description,payment_method,reference,amount,vat_amount,bank_status,bank_reference,account_id,destination_account_id,destination_bank_status,destination_bank_reference,reversal_of")
          .order("entry_date", { ascending: false })
          .order("created_at", { ascending: false })
          .order("id")
          .range(offset, offset + pageSize - 1);

        if (error) return error.message;
        financeRows.push(...(data ?? []) as FinanceEntry[]);
        if (!data || data.length < pageSize) return null;
      }
    };
    const [entryError, invoiceResult, accountResult, linkResult, chartResult] = await Promise.all([
      loadFinanceRows(),
      selectedProperty ? supabase.from("invoices")
        .select("id,property_id,invoice_number,invoice_date,status,total_amount,vat_amount")
        .eq("property_id", selectedProperty).neq("status", "void").neq("status", "draft")
        .order("invoice_date", { ascending: false }) : Promise.resolve({ data: [], error: null }),
      supabase.from("finance_account_register")
        .select("id,account_name,bank_name,account_kind,currency_code,opening_balance,is_active,created_at,full_ledger_access")
        .order("account_kind").order("account_name"),
      supabase.from("finance_account_properties").select("property_id,account_id"),
      selectedProperty ? supabase.from("gl_accounts").select("code,name").eq("property_id", selectedProperty).eq("is_control", false).eq("is_active", true).order("code") : Promise.resolve({ data: [], error: null }),
    ]);
    const loadedAccounts = (accountResult.data ?? []) as RegisterAccount[];
    const links = (linkResult.data ?? []) as AccountLink[];
    const cash = loadedAccounts.find((account) => account.account_kind === "cash_on_hand"
      && links.some((link) => link.account_id === account.id && link.property_id === selectedProperty));
    let paymentError: string | undefined;
    const guestCash: FinanceEntry[] = [];
    if (cash) {
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from("payments")
          .select("id,received_at,created_at,transaction_type,amount,payment_reference")
          .eq("property_id", selectedProperty)
          .eq("payment_method", "cash")
          .gte("created_at", cash.created_at)
          .order("created_at").order("id")
          .range(offset, offset + pageSize - 1);
        if (error) { paymentError = error.message; break; }
        for (const payment of data ?? []) {
          const refund = payment.transaction_type === "refund";
          guestCash.push({
            id: payment.id,
            property_id: selectedProperty,
            entry_date: namibiaDate(new Date(payment.received_at)),
            created_at: payment.created_at,
            entry_type: refund ? "expense" : "income",
            category: "Guest cash",
            description: refund ? "Guest cash refund" : "Guest cash receipt",
            payment_method: "cash",
            reference: payment.payment_reference,
            amount: Math.abs(Number(payment.amount)),
            vat_amount: 0,
            bank_status: "excluded",
            bank_reference: null,
            account_id: cash.id,
            destination_account_id: null,
            destination_bank_status: "unmatched",
            destination_bank_reference: null,
            guestCash: true,
          });
        }
        if (!data || data.length < pageSize) break;
      }
    }
    setError(entryError ?? invoiceResult.error?.message ?? accountResult.error?.message ?? linkResult.error?.message ?? chartResult.error?.message ?? paymentError ?? "");
    setEntries(entryError ? [] : [...financeRows, ...(paymentError ? [] : guestCash)]);
    setInvoices((invoiceResult.data as Invoice[]) ?? []);
    setAccounts(loadedAccounts);
    setPostingCodes(chartResult.data ?? []);
    setAccountLinks(links);
    setLoading(false);
  }, []);

  useEffect(() => {
    async function initialise() {
      const { data, error: propertyError } = await supabase.from("properties")
        .select("id,name,vat_rate,currency_code").eq("is_active", true).order("name");
      if (propertyError) { setError(propertyError.message); setLoading(false); return; }
      const rows = scopeProperties((data as Property[]) ?? []);
      setProperties(rows);
      const initial = getWorkspaceProperty(rows, false);
      setPropertyId(initial);
      if (!rows.length) { setLoading(false); return; }
      if (initial) await restoreDraft(initial);
      await loadEntries(initial);
    }
    initialise();
  }, [loadEntries]);

  const accountFirst = activeTab === "cashbook" || activeTab === "account-statement" || activeTab === "reconciliation";
  const reloadBooks = useCallback(() => loadEntries(propertyId, true), [loadEntries, propertyId]);
  const selectedAccount = accounts.find((account) => account.id === accountId && (account.account_kind === "bank" || accountLinks.some((link) => link.account_id === account.id && link.property_id === propertyId)));
  const linkedPropertyIds = accountLinks.filter((link) => link.account_id === accountId).map((link) => link.property_id);
  const postingAccountLinked = linkedPropertyIds.includes(propertyId);
  const propertyAccounts = accounts.filter((account) => accountLinks.some((link) => link.account_id === account.id && link.property_id === propertyId));
  const periodEntries = useMemo(() => entries.filter((entry) =>
    !entry.guestCash && entry.entry_date >= periodStart && entry.entry_date <= periodEnd &&
    (activeTab === "cashbook" && accountId ? entry.account_id === accountId : entry.property_id === propertyId)
  ), [entries, periodStart, periodEnd, activeTab, accountId, propertyId]);
  const operatingEntries = useMemo(() => periodEntries.filter((entry) => entry.entry_type !== "transfer"), [periodEntries]);
  const reportingEntries = useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    return periodEntries.flatMap((entry) => {
      if (entry.entry_type === "transfer") return [];
      const original = entry.reversal_of ? byId.get(entry.reversal_of) : undefined;
      return original ? [{ ...entry, entry_type: original.entry_type, amount: -Number(entry.amount), vat_amount: -Number(entry.vat_amount) }] : [entry];
    });
  }, [entries, periodEntries]);
  const cashOnHand = propertyAccounts.find((account) => account.account_kind === "cash_on_hand" && account.is_active);
  const depositBanks = propertyAccounts.filter((account) => account.account_kind === "bank" && account.is_active && account.currency_code === cashOnHand?.currency_code);
  const overview = useMemo(() => accounts.filter((account) => account.full_ledger_access && (account.account_kind === "bank" || accountLinks.some((link) => link.account_id === account.id && link.property_id === propertyId))).map((account) => ({
    account,
    ...buildAccountStatement(entries, account, periodStart, periodEnd),
  })), [accounts, accountLinks, propertyId, entries, periodStart, periodEnd]);
  const accountStatement = useMemo(
    () => buildAccountStatement(entries, selectedAccount?.full_ledger_access ? selectedAccount : undefined, periodStart, periodEnd),
    [entries, selectedAccount, periodStart, periodEnd]
  );
  const filtered = useMemo(() => activeTab === "payouts"
    ? periodEntries.filter((entry) => entry.entry_type === "payout") : periodEntries, [activeTab, periodEntries]);
  const totals = useMemo(() => {
    const income = reportingEntries.filter((e) => e.entry_type === "income").reduce((s, e) => s + Number(e.amount), 0);
    const expenses = reportingEntries.filter((e) => e.entry_type !== "income").reduce((s, e) => s + Number(e.amount), 0);
    const outputVat = reportingEntries.filter((e) => e.entry_type === "income").reduce((s, e) => s + Number(e.vat_amount), 0);
    const inputVat = reportingEntries.filter((e) => e.entry_type !== "income").reduce((s, e) => s + Number(e.vat_amount), 0);
    return { income, expenses, balance: income - expenses, outputVat, inputVat, vatDue: outputVat - inputVat };
  }, [reportingEntries]);
  const reconciliation = useMemo(() => {
    const matched = accountStatement.lines.filter((line) => line.status === "matched");
    const unmatched = accountStatement.lines.filter((line) => line.status === "unmatched");
    const excluded = accountStatement.lines.filter((line) => line.status === "excluded");
    const eligible = matched.length + unmatched.length;
    return {
      matched: matched.length,
      unmatched: unmatched.length,
      excluded: excluded.length,
      progress: eligible > 0 ? (matched.length / eligible) * 100 : 0,
    };
  }, [accountStatement]);
  const batchTotals = useMemo(() => batchRows.reduce((total, row) => {
    const amount = Number(row.amount) || 0;
    return { debit: total.debit + (row.entry_type === "income" ? 0 : amount),
      credit: total.credit + (row.entry_type === "income" ? amount : 0),
      vat: total.vat + (Number(row.vat_amount) || 0) };
  }, { debit: 0, credit: 0, vat: 0 }), [batchRows]);
  const hasActiveBatchRows = useMemo(() => batchRows.some((row) => row.description.trim() || row.reference.trim() || Number(row.amount) > 0), [batchRows]);
  const statement = useMemo(() => {
    const periodInvoices = invoices.filter((invoice) => invoice.invoice_date >= periodStart && invoice.invoice_date <= periodEnd);
    const accommodationRevenue = periodInvoices.reduce((sum, invoice) => sum + Math.max(0, Number(invoice.total_amount) - Number(invoice.vat_amount)), 0);
    const otherIncome = reportingEntries.filter((entry) => entry.entry_type === "income")
      .reduce((sum, entry) => sum + Number(entry.amount) - Number(entry.vat_amount), 0);
    const expenseGroups = reportingEntries.filter((entry) => entry.entry_type !== "income").reduce<Record<string, number>>((groups, entry) => {
      const category = entry.category.trim() || "Uncategorised";
      groups[category] = (groups[category] ?? 0) + Number(entry.amount) - Number(entry.vat_amount);
      return groups;
    }, {});
    const expenses = Object.values(expenseGroups).reduce((sum, amount) => sum + amount, 0);
    const revenue = accommodationRevenue + otherIncome;
    const profit = revenue - expenses;
    return { accommodationRevenue, otherIncome, revenue, expenses, profit,
      margin: revenue > 0 ? (profit / revenue) * 100 : 0,
      expenseGroups: Object.entries(expenseGroups).sort((a, b) => b[1] - a[1]),
      invoiceCount: periodInvoices.length, entryCount: operatingEntries.length };
  }, [reportingEntries, operatingEntries, invoices, periodStart, periodEnd]);

  useEffect(() => {
    function protectUnsavedBatch(event: BeforeUnloadEvent) {
      if ((!hasActiveBatchRows || draftSaved) && unsavedBatches.current.size === 0) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectUnsavedBatch);
    return () => window.removeEventListener("beforeunload", protectUnsavedBatch);
  }, [draftSaved, hasActiveBatchRows]);

  async function restoreDraft(selectedProperty: string, preserveAccount = false) {
    const unsaved = unsavedBatches.current.get(selectedProperty);
    if (unsaved) {
      unsavedBatches.current.delete(selectedProperty);
      setBatchRows(unsaved);
      if (!preserveAccount || unsaved[0]?.account_id) setAccountId(unsaved[0]?.account_id ?? "");
      setDraftSaved(false);
      return;
    }
    const { data, error: draftError } = await supabase.from("finance_batch_drafts").select("rows").eq("property_id", selectedProperty).maybeSingle();
    if (!draftError && Array.isArray(data?.rows) && data.rows.length > 0) {
      const rows = data.rows as BatchRow[];
      setBatchRows(rows);
      if (!preserveAccount || rows[0]?.account_id) setAccountId(rows[0]?.account_id ?? "");
      setDraftSaved(true);
      return;
    }
    try {
      const saved = localStorage.getItem(`netpos_finance_batch_${selectedProperty}`);
      const rows = saved ? JSON.parse(saved) as BatchRow[] : createRows();
      setBatchRows(rows);
      if (!preserveAccount || rows[0]?.account_id) setAccountId(rows[0]?.account_id ?? "");
      setDraftSaved(Boolean(saved));
    }
    catch { setBatchRows(createRows()); setDraftSaved(false); }
  }
  async function changeProperty(next: string) {
    if (loading || processing || !(await confirmWorkspaceProperty(propertyId || ALL_PROPERTIES_ID, next, properties))) return;
    if (propertyId && hasActiveBatchRows && !draftSaved) {
      unsavedBatches.current.set(propertyId, batchRows.map((row) => ({ ...row, account_id: accountId })));
    }
    setLoading(true);
    setPropertyId(next);

    transferId.current = null;
    setEntries([]);
    setInvoices([]);
    setMessage("");
    await restoreDraft(next, true);
    await loadEntries(next);
  }
  function changeAccount(next: string) {
    if (next === accountId) return;
    if (hasActiveBatchRows && accountId && !window.confirm("Use this account for the current cashbook draft?")) return;
    if (hasActiveBatchRows) setDraftSaved(false);
    transferId.current = null;
    setAccountId(next);
  }

  async function linkAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (processing || !selectedAccount?.is_active || selectedAccount.account_kind !== "bank") return;
    const target = String(new FormData(event.currentTarget).get("property") ?? "");
    if (!target || linkedPropertyIds.includes(target)) return;
    setProcessing(true);
    setError("");
    setMessage("");
    try {
      const { error: linkError } = await supabase.from("finance_account_properties").insert({ property_id: target, account_id: selectedAccount.id });
      if (linkError && linkError.code !== "23505") { setError(linkError.message); return; }
      await loadEntries(propertyId);
      setMessage("The property can now post to this bank account.");
    } finally {
      setProcessing(false);
    }
  }

  async function addAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (processing || !propertyId) return;
    const form = new FormData(event.currentTarget);
    const formKind = form.get("kind");
    const kind = formKind === "petty_cash" || formKind === "cash_on_hand" ? formKind : "bank";
    const name = String(form.get("name") ?? "").trim();
    const bank = String(form.get("bank") ?? "").trim();
    const opening = Number(form.get("opening") ?? 0);
    if (!name || (kind === "bank" && !bank) || !Number.isFinite(opening)) {
      setError("Enter the account name, bank name if applicable, and a valid opening balance.");
      return;
    }

    setProcessing(true);
    setError("");
    setMessage("");
    try {
      const { data, error: accountError } = await supabase.from("bank_accounts").insert({
        property_id: propertyId,
        account_name: name,
        bank_name: kind === "bank" ? bank : "Cash on hand",
        account_kind: kind,
        currency_code: properties.find((property) => property.id === propertyId)?.currency_code ?? "NAD",
        opening_balance: opening,
      }).select("id").single();
      if (accountError) { setError(accountError.message); return; }
      if (!accountId) setAccountId(data.id);
      await loadEntries(propertyId);
      setMessage("Account added.");
    } finally {
      setProcessing(false);
    }
  }

  async function postTransfer(event: FormEvent<HTMLFormElement>, bankCash = false) {
    event.preventDefault();
    const source = bankCash ? cashOnHand : selectedAccount;
    if (processing || !source?.is_active || (!bankCash && !postingAccountLinked)) return;
    const form = new FormData(event.currentTarget);
    const destination = propertyAccounts.find((account) => account.id === form.get("destination"));
    const date = String(form.get("date") ?? "");
    const amount = Number(form.get("amount"));
    const reference = String(form.get("reference") ?? "").trim();
    if (!date || !reference || !Number.isFinite(amount) || amount <= 0 || !destination?.is_active ||
        destination.id === source.id || destination.currency_code !== source.currency_code ||
        (bankCash && destination.account_kind !== "bank")) {
      setError("Choose a different account in the same currency and enter a date, reference and positive amount.");
      return;
    }
    if (!window.confirm(`Post ${money(amount)} from ${source.account_name} to ${destination.account_name}?`)) return;

    setProcessing(true);
    setError("");
    setMessage("");
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Sign in again before posting."); return; }
      transferId.current ??= crypto.randomUUID();
      const { error: postingError } = await supabase.from("finance_entries").upsert({
        id: transferId.current,
        property_id: propertyId,
        entry_date: date,
        entry_type: "transfer",
        category: bankCash ? "Bank Cash Deposit" : "Account Transfer",
        description: bankCash ? `Cash deposit into ${destination.account_name}` : `Transfer from ${source.account_name} to ${destination.account_name}`,
        reference,
        amount,
        vat_amount: 0,
        payment_method: source.account_kind !== "bank" || destination.account_kind !== "bank" ? "cash" : "eft",
        account_id: source.id,
        destination_account_id: destination.id,
        created_by: user.id,
      }, { onConflict: "id", ignoreDuplicates: true });
      if (postingError) { setError(postingError.message); return; }
      transferId.current = null;
      await loadEntries(propertyId);
      setMessage(bankCash ? `Cash deposit recorded. Select ${destination.account_name} in Bank Reconciliation to match it.` : "Transfer posted to both accounts.");
    } finally {
      setProcessing(false);
    }
  }

  function updateRow(id: string, field: keyof BatchRow, value: string) {
    setBatchRows((rows) => rows.map((row) => {
      if (row.id !== id) return row;
      if (field === "entry_type") {
        const category = value === "income" ? "Other Income" : value === "payout" ? "Owner Payout" : "Operating Expense";
        return { ...row, entry_type: value as EntryType, category };
      }
      return { ...row, [field]: value };
    }));
    setDraftSaved(false); setMessage(""); setError("");
  }
  function addBatchRow() { setBatchRows((rows) => [...rows, createRow()]); setDraftSaved(false); }
  function removeRow(id: string) {
    setBatchRows((rows) => rows.length === 1 ? createRows() : rows.filter((row) => row.id !== id));
    setDraftSaved(false);
  }
  async function saveBatchDraft() {
    if (!postingAccountLinked) { setError("Select a posting property linked to the account before saving the batch."); return; }
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) { setError("Your session has expired. Sign in again before saving this batch."); return; }
    const rows = batchRows.map((row) => ({ ...row, account_id: accountId }));
    const { error: saveError } = await supabase.from("finance_batch_drafts").upsert({
      property_id: propertyId, rows, created_by: auth.user.id, updated_at: new Date().toISOString(),
    }, { onConflict: "property_id" });
    if (saveError) {
      localStorage.setItem(`netpos_finance_batch_${propertyId}`, JSON.stringify(rows));
      setError(`Cloud draft unavailable: ${saveError.message}. A recovery copy was saved on this workstation.`); return;
    }
    localStorage.removeItem(`netpos_finance_batch_${propertyId}`);
    setDraftSaved(true);
    setError(""); setMessage("Batch saved securely. Authorised finance users can continue it from another workstation.");
  }
  async function clearBatch() {
    if (!window.confirm("Clear all unprocessed rows in this batch?")) return;
    await supabase.from("finance_batch_drafts").delete().eq("property_id", propertyId);
    localStorage.removeItem(`netpos_finance_batch_${propertyId}`);
    setBatchRows(createRows()); setDraftSaved(false); setError(""); setMessage("Batch cleared.");
  }
  async function processBatch() {
    const activeRows = batchRows.filter((row) => row.description.trim() || row.reference.trim() || Number(row.amount) > 0);
    if (processing) return;
    if (!selectedAccount?.is_active) { setError("Select an active posting account."); return; }
    if (!postingAccountLinked) { setError("Select a posting property linked to this account."); return; }
    if (activeRows.length === 0) { setError("Enter at least one transaction before processing."); return; }
    const invalid = activeRows.find((row) => !row.entry_date || !row.category.trim() || !row.description.trim()
      || !Number.isFinite(Number(row.amount)) || Number(row.amount) <= 0 || Number(row.vat_amount || 0) < 0 || Number(row.vat_amount || 0) > Number(row.amount));
    if (invalid) { setError("Complete every used row. Amount must be above zero and VAT cannot exceed the amount."); return; }
    if (!window.confirm(`Post ${activeRows.length} cashbook transaction(s) for ${propertyNameFor(propertyId)} to ${selectedAccount.account_name}?`)) return;
    setProcessing(true); setError(""); setMessage("");
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) { setError("Sign in again before posting."); setProcessing(false); return; }
    const { error: insertError } = await supabase.from("finance_entries").upsert(activeRows.map((row) => ({
      id: row.id, account_id: selectedAccount.id,
      property_id: propertyId, entry_date: row.entry_date, entry_type: row.entry_type,
      category: row.category.trim(), description: row.description.trim(), gl_account_code: row.gl_account_code || null, payment_method: selectedAccount.account_kind !== "bank" ? "cash" : row.payment_method,
      reference: row.reference.trim() || null, amount: Number(row.amount), vat_amount: Number(row.vat_amount || 0),
      created_by: auth.user.id,
    })), { onConflict: "id", ignoreDuplicates: true });
    if (insertError) setError(insertError.message);
    else {
      await supabase.from("finance_batch_drafts").delete().eq("property_id", propertyId);
      localStorage.removeItem(`netpos_finance_batch_${propertyId}`); setBatchRows(createRows());
      setDraftSaved(false);
      setMessage(`${activeRows.length} transaction${activeRows.length === 1 ? "" : "s"} processed successfully.`);
      await loadEntries(propertyId);
    }
    setProcessing(false);
  }
  async function reverseCashbook(entry: FinanceEntry) {
    if (processing) return;
    const date = window.prompt("Reversal date (YYYY-MM-DD)", today());
    const reason = date && window.prompt("Reason for reversing this entry");
    if (!date || !reason?.trim()) return;
    setProcessing(true); setError(""); setMessage("");
    try {
      const { error: reversalError } = await supabase.rpc("netpos_reverse_cashbook",
        { original_id: entry.id, posting_day: date, reason: reason.trim() });
      if (reversalError) setError(reversalError.message);
      else { await loadEntries(propertyId, true); setMessage("Cashbook entry and ledger journal reversed."); }
    } finally { setProcessing(false); }
  }

  async function setBankStatus(line: StatementLine, status: MatchStatus) {
    const reference = status === "matched" ? window.prompt("Statement or cash-count reference", line.reference ?? line.entry.reference ?? "") : null;
    if (status === "matched" && !reference?.trim()) return;
    const fields = line.destination
      ? { destination_bank_status: status, destination_bank_reference: reference?.trim() || null }
      : { bank_status: status, bank_reference: reference?.trim() || null };
    const { data, error: updateError } = await supabase.from("finance_entries")
      .update(fields).eq("id", line.entry.id).eq("property_id", line.entry.property_id).select("id").maybeSingle();
    if (updateError || !data) setError(updateError?.message ?? "The statement line could not be updated.");
    else setEntries((current) => current.map((entry) => entry.id === data.id ? { ...entry, ...fields } : entry));
  }

  function previewAccountStatement(propertyName: string) {
    if (!selectedAccount?.full_ledger_access) return;
    const account = escapeHtml(selectedAccount.account_name);
    const rows = accountStatement.lines.map((line) =>
      `<tr><td>${displayDate(line.entry.entry_date)}</td><td>${escapeHtml(line.entry.description)}</td><td>${escapeHtml(propertyNameFor(line.entry.property_id))}</td><td>${escapeHtml(line.reference ?? line.entry.reference ?? "")}</td><td>${escapeHtml(line.status)}</td><td class="right">${money(line.signedAmount)}</td><td class="right">${money(line.runningBalance)}</td></tr>`
    ).join("");
    const body = `<div class="document-header"><div class="property-name">${escapeHtml(propertyName)}</div><div class="document-title"><h1>ACCOUNT STATEMENT</h1><div>${account} · ${displayDate(periodStart)} to ${displayDate(periodEnd)}</div></div></div>
      <div class="section">${documentRow("Opening book balance", money(accountStatement.openingBalance))}${documentRow("Money in", money(accountStatement.moneyIn))}${documentRow("Money out", money(accountStatement.moneyOut))}${documentRow("Closing book balance", money(accountStatement.closingBalance), true)}</div>
      <div class="section"><table><thead><tr><th>Date</th><th>Description</th><th>Property</th><th>Reference</th><th>Match</th><th>Movement</th><th>Book balance</th></tr></thead><tbody>${rows || '<tr><td colspan="7">No movements for this period.</td></tr>'}</tbody></table></div>`;
    openPrintPreview({ title: `${propertyName} - ${selectedAccount.account_name} statement`, body, orientation: "landscape" });
  }

  function previewFinanceReport() {
    const propertyName = activeTab === "cashbook" && selectedAccount ? selectedAccount.account_name : properties.find((property) => property.id === propertyId)?.name ?? "Property";
    if (activeTab === "account-statement" || activeTab === "reconciliation") {
      previewAccountStatement(linkedPropertyIds.length > 1 ? "All linked properties" : properties.find((property) => property.id === linkedPropertyIds[0])?.name ?? selectedAccount?.bank_name ?? "Account");
      return;
    }
    const reportTitle = activeTab === "vat" ? "VAT REPORT" : activeTab === "payouts" ? "PAYOUTS REPORT"
      : activeTab === "income-statement" ? "MANAGEMENT INCOME STATEMENT" : "CASHBOOK REPORT";
    if (activeTab === "income-statement") {
      const expenseRows = statement.expenseGroups.map(([category, amount]) => documentRow(category, money(amount))).join("");
      const body = `<div class="document-header"><div><div class="property-name">${escapeHtml(propertyName)}</div><div>NETPOS HOSPITALITY</div></div><div class="document-title"><h1>${reportTitle}</h1><div>${displayDate(periodStart)} to ${displayDate(periodEnd)}</div></div></div>
        <div class="section"><div class="section-title">Revenue</div>${documentRow("Accommodation revenue", money(statement.accommodationRevenue))}${documentRow("Other income", money(statement.otherIncome))}${documentRow("Total revenue", money(statement.revenue), true)}</div>
        <div class="section"><div class="section-title">Operating expenses</div>${expenseRows || documentRow("No expenses recorded", money(0))}${documentRow("Total operating expenses", money(statement.expenses), true)}</div>
        <div class="section">${documentRow("Net profit / (loss)", money(statement.profit), true)}${documentRow("Operating margin", `${statement.margin.toFixed(1)}%`)}</div>
        <div class="footer">Management accounts · Amounts exclude VAT · Generated by Netpos Hospitality · ${escapeHtml(propertyName)}</div>`;
      openPrintPreview({ title: `${propertyName} - ${reportTitle}`, body, orientation: "portrait" });
      return;
    }
    const reportEntries = activeTab === "payouts" ? filtered : operatingEntries;
    const rows = reportEntries.map((entry) => `<tr><td>${displayDate(entry.entry_date)}</td><td>${entry.entry_type.toUpperCase()}</td><td>${escapeHtml(entry.description)}<br/><small>${escapeHtml(entry.category)}</small></td><td>${escapeHtml(entry.reference ?? "-")}</td><td>${entry.payment_method.toUpperCase()}</td><td class="right">${money(entry.vat_amount)}</td><td class="right">${entry.entry_type === "income" ? "+" : "-"}${money(entry.amount)}</td></tr>`).join("");
    const body = `<div class="document-header"><div><div class="property-name">${escapeHtml(propertyName)}</div><div>NETPOS HOSPITALITY</div></div><div class="document-title"><h1>${reportTitle}</h1><div>${displayDate(periodStart)} to ${displayDate(periodEnd)}</div></div></div>
      <div class="section"><div class="section-title">Summary</div>${documentRow("Income", money(totals.income))}${documentRow("Expenses & Payouts", money(totals.expenses))}${documentRow("Net Cashbook", money(totals.balance), true)}${documentRow("VAT Payable / (Credit)", money(totals.vatDue), true)}</div>
      <div class="section"><table><thead><tr><th>Date</th><th>Type</th><th>Description</th><th>Reference</th><th>Method</th><th class="right">VAT</th><th class="right">Amount</th></tr></thead><tbody>${rows || `<tr><td colspan="7">No processed entries.</td></tr>`}</tbody></table></div>
      <div class="footer">Generated by Netpos Hospitality · ${escapeHtml(propertyName)}</div>`;
    openPrintPreview({ title: `${propertyName} - ${reportTitle}`, body, orientation: "landscape" });
  }

  function exportIncomeStatement() {
    const propertyName = properties.find((property) => property.id === propertyId)?.name ?? "Property";
    const rows = [
      ["Management Income Statement", propertyName], ["Period", `${periodStart} to ${periodEnd}`], [],
      ["Revenue", "Amount (NAD)"], ["Accommodation revenue", statement.accommodationRevenue],
      ["Other income", statement.otherIncome], ["Total revenue", statement.revenue], [],
      ["Operating expenses", "Amount (NAD)"], ...statement.expenseGroups,
      ["Total operating expenses", statement.expenses], [], ["Net profit / (loss)", statement.profit],
      ["Operating margin", `${statement.margin.toFixed(1)}%`],
    ];
    const csv = rows.map((row) => row.map((cell) => csvCell(String(cell ?? ""))).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = `${propertyName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-income-statement-${periodStart}-${periodEnd}.csv`;
    link.click(); URL.revokeObjectURL(link.href);
  }

  const activeSection = tabs.find((tab) => tab.id === activeTab) ?? tabs[0];

  return <main style={page}><section style={shell}>
    <header style={header}><div><div style={eyebrow}>FINANCE CONTROL</div><h1 style={title}>{activeSection.label}</h1>
      <p style={subtitle}>{activeSection.hint}</p></div>
      <div style={headerControls}>
        {accountFirst && <label style={dateLabel}>Account<select value={selectedAccount?.id ?? ""} onChange={(event) => changeAccount(event.target.value)} style={propertySelect} disabled={loading || processing}>
          <option value="" disabled>Select account</option>
          {accounts.filter((account) => account.account_kind === "bank" || propertyAccounts.includes(account)).map((account) => <option key={account.id} value={account.id}>{account.account_name}{account.account_kind !== "bank" ? ` · ${properties.find((property) => property.id === accountLinks.find((link) => link.account_id === account.id)?.property_id)?.name ?? "Property cash"}` : ""}{account.is_active ? "" : " (Inactive)"}</option>)}
        </select></label>}
        {(activeTab !== "reconciliation" || selectedAccount?.account_kind !== "bank") && <label style={dateLabel}>{accountFirst ? "Posting property" : "Property"}
          <select value={propertyId} onChange={(event) => void changeProperty(event.target.value)} style={propertySelect} disabled={loading || processing || (activeTab === "cashbook" && !selectedAccount)}>
            <option value="" disabled>Select property</option>
            {properties.filter((property) => activeTab !== "cashbook" || property.id === propertyId || linkedPropertyIds.includes(property.id))
              .map((property) => <option key={property.id} value={property.id} disabled={activeTab === "cashbook" && !linkedPropertyIds.includes(property.id)}>{property.name}</option>)}
          </select>
        </label>}
        {activeTab !== "bank-cash" && <label style={dateLabel}>From<input type="date" value={periodStart} max={periodEnd} onChange={(event) => setPeriodStart(event.target.value)} style={dateInput} /></label>}
        {activeTab !== "bank-cash" && <label style={dateLabel}>To<input type="date" value={periodEnd} min={periodStart} onChange={(event) => setPeriodEnd(event.target.value)} style={dateInput} /></label>}
        {activeTab !== "cash-overview" && activeTab !== "bank-cash" && activeTab !== "general-ledger" && <button style={previewButton} onClick={previewFinanceReport} disabled={loading || (accountFirst ? !selectedAccount || (activeTab !== "cashbook" && !selectedAccount.full_ledger_access) : !propertyId)}>PDF Preview</button>}</div>
    </header>

    <div style={financeWorkspace}>
      <nav style={financeSidebar} aria-label="Finance sections">
        <div style={financeSidebarHeading}>Finance Navigation</div>
        {tabs.map((tab) => <button key={tab.id} onClick={() => selectFinanceSection(tab.id)}
          aria-current={activeTab === tab.id ? "page" : undefined}
          style={{ ...tabButton, ...(activeTab === tab.id ? activeTabButton : {}) }}>
          <strong>{tab.label}</strong><span>{tab.hint}</span>
        </button>)}
      </nav>

      {loading ? <div role="status">Loading finance data…</div> : !propertyId && !accountFirst && activeTab !== "cash-overview" ? (
        <div style={panel}>{error || "Select a property to open Finance."}</div>
      ) : <div style={financePageContent}>
        {activeTab !== "account-statement" && activeTab !== "reconciliation" && activeTab !== "cash-overview" && activeTab !== "bank-cash" && activeTab !== "general-ledger" && <div style={summaryGrid}><Metric label="Income" value={money(totals.income)} tone="green" />
          <Metric label="Expenses & Payouts" value={money(totals.expenses)} tone="red" />
          <Metric label="Net Cashbook" value={money(totals.balance)} tone={totals.balance >= 0 ? "blue" : "red"} />
          <Metric label="VAT Payable" value={money(totals.vatDue)} tone="silver" /></div>}
        {error && <div style={errorBox}>{error}</div>}{message && <div style={successBox}>{message}</div>}

        {activeTab === "bank-cash" && <section style={panel}>
          <h2 style={panelTitle}>Bank a cash deposit</h2>
          <p style={panelText}>Record cash already deposited into a bank. The entry moves funds from Cash on Hand to the receiving bank.</p>
          {!cashOnHand || depositBanks.length === 0 ? (
            <button type="button" style={secondaryButton} onClick={() => selectFinanceSection("account-statement")}>Set up cash and bank accounts</button>
          ) : <form onSubmit={(event) => void postTransfer(event, true)} style={accountForm} onChange={() => { transferId.current = null; }}>
            <label style={dateLabel}>Receiving bank<select name="destination" defaultValue={depositBanks.length === 1 ? depositBanks[0].id : ""} required style={gridInput}>
              <option value="" disabled>Select bank</option>
              {depositBanks.map((account) => <option key={account.id} value={account.id}>{account.account_name}</option>)}
            </select></label>
            <label style={dateLabel}>Deposit date<input name="date" type="date" defaultValue={namibiaDate()} required style={gridInput} /></label>
            <label style={dateLabel}>Amount<input name="amount" type="number" min="0.01" step="0.01" required style={gridInput} /></label>
            <label style={dateLabel}>Deposit slip reference<input name="reference" maxLength={120} required style={gridInput} /></label>
            <button type="submit" disabled={processing} style={processButton}>Record cash deposit</button>
          </form>}
        </section>}

        {activeTab === "cash-overview" && <section style={panel}>
          <div style={panelHeading}><div><h2 style={panelTitle}>All cash and bank accounts</h2>
            <p style={panelText}>Book balances through {displayDate(periodEnd)}. Guest cash receipts and refunds are included from Cash on Hand activation.</p></div></div>
          <div style={historyWrap}><table style={table}><thead><tr>
            <th style={th}>Account</th><th style={amountTh}>Opening book balance</th>
            <th style={amountTh}>Money in</th><th style={amountTh}>Money out</th><th style={amountTh}>Closing book balance</th>
          </tr></thead><tbody>
            {overview.map((line) => <tr key={line.account.id}>
              <td style={td}>{line.account.account_name}{line.account.is_active ? "" : " (Inactive)"}</td>
              <td style={amountTd}>{money(line.openingBalance, line.account.currency_code)}</td><td style={amountTd}>{money(line.moneyIn, line.account.currency_code)}</td>
              <td style={amountTd}>{money(line.moneyOut, line.account.currency_code)}</td><td style={amountTd}>{money(line.closingBalance, line.account.currency_code)}</td>
            </tr>)}
          </tbody></table></div>
          <div style={summaryGrid}>
            {[...new Set(overview.map((line) => line.account.currency_code))].map((currency) => (
              <Metric key={currency} label={`Combined book balance · ${currency}`}
                value={money(overview.filter((line) => line.account.currency_code === currency).reduce((total, line) => total + line.closingBalance, 0), currency)}
                tone="blue" />
            ))}
          </div>
          <button type="button" style={secondaryButton} onClick={() => selectFinanceSection("income-statement")}>View income statement</button>
        </section>}

        {activeTab === "general-ledger" && propertyId && <GeneralLedger key={propertyId} propertyId={propertyId}
          currency={properties.find((property) => property.id === propertyId)?.currency_code ?? "NAD"} from={periodStart} through={periodEnd} onChartChange={reloadBooks} />}
        {activeTab === "reconciliation" && selectedAccount?.account_kind === "bank" && selectedAccount.full_ledger_access && (
          <BankReconciliation key={selectedAccount.id} accountId={selectedAccount.id} currency={selectedAccount.currency_code}
            entries={entries} properties={properties.filter((property) => linkedPropertyIds.includes(property.id))} reloadBooks={reloadBooks} />
        )}
        {activeTab === "cashbook" && <>
      <div style={panel}>
        {selectedAccount ? <strong>Posting account · {selectedAccount.account_name}</strong> : "Select an account before posting."}
        {selectedAccount && !postingAccountLinked && <p style={panelText}>Choose a linked posting property to process or save a batch.</p>}
        {" "}<button type="button" style={secondaryButton} onClick={() => selectFinanceSection("account-statement")}>Accounts &amp; transfers</button>
        {" "}<button type="button" style={secondaryButton} onClick={() => selectFinanceSection("bank-cash")}>Bank Cash</button>
      </div>
      <section style={panel}><div style={batchHeader}><div><div style={batchNumberStyle}>BATCH {batchNumber}</div>
        <h2 style={panelTitle}>Cashbook Batch Entry</h2><p style={panelText}>Capture several transactions, save the draft, then process the completed batch.</p></div>
        <div style={batchActions}><button style={secondaryButton} onClick={addBatchRow}>+ Add Row</button>
          <button style={secondaryButton} onClick={saveBatchDraft}>Save Batch</button>
          <button style={clearButton} onClick={clearBatch}>Clear</button>
          <button style={processButton} onClick={processBatch} disabled={processing || !selectedAccount?.is_active || !postingAccountLinked}>{processing ? "Processing..." : "Process Batch"}</button></div></div>
        <div style={batchTableWrap}><table style={{ ...table, minWidth: 1120 }}><thead><tr>
          <th style={rowNumberHead}>#</th><th style={th}>Date</th><th style={th}>Type</th><th style={th}>Reference</th><th style={wideTh}>Description</th>
          <th style={th}>Category</th><th style={th}>Ledger account</th><th style={th}>Method</th><th style={amountTh}>Amount</th><th style={amountTh}>VAT</th><th style={actionTh}> </th>
        </tr></thead><tbody>{batchRows.map((row, index) => <tr key={row.id}>
          <td style={rowNumberCell}>{index + 1}</td>
          <td style={batchTd}><input type="date" value={row.entry_date} onChange={(e) => updateRow(row.id, "entry_date", e.target.value)} style={gridInput} /></td>
          <td style={batchTd}><select value={row.entry_type} onChange={(e) => updateRow(row.id, "entry_type", e.target.value)} style={gridInput}><option value="income">Income</option><option value="expense">Expense</option><option value="payout">Payout</option></select></td>
          <td style={batchTd}><input value={row.reference} onChange={(e) => updateRow(row.id, "reference", e.target.value)} placeholder="Reference" style={gridInput} /></td>
          <td style={batchTd}><input value={row.description} onChange={(e) => updateRow(row.id, "description", e.target.value)} placeholder="Transaction description" style={gridInput} /></td>
          <td style={batchTd}><input value={row.category} list="finance-account-categories" onChange={(e) => updateRow(row.id, "category", e.target.value)} placeholder="Select account" style={gridInput} /></td>
          <td style={batchTd}><select aria-label={`Ledger account, row ${index + 1}`} value={row.gl_account_code ?? ""} onChange={(event) => updateRow(row.id, "gl_account_code", event.target.value)} style={gridInput}>
            <option value="">Default · {row.entry_type === "income" ? "Other receipts" : "Other expenses"}</option>
            {row.gl_account_code && !postingCodes.some((item) => item.code === row.gl_account_code) && <option value={row.gl_account_code} disabled>{row.gl_account_code} (inactive)</option>}
            {postingCodes.map((item) => <option value={item.code} key={item.code}>{item.code} · {item.name}</option>)}
          </select></td>
          <td style={batchTd}><select value={selectedAccount && selectedAccount.account_kind !== "bank" ? "cash" : row.payment_method} disabled={Boolean(selectedAccount && selectedAccount.account_kind !== "bank")} onChange={(e) => updateRow(row.id, "payment_method", e.target.value)} style={gridInput}><option value="cash">Cash</option><option value="card">Card</option><option value="eft">EFT</option><option value="account">Account</option></select></td>
          <td style={batchTd}><input type="number" min="0.01" step="0.01" value={row.amount} onChange={(e) => updateRow(row.id, "amount", e.target.value)} placeholder="0.00" style={moneyInput} /></td>
          <td style={batchTd}><input type="number" min="0" step="0.01" value={row.vat_amount} onChange={(e) => updateRow(row.id, "vat_amount", e.target.value)} placeholder="0.00" style={moneyInput} /></td>
          <td style={batchTd}><button aria-label={`Remove row ${index + 1}`} onClick={() => removeRow(row.id)} style={removeButton}>×</button></td>
        </tr>)}</tbody></table><datalist id="finance-account-categories">{accountCategories.map((category) => <option key={category} value={category} />)}</datalist></div>
        <div style={batchFooter}><span>{batchRows.length} capture rows</span><div style={batchTotalsStyle}><span>Debits <strong>{money(batchTotals.debit)}</strong></span>
          <span>Credits <strong>{money(batchTotals.credit)}</strong></span><span>VAT <strong>{money(batchTotals.vat)}</strong></span></div></div>
      </section>
      <div style={stickySaveBar} role="region" aria-label="Cashbook saving controls">
        <div><strong style={saveBarTitle}>{draftSaved ? "Draft saved" : "Cashbook batch not saved"}</strong>
          <span style={saveBarHint}>{draftSaved ? "Saved securely until it is processed." : "Save your work before leaving this page."}</span></div>
        <div style={batchActions}><button style={secondaryButton} onClick={saveBatchDraft}>Save Draft</button>
          <button style={processButton} onClick={processBatch} disabled={processing || !selectedAccount?.is_active || !postingAccountLinked}>{processing ? "Processing..." : "Process Batch"}</button></div>
      </div>
      <HistoryPanel title="Posted Cashbook Entries" description={selectedAccount ? `Posted to ${selectedAccount.account_name} in the selected period.` : "Processed transactions for the selected period."} entries={selectedAccount ? operatingEntries.filter((entry) => entry.account_id === selectedAccount.id) : operatingEntries} loading={loading} propertyNameFor={propertyNameFor} onReverse={processing ? undefined : reverseCashbook} />
    </>}

        {activeTab === "vat" && <section style={panel}><div style={panelHeading}><div><h2 style={panelTitle}>VAT Summary</h2><p style={panelText}>Based on processed cashbook entries.</p></div></div>
      <div style={vatGrid}><Metric label="Output VAT collected" value={money(totals.outputVat)} tone="blue" /><Metric label="Input VAT paid" value={money(totals.inputVat)} tone="green" />
        <Metric label="VAT payable / (credit)" value={money(totals.vatDue)} tone={totals.vatDue >= 0 ? "red" : "green"} /></div>
      <p style={note}>Management summary only. Confirm tax periods and supporting invoices before filing a VAT return.</p></section>}

        {activeTab === "account-statement" && propertyId && <section style={panel}>
          <details>
            <summary style={panelTitle}>Add account</summary>
            <form onSubmit={addAccount} style={accountForm}>
              <label style={dateLabel}>Type<select name="kind" style={gridInput}>
                <option value="bank">Bank</option>
                {!accounts.some((account) => account.account_kind === "cash_on_hand") && <option value="cash_on_hand">Cash on Hand</option>}
                {!accounts.some((account) => account.account_kind === "petty_cash") && <option value="petty_cash">Petty Cash</option>}
              </select></label>
              <label style={dateLabel}>Account name<input name="name" maxLength={80} required style={gridInput} /></label>
              <label style={dateLabel}>Bank name<input name="bank" maxLength={80} style={gridInput} /></label>
              <label style={dateLabel}>Opening book balance<input name="opening" type="number" step="0.01" defaultValue="0" style={gridInput} /></label>
              <button type="submit" disabled={processing} style={processButton}>Add account</button>
            </form>
          </details>
        </section>}

        {activeTab === "account-statement" && selectedAccount?.account_kind === "bank" && selectedAccount.is_active && selectedAccount.full_ledger_access && (
          <section style={panel}>
            <h2 style={panelTitle}>Linked properties</h2>
            <p style={panelText}>{properties.filter((property) => linkedPropertyIds.includes(property.id)).map((property) => property.name).join(", ") || "No active linked properties"}</p>
            {properties.some((property) => property.currency_code === selectedAccount.currency_code && !linkedPropertyIds.includes(property.id)) && (
              <form onSubmit={linkAccount} style={accountForm} key={selectedAccount.id}>
                <label style={dateLabel}>Property to link<select name="property" defaultValue="" required style={gridInput}>
                  <option value="" disabled>Select property</option>
                  {properties.filter((property) => property.currency_code === selectedAccount.currency_code && !linkedPropertyIds.includes(property.id))
                    .map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
                </select></label>
                <button style={processButton} disabled={processing}>Link property</button>
              </form>
            )}
          </section>
        )}

        {(activeTab === "account-statement" || (activeTab === "reconciliation" && (selectedAccount?.account_kind !== "bank" || !selectedAccount.full_ledger_access))) && (
          !selectedAccount ? <section style={panel}>Select an account to view its movements.</section> : !selectedAccount.full_ledger_access ? <section style={panel}>Full account balances and reconciliation require finance access to every linked property.</section> : <>
            <div style={summaryGrid}>
              <Metric label="Opening book balance" value={money(accountStatement.openingBalance)} tone="silver" />
              <Metric label="Money in" value={money(accountStatement.moneyIn)} tone="green" />
              <Metric label="Money out" value={money(accountStatement.moneyOut)} tone="blue" />
              <Metric label="Closing book balance" value={money(accountStatement.closingBalance)} tone="silver" />
            </div>
            {activeTab === "account-statement" && postingAccountLinked && selectedAccount.is_active && propertyAccounts.some((account) => account.id !== selectedAccount.id && account.is_active && account.currency_code === selectedAccount.currency_code) &&
            <section style={panel}>
              <h2 style={panelTitle}>Transfer from {selectedAccount.account_name}</h2>
              <form onSubmit={postTransfer} style={accountForm} key={selectedAccount.id}>
                <label style={dateLabel}>To account<select name="destination" defaultValue="" required style={gridInput}>
                  <option value="" disabled>Select destination</option>
                  {propertyAccounts.filter((account) => account.id !== selectedAccount.id && account.is_active && account.currency_code === selectedAccount.currency_code)
                    .map((account) => <option key={account.id} value={account.id}>{account.account_name}</option>)}
                </select></label>
                <label style={dateLabel}>Date<input name="date" type="date" required defaultValue={today()} style={gridInput} /></label>
                <label style={dateLabel}>Amount<input name="amount" type="number" min="0.01" step="0.01" required style={gridInput} /></label>
                <label style={dateLabel}>Reference<input name="reference" maxLength={120} required style={gridInput} /></label>
                <button type="submit" disabled={processing} style={processButton}>Post transfer</button>
              </form>
            </section>}
            {activeTab === "reconciliation" && <div style={reconciliationGrid}>
              <Metric label="Matched" value={String(reconciliation.matched)} tone="green" />
              <Metric label="Unmatched" value={String(reconciliation.unmatched)} tone="blue" />
              <Metric label="Excluded" value={String(reconciliation.excluded)} tone="silver" />
              <Metric label="Reconciled" value={`${reconciliation.progress.toFixed(0)}%`} tone="blue" />
            </div>}
            <section style={panel}>
              <div style={panelHeading}><div><h2 style={panelTitle}>{selectedAccount.account_name} movements</h2>
                <p style={panelText}>{selectedAccount.account_kind !== "bank" ? "Compare this ledger with the cash count and vouchers." : "Compare this ledger with the statement supplied by your bank."}</p></div></div>
              <div style={historyWrap}><table style={table}><thead><tr>
                <th style={th}>Date</th><th style={th}>Details</th><th style={th}>Property</th><th style={th}>Reference</th>
                <th style={amountTh}>Movement</th><th style={amountTh}>Book balance</th><th style={th}>Match status</th>
              </tr></thead><tbody>
                {accountStatement.lines.length === 0 && <tr><td style={emptyCell} colSpan={7}>No account movements for this period.</td></tr>}
                {accountStatement.lines.map((line) => <tr key={line.entry.id}>
                  <td style={td}>{displayDate(line.entry.entry_date)}</td><td style={td}>{line.entry.description}</td>
                  <td style={td}>{propertyNameFor(line.entry.property_id)}</td>
                  <td style={td}>{line.reference ?? line.entry.reference ?? "—"}</td>
                  <td style={amountTd}>{money(line.signedAmount)}</td><td style={amountTd}>{money(line.runningBalance)}</td>
                  <td style={td}>{activeTab === "reconciliation" && !line.entry.guestCash ? (
                    <select aria-label={`Match status for ${line.entry.description}`} value={line.status} onChange={(event) => void setBankStatus(line, event.target.value as MatchStatus)} style={miniSelect}>
                      <option value="unmatched">Unmatched</option><option value="matched">Matched</option><option value="excluded">Excluded</option>
                    </select>
                  ) : line.entry.guestCash ? "Guest folio" : line.status}</td>
                </tr>)}
              </tbody></table></div>
            </section>
          </>
        )}

        {activeTab === "payouts" && <HistoryPanel title="Payouts" description="Processed cash payouts for this property." entries={filtered} loading={loading} />}

        {activeTab === "income-statement" && <section style={panel}>
          <div style={statementHeader}><div><h2 style={panelTitle}>Management Income Statement</h2>
            <p style={panelText}>Operational performance based on posted invoices and processed cashbook entries. Amounts exclude VAT.</p></div>
            <div style={dateControls}><button style={secondaryButton} onClick={exportIncomeStatement}>Export CSV</button></div></div>
          <div style={statementMetrics}><Metric label="Total Revenue" value={money(statement.revenue)} tone="blue" />
            <Metric label="Operating Expenses" value={money(statement.expenses)} tone="red" />
            <Metric label="Net Profit / (Loss)" value={money(statement.profit)} tone={statement.profit >= 0 ? "green" : "red"} />
            <Metric label="Operating Margin" value={`${statement.margin.toFixed(1)}%`} tone="silver" /></div>
          <div style={statementColumns}><div style={statementBlock}><h3 style={statementBlockTitle}>Revenue</h3>
            <StatementRow label="Accommodation revenue" detail={`${statement.invoiceCount} posted invoice${statement.invoiceCount === 1 ? "" : "s"}`} value={statement.accommodationRevenue} />
            <StatementRow label="Other income" detail="Processed cashbook income" value={statement.otherIncome} />
            <StatementRow label="Total revenue" value={statement.revenue} total /></div>
            <div style={statementBlock}><h3 style={statementBlockTitle}>Operating Expenses</h3>
              {statement.expenseGroups.length === 0 ? <div style={statementEmpty}>No processed expenses in this period.</div> : statement.expenseGroups.map(([category, amount]) => <StatementRow key={category} label={category} value={amount} />)}
              <StatementRow label="Total operating expenses" detail={`${statement.entryCount} cashbook entries reviewed`} value={statement.expenses} total /></div></div>
          <div style={profitRow}><div><span style={profitLabel}>NET PROFIT / (LOSS)</span><div style={profitHint}>Revenue less operating expenses</div></div><strong style={{ ...profitValue, color: statement.profit >= 0 ? "#0D5598" : "#B42318" }}>{money(statement.profit)}</strong></div>
          <p style={note}>Management report only. Draft and void invoices are excluded. Configure formal accounting periods and adjustments before using this as a statutory financial statement.</p>
        </section>}
      </div>}
    </div>
  </section></main>;
}

function StatementRow({ label, detail, value, total = false }:{ label:string; detail?:string; value:number; total?:boolean }) {
  return <div style={{ ...statementRow, ...(total ? statementTotalRow : {}) }}><div><strong>{label}</strong>{detail && <div style={muted}>{detail}</div>}</div><strong>{money(value)}</strong></div>;
}

function HistoryPanel({ title, description, entries, loading, propertyNameFor, onReverse }:{ title:string; description:string; entries:FinanceEntry[]; loading:boolean; propertyNameFor?: (id: string) => string; onReverse?: (entry: FinanceEntry) => void }) {
  return <section style={{ ...panel, marginTop: 12 }}><div style={panelHeading}><div><h2 style={panelTitle}>{title}</h2><p style={panelText}>{description}</p></div><span style={countBadge}>{entries.length} entries</span></div>
    <div style={historyWrap}><table style={table}><thead><tr><th style={th}>Date</th><th style={th}>Type</th><th style={th}>Description</th>{propertyNameFor && <th style={th}>Property</th>}<th style={th}>Method</th><th style={th}>Reference</th><th style={th}>VAT</th><th style={amountTh}>Amount</th></tr></thead>
      <tbody>{loading ? <tr><td colSpan={propertyNameFor ? 8 : 7} style={emptyCell}>Loading finance entries...</td></tr> : entries.length === 0 ? <tr><td colSpan={propertyNameFor ? 8 : 7} style={emptyCell}>No processed entries for this selection.</td></tr> : entries.map((entry) => <tr key={entry.id}>
        <td style={td}>{displayDate(entry.entry_date)}</td><td style={td}><span style={typeBadge(entry.entry_type)}>{entry.entry_type}</span></td>
        <td style={td}><strong>{entry.description}</strong><div style={muted}>{entry.category}</div>{onReverse && !entry.reversal_of && !entries.some((item) => item.reversal_of === entry.id) && <button type="button" style={secondaryButton} onClick={() => onReverse(entry)}>Reverse</button>}</td>{propertyNameFor && <td style={td}>{propertyNameFor(entry.property_id)}</td>}<td style={td}>{entry.payment_method.toUpperCase()}</td>
        <td style={td}>{entry.reference || "—"}</td><td style={td}>{money(entry.vat_amount)}</td><td style={{ ...td, textAlign:"right", fontWeight:800, color:entry.entry_type === "income" ? "#0D5598" : "#0D5598" }}>{entry.entry_type === "income" ? "+" : "−"}{money(entry.amount)}</td>
      </tr>)}</tbody></table></div></section>;
}
function Metric({label,value,tone}:{label:string;value:string;tone:"green"|"red"|"blue"|"silver"}) { const colors={green:["#EAF4FF","#0D5598"],red:["#EAF4FF","#0D5598"],blue:["#EAF3FF","#175CD3"],silver:["#F1F4F7","#344054"]}; return <div style={{...metricCard,background:colors[tone][0]}}><span style={metricLabel}>{label}</span><strong style={{...metricValue,color:colors[tone][1]}}>{value}</strong></div>; }
function money(value: number, currency = "NAD") {
  return new Intl.NumberFormat("en-NA", { style: "currency", currency, currencyDisplay: "code" }).format(Number(value) || 0).replace("NAD", "N$");
}
function namibiaDate(date = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Windhoek" }).format(date);
}
function today() { return new Date().toISOString().slice(0,10); }
function monthStart() { const date = new Date(); return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2,"0")}-01`; }
function displayDate(value:string) { return new Date(`${value}T00:00:00`).toLocaleDateString("en-NA",{day:"2-digit",month:"short",year:"numeric"}); }
function typeBadge(type:FinanceEntry["entry_type"]):CSSProperties { return {...badge,background:type === "income" ? "#EAF4FF" : type === "payout" ? "#EEF6FF" : "#EAF4FF",color:type === "income" ? "#0D5598" : type === "payout" ? "#0D5598" : "#0D5598"}; }
function documentRow(label:string,value:string,large=false) { return `<div class="row${large ? " large" : ""}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`; }
function escapeHtml(value:string) { return value.replace(/[&<>"']/g,(character)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"})[character] ?? character); }
function csvCell(value:string) { return `"${value.replaceAll('"','""')}"`; }

const page:CSSProperties={minHeight:"calc(100vh - 116px)",background:"linear-gradient(135deg,#EEF5FB 0%,#FFFFFF 45%,#EDF6FF 100%)",padding:"18px",fontFamily:'Inter, "Segoe UI", Arial, sans-serif',color:"#15263A"};
const shell:CSSProperties={maxWidth:1580,margin:"0 auto"}; const header:CSSProperties={display:"flex",justifyContent:"space-between",gap:20,alignItems:"flex-end",marginBottom:14,flexWrap:"wrap"};
const eyebrow:CSSProperties={fontSize:10,fontWeight:900,letterSpacing:1.5,color:"#276C91",marginBottom:4}; const title:CSSProperties={fontSize:26,margin:0,color:"#132B42"}; const subtitle:CSSProperties={margin:"4px 0 0",color:"#667085",fontSize:13};
const accountForm: CSSProperties = { display: "flex", alignItems: "end", gap: 12, flexWrap: "wrap", padding: "12px 14px" };
const amountTd: CSSProperties = { padding: "8px 10px", textAlign: "right", whiteSpace: "nowrap" };
const propertySelect:CSSProperties={height:40,minWidth:250,border:"1px solid #B8C7D5",borderRadius:9,padding:"0 12px",background:"white",fontWeight:800,color:"#21384D"};
const headerControls:CSSProperties={display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}; const previewButton:CSSProperties={height:40,border:"1px solid #16729B",borderRadius:9,padding:"0 14px",background:"#EAF5FA",color:"#155B7A",fontWeight:850,cursor:"pointer"};
const summaryGrid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,marginBottom:12}; const metricCard:CSSProperties={padding:"11px 14px",border:"1px solid rgba(70,94,117,.13)",borderRadius:11,display:"flex",flexDirection:"column",gap:4}; const metricLabel:CSSProperties={fontSize:10,fontWeight:800,textTransform:"uppercase",letterSpacing:.6,color:"#667085"}; const metricValue:CSSProperties={fontSize:19};
const financeWorkspace:CSSProperties={display:"grid",gridTemplateColumns:"220px minmax(0,1fr)",gap:12,alignItems:"start"};
const financeSidebar:CSSProperties={position:"sticky",top:78,display:"flex",flexDirection:"column",gap:6,padding:8,border:"1px solid #D4E2EC",borderRadius:12,background:"#FFFFFF",boxShadow:"0 5px 18px rgba(13,79,145,.07)"};
const financeSidebarHeading:CSSProperties={padding:"8px 10px 5px",color:"#678097",fontSize:9,fontWeight:900,textTransform:"uppercase",letterSpacing:.8};
const financePageContent:CSSProperties={minWidth:0};
const reconciliationGrid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:10,marginBottom:10};
const tabButton:CSSProperties={width:"100%",minHeight:58,border:"1px solid #E0EAF1",borderRadius:8,padding:"9px 11px",background:"#F8FBFE",color:"#38566F",cursor:"pointer",display:"flex",flexDirection:"column",justifyContent:"center",gap:3,textAlign:"left",fontFamily:"inherit"};
const activeTabButton:CSSProperties={background:"linear-gradient(135deg,#123F69 0%,#0B5FA5 100%)",borderColor:"#0B5FA5",color:"white",boxShadow:"0 5px 15px rgba(13,79,145,.20)"};
const panel:CSSProperties={background:"rgba(255,255,255,.96)",border:"1px solid #DCE5ED",borderRadius:12,boxShadow:"0 8px 24px rgba(24,54,78,.07)",overflow:"hidden"}; const panelHeading:CSSProperties={padding:"13px 15px",display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid #E6ECF2"}; const panelTitle:CSSProperties={margin:0,fontSize:17,color:"#173E5C"}; const panelText:CSSProperties={margin:"3px 0 0",fontSize:12,color:"#667085"}; const countBadge:CSSProperties={fontSize:11,fontWeight:800,background:"#EDF4FA",color:"#276C91",padding:"5px 8px",borderRadius:99};
const batchHeader:CSSProperties={...panelHeading,alignItems:"flex-end",gap:15,flexWrap:"wrap"}; const batchNumberStyle:CSSProperties={fontSize:9,fontWeight:900,color:"#28759B",letterSpacing:1}; const batchActions:CSSProperties={display:"flex",gap:7,flexWrap:"wrap"};
const buttonBase:CSSProperties={height:35,borderRadius:7,padding:"0 12px",fontSize:11,fontWeight:850,cursor:"pointer"}; const secondaryButton:CSSProperties={...buttonBase,border:"1px solid #B8C7D5",background:"#F5F8FA",color:"#28465F"}; const clearButton:CSSProperties={...buttonBase,border:"1px solid #B8D3EA",background:"#F5F9FE",color:"#0D4F91"}; const processButton:CSSProperties={...buttonBase,border:0,background:"linear-gradient(135deg,#0B4E8A,#1268B3)",color:"white",padding:"0 17px"};
const batchTableWrap:CSSProperties={overflow:"auto",maxHeight:"34vh"}; const historyWrap:CSSProperties={overflow:"auto",maxHeight:"27vh"}; const table:CSSProperties={width:"100%",borderCollapse:"collapse",fontSize:12}; const th:CSSProperties={position:"sticky",top:0,zIndex:1,textAlign:"left",padding:"9px 8px",background:"#EAF0F5",color:"#526679",fontSize:9,fontWeight:900,textTransform:"uppercase",letterSpacing:.4,borderBottom:"1px solid #C9D5DF",whiteSpace:"nowrap"}; const wideTh:CSSProperties={...th,minWidth:190}; const amountTh:CSSProperties={...th,textAlign:"right"}; const actionTh:CSSProperties={...th,width:34}; const rowNumberHead:CSSProperties={...th,width:34,textAlign:"center"};
const td:CSSProperties={padding:"9px 10px",borderBottom:"1px solid #EDF1F4",verticalAlign:"middle"}; const batchTd:CSSProperties={padding:3,borderBottom:"1px solid #DDE5EC",borderRight:"1px solid #EDF1F4"}; const rowNumberCell:CSSProperties={...batchTd,textAlign:"center",background:"#F4F7F9",fontWeight:800,color:"#647789"}; const gridInput:CSSProperties={width:"100%",height:33,border:"1px solid transparent",borderRadius:4,padding:"0 7px",fontSize:11,color:"#1D3347",background:"#FFF"}; const moneyInput:CSSProperties={...gridInput,textAlign:"right",minWidth:88}; const removeButton:CSSProperties={width:26,height:26,border:0,borderRadius:5,background:"#EAF4FF",color:"#0D5598",fontSize:17,cursor:"pointer"};
const batchFooter:CSSProperties={display:"flex",justifyContent:"space-between",alignItems:"center",gap:15,padding:"10px 14px",background:"#F5F8FA",borderTop:"1px solid #DCE5ED",fontSize:10,color:"#647789"}; const batchTotalsStyle:CSSProperties={display:"flex",gap:20,color:"#40566B",flexWrap:"wrap"};
const stickySaveBar:CSSProperties={position:"sticky",bottom:10,zIndex:5,marginTop:10,padding:"10px 12px",border:"1px solid #AFCBE2",borderRadius:10,background:"rgba(255,255,255,.97)",boxShadow:"0 8px 24px rgba(13,79,145,.18)",display:"flex",alignItems:"center",justifyContent:"space-between",gap:14,flexWrap:"wrap",backdropFilter:"blur(8px)"}; const saveBarTitle:CSSProperties={display:"block",fontSize:12,color:"#123F69"}; const saveBarHint:CSSProperties={display:"block",fontSize:10,color:"#718397",marginTop:2};
const muted:CSSProperties={fontSize:10,color:"#8492A0",marginTop:2}; const badge:CSSProperties={display:"inline-block",borderRadius:99,padding:"3px 6px",fontSize:9,fontWeight:900,textTransform:"uppercase"}; const miniSelect:CSSProperties={border:"1px solid #C9D5DF",borderRadius:6,padding:"5px",background:"white",fontSize:11}; const emptyCell:CSSProperties={...td,textAlign:"center",padding:35,color:"#7D8D9B"};
const vatGrid:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12,padding:16}; const note:CSSProperties={margin:"0 16px 16px",padding:11,borderRadius:8,background:"#F5F9FE",color:"#0D4F91",fontSize:11}; const errorBox:CSSProperties={padding:"9px 12px",marginBottom:10,borderRadius:8,background:"#EAF4FF",color:"#0D5598",fontSize:12,fontWeight:700}; const successBox:CSSProperties={padding:"9px 12px",marginBottom:10,borderRadius:8,background:"#EAF4FF",color:"#0D5598",fontSize:12,fontWeight:700};
const statementHeader:CSSProperties={...panelHeading,alignItems:"flex-end",gap:16,flexWrap:"wrap"}; const dateControls:CSSProperties={display:"flex",gap:8,flexWrap:"wrap"}; const dateLabel:CSSProperties={display:"flex",flexDirection:"column",gap:3,fontSize:9,fontWeight:900,textTransform:"uppercase",color:"#60778C"}; const dateInput:CSSProperties={height:34,border:"1px solid #B8C7D5",borderRadius:7,padding:"0 8px",background:"white",color:"#173E5C",fontWeight:700};
const statementMetrics:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,padding:14}; const statementColumns:CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(300px,1fr))",gap:12,padding:"0 14px 14px"}; const statementBlock:CSSProperties={border:"1px solid #DCE5ED",borderRadius:10,overflow:"hidden"}; const statementBlockTitle:CSSProperties={margin:0,padding:"10px 12px",background:"#EAF3FB",color:"#144D7A",fontSize:14}; const statementRow:CSSProperties={display:"flex",justifyContent:"space-between",alignItems:"center",gap:15,padding:"10px 12px",borderTop:"1px solid #EDF1F4",fontSize:12,color:"#28465F"}; const statementTotalRow:CSSProperties={background:"#F5F9FD",borderTop:"2px solid #AFCBE2",color:"#123F69"}; const statementEmpty:CSSProperties={padding:22,textAlign:"center",color:"#7D8D9B",fontSize:12}; const profitRow:CSSProperties={margin:"0 14px 14px",padding:"14px 16px",borderRadius:10,background:"linear-gradient(135deg,#E7F2FC,#F5FAFF)",border:"1px solid #B9D4EA",display:"flex",justifyContent:"space-between",alignItems:"center",gap:15}; const profitLabel:CSSProperties={fontSize:12,fontWeight:900,letterSpacing:.6,color:"#123F69"}; const profitHint:CSSProperties={fontSize:10,color:"#6B8194",marginTop:2}; const profitValue:CSSProperties={fontSize:24};
