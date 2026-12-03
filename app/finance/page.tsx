"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { supabase } from "@/src/lib/supabase";
import { useConfirmWorkspaceProperty } from "@/src/components/PropertySwitchDialog";
import { scopeProperties, ALL_PROPERTIES_ID, getWorkspaceProperty } from "@/src/lib/propertyAccess";
import { openPrintPreview } from "@/src/lib/printPreview";

type Tab = "cashbook" | "reconciliation" | "vat" | "payouts" | "income-statement";
type EntryType = "income" | "expense" | "payout";
type Property = { id: string; name: string; vat_rate: number };
type FinanceEntry = {
  id: string; property_id: string; entry_date: string; entry_type: EntryType;
  category: string; description: string; payment_method: string; reference: string | null;
  amount: number; vat_amount: number; bank_status: "unmatched" | "matched" | "excluded";
  bank_reference: string | null;
};
type BatchRow = {
  id: string; entry_date: string; entry_type: EntryType; reference: string;
  description: string; category: string; payment_method: string; amount: string; vat_amount: string;
};
type Invoice = {
  id: string; property_id: string; invoice_number: string; invoice_date: string;
  status: "draft" | "issued" | "part_paid" | "paid" | "void";
  total_amount: number; vat_amount: number;
};

const tabs: { id: Tab; label: string; hint: string }[] = [
  { id: "cashbook", label: "Cashbook", hint: "Batch processing" },
  { id: "reconciliation", label: "Bank Reconciliation", hint: "Match bank activity" },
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

  const loadEntries = useCallback(async (selectedProperty: string) => {
    if (!selectedProperty) return;
    setLoading(true); setError("");
    const [entryResult, invoiceResult] = await Promise.all([
      supabase.from("finance_entries")
        .select("id,property_id,entry_date,entry_type,category,description,payment_method,reference,amount,vat_amount,bank_status,bank_reference")
        .eq("property_id", selectedProperty).order("entry_date", { ascending: false }).order("created_at", { ascending: false }),
      supabase.from("invoices")
        .select("id,property_id,invoice_number,invoice_date,status,total_amount,vat_amount")
        .eq("property_id", selectedProperty).neq("status", "void").neq("status", "draft")
        .order("invoice_date", { ascending: false }),
    ]);
    if (entryResult.error || invoiceResult.error) setError(entryResult.error?.message ?? invoiceResult.error?.message ?? "Unable to load finance data.");
    setEntries((entryResult.data as FinanceEntry[]) ?? []);
    setInvoices((invoiceResult.data as Invoice[]) ?? []); setLoading(false);
  }, []);

  useEffect(() => {
    async function initialise() {
      const { data, error: propertyError } = await supabase.from("properties")
        .select("id,name,vat_rate").eq("is_active", true).order("name");
      if (propertyError) { setError(propertyError.message); setLoading(false); return; }
      const rows = scopeProperties((data as Property[]) ?? []);
      setProperties(rows);
      const initial = getWorkspaceProperty(rows, false);
      setPropertyId(initial);
      if (!initial) { setLoading(false); return; }
      await restoreDraft(initial);
      await loadEntries(initial);
    }
    initialise();
  }, [loadEntries]);

  const periodEntries = useMemo(() => entries.filter((entry) =>
    entry.entry_date >= periodStart && entry.entry_date <= periodEnd), [entries, periodStart, periodEnd]);
  const filtered = useMemo(() => activeTab === "payouts"
    ? periodEntries.filter((entry) => entry.entry_type === "payout") : periodEntries, [activeTab, periodEntries]);
  const totals = useMemo(() => {
    const income = periodEntries.filter((e) => e.entry_type === "income").reduce((s, e) => s + Number(e.amount), 0);
    const expenses = periodEntries.filter((e) => e.entry_type !== "income").reduce((s, e) => s + Number(e.amount), 0);
    const outputVat = periodEntries.filter((e) => e.entry_type === "income").reduce((s, e) => s + Number(e.vat_amount), 0);
    const inputVat = periodEntries.filter((e) => e.entry_type !== "income").reduce((s, e) => s + Number(e.vat_amount), 0);
    return { income, expenses, balance: income - expenses, outputVat, inputVat, vatDue: outputVat - inputVat };
  }, [periodEntries]);
  const reconciliation = useMemo(() => {
    const matched = periodEntries.filter((entry) => entry.bank_status === "matched");
    const unmatched = periodEntries.filter((entry) => entry.bank_status === "unmatched");
    const excluded = periodEntries.filter((entry) => entry.bank_status === "excluded");
    const eligible = matched.length + unmatched.length;
    return {
      matched: matched.length,
      unmatched: unmatched.length,
      excluded: excluded.length,
      progress: eligible > 0 ? (matched.length / eligible) * 100 : 0,
    };
  }, [periodEntries]);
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
    const otherIncome = periodEntries.filter((entry) => entry.entry_type === "income")
      .reduce((sum, entry) => sum + Math.max(0, Number(entry.amount) - Number(entry.vat_amount)), 0);
    const expenseGroups = periodEntries.filter((entry) => entry.entry_type !== "income").reduce<Record<string, number>>((groups, entry) => {
      const category = entry.category.trim() || "Uncategorised";
      groups[category] = (groups[category] ?? 0) + Math.max(0, Number(entry.amount) - Number(entry.vat_amount));
      return groups;
    }, {});
    const expenses = Object.values(expenseGroups).reduce((sum, amount) => sum + amount, 0);
    const revenue = accommodationRevenue + otherIncome;
    const profit = revenue - expenses;
    return { accommodationRevenue, otherIncome, revenue, expenses, profit,
      margin: revenue > 0 ? (profit / revenue) * 100 : 0,
      expenseGroups: Object.entries(expenseGroups).sort((a, b) => b[1] - a[1]),
      invoiceCount: periodInvoices.length, entryCount: periodEntries.length };
  }, [periodEntries, invoices, periodStart, periodEnd]);

  useEffect(() => {
    function protectUnsavedBatch(event: BeforeUnloadEvent) {
      if ((!hasActiveBatchRows || draftSaved) && unsavedBatches.current.size === 0) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectUnsavedBatch);
    return () => window.removeEventListener("beforeunload", protectUnsavedBatch);
  }, [draftSaved, hasActiveBatchRows]);

  async function restoreDraft(selectedProperty: string) {
    const unsaved = unsavedBatches.current.get(selectedProperty);
    if (unsaved) {
      unsavedBatches.current.delete(selectedProperty);
      setBatchRows(unsaved);
      setDraftSaved(false);
      return;
    }
    const { data, error: draftError } = await supabase.from("finance_batch_drafts").select("rows").eq("property_id", selectedProperty).maybeSingle();
    if (!draftError && Array.isArray(data?.rows) && data.rows.length > 0) {
      setBatchRows(data.rows as BatchRow[]); setDraftSaved(true); return;
    }
    try {
      const saved = localStorage.getItem(`netpos_finance_batch_${selectedProperty}`);
      setBatchRows(saved ? JSON.parse(saved) as BatchRow[] : createRows());
      setDraftSaved(Boolean(saved));
    }
    catch { setBatchRows(createRows()); setDraftSaved(false); }
  }
  async function changeProperty(next: string) {
    if (loading || processing || !(await confirmWorkspaceProperty(propertyId || ALL_PROPERTIES_ID, next, properties))) return;
    if (propertyId && hasActiveBatchRows && !draftSaved) {
      unsavedBatches.current.set(propertyId, batchRows);
    }
    setLoading(true);
    setPropertyId(next);
    setEntries([]);
    setInvoices([]);
    setMessage("");
    await restoreDraft(next);
    await loadEntries(next);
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
    if (!propertyId) { setError("Select a property before saving the batch."); return; }
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) { setError("Your session has expired. Sign in again before saving this batch."); return; }
    const { error: saveError } = await supabase.from("finance_batch_drafts").upsert({
      property_id: propertyId, rows: batchRows, created_by: auth.user.id, updated_at: new Date().toISOString(),
    }, { onConflict: "property_id" });
    if (saveError) {
      localStorage.setItem(`netpos_finance_batch_${propertyId}`, JSON.stringify(batchRows));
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
    if (!propertyId || activeRows.length === 0) { setError("Enter at least one transaction before processing."); return; }
    const invalid = activeRows.find((row) => !row.entry_date || !row.category.trim() || !row.description.trim()
      || Number(row.amount) <= 0 || Number(row.vat_amount || 0) < 0 || Number(row.vat_amount || 0) > Number(row.amount));
    if (invalid) { setError("Complete every used row. Amount must be above zero and VAT cannot exceed the amount."); return; }
    if (!window.confirm(`Process ${activeRows.length} cashbook transaction${activeRows.length === 1 ? "" : "s"}? Posted transactions become part of the live cashbook.`)) return;
    setProcessing(true); setError(""); setMessage("");
    const { data: auth } = await supabase.auth.getUser();
    const { error: insertError } = await supabase.from("finance_entries").insert(activeRows.map((row) => ({
      property_id: propertyId, entry_date: row.entry_date, entry_type: row.entry_type,
      category: row.category.trim(), description: row.description.trim(), payment_method: row.payment_method,
      reference: row.reference.trim() || null, amount: Number(row.amount), vat_amount: Number(row.vat_amount || 0),
      created_by: auth.user?.id ?? null,
    })));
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
  async function setBankStatus(entry: FinanceEntry, status: FinanceEntry["bank_status"]) {
    const bankReference = status === "matched" ? window.prompt("Bank statement reference", entry.bank_reference ?? entry.reference ?? "") : null;
    if (status === "matched" && bankReference === null) return;
    const { error: updateError } = await supabase.from("finance_entries")
      .update({ bank_status: status, bank_reference: bankReference || null }).eq("id", entry.id);
    if (updateError) setError(updateError.message); else await loadEntries(propertyId);
  }

  function previewFinanceReport() {
    const propertyName = properties.find((property) => property.id === propertyId)?.name ?? "Property";
    const reportTitle = activeTab === "vat" ? "VAT REPORT" : activeTab === "payouts" ? "PAYOUTS REPORT"
      : activeTab === "reconciliation" ? "BANK RECONCILIATION" : activeTab === "income-statement" ? "MANAGEMENT INCOME STATEMENT" : "CASHBOOK REPORT";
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
    const reportEntries = activeTab === "payouts" ? filtered : periodEntries;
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
      <div style={headerControls}><select value={propertyId} onChange={(e) => changeProperty(e.target.value)} style={propertySelect} aria-label="Property" disabled={loading || processing}>
        {!propertyId && <option value="" disabled>Select property</option>}
        {properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}</select>
        <label style={dateLabel}>From<input type="date" value={periodStart} max={periodEnd} onChange={(event) => setPeriodStart(event.target.value)} style={dateInput} /></label>
        <label style={dateLabel}>To<input type="date" value={periodEnd} min={periodStart} onChange={(event) => setPeriodEnd(event.target.value)} style={dateInput} /></label>
        <button style={previewButton} onClick={previewFinanceReport} disabled={!propertyId || loading}>PDF Preview</button></div>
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

      {loading ? <div role="status">Loading finance data…</div> : !propertyId ? (
        <div style={panel}>{error || "Select a property to open Finance."}</div>
      ) : <div style={financePageContent}>
        <div style={summaryGrid}><Metric label="Income" value={money(totals.income)} tone="green" />
          <Metric label="Expenses & Payouts" value={money(totals.expenses)} tone="red" />
          <Metric label="Net Cashbook" value={money(totals.balance)} tone={totals.balance >= 0 ? "blue" : "red"} />
          <Metric label="VAT Payable" value={money(totals.vatDue)} tone="silver" /></div>
        {error && <div style={errorBox}>{error}</div>}{message && <div style={successBox}>{message}</div>}

        {activeTab === "cashbook" && <>
      <section style={panel}><div style={batchHeader}><div><div style={batchNumberStyle}>BATCH {batchNumber}</div>
        <h2 style={panelTitle}>Cashbook Batch Entry</h2><p style={panelText}>Capture several transactions, save the draft, then process the completed batch.</p></div>
        <div style={batchActions}><button style={secondaryButton} onClick={addBatchRow}>+ Add Row</button>
          <button style={secondaryButton} onClick={saveBatchDraft}>Save Batch</button>
          <button style={clearButton} onClick={clearBatch}>Clear</button>
          <button style={processButton} onClick={processBatch} disabled={processing}>{processing ? "Processing..." : "Process Batch"}</button></div></div>
        <div style={batchTableWrap}><table style={{ ...table, minWidth: 1120 }}><thead><tr>
          <th style={rowNumberHead}>#</th><th style={th}>Date</th><th style={th}>Type</th><th style={th}>Reference</th><th style={wideTh}>Description</th>
          <th style={th}>Account / Category</th><th style={th}>Method</th><th style={amountTh}>Amount</th><th style={amountTh}>VAT</th><th style={actionTh}> </th>
        </tr></thead><tbody>{batchRows.map((row, index) => <tr key={row.id}>
          <td style={rowNumberCell}>{index + 1}</td>
          <td style={batchTd}><input type="date" value={row.entry_date} onChange={(e) => updateRow(row.id, "entry_date", e.target.value)} style={gridInput} /></td>
          <td style={batchTd}><select value={row.entry_type} onChange={(e) => updateRow(row.id, "entry_type", e.target.value)} style={gridInput}><option value="income">Income</option><option value="expense">Expense</option><option value="payout">Payout</option></select></td>
          <td style={batchTd}><input value={row.reference} onChange={(e) => updateRow(row.id, "reference", e.target.value)} placeholder="Reference" style={gridInput} /></td>
          <td style={batchTd}><input value={row.description} onChange={(e) => updateRow(row.id, "description", e.target.value)} placeholder="Transaction description" style={gridInput} /></td>
          <td style={batchTd}><input value={row.category} list="finance-account-categories" onChange={(e) => updateRow(row.id, "category", e.target.value)} placeholder="Select account" style={gridInput} /></td>
          <td style={batchTd}><select value={row.payment_method} onChange={(e) => updateRow(row.id, "payment_method", e.target.value)} style={gridInput}><option value="cash">Cash</option><option value="card">Card</option><option value="eft">EFT</option><option value="account">Account</option></select></td>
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
          <button style={processButton} onClick={processBatch} disabled={processing}>{processing ? "Processing..." : "Process Batch"}</button></div>
      </div>
      <HistoryPanel title="Posted Cashbook Entries" description="Processed transactions for the selected period." entries={periodEntries} loading={loading} />
    </>}

        {activeTab === "vat" && <section style={panel}><div style={panelHeading}><div><h2 style={panelTitle}>VAT Summary</h2><p style={panelText}>Based on processed cashbook entries.</p></div></div>
      <div style={vatGrid}><Metric label="Output VAT collected" value={money(totals.outputVat)} tone="blue" /><Metric label="Input VAT paid" value={money(totals.inputVat)} tone="green" />
        <Metric label="VAT payable / (credit)" value={money(totals.vatDue)} tone={totals.vatDue >= 0 ? "red" : "green"} /></div>
      <p style={note}>Management summary only. Confirm tax periods and supporting invoices before filing a VAT return.</p></section>}

        {activeTab === "reconciliation" && <div style={reconciliationGrid}>
          <Metric label="Matched" value={`${reconciliation.matched} entries`} tone="green" />
          <Metric label="Unmatched" value={`${reconciliation.unmatched} entries`} tone={reconciliation.unmatched > 0 ? "red" : "blue"} />
          <Metric label="Excluded" value={`${reconciliation.excluded} entries`} tone="silver" />
          <Metric label="Reconciled" value={`${reconciliation.progress.toFixed(0)}%`} tone="blue" />
        </div>}

        {(activeTab === "reconciliation" || activeTab === "payouts") && <HistoryPanel title={activeTab === "reconciliation" ? "Bank Reconciliation" : "Payouts"}
      description={activeTab === "reconciliation" ? "Review entries and link them to the bank statement." : "Processed cash payouts for this property."}
      entries={filtered} loading={loading} reconciliation={activeTab === "reconciliation"} onBankStatus={setBankStatus} />}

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

function HistoryPanel({ title, description, entries, loading, reconciliation = false, onBankStatus }:{ title:string; description:string; entries:FinanceEntry[]; loading:boolean; reconciliation?:boolean; onBankStatus?:(entry:FinanceEntry,status:FinanceEntry["bank_status"])=>void }) {
  return <section style={{ ...panel, marginTop: 12 }}><div style={panelHeading}><div><h2 style={panelTitle}>{title}</h2><p style={panelText}>{description}</p></div><span style={countBadge}>{entries.length} entries</span></div>
    <div style={historyWrap}><table style={table}><thead><tr><th style={th}>Date</th><th style={th}>Type</th><th style={th}>Description</th><th style={th}>Method</th><th style={th}>Reference</th><th style={th}>VAT</th><th style={amountTh}>Amount</th>{reconciliation && <th style={th}>Bank status</th>}</tr></thead>
      <tbody>{loading ? <tr><td colSpan={8} style={emptyCell}>Loading finance entries...</td></tr> : entries.length === 0 ? <tr><td colSpan={8} style={emptyCell}>No processed entries for this property.</td></tr> : entries.map((entry) => <tr key={entry.id}>
        <td style={td}>{displayDate(entry.entry_date)}</td><td style={td}><span style={typeBadge(entry.entry_type)}>{entry.entry_type}</span></td>
        <td style={td}><strong>{entry.description}</strong><div style={muted}>{entry.category}</div></td><td style={td}>{entry.payment_method.toUpperCase()}</td>
        <td style={td}>{entry.reference || "—"}</td><td style={td}>{money(entry.vat_amount)}</td><td style={{ ...td, textAlign:"right", fontWeight:800, color:entry.entry_type === "income" ? "#0D5598" : "#0D5598" }}>{entry.entry_type === "income" ? "+" : "−"}{money(entry.amount)}</td>
        {reconciliation && <td style={td}><select value={entry.bank_status} onChange={(e) => onBankStatus?.(entry, e.target.value as FinanceEntry["bank_status"])} style={miniSelect}><option value="unmatched">Unmatched</option><option value="matched">Matched</option><option value="excluded">Excluded</option></select>{entry.bank_reference && <div style={muted}>{entry.bank_reference}</div>}</td>}
      </tr>)}</tbody></table></div></section>;
}
function Metric({label,value,tone}:{label:string;value:string;tone:"green"|"red"|"blue"|"silver"}) { const colors={green:["#EAF4FF","#0D5598"],red:["#EAF4FF","#0D5598"],blue:["#EAF3FF","#175CD3"],silver:["#F1F4F7","#344054"]}; return <div style={{...metricCard,background:colors[tone][0]}}><span style={metricLabel}>{label}</span><strong style={{...metricValue,color:colors[tone][1]}}>{value}</strong></div>; }
function money(value:number) { return new Intl.NumberFormat("en-NA",{style:"currency",currency:"NAD",minimumFractionDigits:2}).format(Number(value)||0).replace("NAD","N$"); }
function today() { return new Date().toISOString().slice(0,10); }
function monthStart() { const date = new Date(); return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2,"0")}-01`; }
function displayDate(value:string) { return new Date(`${value}T00:00:00`).toLocaleDateString("en-NA",{day:"2-digit",month:"short",year:"numeric"}); }
function typeBadge(type:EntryType):CSSProperties { return {...badge,background:type === "income" ? "#EAF4FF" : type === "payout" ? "#EEF6FF" : "#EAF4FF",color:type === "income" ? "#0D5598" : type === "payout" ? "#0D5598" : "#0D5598"}; }
function documentRow(label:string,value:string,large=false) { return `<div class="row${large ? " large" : ""}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`; }
function escapeHtml(value:string) { return value.replace(/[&<>"']/g,(character)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"})[character] ?? character); }
function csvCell(value:string) { return `"${value.replaceAll('"','""')}"`; }

const page:CSSProperties={minHeight:"calc(100vh - 116px)",background:"linear-gradient(135deg,#EEF5FB 0%,#FFFFFF 45%,#EDF6FF 100%)",padding:"18px",fontFamily:'Inter, "Segoe UI", Arial, sans-serif',color:"#15263A"};
const shell:CSSProperties={maxWidth:1580,margin:"0 auto"}; const header:CSSProperties={display:"flex",justifyContent:"space-between",gap:20,alignItems:"flex-end",marginBottom:14,flexWrap:"wrap"};
const eyebrow:CSSProperties={fontSize:10,fontWeight:900,letterSpacing:1.5,color:"#276C91",marginBottom:4}; const title:CSSProperties={fontSize:26,margin:0,color:"#132B42"}; const subtitle:CSSProperties={margin:"4px 0 0",color:"#667085",fontSize:13};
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
