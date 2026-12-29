"use client";

import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/src/lib/supabase";
import { ALL_PROPERTIES_ID, getWorkspaceProperty, scopeProperties } from "@/src/lib/propertyAccess";
import { useConfirmWorkspaceProperty } from "@/src/components/PropertySwitchDialog";
import { openHtmlDocumentPreview } from "@/src/lib/printPreview";
import { getQuotationRooms, hasDuplicateRooms, quotationTotals, type QuoteRoomLine } from "@/src/lib/quotationRooms";

type Property = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  vat_number: string | null;
  vat_rate: number | null;
  town: string | null;
  address_line_1: string | null;
  address_line_2: string | null;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  bank_branch_code: string | null;
  payment_reference_instruction: string | null;
  invoice_terms: string | null;
};

type Guest = {
  id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  company_id: string | null;
};

type Company = {
  id: string;
  name: string;
};

type RoomType = {
  id: string;
  is_active: boolean;
  name: string;
  base_rate: number | null;
};

type StandardRate = {
  rate_plan_id: string;
  rate_plans: { code: string };
  room_type_id: string;
  nightly_rate: number;
  single_occupancy_rate: number | null;
  double_occupancy_rate: number | null;
  extra_adult_rate: number | null;
  extra_child_rate: number | null;
};

type Room = {
  id: string;
  room_number: string;
  room_name: string | null;
  room_type_id: string;
  operational_status: string;
};

type Quotation = {
  id: string;
  quotation_number: string;
  property_id: string;
  guest_id: string;
  company_id: string | null;
  room_type_id: string;
  room_id: string | null;
  rate_plan_id: string | null;
  rate_plans?: { name: string } | null;
  arrival_date: string;
  departure_date: string;
  adults: number;
  children: number;
  nightly_rate: number;
  discount_amount: number;
  vat_rate: number;
  subtotal: number;
  vat_amount: number;
  total_amount: number;
  valid_until: string;
  status: string;
  notes: string | null;
  created_at: string;
  room_lines?: QuoteRoomLine[] | null;
};

type Staff = {
  role: "owner" | "manager" | "reception" | "housekeeping";
  property_id: string | null;
};

const ACTIVE_QUOTE_STATUSES = [
  "draft",
  "sent",
  "accepted",
];

