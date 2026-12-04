"use client";

import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/src/lib/supabase";
import { useConfirmWorkspaceProperty } from "@/src/components/PropertySwitchDialog";
import {
  ALL_PROPERTIES_ID,
  canViewAllProperties,
  getWorkspaceProperty,
  rememberWorkspaceProperty,
  scopeProperties,
} from "@/src/lib/propertyAccess";

type Property = {
  id: string;
  name: string;
  code: string | null;
  town: string | null;
  phone: string | null;
  email: string | null;
  vat_number: string | null;
  vat_rate: number | null;
};

type RoomType = {
  id: string;
  property_id: string;
  name: string;
  base_rate: number | null;
};

type Room = {
  id: string;
  property_id: string;
  room_type_id: string;
  room_number: string;
  room_name: string | null;
  operational_status: string;
};

type RatePlan = {
  id: string;
  code: string;
  property_id: string;
  name: string;
  is_active: boolean;
};

type RoomRate = {
  id: string;
  property_id: string;
  room_type_id: string;
  rate_plan_id: string;
  nightly_rate: number;
  single_occupancy_rate: number | null;
  double_occupancy_rate: number | null;
  extra_adult_rate: number | null;
  extra_child_rate: number | null;
  minimum_nights: number | null;
  is_active: boolean;
};

type Tab = "property" | "types" | "rooms" | "rates";

export default function SetupPage() {
  const confirmWorkspaceProperty = useConfirmWorkspaceProperty();
  const router = useRouter();

  const [tab, setTab] = useState<Tab>("property");
  const [properties, setProperties] = useState<Property[]>([]);
  const [propertyId, setPropertyId] = useState("");
  const [isCreatingProperty, setIsCreatingProperty] = useState(false);
  const [roomTypes, setRoomTypes] = useState<RoomType[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [ratePlans, setRatePlans] = useState<RatePlan[]>([]);
  const [roomRates, setRoomRates] = useState<RoomRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const [propertyName, setPropertyName] = useState("");
  const [propertyCode, setPropertyCode] = useState("");
  const [town, setTown] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [vatNumber, setVatNumber] = useState("");
  const [vatRate, setVatRate] = useState(15);

  const [newRoomTypeName, setNewRoomTypeName] = useState("");
  const [newRoomTypeRate, setNewRoomTypeRate] = useState(0);

  const [newRoomNumber, setNewRoomNumber] = useState("");
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomTypeId, setNewRoomTypeId] = useState("");

  const [rateRoomTypeId, setRateRoomTypeId] = useState("");
  const [nightlyRate, setNightlyRate] = useState(0);
  const [singleRate, setSingleRate] = useState(0);
  const [doubleRate, setDoubleRate] = useState(0);
  const [extraAdultRate, setExtraAdultRate] = useState(0);
  const [extraChildRate, setExtraChildRate] = useState(0);
  const [minimumNights, setMinimumNights] = useState(1);

  const selectedProperty = useMemo(
    () => properties.find((property) => property.id === propertyId) ?? null,
    [properties, propertyId]
  );

  useEffect(() => {
    initialise();
  }, []);

  useEffect(() => {
    if (!propertyId) return;
    loadPropertyWorkspace(propertyId);

    const property = properties.find((item) => item.id === propertyId);
    if (property) populatePropertyForm(property);
  }, [propertyId]);

  async function initialise(preferredId?: string) {
    setLoading(true);
    setErrorMessage("");

    const { data, error } = await supabase
      .from("properties")
      .select("id,name,code,town,phone,email,vat_number,vat_rate")
      .eq("is_active", true)
      .order("name");

    if (error) {
      setErrorMessage(error.message);
      setLoading(false);
      return;
    }

    const rows = scopeProperties((data as Property[]) ?? []);
    setProperties(rows);

    const workspaceId = preferredId ?? getWorkspaceProperty(rows);
    const property = rows.find((row) => row.id === workspaceId);
    if (property) {
      setPropertyId(property.id);
      populatePropertyForm(property);
      if (property.id === propertyId) await loadPropertyWorkspace(property.id);
    } else {
      setPropertyId("");
      clearPropertyForm();
    }

    setLoading(false);
  }

  function populatePropertyForm(property: Property) {
    setPropertyName(property.name ?? "");
    setPropertyCode(property.code ?? "");
    setTown(property.town ?? "");
    setPhone(property.phone ?? "");
    setEmail(property.email ?? "");
    setVatNumber(property.vat_number ?? "");
    setVatRate(Number(property.vat_rate ?? 15));
  }

  async function loadPropertyWorkspace(id: string) {
    setErrorMessage("");

    const [typeResult, roomResult, planResult, rateResult] = await Promise.all([
      supabase
        .from("room_types")
        .select("id,property_id,name,base_rate")
        .eq("property_id", id)
        .order("name"),
      supabase
        .from("rooms")
        .select("id,property_id,room_type_id,room_number,room_name,operational_status")
        .eq("property_id", id)
        .order("room_number"),
      supabase
        .from("rate_plans")
        .select("id,property_id,name,code,is_active")
        .eq("property_id", id)
        .eq("is_active", true)
        .order("name"),
      supabase
        .from("room_rates")
        .select("id,property_id,room_type_id,rate_plan_id,nightly_rate,single_occupancy_rate,double_occupancy_rate,extra_adult_rate,extra_child_rate,minimum_nights,is_active")
        .eq("property_id", id)
        .order("room_type_id"),
    ]);

    if (typeResult.error) return setErrorMessage(typeResult.error.message);
    if (roomResult.error) return setErrorMessage(roomResult.error.message);
    if (planResult.error) return setErrorMessage(planResult.error.message);
    if (rateResult.error) return setErrorMessage(rateResult.error.message);

    const typeRows = (typeResult.data as RoomType[]) ?? [];
    setRoomTypes(typeRows);
    setRooms((roomResult.data as Room[]) ?? []);
    setRatePlans((planResult.data as RatePlan[]) ?? []);
    setRoomRates((rateResult.data as RoomRate[]) ?? []);

    if (typeRows[0]) {
      setNewRoomTypeId(typeRows[0].id);
      setRateRoomTypeId(typeRows[0].id);
    }
  }

  async function ensureStandardRatePlan() {
    if (!propertyId) throw new Error("Select a property first.");
    const standard = ratePlans.find((plan) => plan.code === "STANDARD");
    if (standard) return standard.id;
    const existing = ratePlans.find((plan) => plan.code !== "WITH_BREAKFAST");
    if (existing) return existing.id;

    const { data, error } = await supabase
      .from("rate_plans")
      .insert({
        property_id: propertyId,
        name: "Standard Rate",
        code: "STANDARD",
        applies_monday: true,
        applies_tuesday: true,
        applies_wednesday: true,
        applies_thursday: true,
        applies_friday: true,
        applies_saturday: true,
        applies_sunday: true,
        priority: 1,
        is_active: true,
      })
      .select("id")
      .single();

    if (error) throw new Error(error.message);
    return data.id as string;
  }

  function clearPropertyForm() {
    setPropertyName("");
    setPropertyCode("");
    setTown("");
    setPhone("");
    setEmail("");
    setVatNumber("");
    setVatRate(15);
  }

  function startNewProperty() {
    setMessage("");
    setErrorMessage("");
    setIsCreatingProperty(true);
    rememberWorkspaceProperty(propertyId);
    setPropertyId("");
    setTab("property");
    setRoomTypes([]);
    setRooms([]);
    setRatePlans([]);
    setRoomRates([]);
    clearPropertyForm();
  }

  async function changeProperty(nextId: string) {
    if (!(await confirmWorkspaceProperty(propertyId || ALL_PROPERTIES_ID, nextId, properties))) return;

    setPropertyId(nextId);
    setMessage("");
    setErrorMessage("");
  }

  function cancelNewProperty() {
    setIsCreatingProperty(false);
    setMessage("");
    setErrorMessage("");

    const previous = properties.find((property) => property.id === getWorkspaceProperty(properties));
    setPropertyId(previous?.id ?? "");
    if (previous) populatePropertyForm(previous);
    else clearPropertyForm();
  }

  async function saveProperty(event: FormEvent) {
    event.preventDefault();

    if (!propertyName.trim()) {
      setErrorMessage("Property name is required.");
      return;
    }

    if (!propertyCode.trim()) {
      setErrorMessage("Property code is required.");
      return;
    }

    setSaving(true);
    setMessage("");
    setErrorMessage("");

    const payload = {
      name: propertyName.trim(),
      code: propertyCode.trim().toUpperCase(),
      town: town.trim() || null,
      phone: phone.trim() || null,
      email: email.trim() || null,
      vat_number: vatNumber.trim() || null,
      vat_rate: vatRate,
    };

    if (isCreatingProperty) {
      const { data, error } = await supabase
        .from("properties")
        .insert(payload)
        .select("id")
        .single();

      setSaving(false);

      if (error) {
        if (error.code === "23505") {
          setErrorMessage("That property code is already in use. Choose another code.");
          return;
        }

        setErrorMessage(error.message);
        return;
      }

      setIsCreatingProperty(false);
      setMessage("Property / guest house created successfully.");
      rememberWorkspaceProperty(data.id);
      await initialise(data.id);
      return;
    }

    if (!propertyId) {
      setSaving(false);
      setErrorMessage("Select a property first.");
      return;
    }

    const { error } = await supabase
      .from("properties")
      .update(payload)
      .eq("id", propertyId);

    setSaving(false);

    if (error) {
      if (error.code === "23505") {
        setErrorMessage("That property code is already in use. Choose another code.");
        return;
      }

      setErrorMessage(error.message);
      return;
    }

    setMessage("Property details saved.");
    await initialise(propertyId);
  }

  async function removeProperty(property: Property) {
    if (saving || !window.confirm(
      `Remove ${property.name} from Setup? Its booking and financial records will be kept.`
    )) return;

    setSaving(true);
    setMessage("");
    setErrorMessage("");

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in to remove a property.");

      const response = await fetch("/api/properties/archive", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: property.id }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? "Could not remove the property.");
      }

      const remaining = properties.filter((row) => row.id !== property.id);
      setProperties(remaining);
      if (property.id === propertyId) {
        setPropertyId("");
        setTab("property");
        clearPropertyForm();
      }
      setMessage(`${property.name} was archived.`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not remove the property.");
    } finally {
      setSaving(false);
    }
  }

  async function removeSetupItem(kind: "room" | "roomType" | "rate", item: Room | RoomType | RoomRate, name: string) {
    const confirmation = `Permanently remove ${name} from ${selectedProperty?.name}?`
      + (kind === "roomType" ? " This also deletes its configured rates." : "");
    if (saving || item.property_id !== propertyId || !window.confirm(confirmation)) return;

    setSaving(true);
    setMessage("");
    setErrorMessage("");

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Sign in to remove rooms, room types, or rates.");

      const response = await fetch("/api/setup/remove-room", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: item.id, propertyId, kind }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? "Could not remove the selected item.");
      }

      if (kind === "room") {
        setRooms((rows) => rows.filter((row) => row.id !== item.id));
      } else if (kind === "rate") {
        setRoomRates((rows) => rows.filter((rate) => rate.id !== item.id));
      } else {
        const remaining = roomTypes.filter((type) => type.id !== item.id);
        setRoomTypes(remaining);
        setRoomRates((rows) => rows.filter((rate) => rate.room_type_id !== item.id));
        if (newRoomTypeId === item.id) setNewRoomTypeId(remaining[0]?.id ?? "");
        if (rateRoomTypeId === item.id) setRateRoomTypeId(remaining[0]?.id ?? "");
      }
      setMessage(`${name} was removed.`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not remove the selected item.");
    } finally {
      setSaving(false);
    }
  }

  async function addRoomType(event: FormEvent) {
    event.preventDefault();

    if (!propertyId || !newRoomTypeName.trim()) return;

    setSaving(true);
    setMessage("");
    setErrorMessage("");

    const baseCode =
      newRoomTypeName
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "ROOM";

    try {
      let roomTypeCode = baseCode;
      let suffix = 2;

      while (true) {
        const { data: existing, error: lookupError } = await supabase
          .from("room_types")
          .select("id")
          .eq("property_id", propertyId)
          .eq("code", roomTypeCode)
          .maybeSingle();

        if (lookupError) throw new Error(lookupError.message);
        if (!existing) break;

        roomTypeCode = `${baseCode}-${suffix}`;
        suffix += 1;
      }

      const { error } = await supabase.from("room_types").insert({
        property_id: propertyId,
        name: newRoomTypeName.trim(),
        code: roomTypeCode,
        base_rate: newRoomTypeRate,
      });

      if (error) throw new Error(error.message);

      setNewRoomTypeName("");
      setNewRoomTypeRate(0);
      setMessage("Room type added.");
      await loadPropertyWorkspace(propertyId);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not add room type."
      );
    } finally {
      setSaving(false);
    }
  }

  async function addRoom(event: FormEvent) {
    event.preventDefault();

    if (!propertyId || !newRoomNumber.trim() || !newRoomTypeId) return;

    setSaving(true);
    setErrorMessage("");

    const { error } = await supabase.from("rooms").insert({
      property_id: propertyId,
      room_type_id: newRoomTypeId,
      room_number: newRoomNumber.trim(),
      room_name: newRoomName.trim() || null,
      operational_status: "active",
      housekeeping_status: "clean",
    });

    setSaving(false);

    if (error) return setErrorMessage(error.message);

    setNewRoomNumber("");
    setNewRoomName("");
    setMessage("Physical room added.");
    await loadPropertyWorkspace(propertyId);
  }

  async function changeRoomType(room: Room, nextTypeId: string) {
    const nextType = roomTypes.find(
      (type) => type.id === nextTypeId && type.property_id === propertyId
    );

    if (saving || room.property_id !== propertyId || !nextType || nextTypeId === room.room_type_id) {
      return;
    }

    setSaving(true);
    setMessage("");
    setErrorMessage("");

    try {
      const { data, error } = await supabase
        .from("rooms")
        .update({ room_type_id: nextTypeId })
        .eq("id", room.id)
        .eq("property_id", propertyId)
        .eq("room_type_id", room.room_type_id)
        .select("id,room_type_id")
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        throw new Error("Could not update this room. Refresh Setup and check your access before trying again.");
      }

      setRooms((currentRooms) =>
        currentRooms.map((item) =>
          item.id === data.id ? { ...item, room_type_id: data.room_type_id } : item
        )
      );
      setMessage(`Room ${room.room_number} changed to ${nextType.name}.`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not change the room type.");
    } finally {
      setSaving(false);
    }
  }

  async function addRate(event: FormEvent) {
    event.preventDefault();

    if (!propertyId || !rateRoomTypeId) return;

    setSaving(true);
    setErrorMessage("");

    try {
      const ratePlanId = await ensureStandardRatePlan();

      const { error } = await supabase.from("room_rates").insert({
        property_id: propertyId,
        room_type_id: rateRoomTypeId,
        rate_plan_id: ratePlanId,
        nightly_rate: nightlyRate,
        single_occupancy_rate: singleRate,
        double_occupancy_rate: doubleRate,
        extra_adult_rate: extraAdultRate,
        extra_child_rate: extraChildRate,
        minimum_nights: minimumNights,
        is_active: true,
      });

      if (error) throw new Error(error.message);

      setMessage("Rate added.");
      await loadPropertyWorkspace(propertyId);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not save rate."
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <main style={page}>
        <div style={loadingCard}>Loading Setup...</div>
      </main>
    );
  }

  return (
    <main style={page}>
      <section style={headingRow}>
        <div>
          <div style={eyebrow}>SYSTEM CONFIGURATION</div>
          <h1 style={title}>Setup</h1>
          <p style={subtitle}>
            Property, room types, physical rooms and accommodation rates.
          </p>
        </div>

        <div style={headingActions}>
          <select
            value={propertyId}
            onChange={(event) => changeProperty(event.target.value)}
            style={propertySelect}
            disabled={saving || isCreatingProperty || properties.length === 0}
          >
            {properties.length === 0 && <option value="">No properties configured</option>}
            {isCreatingProperty && <option value="">New property / guest house</option>}
            {!propertyId && !isCreatingProperty && properties.length > 0 && (
              <option value="" disabled>Select property</option>
            )}
            {properties.map((property) => (
              <option key={property.id} value={property.id}>
                {property.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={startNewProperty}
            style={addPropertyButton}
            disabled={saving}
          >
            + Add Property
          </button>

          <button
            type="button"
            onClick={() => router.push("/users")}
            style={secondaryButton}
          >
            Users & Permissions
          </button>

          <button
            type="button"
            onClick={() => router.push("/properties")}
            style={secondaryButton}
          >
            Banking & Documents
          </button>
        </div>
      </section>

      <div style={tabs}>
        <TabButton active={tab === "property"} onClick={() => setTab("property")}>
          Property
        </TabButton>
        <TabButton
          active={tab === "types"}
          onClick={() => setTab("types")}
          disabled={!propertyId || isCreatingProperty}
        >
          Room Types
        </TabButton>
        <TabButton
          active={tab === "rooms"}
          onClick={() => setTab("rooms")}
          disabled={!propertyId || isCreatingProperty}
        >
          Physical Rooms
        </TabButton>
        <TabButton
          active={tab === "rates"}
          onClick={() => setTab("rates")}
          disabled={!propertyId || isCreatingProperty}
        >
          Rates
        </TabButton>
      </div>

      {message && <div style={successBox}>✓ {message}</div>}
      {errorMessage && <div style={errorBox}>{errorMessage}</div>}

      {tab === "property" && (
        <section style={card} aria-label="Properties">
          <h2 style={sectionHeading}>Properties</h2>
          {properties.length === 0 ? <p>No active properties configured.</p> : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {properties.map((property) => (
                <li key={property.id} style={propertyListRow}>
                  <button
                    type="button"
                    style={property.id === propertyId ? primaryButton : secondaryButton}
                    aria-pressed={property.id === propertyId}
                    disabled={saving || isCreatingProperty}
                    onClick={() => changeProperty(property.id)}
                  >
                    {property.name}
                  </button>
                  <span>{[property.code, property.town].filter(Boolean).join(" · ")}</span>
                  {canViewAllProperties() && (
                    <button
                      type="button"
                      style={removePropertyButton}
                      aria-label={`Remove property ${property.name}`}
                      disabled={saving || isCreatingProperty}
                      onClick={() => removeProperty(property)}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "property" && (selectedProperty || isCreatingProperty) && (
        <section style={card}>
          <SectionTitle
            title={isCreatingProperty ? "Add Property / Guest House" : "Property Details"}
            subtitle={
              isCreatingProperty
                ? "Create another property under central Netpos Hospitality control"
                : selectedProperty?.name ?? ""
            }
          />

          <form onSubmit={saveProperty} style={formGrid}>
            <Field label="Property Name *">
              <input
                value={propertyName}
                onChange={(event) => setPropertyName(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Property Code *">
              <input
                value={propertyCode}
                onChange={(event) => setPropertyCode(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Town">
              <input
                value={town}
                onChange={(event) => setTown(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Phone">
              <input
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Email">
              <input
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="VAT Number">
              <input
                value={vatNumber}
                onChange={(event) => setVatNumber(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="VAT Rate %">
              <input
                type="number"
                value={vatRate}
                onChange={(event) => setVatRate(Number(event.target.value))}
                style={input}
              />
            </Field>

            <div style={formActions}>
              {isCreatingProperty && (
                <button
                  type="button"
                  onClick={cancelNewProperty}
                  disabled={saving}
                  style={cancelButton}
                >
                  Cancel
                </button>
              )}
              <button disabled={saving} style={primaryButton}>
                {saving
                  ? "Saving..."
                  : isCreatingProperty
                    ? "Create Property"
                    : "Save Property"}
              </button>
            </div>
          </form>
        </section>
      )}

      {tab === "types" && (
        <section style={twoColumn}>
          <div style={card}>
            <SectionTitle
              title="Room Types"
              subtitle="Configured accommodation categories"
            />

            {roomTypes.length === 0 ? (
              <div style={emptyState}>No room types configured.</div>
            ) : (
              roomTypes.map((type) => (
                <div key={type.id} style={listRow}>
                  <strong>{type.name}</strong>
                  <span>N${Number(type.base_rate ?? 0).toFixed(2)}</span>
                  {canViewAllProperties() && (
                    <button
                      type="button"
                      style={removePropertyButton}
                      aria-label={`Remove room type ${type.name}`}
                      disabled={saving || type.property_id !== propertyId}
                      onClick={() => removeSetupItem("roomType", type, type.name)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <form onSubmit={addRoomType} style={card}>
            <SectionTitle
              title="Add Room Type"
              subtitle="Create a new sellable room category"
            />

            <Field label="Room Type Name">
              <input
                value={newRoomTypeName}
                onChange={(event) => setNewRoomTypeName(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Base Rate">
              <input
                type="number"
                step="0.01"
                value={newRoomTypeRate}
                onChange={(event) => setNewRoomTypeRate(Number(event.target.value))}
                style={input}
              />
            </Field>

            <button disabled={saving} style={primaryButton}>
              + Add Room Type
            </button>
          </form>
        </section>
      )}

      {tab === "rooms" && (
        <section style={twoColumn}>
          <div style={card}>
            <SectionTitle
              title="Physical Rooms"
              subtitle="Actual rooms available to allocate"
            />

            {rooms.length === 0 ? (
              <div style={emptyState}>No physical rooms configured.</div>
            ) : (
              rooms.map((room) => (
                <div key={room.id} style={physicalRoomRow}>
                  <div>
                    <strong>Room {room.room_number}</strong>
                    <div style={smallText}>{room.room_name || "No room name"}</div>
                  </div>

                  <select
                    aria-label={`Room type for Room ${room.room_number}`}
                    value={room.room_type_id}
                    onChange={(event) => void changeRoomType(room, event.target.value)}
                    disabled={saving || room.property_id !== propertyId}
                    style={input}
                  >
                    {!roomTypes.some((type) => type.id === room.room_type_id) && (
                      <option value={room.room_type_id} disabled>Current type unavailable</option>
                    )}
                    {roomTypes.filter((type) => type.property_id === room.property_id).map((type) => (
                      <option key={type.id} value={type.id}>{type.name}</option>
                    ))}
                  </select>
                  {canViewAllProperties() && (
                    <button
                      type="button"
                      style={removePropertyButton}
                      aria-label={`Remove room ${room.room_number}`}
                      disabled={saving || room.property_id !== propertyId}
                      onClick={() => removeSetupItem("room", room, `Room ${room.room_number}`)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <form onSubmit={addRoom} style={card}>
            <SectionTitle
              title="Add Physical Room"
              subtitle="Add a room to the selected property"
            />

            <Field label="Room Number">
              <input
                value={newRoomNumber}
                onChange={(event) => setNewRoomNumber(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Room Name">
              <input
                value={newRoomName}
                onChange={(event) => setNewRoomName(event.target.value)}
                style={input}
              />
            </Field>

            <Field label="Room Type">
              <select
                value={newRoomTypeId}
                onChange={(event) => setNewRoomTypeId(event.target.value)}
                style={input}
              >
                {roomTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
            </Field>

            <button disabled={saving} style={primaryButton}>
              + Add Room
            </button>
          </form>
        </section>
      )}

      {tab === "rates" && (
        <section style={twoColumn}>
          <div style={card}>
            <SectionTitle
              title="Current Rates"
              subtitle="VAT-inclusive accommodation rates"
            />

            {roomRates.length === 0 ? (
              <div style={emptyState}>No rates configured.</div>
            ) : (
              roomRates.map((rate) => {
                const typeName = roomTypes.find((type) => type.id === rate.room_type_id)?.name;
                const planName = ratePlans.find((plan) => plan.id === rate.rate_plan_id)?.name;
                const rateName = [typeName, planName, "rate"].filter(Boolean).join(" ");
                return (
                  <div key={rate.id} style={rateRow}>
                    <strong>{typeName ?? "Room Type"}{planName && <div style={smallText}>{planName}</div>}</strong>
                    <span>
                      Single N$
                      {Number(
                        rate.single_occupancy_rate ?? rate.nightly_rate
                      ).toFixed(2)}
                    </span>
                    <span>
                      Double N$
                      {Number(
                        rate.double_occupancy_rate ?? rate.nightly_rate
                      ).toFixed(2)}
                    </span>
                    <span>{rate.is_active ? "Active" : "Inactive"}</span>
                    {canViewAllProperties() && (
                      <button
                        type="button"
                        style={removePropertyButton}
                        aria-label={`Remove ${rateName}`}
                        disabled={saving || rate.property_id !== propertyId}
                        onClick={() => removeSetupItem("rate", rate, rateName)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <form onSubmit={addRate} style={card}>
            <SectionTitle
              title="Add Rate"
              subtitle="Standard occupancy pricing"
            />

            <Field label="Room Type">
              <select
                value={rateRoomTypeId}
                onChange={(event) => setRateRoomTypeId(event.target.value)}
                style={input}
              >
                {roomTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
            </Field>

            <div style={formGrid}>
              <Field label="Nightly Rate">
                <input
                  type="number"
                  step="0.01"
                  value={nightlyRate}
                  onChange={(event) => setNightlyRate(Number(event.target.value))}
                  style={input}
                />
              </Field>

              <Field label="Single Occupancy">
                <input
                  type="number"
                  step="0.01"
                  value={singleRate}
                  onChange={(event) => setSingleRate(Number(event.target.value))}
                  style={input}
                />
              </Field>

              <Field label="Double Occupancy">
                <input
                  type="number"
                  step="0.01"
                  value={doubleRate}
                  onChange={(event) => setDoubleRate(Number(event.target.value))}
                  style={input}
                />
              </Field>

              <Field label="Extra Adult">
                <input
                  type="number"
                  step="0.01"
                  value={extraAdultRate}
                  onChange={(event) =>
                    setExtraAdultRate(Number(event.target.value))
                  }
                  style={input}
                />
              </Field>

              <Field label="Extra Child">
                <input
                  type="number"
                  step="0.01"
                  value={extraChildRate}
                  onChange={(event) =>
                    setExtraChildRate(Number(event.target.value))
                  }
                  style={input}
                />
              </Field>

              <Field label="Minimum Nights">
                <input
                  type="number"
                  min={1}
                  value={minimumNights}
                  onChange={(event) =>
                    setMinimumNights(Number(event.target.value))
                  }
                  style={input}
                />
              </Field>
            </div>

            <button disabled={saving} style={primaryButton}>
              + Add Rate
            </button>
          </form>
        </section>
      )}

      <footer style={footer}>
        <span>Setup changes apply to the selected property.</span>
        <button
          type="button"
          onClick={() => {
            rememberWorkspaceProperty(propertyId);
            router.push("/reservations");
          }}
          disabled={saving || !propertyId}
          style={finishButton}
        >
          Finish
        </button>
      </footer>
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

function SectionTitle({
  title,
  subtitle,
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <div style={sectionTitle}>
      <div>
        <h2 style={sectionHeading}>{title}</h2>
        <div style={sectionSubtitle}>{subtitle}</div>
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
  disabled = false,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        ...tabButton,
        ...(active ? activeTabButton : {}),
        ...(disabled ? disabledTabButton : {}),
      }}
    >
      {children}
    </button>
  );
}

const BLUE = "#0D5FA8";
const DARK_BLUE = "#0B477F";
const GREEN = "#1268B3";
const TEXT = "#17324D";
const MUTED = "#718196";
const BORDER = "#D4E1EC";

const page: CSSProperties = {
  minHeight: "100vh",
  maxWidth: 1450,
  margin: "0 auto",
  padding: "14px 22px 20px",
  boxSizing: "border-box",
  background: "#F4F8FC",
  color: TEXT,
  fontFamily: 'Inter, "Segoe UI", Arial, sans-serif',
};

const loadingCard: CSSProperties = {
  padding: 30,
  border: `1px solid ${BORDER}`,
  borderRadius: 10,
  background: "#fff",
  textAlign: "center",
  color: MUTED,
};

const headingRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 20,
  marginBottom: 10,
};

const eyebrow: CSSProperties = {
  color: BLUE,
  fontSize: 8,
  fontWeight: 900,
  letterSpacing: 0.7,
  marginBottom: 3,
};

const title: CSSProperties = {
  margin: 0,
  color: DARK_BLUE,
  fontSize: 26,
};

const subtitle: CSSProperties = {
  margin: "4px 0 0",
  color: MUTED,
  fontSize: 10,
};

const headingActions: CSSProperties = {
  display: "flex",
  gap: 7,
  alignItems: "center",
};

const propertySelect: CSSProperties = {
  minWidth: 240,
  padding: "8px 10px",
  border: `1px solid ${BORDER}`,
  borderRadius: 7,
  background: "#fff",
  color: TEXT,
  fontSize: 9,
};

const secondaryButton: CSSProperties = {
  border: `1px solid ${BORDER}`,
  borderRadius: 7,
  padding: "8px 11px",
  background: "#fff",
  color: BLUE,
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
};

const addPropertyButton: CSSProperties = {
  border: `1px solid ${BLUE}`,
  borderRadius: 7,
  padding: "8px 12px",
  background: BLUE,
  color: "#fff",
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const cancelButton: CSSProperties = {
  border: `1px solid ${BORDER}`,
  borderRadius: 7,
  padding: "9px 12px",
  background: "#fff",
  color: MUTED,
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
};

const tabs: CSSProperties = {
  display: "flex",
  gap: 4,
  padding: 4,
  border: `1px solid ${BORDER}`,
  borderRadius: 9,
  background: "#EAF1F7",
  marginBottom: 9,
};

const tabButton: CSSProperties = {
  border: 0,
  borderRadius: 6,
  padding: "8px 13px",
  background: "transparent",
  color: "#5E7183",
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
};

const activeTabButton: CSSProperties = {
  background: "#fff",
  color: BLUE,
  boxShadow: "0 1px 4px rgba(13,79,145,.10)",
};

const disabledTabButton: CSSProperties = {
  opacity: 0.45,
  cursor: "not-allowed",
};

const card: CSSProperties = {
  border: `1px solid ${BORDER}`,
  borderRadius: 10,
  background: "#fff",
  padding: 13,
  boxShadow: "0 3px 12px rgba(15,72,122,.04)",
};

const twoColumn: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1.25fr .9fr",
  gap: 9,
};

const sectionTitle: CSSProperties = {
  paddingBottom: 8,
  marginBottom: 9,
  borderBottom: "1px solid #E4EBF1",
};

const sectionHeading: CSSProperties = {
  margin: 0,
  color: DARK_BLUE,
  fontSize: 14,
};

const sectionSubtitle: CSSProperties = {
  marginTop: 2,
  color: MUTED,
  fontSize: 8,
};

const formGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2,minmax(0,1fr))",
  gap: 9,
};

const field: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
};

const fieldLabel: CSSProperties = {
  color: "#52677A",
  fontSize: 8,
  fontWeight: 900,
};

const input: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "9px 10px",
  border: "1px solid #C4D3E0",
  borderRadius: 7,
  background: "#fff",
  color: TEXT,
  fontSize: 9,
};

const formActions: CSSProperties = {
  display: "flex",
  alignItems: "end",
  justifyContent: "flex-end",
  gap: 7,
};

const primaryButton: CSSProperties = {
  border: 0,
  borderRadius: 7,
  padding: "9px 12px",
  background: BLUE,
  color: "#fff",
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
  alignSelf: "end",
};

const listRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  padding: "8px 2px",
  borderBottom: "1px solid #EDF1F5",
  fontSize: 9,
};

const physicalRoomRow: CSSProperties = {
  ...listRow,
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(90px, 145px) auto",
  alignItems: "center",
};

const rateRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1.2fr 1fr 1fr .6fr auto",
  alignItems: "center",
  gap: 8,
  padding: "8px 2px",
  borderBottom: "1px solid #EDF1F5",
  fontSize: 8,
};

const smallText: CSSProperties = {
  marginTop: 2,
  color: MUTED,
  fontSize: 7,
};

const emptyState: CSSProperties = {
  padding: 18,
  color: MUTED,
  fontSize: 8,
  textAlign: "center",
};

const successBox: CSSProperties = {
  marginBottom: 8,
  padding: "8px 10px",
  border: "1px solid #BDD7ED",
  borderRadius: 7,
  background: "#EDF6FF",
  color: GREEN,
  fontSize: 8,
  fontWeight: 800,
};

const errorBox: CSSProperties = {
  marginBottom: 8,
  padding: "8px 10px",
  border: "1px solid #BDD7ED",
  borderRadius: 7,
  background: "#F5F9FE",
  color: "#0D4F91",
  fontSize: 8,
};

const footer: CSSProperties = {
  marginTop: 9,
  padding: "8px 10px",
  border: `1px solid ${BORDER}`,
  borderRadius: 8,
  background: "#fff",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  color: MUTED,
  fontSize: 8,
};

const finishButton: CSSProperties = {
  border: 0,
  borderRadius: 6,
  padding: "8px 12px",
  background: GREEN,
  color: "#fff",
  fontSize: 8,
  fontWeight: 900,
  cursor: "pointer",
};

const propertyListRow: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 12,
  padding: "8px 0",
  borderBottom: "1px solid #e5e7eb",
};

const removePropertyButton: CSSProperties = {
  ...secondaryButton,
  marginLeft: "auto",
  color: "#a82020",
};