export default function QuotationsPage() {
  const confirmWorkspaceProperty = useConfirmWorkspaceProperty();
  const router = useRouter();

  const [properties, setProperties] = useState<Property[]>([]);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [standardRates, setStandardRates] = useState<StandardRate[]>([]);
  const [roomTypes, setRoomTypes] = useState<RoomType[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [quotes, setQuotes] = useState<Quotation[]>([]);

  const [staff, setStaff] = useState<Staff | null>(null);
  const [propertyId, setPropertyId] = useState("");
  const [guestId, setGuestId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [roomLines, setRoomLines] = useState<QuoteRoomLine[]>([]);
  const [roomDataPropertyId, setRoomDataPropertyId] = useState("");
  const [arrivalDate, setArrivalDate] = useState(today());
  const [departureDate, setDepartureDate] = useState(addDays(today(), 1));
  const [discountAmount, setDiscountAmount] = useState(0);
  const [validUntil, setValidUntil] = useState(addDays(today(), 7));
  const [notes, setNotes] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [editingQuoteId, setEditingQuoteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const selectedProperty = properties.find((x) => x.id === propertyId);
  const nights = Math.max(1, differenceInDays(arrivalDate, departureDate));
  const vatRate = Number(selectedProperty?.vat_rate ?? 15);
  const totals = quotationTotals(roomLines, nights, discountAmount, vatRate);
  const grossBeforeDiscount = totals.gross;
  const subtotal = totals.total;
  const vatAmount = totals.vat;

  const filteredQuotes = useMemo(() => {
    const needle = search.trim().toLowerCase();

    return quotes.filter((quote) => {
      if (
        statusFilter !== "all" &&
        quote.status !== statusFilter
      ) {
        return false;
      }

      if (!needle) return true;

      const guest = guests.find((g) => g.id === quote.guest_id);
      const company = companies.find((c) => c.id === quote.company_id);
      const quotedRooms = getQuotationRooms(quote);
      const roomNames = quotedRooms.map((line) => [
        line.room_type_name ?? roomTypes.find((r) => r.id === line.room_type_id)?.name,
        line.room_label ?? rooms.find((r) => r.id === line.room_id)?.room_number,
      ].join(" ")).join(" ");

      const haystack = [
        quote.quotation_number,
        guest ? `${guest.first_name} ${guest.last_name}` : "",
        company?.name ?? "",
        roomNames,
        quote.status,
      ]
        .join(" ")
        .toLowerCase();

      return haystack.includes(needle);
    });
  }, [
    quotes,
    guests,
    companies,
    roomTypes,
    rooms,
    search,
    statusFilter,
  ]);

  useEffect(() => {
    const raw = sessionStorage.getItem("netpos_staff");
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Staff;
        setStaff(parsed);
      } catch {
        setStaff(null);
      }
    }

    loadBaseData();
  }, []);

  useEffect(() => {
    if (!propertyId) {
      setStandardRates([]);
      setRoomTypes([]);
      setRooms([]);
      return;
    }

    loadPropertyData(propertyId);
    loadQuotes(propertyId);
  }, [propertyId]);

  async function loadBaseData() {
    setLoading(true);
    setError("");

    const [
      propertyResult,
      guestResult,
      companyResult,
    ] = await Promise.all([
      supabase
        .from("properties")
        .select(`
          id,
          name,
          phone,
          email,
          vat_number,
          vat_rate,
          town,
          address_line_1,
          address_line_2,
          bank_name,
          bank_account_name,
          bank_account_number,
          bank_branch_code,
          payment_reference_instruction,
          invoice_terms
        `)
        .eq("is_active", true)
        .order("name"),
      supabase
        .from("guests")
        .select(`
          id,
          first_name,
          last_name,
          phone,
          email,
          company_id
        `)
        .order("last_name"),
      supabase
        .from("companies")
        .select("id,name")
        .eq("is_active", true)
        .order("name"),
    ]);

    if (propertyResult.error) {
      setError(propertyResult.error.message);
      setLoading(false);
      return;
    }

    if (guestResult.error) {
      setError(guestResult.error.message);
      setLoading(false);
      return;
    }

    if (companyResult.error) {
      setError(companyResult.error.message);
      setLoading(false);
      return;
    }

    const propertyRows = scopeProperties((propertyResult.data ?? []) as Property[]);

    setProperties(propertyRows);
    setGuests((guestResult.data ?? []) as Guest[]);
    setCompanies((companyResult.data ?? []) as Company[]);

    setPropertyId(getWorkspaceProperty(propertyRows, false));
    setLoading(false);
  }

  async function loadPropertyData(id: string) {
    setRoomDataPropertyId("");
    const [typeResult, roomResult, rateResult] = await Promise.all([
      supabase
        .from("room_types")
        .select("id,name,base_rate,is_active")
        .eq("property_id", id)
        .order("name"),
      supabase
        .from("rooms")
        .select(`
          id,
          room_number,
          room_name,
          room_type_id,
          operational_status
        `)
        .eq("property_id", id)
        .eq("operational_status", "active")
        .order("room_number"),
      supabase
        .from("room_rates")
        .select("room_type_id,rate_plan_id,nightly_rate,single_occupancy_rate,double_occupancy_rate,extra_adult_rate,extra_child_rate,rate_plans!inner(code)")
        .eq("property_id", id)
        .eq("is_active", true)
        .eq("rate_plans.is_active", true)
        .in("rate_plans.code", ["STANDARD", "WITH_BREAKFAST"])
        .is("rate_date", null)
        .order("created_at", { ascending: false })
        .order("id"),
    ]);

    if (typeResult.error) {
      setError(typeResult.error.message);
      return;
    }

    if (roomResult.error) {
      setError(roomResult.error.message);
      return;
    }

    if (rateResult.error) {
      setError(rateResult.error.message);
    }

    setStandardRates((rateResult.data ?? []) as unknown as StandardRate[]);
    const typeRows = (typeResult.data ?? []) as RoomType[];
    const roomRows = (roomResult.data ?? []) as Room[];

    setRoomTypes(typeRows);
    setRooms(roomRows);
    setRoomDataPropertyId(id);
  }

  async function loadQuotes(id: string) {
    const { data, error: quoteError } = await supabase
      .from("quotations")
      .select(`
        id,
        quotation_number,
        property_id,
        guest_id,
        company_id,
        room_type_id,
        room_id,
        rate_plan_id,
        rate_plans(name),
        arrival_date,
        departure_date,
        adults,
        children,
        nightly_rate,
        discount_amount,
        vat_rate,
        subtotal,
        vat_amount,
        total_amount,
        valid_until,
        status,
        notes,
        created_at,
        room_lines
      `)
      .eq("property_id", id)
      .order("created_at", { ascending: false });

    if (quoteError) {
      setError(quoteError.message);
      return;
    }

    setQuotes((data ?? []) as unknown as Quotation[]);
  }

  function chooseRate(typeId: string, breakfast: boolean) {
    return standardRates.find((row) => row.room_type_id === typeId &&
      row.rate_plans.code === (breakfast ? "WITH_BREAKFAST" : "STANDARD"));
  }

  function suggestedRate(typeId: string, adultCount: number, childCount: number, breakfast = false) {
    const rate = chooseRate(typeId, breakfast);
    const baseRate = Number(roomTypes.find((type) => type.id === typeId)?.base_rate ?? 0);
    if (!rate) return baseRate;

    const hasMealOptions = Boolean(chooseRate(typeId, true));
    const occupancyRate = adultCount + (hasMealOptions ? childCount : 0) > 1
      ? rate.double_occupancy_rate
      : rate.single_occupancy_rate;

    return Number(occupancyRate || rate.nightly_rate || baseRate)
      + Math.max(adultCount - 2, 0) * Number(rate.extra_adult_rate ?? 0)
      + (hasMealOptions ? 0 : childCount) * Number(rate.extra_child_rate ?? 0);
  }

  function makeRoomLine(existing: QuoteRoomLine[]): QuoteRoomLine {
    const type = roomTypes.find((row) => row.is_active);
    const room = rooms.find((row) => row.room_type_id === type?.id &&
      !existing.some((line) => line.room_id === row.id));
    return {
      room_type_id: type?.id ?? "",
      room_id: room?.id ?? null,
      rate_plan_id: type ? chooseRate(type.id, false)?.rate_plan_id ?? null : null,
      adults: 1,
      children: 0,
      nightly_rate: type ? suggestedRate(type.id, 1, 0) : 0,
      meal_label: "Room Only",
    };
  }

  function isBreakfast(line: QuoteRoomLine) {
    return Boolean(line.rate_plan_id &&
      chooseRate(line.room_type_id, true)?.rate_plan_id === line.rate_plan_id);
  }

  function updateRoomLine(index: number, patch: Partial<QuoteRoomLine>) {
    setRoomLines((current) => current.map((line, i) => i === index ? { ...line, ...patch } : line));
  }

  function changeRoomType(index: number, typeId: string) {
    const line = roomLines[index];
    const available = rooms.find((room) => room.room_type_id === typeId &&
      !roomLines.some((other, i) => i !== index && other.room_id === room.id));
    updateRoomLine(index, {
      room_type_id: typeId, room_id: available?.id ?? null,
      rate_plan_id: chooseRate(typeId, false)?.rate_plan_id ?? null,
      nightly_rate: suggestedRate(typeId, line.adults, line.children),
      meal_label: "Room Only", room_type_name: undefined, room_label: undefined,
    });
  }

  function changeOccupancy(index: number, adultCount: number, childCount: number) {
    const line = roomLines[index];
    const patch: Partial<QuoteRoomLine> = { adults: adultCount, children: childCount };
    if (standardRates.some((rate) => rate.room_type_id === line.room_type_id)) {
      patch.nightly_rate = suggestedRate(line.room_type_id, adultCount, childCount, isBreakfast(line));
    }
    updateRoomLine(index, patch);
  }

  function changeMeal(index: number, breakfast: boolean) {
    const line = roomLines[index];
    updateRoomLine(index, {
      rate_plan_id: chooseRate(line.room_type_id, breakfast)?.rate_plan_id ?? null,
      nightly_rate: suggestedRate(line.room_type_id, line.adults, line.children, breakfast),
      meal_label: breakfast ? "With Breakfast" : "Room Only",
    });
  }

  function openNewQuote() {
    setMessage("");
    setError("");
    setGuestId("");
    setCompanyId("");
    setArrivalDate(today());
    setDepartureDate(addDays(today(), 1));
    setRoomLines([makeRoomLine([])]);
    setDiscountAmount(0);
    setValidUntil(addDays(today(), 7));
    setNotes("");
    setEditingQuoteId(null);
    setShowForm(true);
  }

  function openEditQuote(quote: Quotation) {
    setMessage("");
    setError("");
    setEditingQuoteId(quote.id);
    setGuestId(quote.guest_id);
    setCompanyId(quote.company_id ?? "");
    setRoomLines(getQuotationRooms(quote));
    setArrivalDate(quote.arrival_date);
    setDepartureDate(quote.departure_date);
    setDiscountAmount(Number(quote.discount_amount));
    setValidUntil(quote.valid_until);
    setNotes(quote.notes ?? "");
    setShowForm(true);
  }

  async function saveQuote() {
    setError("");
    setMessage("");

    if (!propertyId || roomDataPropertyId !== propertyId) {
      setError("Wait for the selected property room data to load.");
      return;
    }

    if (!guestId) {
      setError("Select a guest / customer.");
      return;
    }
    if (!arrivalDate || !departureDate || departureDate <= arrivalDate) {
      setError("Departure must be after arrival.");
      return;
    }
    if (!roomLines.length) {
      setError("Add at least one room.");
      return;
    }
    if (hasDuplicateRooms(roomLines)) {
      setError("A physical room can only appear once on a quotation.");
      return;
    }
    for (const [index, line] of roomLines.entries()) {
      const type = roomTypes.find((row) => row.id === line.room_type_id);
      if (!type || (!type.is_active && !editingQuoteId)) {
        setError("Room " + (index + 1) + ": select a valid room type.");
        return;
      }
      if (line.room_id && !rooms.some((room) => room.id === line.room_id && room.room_type_id === line.room_type_id)) {
        setError("Room " + (index + 1) + ": select a physical room of the chosen type, or allocate later.");
        return;
      }
      if (!Number.isInteger(line.adults) || line.adults < 1 ||
          !Number.isInteger(line.children) || line.children < 0 ||
          !Number.isFinite(line.nightly_rate) || line.nightly_rate <= 0) {
        setError("Room " + (index + 1) + ": enter valid guest counts and a nightly rate above zero.");
        return;
      }
      if (chooseRate(line.room_type_id, true) && line.adults + line.children > 2) {
        setError("Room " + (index + 1) + ": this room rate supports up to two guests.");
        return;
      }
    }
    if (!Number.isFinite(discountAmount) || discountAmount < 0 || discountAmount > grossBeforeDiscount) {
      setError("Discount must be between zero and the combined accommodation amount.");
      return;
    }
    const storedLines = roomLines.map((line) => ({
      ...line,
      nightly_rate: Math.round(line.nightly_rate * 100) / 100,
      room_type_name: roomTypes.find((type) => type.id === line.room_type_id)?.name ?? line.room_type_name ?? "Room",
      room_label: rooms.find((room) => room.id === line.room_id)?.room_number,
      meal_label: line.meal_label ?? (isBreakfast(line) ? "With Breakfast" : "Room Only"),
    }));
    const firstRoom = storedLines[0];

    // Open immediately from the click event so browsers do not block the
    // quotation preview while the database request is in progress.
    const previewWindow = window.open(
      "",
      "_blank",
      "width=1120,height=900"
    );

    if (previewWindow) {
      previewWindow.document.write(
        "<!doctype html><title>Creating quotation...</title><body style='font-family:Arial,sans-serif;padding:40px;color:#123a59'>Preparing your quotation...</body>"
      );
      previewWindow.document.close();
    }

    setSaving(true);

    const quotePayload = {
        property_id: propertyId,
        guest_id: guestId,
        company_id: companyId || null,
        room_type_id: firstRoom.room_type_id,
        room_id: storedLines.length === 1 ? firstRoom.room_id : null,
        rate_plan_id: storedLines.length === 1 ? firstRoom.rate_plan_id : null,
        room_lines: storedLines,
        arrival_date: arrivalDate,
        departure_date: departureDate,
        adults: totals.adults,
        children: totals.children,
        nightly_rate: totals.nightlyRate,
        discount_amount: totals.discount,
        vat_rate: vatRate,
        subtotal,
        vat_amount: vatAmount,
        total_amount: subtotal,
        valid_until: validUntil,
        notes: notes.trim() || null,
      };

    const saveRequest = editingQuoteId
      ? supabase
          .from("quotations")
          .update(quotePayload)
          .eq("id", editingQuoteId)
          .eq("property_id", propertyId)
          .neq("status", "converted")
      : supabase
          .from("quotations")
          .insert({ ...quotePayload, status: "draft" });

    const { data, error: insertError } = await saveRequest
      .select(`
        id,
        quotation_number,
        property_id,
        guest_id,
        company_id,
        room_type_id,
        room_id,
        rate_plan_id,
        rate_plans(name),
        arrival_date,
        departure_date,
        adults,
        children,
        nightly_rate,
        discount_amount,
        vat_rate,
        subtotal,
        vat_amount,
        total_amount,
        valid_until,
        status,
        notes,
        created_at,
        room_lines
      `)
      .single();

    setSaving(false);

    if (insertError) {
      previewWindow?.close();
      setError(insertError.message);
      return;
    }

    const createdQuote = data as unknown as Quotation;
    setShowForm(false);
    setMessage(
      `Quotation ${createdQuote.quotation_number} ${editingQuoteId ? "updated" : "created"}.`
    );
    setEditingQuoteId(null);
    printQuote(createdQuote, previewWindow);
    await loadQuotes(propertyId);
  }

  async function updateStatus(
    quote: Quotation,
    status: string
  ) {
    setError("");
    setMessage("");

    const { error: updateError } = await supabase
      .from("quotations")
      .update({
        status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", quote.id);

    if (updateError) {
      setError(updateError.message);
      return;
    }

    setMessage(
      `${quote.quotation_number} marked ${status.replace("_", " ")}.`
    );

    await loadQuotes(propertyId);
  }

  function startReservation(quote: Quotation) {
    if (getQuotationRooms(quote).length > 1) {
      setError("This quotation has multiple rooms. Create individual reservations for the listed rooms; group conversion is not yet supported.");
      return;
    }
    const params = new URLSearchParams();

    params.set("quoteId", quote.id);
    params.set("propertyId", quote.property_id);
    params.set("guestId", quote.guest_id);
    params.set("roomTypeId", quote.room_type_id);

    if (quote.room_id) {
      params.set("roomId", quote.room_id);
    }

    params.set("arrivalDate", quote.arrival_date);
    params.set("departureDate", quote.departure_date);
    params.set("adults", String(quote.adults));
    params.set("children", String(quote.children));
    params.set("nightlyRate", String(quote.nightly_rate));

    sessionStorage.setItem(
      "netpos_quote_to_convert",
      JSON.stringify(quote)
    );

    router.push(`/quotations/${quote.id}/convert`);
  }

  function printQuote(
    quote: Quotation,
    targetWindow?: Window | null
  ) {
    const property = properties.find(
      (x) => x.id === quote.property_id
    );

    const guest = guests.find(
      (x) => x.id === quote.guest_id
    );

    const company = companies.find(
      (x) => x.id === quote.company_id
    );

    const quotedRooms = getQuotationRooms(quote);

    const quoteNights = Math.max(
      1,
      differenceInDays(
        quote.arrival_date,
        quote.departure_date
      )
    );

    const guestName = guest
      ? `${guest.first_name} ${guest.last_name}`
      : "Guest";

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>${escapeHtml(quote.quotation_number)}</title>
        <style>
          body {
            font-family: Arial, sans-serif;
            color: #18324c;
            margin: 0;
            padding: 35px;
          }
          .header {
            background: #0d4e94;
            color: white;
            padding: 22px;
            border-radius: 10px;
            display: flex;
            justify-content: space-between;
          }
          h1, h2, p { margin-top: 0; }
          .muted { color: #6d7f91; }
          .grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 18px;
            margin-top: 24px;
          }
          .box {
            border: 1px solid #d7e2ec;
            border-radius: 8px;
            padding: 14px;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 22px;
          }
          th, td {
            padding: 11px;
            border-bottom: 1px solid #dce5ed;
            text-align: left;
          }
          th {
            background: #f3f7fb;
            color: #0d3f7a;
          }
          .right { text-align: right; }
          .total {
            font-size: 22px;
            font-weight: 800;
            color: #0d4e94;
          }
          .footer {
            margin-top: 30px;
            padding-top: 15px;
            border-top: 1px solid #d7e2ec;
            font-size: 12px;
            color: #67798c;
          }
          @media print {
            body { padding: 10mm; }
            .no-print { display: none; }
          }
        </style>
      </head>
      <body>
        <div class="document-header">
          <div>
            <div class="property-name">${escapeHtml(property?.name ?? "Netpos Hospitality")}</div>
            ${property?.address_line_1 ? `<div>${escapeHtml(property.address_line_1)}</div>` : ""}
            ${property?.address_line_2 ? `<div>${escapeHtml(property.address_line_2)}</div>` : ""}
            ${property?.town ? `<div>${escapeHtml(property.town)}</div>` : ""}
            ${property?.phone ? `<div>Tel: ${escapeHtml(property.phone)}</div>` : ""}
            ${property?.email ? `<div>Email: ${escapeHtml(property.email)}</div>` : ""}
            ${property?.vat_number ? `<div>VAT No: ${escapeHtml(property.vat_number)}</div>` : ""}
          </div>
          <div class="document-title">
            <h1>QUOTATION</h1>
            <strong>${escapeHtml(quote.quotation_number)}</strong>
          </div>
        </div>

        <div class="grid">
          <div class="box">
            <strong>Quotation For</strong>
            <p style="margin-top:10px;margin-bottom:4px">
              ${escapeHtml(guestName)}
            </p>
            ${
              company
                ? `<div>${escapeHtml(company.name)}</div>`
                : ""
            }
            ${
              guest?.phone
                ? `<div>${escapeHtml(guest.phone)}</div>`
                : ""
            }
            ${
              guest?.email
                ? `<div>${escapeHtml(guest.email)}</div>`
                : ""
            }
          </div>

          <div class="box">
            <strong>Quotation Details</strong>
            <p style="margin-top:10px;margin-bottom:4px">
              Created: ${formatDate(quote.created_at.slice(0, 10))}
            </p>
            <div>Valid until: ${formatDate(quote.valid_until)}</div>
            <div>Status: ${escapeHtml(quote.status.toUpperCase())}</div>
          </div>
        </div>

        <table>
          <thead>
            <tr>
              <th>Description</th>
              <th>Stay</th>
              <th>Nights</th>
              <th class="right">Rate</th>
              <th class="right">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${quotedRooms.map((line) => {
              const type = roomTypes.find((row) => row.id === line.room_type_id);
              const room = rooms.find((row) => row.id === line.room_id);
              return `<tr>
                <td>${escapeHtml(line.room_type_name ?? type?.name ?? "Accommodation")}
                  ${line.room_id ? " - Room " + escapeHtml(line.room_label ?? room?.room_number ?? "Allocated") : ""}
                  <br/><span class="muted">${line.adults} Adult(s), ${line.children} Child(ren)
                    ${line.meal_label ? " · " + escapeHtml(line.meal_label) : ""}</span>
                </td>
                <td>${formatDate(quote.arrival_date)} to ${formatDate(quote.departure_date)}</td>
                <td>${quoteNights}</td>
                <td class="right">${money(line.nightly_rate)}</td>
                <td class="right">${money(line.nightly_rate * quoteNights)}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>

        <div style="width:340px;margin-left:auto;margin-top:18px">
          ${
            quote.discount_amount > 0
              ? `
                <div style="display:flex;justify-content:space-between;padding:5px 0">
                  <span>Discount</span>
                  <strong>- ${money(quote.discount_amount)}</strong>
                </div>
              `
              : ""
          }

          <div style="display:flex;justify-content:space-between;padding:5px 0">
            <span>VAT (${quote.vat_rate}%) included</span>
            <strong>${money(quote.vat_amount)}</strong>
          </div>

          <div style="display:flex;justify-content:space-between;padding:10px 0;border-top:2px solid #0d4e94">
            <span class="total">TOTAL</span>
            <span class="total">${money(quote.total_amount)}</span>
          </div>
        </div>

        ${
          quote.notes
            ? `
              <div class="box" style="margin-top:25px">
                <strong>Notes</strong>
                <p style="margin-top:8px;margin-bottom:0">
                  ${escapeHtml(quote.notes)}
                </p>
              </div>
            `
            : ""
        }

        ${
          property?.bank_name || property?.bank_account_number
            ? `<div class="bank">
                <strong>BANKING DETAILS</strong>
                ${property?.bank_name ? `<div>${escapeHtml(property.bank_name)}</div>` : ""}
                ${property?.bank_account_name ? `<div>Account Name: ${escapeHtml(property.bank_account_name)}</div>` : ""}
                ${property?.bank_account_number ? `<div>Account Number: ${escapeHtml(property.bank_account_number)}</div>` : ""}
                ${property?.bank_branch_code ? `<div>Branch Code: ${escapeHtml(property.bank_branch_code)}</div>` : ""}
                <div style="margin-top:6px">${escapeHtml(
                  property?.payment_reference_instruction ??
                    `Please use ${quote.quotation_number} as payment reference.`
                )}</div>
              </div>`
            : ""
        }

        <div class="footer">
          <strong>${escapeHtml(property?.name ?? "")}</strong><br/>
          ${escapeHtml(property?.town ?? "")}
          ${
            property?.phone
              ? ` | ${escapeHtml(property.phone)}`
              : ""
          }
          ${
            property?.email
              ? ` | ${escapeHtml(property.email)}`
              : ""
          }
          ${
            property?.vat_number
              ? `<br/>VAT No: ${escapeHtml(property.vat_number)}`
              : ""
          }
          <br/><br/>
          This quotation is valid until ${formatDate(quote.valid_until)}
          and remains subject to room availability until a reservation is confirmed.
          ${property?.invoice_terms ? `<br/>${escapeHtml(property.invoice_terms)}` : ""}
        </div>

        <script>
          window.onload = function () {
            window.print();
          };
        </script>
      </body>
      </html>
    `;

    openHtmlDocumentPreview(
      `${quote.quotation_number} - Quotation`,
      html,
      "portrait",
      targetWindow
    );
  }

  return (
    <main style={page}>
      <section style={hero}>
        <div style={brandRow}>
          <div style={mark}>N</div>
          <div>
            <h1 style={brand}>NETPOS HOSPITALITY</h1>
            <div style={subtitle}>
              Quotations & Proposals
            </div>
          </div>
        </div>

        <div style={heroActions}>
          <select
            value={propertyId}
            disabled={
              staff?.role !== "owner" &&
              Boolean(staff?.property_id)
            }
            onChange={async (event) => {
              const next = event.target.value;
              if (await confirmWorkspaceProperty(propertyId || ALL_PROPERTIES_ID, next, properties)) {
                setPropertyId(next);
              }
            }}
            style={heroSelect}
          >
            {!propertyId && <option value="" disabled>Select property</option>}
            {properties.map((property) => (
              <option
                key={property.id}
                value={property.id}
              >
                {property.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={openNewQuote}
            disabled={!propertyId || roomDataPropertyId !== propertyId}
            style={newButton}
          >
            + New Quotation
          </button>
        </div>
      </section>

      <section style={content}>
        <div style={titleRow}>
          <div>
            <h2 style={title}>Quotations</h2>
            <p style={muted}>
              Create, print, track and convert accommodation quotations.
            </p>
          </div>

          <div style={summaryRow}>
            <Summary
              label="TOTAL"
              value={String(quotes.length)}
            />
            <Summary
              label="ACTIVE"
              value={String(
                quotes.filter((q) =>
                  ACTIVE_QUOTE_STATUSES.includes(q.status)
                ).length
              )}
            />
            <Summary
              label="ACCEPTED"
              value={String(
                quotes.filter(
                  (q) => q.status === "accepted"
                ).length
              )}
            />
            <Summary
              label="VALUE"
              value={money(
                quotes
                  .filter((q) =>
                    ACTIVE_QUOTE_STATUSES.includes(q.status)
                  )
                  .reduce(
                    (sum, q) => sum + Number(q.total_amount),
                    0
                  )
              )}
            />
          </div>
        </div>

        {error && <div style={errorBox}>{error}</div>}
        {message && <div style={successBox}>{message}</div>}

        <div style={toolbar}>
          <input
            value={search}
            onChange={(event) =>
              setSearch(event.target.value)
            }
            placeholder="Search quote, guest, company..."
            style={searchInput}
          />

          <select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value)
            }
            style={filterSelect}
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="sent">Sent</option>
            <option value="accepted">Accepted</option>
            <option value="declined">Declined</option>
            <option value="expired">Expired</option>
            <option value="converted">Converted</option>
          </select>
        </div>

        <div style={tableCard}>
          <div style={tableHeader}>
            <span>Quotation</span>
            <span>Guest / Customer</span>
            <span>Stay</span>
            <span>Room</span>
            <span>Status</span>
            <span style={{ textAlign: "right" }}>Total</span>
            <span style={{ textAlign: "right" }}>Actions</span>
          </div>

          {loading ? (
            <div style={emptyState}>Loading quotations...</div>
          ) : filteredQuotes.length === 0 ? (
            <div style={emptyState}>
              No quotations found. Click + New Quotation to create the first one.
            </div>
          ) : (
            filteredQuotes.map((quote) => {
              const guest = guests.find(
                (g) => g.id === quote.guest_id
              );

              const company = companies.find(
                (c) => c.id === quote.company_id
              );

              const quotedRooms = getQuotationRooms(quote);
              const roomLabels = quotedRooms.map((line) => {
                const room = rooms.find((r) => r.id === line.room_id);
                const type = roomTypes.find((r) => r.id === line.room_type_id);
                return line.room_id ? "Room " + (line.room_label ?? room?.room_number ?? "Allocated")
                  : (line.room_type_name ?? type?.name ?? "Room") + " (allocate later)";
              });

              return (
                <div
                  key={quote.id}
                  style={tableRow}
                >
                  <div>
                    <strong style={quoteNumber}>
                      {quote.quotation_number}
                    </strong>
                    <div style={smallMuted}>
                      Valid to {formatDate(quote.valid_until)}
                    </div>
                  </div>

                  <div>
                    <strong>
                      {guest
                        ? `${guest.first_name} ${guest.last_name}`
                        : "Guest"}
                    </strong>
                    {company && (
                      <div style={smallMuted}>
                        {company.name}
                      </div>
                    )}
                  </div>

                  <div>
                    {formatDate(quote.arrival_date)}
                    <div style={smallMuted}>
                      to {formatDate(quote.departure_date)}
                    </div>
                  </div>

                  <div>
                    <strong>{quotedRooms.length} room{quotedRooms.length === 1 ? "" : "s"}</strong>
                    <div style={smallMuted}>{roomLabels.join(", ")}</div>
                  </div>

                  <div>
                    <StatusBadge status={quote.status} />
                  </div>

                  <div style={amountCell}>
                    {money(quote.total_amount)}
                  </div>

                  <div style={actionsCell}>
                    {quote.status !== "converted" && (
                      <button
                        type="button"
                        onClick={() => openEditQuote(quote)}
                        disabled={roomDataPropertyId !== propertyId}
                        style={smallButton}
                      >
                        Edit
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => printQuote(quote)}
                      style={smallButton}
                    >
                      Print / PDF
                    </button>

                    {quote.status === "draft" && (
                      <button
                        type="button"
                        onClick={() =>
                          updateStatus(quote, "sent")
                        }
                        style={smallButton}
                      >
                        Mark Sent
                      </button>
                    )}

                    {["draft", "sent"].includes(
                      quote.status
                    ) && (
                      <button
                        type="button"
                        onClick={() =>
                          updateStatus(quote, "accepted")
                        }
                        style={acceptButton}
                      >
                        Accept
                      </button>
                    )}

                    {quote.status === "accepted" && quotedRooms.length === 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          startReservation(quote)
                        }
                        style={convertButton}
                      >
                        Convert to Reservation
                      </button>
                    )}
                    {quote.status === "accepted" && quotedRooms.length > 1 && (
                      <span style={smallMuted} title="Multi-room quotation saved. Reservation conversion requires a group booking workflow.">
                        Group conversion pending
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {showForm && (
        <div style={overlay}>
          <div style={modal}>
            <div style={modalHeader}>
              <div>
                <h3 style={modalTitle}>
                  {editingQuoteId ? "Edit Quotation" : "New Quotation"}
                </h3>
                <div style={smallMuted}>
                  Create an accommodation quote
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingQuoteId(null);
                }}
                style={closeButton}
              >
                ×
              </button>
            </div>

            <div style={formGrid}>
              <Field label="Guest / Customer">
                <select
                  value={guestId}
                  onChange={(event) => {
                    const id = event.target.value;
                    setGuestId(id);

                    const guest = guests.find(
                      (x) => x.id === id
                    );

                    setCompanyId(
                      guest?.company_id ?? ""
                    );
                  }}
                  style={input}
                >
                  <option value="">
                    Select guest...
                  </option>

                  {guests.map((guest) => (
                    <option
                      key={guest.id}
                      value={guest.id}
                    >
                      {guest.first_name} {guest.last_name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() =>
                    router.push(
                      "/guests?returnTo=/quotations"
                    )
                  }
                  style={addGuestButton}
                >
                  + Add New Guest / Customer
                </button>
              </Field>

              <Field label="Company">
                <select
                  value={companyId}
                  onChange={(event) =>
                    setCompanyId(event.target.value)
                  }
                  style={input}
                >
                  <option value="">
                    Private guest / no company
                  </option>
                  {companies.map((company) => (
                    <option
                      key={company.id}
                      value={company.id}
                    >
                      {company.name}
                    </option>
                  ))}
                </select>
              </Field>

              <div style={dateRangeField}>
                <Field label="Arrival">
                  <input
                    type="date"
                    value={arrivalDate}
                    onChange={(event) =>
                      setArrivalDate(event.target.value)
                    }
                    style={input}
                  />
                </Field>

                <Field label="Departure">
                  <input
                    type="date"
                    value={departureDate}
                    min={addDays(arrivalDate, 1)}
                    onChange={(event) =>
                      setDepartureDate(event.target.value)
                    }
                    style={input}
                  />
                </Field>
              </div>

              <div style={roomSection}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 9 }}>
                  <strong style={{ color: "#0D3F7A", fontSize: 12 }}>Rooms ({roomLines.length})</strong>
                  <button type="button" style={saveButton} onClick={() => setRoomLines((current) => [...current, makeRoomLine(current)])}>
                    + Add Room
                  </button>
                </div>
                <div style={roomList}>
                  {roomLines.map((line, index) => {
                    const mealAvailable = Boolean(chooseRate(line.room_type_id, true));
                    return (
                      <div key={index} style={roomLineGrid}>
                        <div style={{ color: "#0D3F7A", fontWeight: 900, fontSize: 10, paddingTop: 22 }}>{index + 1}</div>
                        <Field label="Room Type">
                          <select aria-label={"Room " + (index + 1) + " type"} value={line.room_type_id} onChange={(event) => changeRoomType(index, event.target.value)} style={input}>
                            <option value="">Select type...</option>
                            {roomTypes.filter((type) => type.is_active || (editingQuoteId && type.id === line.room_type_id)).map((type) =>
                              <option key={type.id} value={type.id}>{type.name}</option>)}
                          </select>
                        </Field>
                        <Field label="Physical Room">
                          <select aria-label={"Room " + (index + 1) + " physical room"} value={line.room_id ?? ""} onChange={(event) => updateRoomLine(index, { room_id: event.target.value || null, room_label: undefined })} style={input}>
                            <option value="">Allocate later</option>
                            {rooms.filter((room) => room.room_type_id === line.room_type_id &&
                              !roomLines.some((other, i) => i !== index && other.room_id === room.id)).map((room) =>
                              <option key={room.id} value={room.id}>Room {room.room_number}{room.room_name ? " - " + room.room_name : ""}</option>)}
                          </select>
                        </Field>
                        <Field label="Adults">
                          <input aria-label={"Room " + (index + 1) + " adults"} type="number" min={1} step={1} value={line.adults} onChange={(event) => changeOccupancy(index, Math.max(1, Number(event.target.value)), line.children)} style={input}/>
                        </Field>
                        <Field label="Children">
                          <input aria-label={"Room " + (index + 1) + " children"} type="number" min={0} step={1} value={line.children} onChange={(event) => changeOccupancy(index, line.adults, Math.max(0, Number(event.target.value)))} style={input}/>
                        </Field>
                        <Field label="Meal option">
                          <select aria-label={"Room " + (index + 1) + " meal option"} value={isBreakfast(line) ? "breakfast" : "room"} onChange={(event) => changeMeal(index, event.target.value === "breakfast")} style={input} disabled={!mealAvailable}>
                            <option value="room">Room Only</option>
                            {mealAvailable && <option value="breakfast">With Breakfast</option>}
                          </select>
                        </Field>
                        <Field label="Nightly Rate">
                          <input aria-label={"Room " + (index + 1) + " nightly rate"} type="number" min={0} step="0.01" value={line.nightly_rate} onChange={(event) => updateRoomLine(index, { nightly_rate: Number(event.target.value) })} style={input}/>
                        </Field>
                        <Field label="Stay Total">
                          <div style={{ fontSize: 10, fontWeight: 800, color: "#0D3F7A", padding: "10px 2px", whiteSpace: "nowrap" }}>
                            {money(Math.round(line.nightly_rate * 100) / 100 * nights)}
                          </div>
                        </Field>
                        <button type="button" aria-label={"Remove room " + (index + 1)} disabled={roomLines.length === 1} onClick={() => setRoomLines((current) => current.filter((_, i) => i !== index))} style={{ ...cancelButton, alignSelf: "end", opacity: roomLines.length === 1 ? .35 : 1, padding: "9px 8px" }}>×</button>
                      </div>
                    );
                  })}
                </div>
                <div style={{ ...smallMuted, marginTop: 6 }}>
                  All rooms share the arrival and departure dates. Physical rooms may be allocated later.
                </div>
              </div>

              <Field label="Discount">
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={discountAmount}
                  onChange={(event) =>
                    setDiscountAmount(
                      Math.max(
                        0,
                        Number(event.target.value)
                      )
                    )
                  }
                  style={input}
                />
              </Field>

              <Field label="Valid Until">
                <input
                  type="date"
                  value={validUntil}
                  onChange={(event) =>
                    setValidUntil(event.target.value)
                  }
                  style={input}
                />
              </Field>

              <div style={totalBox}>
                <div style={totalLine}>
                  <span>
                     {roomLines.length} room{roomLines.length === 1 ? "" : "s"} × {nights} night{nights === 1 ? "" : "s"}
                  </span>
                  <strong>
                    {money(grossBeforeDiscount)}
                  </strong>
                </div>

                {discountAmount > 0 && (
                  <div style={totalLine}>
                    <span>Discount</span>
                    <strong>
                      - {money(discountAmount)}
                    </strong>
                  </div>
                )}

                <div style={totalLine}>
                  <span>
                    VAT {vatRate}% included
                  </span>
                  <strong>{money(vatAmount)}</strong>
                </div>

                <div style={grandTotalLine}>
                  <span>TOTAL</span>
                  <strong>{money(subtotal)}</strong>
                </div>
              </div>

              <div style={notesField}>
                <Field label="Notes / Terms">
                  <textarea
                    value={notes}
                    onChange={(event) =>
                      setNotes(event.target.value)
                    }
                    placeholder="Optional quotation notes..."
                    style={{
                      ...input,
                      minHeight: 72,
                      resize: "vertical",
                    }}
                  />
                </Field>
              </div>
            </div>

            {error && (
              <div style={modalErrorBox} role="alert">
                {error}
              </div>
            )}

            <div style={modalFooter}>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                style={cancelButton}
              >
                Cancel
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={saveQuote}
                style={saveButton}
              >
                {saving
                  ? editingQuoteId
                    ? "Saving..."
                    : "Creating..."
                  : editingQuoteId
                    ? "Save Changes"
                    : "Create Quotation"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label style={field}>
      <span style={fieldLabel}>{label}</span>
      {children}
    </label>
  );
}

function Summary({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div style={summaryCard}>
      <div style={summaryLabel}>{label}</div>
      <div style={summaryValue}>{value}</div>
    </div>
  );
}

function StatusBadge({
  status,
}: {
  status: string;
}) {
  const styles: Record<string, CSSProperties> = {
    draft: {
      background: "#EEF2F6",
      color: "#526579",
    },
    sent: {
      background: "#EAF4FF",
      color: "#0D5DAA",
    },
    accepted: {
      background: "#EAF4FF",
      color: "#0D5598",
    },
    declined: {
      background: "#EEF6FF",
      color: "#0D4F91",
    },
    expired: {
      background: "#EEF6FF",
      color: "#0D5598",
    },
    converted: {
      background: "#EDF6FF",
      color: "#0D5598",
    },
  };

  return (
    <span
      style={{
        ...statusBadge,
        ...(styles[status] ?? styles.draft),
      }}
    >
      {status.replace("_", " ").toUpperCase()}
    </span>
  );
}

function today() {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  const local = new Date(
    d.getTime() - offset * 60 * 1000
  );
  return local.toISOString().slice(0, 10);
}

function addDays(
  dateString: string,
  days: number
) {
  const date = new Date(`${dateString}T12:00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function differenceInDays(
  start: string,
  end: string
) {
  const startDate = new Date(`${start}T12:00:00`);
  const endDate = new Date(`${end}T12:00:00`);

  return Math.round(
    (endDate.getTime() - startDate.getTime()) /
      86400000
  );
}

function formatDate(value: string) {
  if (!value) return "";

  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(`${value}T12:00:00`));
}

function money(value: number) {
  return `N$${Number(value || 0).toFixed(2)}`;
}

function escapeHtml(value: string) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const page: CSSProperties = {
  minHeight: "100vh",
  background: "#F4F8FC",
  color: "#17324D",
  fontFamily: 'Inter, "Segoe UI", Arial, sans-serif',
};

const hero: CSSProperties = {
  margin: "14px 22px 0",
  padding: "16px 18px",
  borderRadius: 12,
  background: "linear-gradient(135deg,#0B4E8A,#0D668F)",
  color: "#fff",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 20,
};

const brandRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
};

const mark: CSSProperties = {
  width: 44,
  height: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 10,
  background: "#fff",
  color: "#0D4E94",
  fontSize: 24,
  fontWeight: 900,
};

const brand: CSSProperties = {
  margin: 0,
  fontSize: 22,
  letterSpacing: 1.2,
};

const subtitle: CSSProperties = {
  marginTop: 4,
  fontSize: 10,
  opacity: 0.9,
};

const heroActions: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 9,
};

const heroSelect: CSSProperties = {
  minWidth: 240,
  padding: "9px 10px",
  border: 0,
  borderRadius: 8,
  background: "#fff",
  color: "#17324D",
  fontSize: 10,
  fontWeight: 700,
};

const newButton: CSSProperties = {
  border: 0,
  borderRadius: 8,
  padding: "10px 14px",
  background: "#FFFFFF",
  color: "#0D4E94",
  fontSize: 10,
  fontWeight: 900,
  cursor: "pointer",
};

const content: CSSProperties = {
  padding: "17px 22px 30px",
};

const titleRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-end",
  gap: 18,
  marginBottom: 13,
};

const title: CSSProperties = {
  margin: 0,
  color: "#0D3F7A",
  fontSize: 26,
};

const muted: CSSProperties = {
  margin: "4px 0 0",
  color: "#718196",
  fontSize: 10,
};

const summaryRow: CSSProperties = {
  display: "flex",
  gap: 7,
};

const summaryCard: CSSProperties = {
  minWidth: 92,
  padding: "8px 10px",
  borderRadius: 8,
  border: "1px solid #D6E2ED",
  background: "#FFFFFF",
};

const summaryLabel: CSSProperties = {
  color: "#718196",
  fontSize: 7,
  fontWeight: 900,
};

const summaryValue: CSSProperties = {
  marginTop: 3,
  color: "#0D4E94",
  fontSize: 14,
  fontWeight: 900,
};

const toolbar: CSSProperties = {
  display: "flex",
  gap: 8,
  marginBottom: 10,
};

const searchInput: CSSProperties = {
  flex: 1,
  padding: "9px 11px",
  border: "1px solid #CEDBE7",
  borderRadius: 8,
  background: "#fff",
  fontSize: 10,
};

const filterSelect: CSSProperties = {
  width: 160,
  padding: "9px 10px",
  border: "1px solid #CEDBE7",
  borderRadius: 8,
  background: "#fff",
  fontSize: 10,
};

const tableCard: CSSProperties = {
  border: "1px solid #D5E1EC",
  borderRadius: 10,
  overflow: "hidden",
  background: "#fff",
};

const tableHeader: CSSProperties = {
  display: "grid",
  gridTemplateColumns:
    "1.05fr 1.25fr 1fr 1fr .75fr .75fr 2fr",
  gap: 10,
  alignItems: "center",
  padding: "9px 12px",
  background: "#EDF4FA",
  color: "#456077",
  fontSize: 8,
  fontWeight: 900,
};

const tableRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns:
    "1.05fr 1.25fr 1fr 1fr .75fr .75fr 2fr",
  gap: 10,
  alignItems: "center",
  padding: "11px 12px",
  borderTop: "1px solid #E1E8EF",
  fontSize: 9,
};

const quoteNumber: CSSProperties = {
  color: "#0D4E94",
};

const smallMuted: CSSProperties = {
  marginTop: 3,
  color: "#78899B",
  fontSize: 8,
};

const amountCell: CSSProperties = {
  textAlign: "right",
  fontWeight: 900,
  color: "#0D3F7A",
};

const actionsCell: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  flexWrap: "wrap",
  gap: 5,
};

const smallButton: CSSProperties = {
  border: "1px solid #BCCBDA",
  borderRadius: 6,
  padding: "6px 7px",
  background: "#fff",
  color: "#31526D",
  fontSize: 7,
  fontWeight: 800,
  cursor: "pointer",
};

const acceptButton: CSSProperties = {
  ...smallButton,
  border: "1px solid #B8D3EA",
  color: "#0D5598",
  background: "#F5F9FE",
};

const convertButton: CSSProperties = {
  ...smallButton,
  border: 0,
  background: "#0D5FA8",
  color: "#fff",
};

const statusBadge: CSSProperties = {
  display: "inline-block",
  padding: "5px 7px",
  borderRadius: 20,
  fontSize: 7,
  fontWeight: 900,
};

const emptyState: CSSProperties = {
  padding: 30,
  textAlign: "center",
  color: "#77899A",
  fontSize: 10,
};

const errorBox: CSSProperties = {
  marginBottom: 10,
  padding: "9px 11px",
  borderRadius: 7,
  border: "1px solid #B8D3EA",
  background: "#F5F9FE",
  color: "#0D4F91",
  fontSize: 9,
};

const successBox: CSSProperties = {
  marginBottom: 10,
  padding: "9px 11px",
  borderRadius: 7,
  border: "1px solid #BDD7ED",
  background: "#F5F9FE",
  color: "#0D5598",
  fontSize: 9,
};

const overlay: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 2000,
  display: "flex",
  justifyContent: "center",
  alignItems: "center",
  padding: 20,
  background: "rgba(15,37,58,.48)",
};

const modal: CSSProperties = {
  width: "min(1200px,96vw)",
  maxHeight: "92vh",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  background: "#fff",
  borderRadius: 12,
  boxShadow: "0 24px 70px rgba(0,0,0,.22)",
};

const modalHeader: CSSProperties = {
  flexShrink: 0,
  padding: "16px 18px",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  borderBottom: "1px solid #DCE5ED",
};

const modalTitle: CSSProperties = {
  margin: 0,
  color: "#0D3F7A",
  fontSize: 19,
};

const closeButton: CSSProperties = {
  border: 0,
  background: "transparent",
  fontSize: 26,
  color: "#77899A",
  cursor: "pointer",
};

const formGrid: CSSProperties = {
  minHeight: 0,
  overflowY: "auto",
  display: "grid",
  gridTemplateColumns: "1fr 1fr 1fr",
  gap: 12,
  padding: 18,
};

const roomSection: CSSProperties = {
  gridColumn: "1 / -1",
  padding: 10,
  border: "1px solid #D7E4EF",
  borderRadius: 8,
  background: "#F8FAFC",
  minWidth: 0,
};

const roomList: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  maxHeight: "min(32vh, 300px)",
  overflow: "auto",
};

const roomLineGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "22px minmax(100px,1.1fr) minmax(135px,1.35fr) 58px 65px minmax(102px,1fr) minmax(90px,.8fr) minmax(88px,.7fr) 27px",
  gap: 8,
  minWidth: 790,
  alignItems: "end",
  padding: "7px 4px",
  borderBottom: "1px solid #DCE5ED",
};

const dateRangeField: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: 8,
};

const modalErrorBox: CSSProperties = {
  margin: "0 18px 12px",
  padding: "9px 11px",
  border: "1px solid #F0B8B8",
  borderRadius: 7,
  background: "#FFF4F4",
  color: "#A8172B",
  fontSize: 9,
  fontWeight: 800,
};

const field: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 5,
};

const fieldLabel: CSSProperties = {
  color: "#4E6478",
  fontSize: 8,
  fontWeight: 900,
};

const input: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "9px 10px",
  border: "1px solid #C9D7E3",
  borderRadius: 7,
  background: "#fff",
  color: "#17324D",
  fontSize: 10,
};

const addGuestButton: CSSProperties = {
  alignSelf: "flex-start",
  border: 0,
  background: "transparent",
  color: "#0D5DAA",
  padding: 0,
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
};

const totalBox: CSSProperties = {
  padding: 11,
  borderRadius: 8,
  background: "#F3F8FC",
  border: "1px solid #D7E4EF",
  alignSelf: "end",
};

const totalLine: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 15,
  padding: "3px 0",
  fontSize: 9,
};

const grandTotalLine: CSSProperties = {
  ...totalLine,
  marginTop: 5,
  paddingTop: 7,
  borderTop: "2px solid #0D5DAA",
  color: "#0D4E94",
  fontSize: 13,
  fontWeight: 900,
};

const notesField: CSSProperties = {
  gridColumn: "1 / -1",
};

const modalFooter: CSSProperties = {
  flexShrink: 0,
  padding: "13px 18px",
  borderTop: "1px solid #DCE5ED",
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
};

const cancelButton: CSSProperties = {
  border: "1px solid #C6D3DF",
  borderRadius: 7,
  padding: "9px 12px",
  background: "#fff",
  color: "#52677B",
  fontSize: 9,
  fontWeight: 800,
  cursor: "pointer",
};

const saveButton: CSSProperties = {
  border: 0,
  borderRadius: 7,
  padding: "9px 13px",
  background: "#0D5FA8",
  color: "#fff",
  fontSize: 9,
  fontWeight: 900,
  cursor: "pointer",
};
