"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useRouter } from "next/navigation";
import { supabase } from "@/src/lib/supabase";
import { useConfirmWorkspaceProperty } from "@/src/components/PropertySwitchDialog";
import { ALL_PROPERTIES_ID, getWorkspaceProperty, scopeProperties } from "@/src/lib/propertyAccess";

// =========================================================
// TYPES
// =========================================================

type CheckoutMode = "off" | "scheduled" | "settled_due";

type Property = {
  id: string;
  name: string;
  automatic_checkout_mode: CheckoutMode;
  checkout_time: string;
};

type Guest = {
  first_name: string;
  last_name: string;
  phone: string | null;
};

type ReservationRoom = {
  id: string;
  room_id: string | null;
  room_type_id: string;
  arrival_date: string;
  departure_date: string;
  nightly_rate: number;

  rooms: {
    room_number: string;
    room_name: string | null;
    housekeeping_status: string | null;
    operational_status: string;
  } | null;

  room_types: {
    name: string;
  } | null;
};

type Reservation = {
  id: string;
  property_id: string;
  property_name?: string;
  reservation_number: string;
  status: string;
  booking_source: string | null;

  arrival_date: string;
  departure_date: string;

  adults: number;
  children: number;

  total_amount: number;
  deposit_required: number;

  checked_in_at: string | null;
  checked_out_at: string | null;
  scheduled_checkout_date: string | null;
  automatic_checkout_hold: boolean;
  automatic_checkout_at: string | null;

  guests: Guest | null;

  reservation_rooms: ReservationRoom[];
};

type Payment = {
  id: string;
  property_id: string;
  reservation_id: string | null;
  transaction_type: string;
  amount: number;
  received_at: string | null;
};

type Room = {
  id: string;
  property_id: string;
  property_name?: string;
  room_number: string;
  room_name: string | null;
  housekeeping_status: string | null;
  operational_status: string;
};

// =========================================================
// PAGE
// =========================================================

export default function FrontDeskPage() {
  const confirmWorkspaceProperty = useConfirmWorkspaceProperty();
  const router = useRouter();

  const [properties, setProperties] = useState<Property[]>([]);
  const [propertyId, setPropertyId] = useState("");

  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);

  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState("");
  const [checkoutMode, setCheckoutMode] = useState<CheckoutMode>("off");
  const [checkoutTime, setCheckoutTime] = useState("10:00");
  const [checkoutStayId, setCheckoutStayId] = useState("");
  const [bulkHousekeeping, setBulkHousekeeping] = useState(true);

  const checkoutProperty = properties.find((property) => property.id === propertyId);

  useEffect(() => {
    setCheckoutMode(checkoutProperty?.automatic_checkout_mode ?? "off");
    setCheckoutTime((checkoutProperty?.checkout_time ?? "10:00").slice(0, 5));
    setCheckoutStayId("");
    setBulkHousekeeping(true);
  }, [checkoutProperty?.id, checkoutProperty?.automatic_checkout_mode, checkoutProperty?.checkout_time]);

  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const [today, setToday] = useState(getTodayString);
  const [clockSource, setClockSource] = useState("connecting");
  const loadVersion = useRef(0);
  const loadPending = useRef(false);

  useEffect(() => {
    initialisePage();
  }, []);

  // Refresh the Namibia calendar day and shared data even if this tab stays open.
  useEffect(() => {
    if (!propertyId) return;
    let disposed = false;
    let clockPending = false;
    const refreshClock = async () => {
      if (clockPending) return;
      clockPending = true;
      try {
        const response = await fetch("/api/front-desk-date", { cache: "no-store" });
        if (!response.ok) throw new Error("Date sync unavailable");
        const result = await response.json();
        if (typeof result.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(result.date)) {
          throw new Error("Invalid date response");
        }
        if (!disposed) {
          setToday(result.date);
          setClockSource("server");
        }
      } catch {
        if (!disposed) {
          setToday(getTodayString());
          setClockSource("device fallback");
        }
      } finally {
        clockPending = false;
      }
    };
    const refresh = () => {
      if (document.hidden) return;
      void refreshClock();
      if (!loadPending.current) {
        void loadFrontDesk(propertyId, properties, true);
      }
    };
    void refreshClock();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [propertyId, properties]);

  async function initialisePage() {
    setLoading(true);
    setErrorMessage("");

    try {
      const { data, error } = await supabase
        .from("properties")
        .select("id,name,automatic_checkout_mode,checkout_time")
        .eq("is_active", true)
        .order("name");

      if (error) {
        throw new Error(error.message);
      }

      const propertyRows = scopeProperties((data as Property[]) ?? []);

      setProperties(propertyRows);

      const initialPropertyId = getWorkspaceProperty(propertyRows);

      setPropertyId(initialPropertyId);

      if (initialPropertyId) {
        await loadFrontDesk(
          initialPropertyId,
          propertyRows
        );
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Could not load Front Desk."
      );
    } finally {
      setLoading(false);
    }
  }

  async function loadFrontDesk(
    selectedPropertyId: string,
    propertyRowsForNames: Property[] = properties,
    background = false
  ) {
    if (!selectedPropertyId) {
      setReservations([]);
      setPayments([]);
      setRooms([]);
      return;
    }

    const version = ++loadVersion.current;
    loadPending.current = true;
    if (!background) setLoading(true);
    setErrorMessage("");

    try {
      let reservationQuery = supabase
        .from("reservations")
        .select(`
          id,
          property_id,
          reservation_number,
          status,
          booking_source,
          arrival_date,
          departure_date,
          adults,
          children,
          total_amount,
          deposit_required,
          checked_in_at,
          checked_out_at,
          scheduled_checkout_date,
          automatic_checkout_hold,
          automatic_checkout_at,
          guests (
            first_name,
            last_name,
            phone
          ),
          reservation_rooms (
            id,
            room_id,
            room_type_id,
            arrival_date,
            departure_date,
            nightly_rate,
            rooms (
              room_number,
              room_name,
              housekeeping_status,
              operational_status
            ),
            room_types (
              name
            )
          )
        `)
        .order("arrival_date", {
          ascending: true,
        });

      let paymentQuery = supabase
        .from("payments")
        .select(`
          id,
          property_id,
          reservation_id,
          transaction_type,
          amount,
          received_at
        `);

      let roomQuery = supabase
        .from("rooms")
        .select(`
          id,
          property_id,
          room_number,
          room_name,
          housekeeping_status,
          operational_status
        `)
        .order("room_number");

      if (
        selectedPropertyId !==
        ALL_PROPERTIES_ID
      ) {
        reservationQuery =
          reservationQuery.eq(
            "property_id",
            selectedPropertyId
          );

        paymentQuery =
          paymentQuery.eq(
            "property_id",
            selectedPropertyId
          );

        roomQuery =
          roomQuery.eq(
            "property_id",
            selectedPropertyId
          );
      }

      const [
        reservationResult,
        paymentResult,
        roomResult,
      ] = await Promise.all([
        fetchAllRows(reservationQuery.order("id")),
        fetchAllRows(paymentQuery.order("id")),
        fetchAllRows(roomQuery.order("id")),
      ]);

      if (reservationResult.error) {
        throw new Error(
          reservationResult.error.message
        );
      }

      if (paymentResult.error) {
        throw new Error(
          paymentResult.error.message
        );
      }

      if (roomResult.error) {
        throw new Error(
          roomResult.error.message
        );
      }

      if (version !== loadVersion.current) return;

      const propertyNameById =
        new Map(
          propertyRowsForNames.map(
            (property) => [
              property.id,
              property.name,
            ]
          )
        );

      const reservationRows =
        ((reservationResult.data as unknown as Reservation[]) ??
          []).map(
          (reservation) => ({
            ...reservation,
            property_name:
              selectedPropertyId ===
              ALL_PROPERTIES_ID
                ? propertyNameById.get(
                    reservation.property_id
                  ) ?? "Property"
                : undefined,
          })
        );

      const roomRows =
        ((roomResult.data as Room[]) ??
          []).map((room) => ({
          ...room,
          property_name:
            selectedPropertyId ===
            ALL_PROPERTIES_ID
              ? propertyNameById.get(
                  room.property_id
                ) ?? "Property"
              : undefined,
        }));

      setReservations(
        reservationRows
      );

      setPayments(
        (paymentResult.data as Payment[]) ??
          []
      );

      setRooms(
        roomRows
      );
    } catch (error) {
      if (version === loadVersion.current) {
        setErrorMessage(
          "Front Desk refresh failed; displayed data may be out of date. " +
          (error instanceof Error ? error.message : "")
        );
      }
    } finally {
      if (version === loadVersion.current) {
        loadPending.current = false;
        setLoading(false);
      }
    }
  }

  async function changeProperty(
    value: string
  ) {
    if (!(await confirmWorkspaceProperty(propertyId, value, properties))) return;

    setPropertyId(value);
    setMessage("");
    setErrorMessage("");

    await loadFrontDesk(value);
  }

  // =========================================================
  // BALANCES
  // =========================================================

  function paidForReservation(
    reservationId: string
  ) {
    return payments
      .filter(
        (payment) =>
          payment.reservation_id === reservationId
      )
      .reduce((total, payment) => {
        const amount =
          Number(payment.amount ?? 0);

        if (
          payment.transaction_type ===
          "refund"
        ) {
          return total - amount;
        }

        return total + amount;
      }, 0);
  }

  function balanceForReservation(
    reservation: Reservation
  ) {
    return Math.max(
      0,
      Number(
        reservation.total_amount ?? 0
      ) -
        paidForReservation(
          reservation.id
        )
    );
  }

  // =========================================================
  // GROUPS
  // =========================================================

  const arrivalsToday = useMemo(() => {
    return reservations.filter(
      (reservation) =>
        reservation.arrival_date === today &&
        [
          "provisional",
          "confirmed",
        ].includes(
          reservation.status
        )
    );
  }, [reservations, today]);

  const inHouse = useMemo(
    () => reservations.filter((reservation) => isCurrentStay(reservation, today)),
    [reservations, today]
  );

  const overdueStays = useMemo(
    () => reservations.filter((reservation) => isOpenStay(reservation) &&
      reservation.departure_date < today),
    [reservations, today]
  );

  const departuresToday = useMemo(
    () => inHouse.filter((reservation) => reservation.departure_date === today),
    [inHouse, today]
  );

  const checkoutStays = useMemo(
    () => reservations.filter((reservation) => reservation.property_id === propertyId && isOpenStay(reservation) && reservation.arrival_date <= today),
    [reservations, propertyId, today]
  );
  const checkoutStay = checkoutStays.find((reservation) => reservation.id === checkoutStayId);
  const scheduledCount = checkoutStays.filter((reservation) =>
    !reservation.automatic_checkout_hold && reservation.scheduled_checkout_date === reservation.departure_date
  ).length;

  async function saveCheckoutSettings() {
    if (!checkoutProperty || updatingId) return;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(checkoutTime)) {
      setErrorMessage("Choose a valid checkout time.");
      return;
    }
    if (checkoutMode === "settled_due" && !window.confirm(
      "Automatically check out all fully settled guests due to leave today at the configured time?\n\nOnly enable this if staff check late departures, place holds or extend stays before checkout time. Payment alone does not confirm that a guest has left."
    )) return;
    setUpdatingId("checkout-settings");
    setMessage("");
    setErrorMessage("");
    try {
      const { data, error } = await supabase.from("properties").update({
        automatic_checkout_mode: checkoutMode,
        checkout_time: checkoutTime + ":00",
      }).eq("id", checkoutProperty.id).select("id,name,automatic_checkout_mode,checkout_time").single();
      if (error || !data) throw new Error(error?.message ?? "Settings not saved.");
      const next = data as Property;
      setProperties((current) => current.map((property) => property.id === next.id ? next : property));
      setMessage("Automatic checkout settings saved for " + checkoutProperty.name + ".");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not save checkout settings.");
    } finally {
      setUpdatingId("");
    }
  }

  async function changeScheduledCheckout(action: "schedule" | "cancel" | "hold" | "resume") {
    if (!checkoutStay || !checkoutProperty || updatingId) return;
    const reservation = checkoutStay;
    const guest = getGuestName(reservation);
    if (action === "schedule" && !window.confirm(
      "Schedule automatic checkout for " + guest + " on " + formatShortDate(reservation.departure_date) +
      "?\n\nConfirm the expected departure. If the checkout time has passed and the balance is settled, checkout may occur within five minutes. Place a hold or extend the reservation if the guest stays longer."
    )) return;
    if (action === "resume" && !window.confirm(
      "Remove the automatic checkout hold for " + guest + "? If eligible, this stay may check out within five minutes."
    )) return;
    const changes = action === "schedule"
      ? { scheduled_checkout_date: reservation.departure_date, automatic_checkout_hold: false }
      : action === "cancel"
        ? { scheduled_checkout_date: null }
        : { automatic_checkout_hold: action === "hold" };
    setUpdatingId("checkout-schedule");
    setMessage("");
    setErrorMessage("");
    try {
      const { data, error } = await supabase.from("reservations").update(changes)
        .eq("id", reservation.id).eq("property_id", checkoutProperty.id)
        .eq("departure_date", reservation.departure_date).eq("status", "checked_in").is("checked_out_at", null)
        .select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("This stay changed. Refresh and check its latest status.");
      await loadFrontDesk(checkoutProperty.id);
      setMessage(action === "schedule" ? "Departure scheduled. Automatic checkout requires a settled balance." :
        action === "hold" ? "Automatic checkout is on hold." :
        action === "resume" ? "Checkout hold removed." : "Departure schedule removed.");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not update checkout schedule.");
    } finally {
      setUpdatingId("");
    }
  }

  async function bulkCheckoutOverdue() {
    if (!checkoutProperty || updatingId) return;
    const candidates = overdueStays.filter((reservation) => reservation.property_id === checkoutProperty.id);
    if (!candidates.length) return;
    const outstanding = candidates.reduce((sum, reservation) => sum + balanceForReservation(reservation), 0);
    if (!window.confirm(
      "Check out " + candidates.length + " overdue reservations at " + checkoutProperty.name + "?\n\n" +
      "Confirm all these guests have physically departed. N$" + outstanding.toFixed(2) +
      " in outstanding balances will remain collectible. No payments or invoices will be changed. " +
      (bulkHousekeeping ? "Vacant affected rooms will be sent to housekeeping." : "Existing housekeeping statuses will be preserved.")
    )) return;
    setUpdatingId("checkout-bulk");
    setMessage("");
    setErrorMessage("");
    const completed = new Set<string>();
    let failure = "";
    try {
      for (let start = 0; start < candidates.length; start += 100) {
        const ids = candidates.slice(start, start + 100).map((reservation) => reservation.id);
        const { data, error } = await supabase.from("reservations").update({
          status: "checked_out",
          checked_out_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq("property_id", checkoutProperty.id).eq("status", "checked_in")
          .is("checked_out_at", null).lt("departure_date", today).in("id", ids).select("id");
        if (error) throw new Error(error.message);
        for (const row of data ?? []) completed.add(row.id);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : "Checkout failed.";
    }
    if (bulkHousekeeping && completed.size) {
      try {
        const affected = [...new Set(candidates.filter((reservation) => completed.has(reservation.id))
          .flatMap((reservation) => reservation.reservation_rooms.map((item) => item.room_id))
          .filter((id): id is string => Boolean(id)))];
        for (let start = 0; start < affected.length; start += 100) {
          const roomIds = affected.slice(start, start + 100);
          const open = await supabase.from("reservation_rooms")
            .select("room_id,reservations!inner(status,checked_out_at)")
            .in("room_id", roomIds).eq("reservations.status", "checked_in").is("reservations.checked_out_at", null);
          if (open.error) throw new Error(open.error.message);
          const occupied = new Set((open.data ?? []).map((row) => row.room_id));
          const vacant = roomIds.filter((id) => !occupied.has(id));
          if (vacant.length) {
            const result = await supabase.from("rooms").update({ housekeeping_status: "dirty" })
              .eq("property_id", checkoutProperty.id).eq("operational_status", "active").in("id", vacant);
            if (result.error) throw new Error(result.error.message);
          }
        }
      } catch (error) {
        failure += (failure ? " " : "") + "Housekeeping needs review: " + (error instanceof Error ? error.message : "Update failed.");
      }
    }
    await loadFrontDesk(checkoutProperty.id);
    setMessage(completed.size + " of " + candidates.length + " overdue reservations checked out. Outstanding balances were retained." +
      (completed.size !== candidates.length ? " Review any remaining records." : ""));
    if (failure) setErrorMessage(failure);
    setUpdatingId("");
  }

  const outstandingReservations =
    useMemo(() => {
      return reservations
        .filter((reservation) =>
          [
            "confirmed",
            "checked_in",
            "checked_out",
          ].includes(
            reservation.status
          )
        )
        .filter(
          (reservation) =>
            balanceForReservation(
              reservation
            ) > 0
        )
        .sort(
          (a, b) =>
            balanceForReservation(b) -
            balanceForReservation(a)
        );
    }, [reservations, payments]);

  const dirtyRooms = useMemo(() => {
    return rooms.filter(
      (room) =>
        room.operational_status ===
          "active" &&
        normaliseHousekeeping(
          room.housekeeping_status
        ) === "dirty"
    );
  }, [rooms]);

  const cleaningRooms = useMemo(() => {
    return rooms.filter(
      (room) =>
        room.operational_status ===
          "active" &&
        normaliseHousekeeping(
          room.housekeeping_status
        ) === "cleaning"
    );
  }, [rooms]);

  const cleanRooms = useMemo(() => {
    return rooms.filter(
      (room) =>
        room.operational_status ===
          "active" &&
        normaliseHousekeeping(
          room.housekeeping_status
        ) === "clean"
    );
  }, [rooms]);

  const activeRooms = useMemo(() => {
    return rooms.filter(
      (room) =>
        room.operational_status ===
        "active"
    );
  }, [rooms]);

  const occupiedRoomIdsToday = useMemo(
    () => currentRoomIds(inHouse, activeRooms, today), [inHouse, activeRooms, today]
  );

  const unavailableTonightIds = useMemo(
    () => unavailableRoomIds(reservations, activeRooms, today),
    [reservations, activeRooms, today]
  );

  const availableTonight = activeRooms.length - unavailableTonightIds.size;

  const totalOutstanding =
    outstandingReservations.reduce(
      (total, reservation) =>
        total +
        balanceForReservation(
          reservation
        ),
      0
    );

  const revenueToday =
    payments
      .filter(
        (payment) =>
          getLocalDateStringFromTimestamp(
            payment.received_at
          ) === today
      )
      .reduce(
        (total, payment) => {
          const amount =
            Number(
              payment.amount ?? 0
            );

          return payment.transaction_type ===
            "refund"
            ? total - amount
            : total + amount;
        },
        0
      );

  const propertyPerformance =
    useMemo(() => {
      return properties.map(
        (property) => {
          const propertyReservations =
            reservations.filter(
              (reservation) =>
                reservation.property_id ===
                property.id
            );

          const propertyRooms =
            rooms.filter(
              (room) =>
                room.property_id ===
                  property.id &&
                room.operational_status ===
                  "active"
            );

          const currentStays = propertyReservations.filter(
            (reservation) => isCurrentStay(reservation, today)
          );
          const occupiedIds = currentRoomIds(currentStays, propertyRooms, today);
          const unavailableIds = unavailableRoomIds(propertyReservations, propertyRooms, today);

          const arrivals =
            propertyReservations.filter(
              (reservation) =>
                reservation.arrival_date ===
                  today &&
                [
                  "provisional",
                  "confirmed",
                ].includes(
                  reservation.status
                )
            ).length;

          const departures = currentStays.filter(
            (reservation) => reservation.departure_date === today
          ).length;

          const inHouseCount = guestCount(currentStays);

          const dirtyCount =
            propertyRooms.filter(
              (room) =>
                normaliseHousekeeping(
                  room.housekeeping_status
                ) === "dirty"
            ).length;

          const availableCount =
            Math.max(
              0,
              propertyRooms.length -
                unavailableIds.size
            );

          const outstanding =
            propertyReservations
              .filter((reservation) =>
                [
                  "confirmed",
                  "checked_in",
                  "checked_out",
                ].includes(
                  reservation.status
                )
              )
              .reduce(
                (total, reservation) =>
                  total +
                  balanceForReservation(
                    reservation
                  ),
                0
              );

          const revenue =
            payments
              .filter(
                (payment) =>
                  payment.property_id ===
                    property.id &&
                  getLocalDateStringFromTimestamp(
                    payment.received_at
                  ) === today
              )
              .reduce(
                (total, payment) => {
                  const amount =
                    Number(
                      payment.amount ?? 0
                    );

                  return payment.transaction_type ===
                    "refund"
                    ? total - amount
                    : total + amount;
                },
                0
              );

          const occupancy =
            propertyRooms.length > 0
              ? Math.round(
                  (occupiedIds.size /
                    propertyRooms.length) *
                    100
                )
              : 0;

          return {
            id: property.id,
            name: property.name,
            rooms:
              propertyRooms.length,
            occupied:
              occupiedIds.size,
            occupancy,
            arrivals,
            departures,
            inHouse:
              inHouseCount,
            available:
              availableCount,
            dirty:
              dirtyCount,
            revenue,
            outstanding,
          };
        }
      );
    }, [
      properties,
      reservations,
      rooms,
      payments,
      today,
    ]);

  // =========================================================
  // CHECK IN
  // =========================================================

  async function checkIn(
    reservation: Reservation
  ) {
    const guest =
      getGuestName(reservation);

    const confirmed =
      window.confirm(
        `Check in ${guest}?\n\nReservation ${reservation.reservation_number}`
      );

    if (!confirmed) {
      return;
    }

    setUpdatingId(
      reservation.id
    );

    setMessage("");

    try {
      const { error } =
        await supabase
          .from("reservations")
          .update({
            status:
              "checked_in",

            checked_in_at:
              new Date().toISOString(),
          })
          .eq(
            "id",
            reservation.id
          );

      if (error) {
        throw new Error(
          error.message
        );
      }

      await loadFrontDesk(
        propertyId
      );

      setMessage(
        `${guest} checked in successfully.`
      );
    } catch (error) {
      alert(
        error instanceof Error
          ? error.message
          : "Could not check in guest."
      );
    } finally {
      setUpdatingId("");
    }
  }

  // =========================================================
  // CHECK OUT
  // =========================================================

  async function checkOut(
    reservation: Reservation
  ) {
    const guest =
      getGuestName(reservation);

    const balance =
      balanceForReservation(
        reservation
      );

    if (balance > 0) {
      const continueCheckout =
        window.confirm(
          `${guest} still has an outstanding balance of N$${balance.toFixed(
            2
          )}.\n\nContinue with checkout?`
        );

      if (!continueCheckout) {
        return;
      }
    }

    const reservationRoom =
      reservation.reservation_rooms[0] ??
      null;

    const roomNumber =
      reservationRoom?.rooms
        ?.room_number ?? "";

    const confirmed =
      window.confirm(
        `Check out ${guest}?\n\n${
          roomNumber
            ? `Room ${roomNumber} will automatically become DIRTY.`
            : "The assigned room will be sent to housekeeping."
        }`
      );

    if (!confirmed) {
      return;
    }

    setUpdatingId(
      reservation.id
    );

    setMessage("");

    try {
      const {
        error:
          reservationError,
      } = await supabase
        .from("reservations")
        .update({
          status:
            "checked_out",

          checked_out_at:
            new Date().toISOString(),
        })
        .eq(
          "id",
          reservation.id
        );

      if (
        reservationError
      ) {
        throw new Error(
          reservationError.message
        );
      }

      if (
        reservationRoom?.room_id
      ) {
        const {
          error:
            roomError,
        } = await supabase
          .from("rooms")
          .update({
            housekeeping_status:
              "dirty",
          })
          .eq(
            "id",
            reservationRoom.room_id
          );

        if (roomError) {
          await supabase
            .from("reservations")
            .update({
              status:
                "checked_in",

              checked_out_at:
                null,
            })
            .eq(
              "id",
              reservation.id
            );

          throw new Error(
            `Checkout could not be completed because the room could not be sent to housekeeping: ${roomError.message}`
          );
        }
      }

      await loadFrontDesk(
        propertyId
      );

      setMessage(
        `${guest} checked out successfully.${
          roomNumber
            ? ` Room ${roomNumber} is now Dirty.`
            : ""
        }`
      );
    } catch (error) {
      alert(
        error instanceof Error
          ? error.message
          : "Could not check out guest."
      );
    } finally {
      setUpdatingId("");
    }
  }

  // =========================================================
  // RENDER
  // =========================================================

  return (
    <main style={pageStyle}>
      {/* ===================================================
          PAGE TITLE
      =================================================== */}

      <section style={pageHeadingRow}>
        <div>
          <div style={eyebrowStyle}>
            DAILY OPERATIONS
          </div>

          <h1 style={titleStyle}>
            Front Desk
          </h1>

          <div style={subtitleStyle}>
            {formatFriendlyDate(today)}
            {propertyId ===
              ALL_PROPERTIES_ID
              ? " · Central Control"
              : ""}
          </div>
        </div>

        <div style={frontDeskActions}>
          <div style={propertyArea}>
            <label style={propertyLabel}>
              PROPERTY
            </label>

            <select
              value={propertyId}
              disabled={Boolean(updatingId)}
              onChange={(event) =>
                changeProperty(
                  event.target.value
                )
              }
              style={propertySelect}
            >
              {properties.length > 1 && (
                <option
                  value={ALL_PROPERTIES_ID}
                >
                  All Properties
                </option>
              )}

              {properties.map(
                (property) => (
                  <option
                    key={property.id}
                    value={property.id}
                  >
                    {property.name}
                  </option>
                )
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={() =>
              router.push(
                "/reservations"
              )
            }
            style={secondaryTopButton}
          >
            Reservation Calendar
          </button>

          <button
            type="button"
            onClick={() =>
              router.push(
                "/reservations/new"
              )
            }
            style={newReservationButton}
          >
            + New Reservation
          </button>
        </div>
      </section>

      {/* ===================================================
          MESSAGE
      =================================================== */}

      {message && (
        <div style={successBox}>
         {message}
        </div>
      )}

      {errorMessage && (
        <div style={errorBox}>
          {errorMessage}
        </div>
      )}

      {/* ===================================================
          SUMMARY
      =================================================== */}

      <section style={summaryGrid}>
        <SummaryCard
          label="Arrivals"
          value={
            arrivalsToday.length
          }
          description="Expected today"
          tone="blue"
        />

        <SummaryCard
          label="In House"
          value={guestCount(inHouse)}
          description="Guests in current stays"
          tone="blue"
        />

        <SummaryCard
          label="Departures"
          value={
            departuresToday.length
          }
          description="Leaving today"
          tone="blue"
        />

        <SummaryCard
          label="Available"
          value={
            availableTonight
          }
          description="Unblocked rooms tonight"
          tone="green"
        />

        <SummaryCard
          label="Dirty"
          value={
            dirtyRooms.length
          }
          description="Need cleaning"
          tone={
            dirtyRooms.length > 0
              ? "warning"
              : "green"
          }
        />

        <SummaryMoneyCard
          label="Outstanding"
          value={
            totalOutstanding
          }
          description="Guest balances"
          tone="outstanding"
        />

        <SummaryMoneyCard
          label="Revenue Today"
          value={
            revenueToday
          }
          description="Payments received"
          tone="revenue"
        />
      </section>

      <div style={subtitleStyle}>
        Namibia date ({clockSource}) · refreshes every 30 seconds · {occupiedRoomIdsToday.size}/{activeRooms.length} active rooms currently occupied
      </div>

      {overdueStays.length > 0 && (
        <div style={errorBox}>
          {overdueStays.length} overdue check-ins require review. They are excluded from current-stay guest counts; assigned rooms remain blocked until staff confirm checkout or extend the stay.
        </div>
      )}

      {propertyId ===
        ALL_PROPERTIES_ID &&
        properties.length > 1 && (
          <PropertyPerformanceTable
            rows={
              propertyPerformance
            }
            onOpenProperty={(id) =>
              changeProperty(id)
            }
          />
        )}

      {loading ? (
        <section style={loadingBox}>
          Loading Front Desk...
        </section>
      ) : (
        <section style={dashboardGrid}>
          {/* =================================================
              LEFT
          ================================================= */}

          <div style={leftColumn}>
            <Panel
              title="Arrivals Today"
              count={
                arrivalsToday.length
              }
              subtitle="Guests expected to arrive"
              accent="blue"
            >
              {arrivalsToday.length ===
              0 ? (
                <EmptyRow
                  text="No arrivals scheduled for today."
                />
              ) : (
                arrivalsToday
                  .slice(0, 6)
                  .map(
                    (
                      reservation
                    ) => (
                      <GuestRow
                        key={
                          reservation.id
                        }
                        reservation={
                          reservation
                        }
                        balance={balanceForReservation(
                          reservation
                        )}
                        actionLabel={
                          reservation.status ===
                          "confirmed"
                            ? "Check In"
                            : "Open"
                        }
                        actionDisabled={
                          updatingId ===
                          reservation.id
                        }
                        onOpen={() =>
                          router.push(
                            `/reservations/${reservation.id}`
                          )
                        }
                        onAction={() => {
                          if (
                            reservation.status ===
                            "confirmed"
                          ) {
                            checkIn(
                              reservation
                            );
                          } else {
                            router.push(
                              `/reservations/${reservation.id}`
                            );
                          }
                        }}
                      />
                    )
                  )
              )}
            </Panel>

            <Panel
              title="Currently In House"
              count={guestCount(inHouse)}
              subtitle="Current stays (adults and children)"
              accent="green"
            >
              {inHouse.length === 0 ? (
                <EmptyRow
                  text="No guests are currently checked in."
                />
              ) : (
                inHouse
                  .slice(0, 7)
                  .map(
                    (
                      reservation
                    ) => (
                      <GuestRow
                        key={
                          reservation.id
                        }
                        reservation={
                          reservation
                        }
                        balance={balanceForReservation(
                          reservation
                        )}
                        actionLabel={
                          reservation.departure_date ===
                          today
                            ? "Check Out"
                            : "Open"
                        }
                        actionDisabled={
                          updatingId ===
                          reservation.id
                        }
                        onOpen={() =>
                          router.push(
                            `/reservations/${reservation.id}`
                          )
                        }
                        onAction={() => {
                          if (
                            reservation.departure_date ===
                            today
                          ) {
                            checkOut(
                              reservation
                            );
                          } else {
                            router.push(
                              `/reservations/${reservation.id}`
                            );
                          }
                        }}
                      />
                    )
                  )
              )}
            </Panel>

            {overdueStays.length > 0 && (
              <Panel title="Overdue Check-outs" count={overdueStays.length}
                subtitle="Confirm departure or extend the reservation" accent="warning"
                headerAction={checkoutProperty ? (
                  <button type="button" style={smallHeaderButton} disabled={Boolean(updatingId)}
                    onClick={bulkCheckoutOverdue}>Check Out All Overdue</button>
                ) : undefined}>
                {checkoutProperty && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", fontSize: 12 }}>
                    <input type="checkbox" checked={bulkHousekeeping} disabled={Boolean(updatingId)}
                      onChange={(event) => setBulkHousekeeping(event.target.checked)} />
                    Send vacant rooms to housekeeping (untick for historical corrections)
                  </label>
                )}
                {overdueStays.map((reservation) => (
                  <GuestRow key={reservation.id} reservation={reservation}
                    balance={balanceForReservation(reservation)}
                    actionLabel="Check Out" actionDisabled={updatingId === reservation.id}
                    onOpen={() => router.push(`/reservations/${reservation.id}`)}
                    onAction={() => checkOut(reservation)}
                  />
                ))}
              </Panel>
            )}
          </div>

          {/* =================================================
              RIGHT
          ================================================= */}

          <div style={rightColumn}>
            {checkoutProperty && (
              <Panel title="Automatic Checkout" count={scheduledCount}
                subtitle={checkoutProperty.automatic_checkout_mode === "off" ? "Disabled" :
                  (checkoutProperty.automatic_checkout_mode === "scheduled" ? "Scheduled departures only" : "All settled departures due today") +
                  " · " + checkoutProperty.checkout_time.slice(0, 5) + " Namibia time"}
                accent="blue">
                <div style={{ padding: 12, display: "grid", gap: 10 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "end" }}>
                    <label style={{ flex: "1 1 180px", display: "grid", gap: 4, fontSize: 12 }}>
                      Checkout mode
                      <select value={checkoutMode} style={{ ...propertySelect, width: "100%" }}
                        disabled={Boolean(updatingId)}
                        onChange={(event) => setCheckoutMode(event.target.value as CheckoutMode)}>
                        <option value="off">Off</option>
                        <option value="scheduled">Scheduled departures only</option>
                        <option value="settled_due">All settled departures due today</option>
                      </select>
                    </label>
                    <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                      Time
                      <input type="time" value={checkoutTime} style={{ ...propertySelect, width: 108 }}
                        disabled={Boolean(updatingId)} onChange={(event) => setCheckoutTime(event.target.value)} />
                    </label>
                    <button type="button" style={smallHeaderButton} disabled={Boolean(updatingId) ||
                      (checkoutMode === checkoutProperty.automatic_checkout_mode && checkoutTime === checkoutProperty.checkout_time.slice(0, 5))}
                      onClick={saveCheckoutSettings}>Save</button>
                  </div>
                  <div style={{ fontSize: 12, color: "#536E83", lineHeight: 1.45 }}>
                    Runs every 5 minutes, even when the front desk is closed. Fully settled, due stays only. Hold late departures or extend their booking; unpaid stays remain for review.
                  </div>
                  {checkoutStays.length > 0 && (
                    <>
                      <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                        Manage an in-house or overdue stay
                        <select value={checkoutStayId} style={{ ...propertySelect, width: "100%" }}
                          disabled={Boolean(updatingId)} onChange={(event) => setCheckoutStayId(event.target.value)}>
                          <option value="">Select a stay...</option>
                          {checkoutStays.map((reservation) => (
                            <option key={reservation.id} value={reservation.id}>
                              {getGuestName(reservation)} · {formatShortDate(reservation.departure_date)}
                              {reservation.automatic_checkout_hold ? " · HELD" :
                                reservation.scheduled_checkout_date === reservation.departure_date ? " · SCHEDULED" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      {checkoutStay && (
                        <>
                          <div style={{ fontSize: 12, color: "#536E83" }}>
                            Balance N${balanceForReservation(checkoutStay).toFixed(2)} · {checkoutStay.automatic_checkout_hold
                              ? "On hold" : checkoutStay.scheduled_checkout_date === checkoutStay.departure_date
                                ? "Scheduled for departure" : "Not individually scheduled"}
                            {checkoutStay.scheduled_checkout_date && checkoutStay.scheduled_checkout_date !== checkoutStay.departure_date
                              ? " · Departure changed; previous schedule invalid" : ""}
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            <button type="button" style={smallHeaderButton} disabled={Boolean(updatingId) ||
                              (!checkoutStay.automatic_checkout_hold && checkoutStay.scheduled_checkout_date === checkoutStay.departure_date)}
                              onClick={() => changeScheduledCheckout("schedule")}>Schedule checkout</button>
                            {checkoutStay.scheduled_checkout_date && (
                              <button type="button" style={smallHeaderButton} disabled={Boolean(updatingId)}
                                onClick={() => changeScheduledCheckout("cancel")}>Remove schedule</button>
                            )}
                            <button type="button" style={smallHeaderButton} disabled={Boolean(updatingId)}
                              onClick={() => changeScheduledCheckout(checkoutStay.automatic_checkout_hold ? "resume" : "hold")}>
                              {checkoutStay.automatic_checkout_hold ? "Remove hold" : "Hold checkout"}
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
              </Panel>
            )}
            <Panel
              title="Departures Today"
              count={
                departuresToday.length
              }
              subtitle="Rooms due to check out"
              accent="blue"
            >
              {departuresToday.length ===
              0 ? (
                <EmptyRow
                  text="No departures scheduled for today."
                />
              ) : (
                departuresToday
                  .slice(0, 5)
                  .map(
                    (
                      reservation
                    ) => (
                      <CompactGuestRow
                        key={
                          reservation.id
                        }
                        reservation={
                          reservation
                        }
                        balance={balanceForReservation(
                          reservation
                        )}
                        disabled={
                          updatingId ===
                          reservation.id
                        }
                        onClick={() =>
                          checkOut(
                            reservation
                          )
                        }
                        onOpen={() =>
                          router.push(
                            `/reservations/${reservation.id}`
                          )
                        }
                      />
                    )
                  )
              )}
            </Panel>

            <Panel
              title="Housekeeping"
              count={
                dirtyRooms.length +
                cleaningRooms.length
              }
              subtitle="Rooms requiring attention"
              accent="green"
              headerAction={
                <button
                  type="button"
                  onClick={() =>
                    router.push(
                      "/housekeeping"
                    )
                  }
                  style={
                    smallHeaderButton
                  }
                >
                  Open Housekeeping
                </button>
              }
            >
              {dirtyRooms.length ===
                0 &&
              cleaningRooms.length ===
                0 ? (
                <div
                  style={
                    housekeepingClear
                  }
                >
                  <div
                    style={
                      housekeepingClearIcon
                    }
                  >
                    
                  </div>

                  <div>
                    <strong>
                      All rooms caught up
                    </strong>

                    <span>
                      No rooms currently require cleaning.
                    </span>
                  </div>
                </div>
              ) : (
                <div
                  style={
                    roomStatusGrid
                  }
                >
                  {dirtyRooms
                    .slice(0, 5)
                    .map((room) => (
                      <RoomStatus
                        key={
                          room.id
                        }
                        room={room}
                        status="Dirty"
                      />
                    ))}

                  {cleaningRooms
                    .slice(0, 5)
                    .map((room) => (
                      <RoomStatus
                        key={
                          room.id
                        }
                        room={room}
                        status="Cleaning"
                      />
                    ))}
                </div>
              )}

              <div
                style={
                  housekeepingFooter
                }
              >
                <span>
                  Clean & ready rooms
                </span>

                <strong>
                  {cleanRooms.length}
                </strong>
              </div>
            </Panel>

            <Panel
              title="Outstanding Balances"
              count={
                outstandingReservations.length
              }
              subtitle="Reservations still owing"
              accent="warning"
            >
              {outstandingReservations.length ===
              0 ? (
                <EmptyRow
                  text="No outstanding guest balances."
                />
              ) : (
                outstandingReservations
                  .slice(0, 5)
                  .map(
                    (
                      reservation
                    ) => (
                      <BalanceRow
                        key={
                          reservation.id
                        }
                        reservation={
                          reservation
                        }
                        balance={balanceForReservation(
                          reservation
                        )}
                        onClick={() =>
                          router.push(
                            `/reservations/${reservation.id}`
                          )
                        }
                      />
                    )
                  )
              )}
            </Panel>
          </div>
        </section>
      )}

      {/* ===================================================
          BOTTOM
      =================================================== */}

      <footer style={footerStyle}>
        <div style={workflowStrip}>
          <WorkflowStep
            number="1"
            label="Arrival"
          />

          <span style={workflowArrow}>
            to
          </span>

          <WorkflowStep
            number="2"
            label="Check In"
          />

          <span style={workflowArrow}>
            to
          </span>

          <WorkflowStep
            number="3"
            label="Stay"
          />

          <span style={workflowArrow}>
            to
          </span>

          <WorkflowStep
            number="4"
            label="Check Out"
          />

          <span style={workflowArrow}>
            to
          </span>

          <WorkflowStep
            number="5"
            label="Housekeeping"
          />
        </div>

        <div style={footerActions}>
          <button
            type="button"
            onClick={() =>
              router.push(
                "/reservations"
              )
            }
            style={footerButton}
          >
            Reservation Calendar
          </button>

          <button
            type="button"
            onClick={() =>
              router.push(
                "/housekeeping"
              )
            }
            style={footerGreenButton}
          >
            Housekeeping
          </button>

          <button
            type="button"
            onClick={() =>
              router.push(
                "/reservations/new"
              )
            }
            style={footerPrimaryButton}
          >
            + New Reservation
          </button>
        </div>
      </footer>
    </main>
  );
}

// =========================================================
// CENTRAL PROPERTY PERFORMANCE
// =========================================================

function PropertyPerformanceTable({
  rows,
  onOpenProperty,
}: {
  rows: {
    id: string;
    name: string;
    rooms: number;
    occupied: number;
    occupancy: number;
    arrivals: number;
    departures: number;
    inHouse: number;
    available: number;
    dirty: number;
    revenue: number;
    outstanding: number;
  }[];
  onOpenProperty: (
    id: string
  ) => void;
}) {
  return (
    <section
      style={
        propertyPerformancePanel
      }
    >
      <div
        style={
          propertyPerformanceHeader
        }
      >
        <div>
          <strong
            style={
              propertyPerformanceTitle
            }
          >
            Property Performance
          </strong>

          <div
            style={
              propertyPerformanceSubtitle
            }
          >
            Central overview across all guest houses
          </div>
        </div>

        <span
          style={
            propertyPerformanceHint
          }
        >
          Select a row to open that property
        </span>
      </div>

      <div
        style={
          propertyPerformanceTableWrap
        }
      >
        <table
          style={
            propertyPerformanceTable
          }
        >
          <thead>
            <tr>
              <th
                style={
                  propertyPerformanceThLeft
                }
              >
                Property
              </th>
              <th style={propertyPerformanceTh}>
                Occupancy
              </th>
              <th style={propertyPerformanceTh}>
                Arrivals
              </th>
              <th style={propertyPerformanceTh}>
                In House
              </th>
              <th style={propertyPerformanceTh}>
                Departures
              </th>
              <th style={propertyPerformanceTh}>
                Available
              </th>
              <th style={propertyPerformanceTh}>
                Dirty
              </th>
              <th style={propertyPerformanceTh}>
                Revenue Today
              </th>
              <th style={propertyPerformanceTh}>
                Outstanding
              </th>
            </tr>
          </thead>

          <tbody>
            {rows.map(
              (row) => (
                <tr
                  key={row.id}
                  onClick={() =>
                    onOpenProperty(
                      row.id
                    )
                  }
                  style={
                    propertyPerformanceRow
                  }
                >
                  <td
                    style={
                      propertyPerformanceName
                    }
                  >
                    <strong
                      style={{
                        display: "block",
                        fontSize: 13,
                        marginBottom: 3,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.name}
                    </strong>

                    <span
                      style={{
                        display: "block",
                        color: MUTED,
                        fontSize: 11.5,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {row.occupied}/{row.rooms} rooms occupied
                    </span>
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    <strong>
                      {row.occupancy}%
                    </strong>
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    {row.arrivals}
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    {row.inHouse}
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    {row.departures}
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    {row.available}
                  </td>

                  <td
                    style={
                      propertyPerformanceTd
                    }
                  >
                    {row.dirty}
                  </td>

                  <td
                    style={
                      propertyPerformanceMoney
                    }
                  >
                    N$
                    {row.revenue.toFixed(
                      2
                    )}
                  </td>

                  <td
                    style={
                      propertyPerformanceMoney
                    }
                  >
                    N$
                    {row.outstanding.toFixed(
                      2
                    )}
                  </td>
                </tr>
              )
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// =========================================================
// PANEL
// =========================================================

function Panel({
  title,
  count,
  subtitle,
  headerAction,
  accent,
  children,
}: {
  title: string;
  count: number;
  subtitle: string;
  headerAction?: ReactNode;
  accent:
    | "blue"
    | "green"
    | "warning";
  children: ReactNode;
}) {
  return (
    <section style={panelStyle}>
      <div
        style={{
          ...panelHeader,

          ...(accent === "green"
            ? {
                borderLeftColor:
                  "#1268B3",
              }
            : accent ===
              "warning"
            ? {
                borderLeftColor:
                  "#5F83A3",
              }
            : {
                borderLeftColor:
                  "#1f5fae",
              }),
        }}
      >
        <div>
          <div style={panelHeadingRow}>
            <strong style={panelTitle}>
              {title}
            </strong>

            <span
              style={{
                ...countBadge,

                ...(accent === "green"
                  ? {
                      background:
                        "#EAF4FF",
                      color:
                        "#1268B3",
                    }
                  : accent ===
                    "warning"
                  ? {
                      background:
                        "#EEF4F8",
                      color:
                        "#486A87",
                    }
                  : {}),
              }}
            >
              {count}
            </span>
          </div>

          <div style={panelSubtitle}>
            {subtitle}
          </div>
        </div>

        {headerAction}
      </div>

      <div>
        {children}
      </div>
    </section>
  );
}

// =========================================================
// GUEST ROW
// =========================================================

function GuestRow({
  reservation,
  balance,
  actionLabel,
  actionDisabled,
  onOpen,
  onAction,
}: {
  reservation: Reservation;
  balance: number;
  actionLabel: string;
  actionDisabled: boolean;
  onOpen: () => void;
  onAction: () => void;
}) {
  const room =
    reservation.reservation_rooms[0] ??
    null;

  return (
    <div style={guestRow}>
      <button
        type="button"
        onClick={onOpen}
        style={guestDetailsButton}
      >
        <div style={guestPrimary}>
          <strong style={guestNameStyle}>
            {getGuestName(
              reservation
            )}
          </strong>

          <span
            style={
              reservationNumber
            }
          >
            {reservation.property_name
              ? `${reservation.property_name} · ${reservation.reservation_number}`
              : reservation.reservation_number}
          </span>
        </div>

        <div style={guestInfoGroup}>
          <Info
            label="Room"
            value={
              room?.rooms
                ?.room_number
                ? `Room ${room.rooms.room_number}`
                : "Unassigned"
            }
          />

          <Info
            label="Stay"
            value={`${formatShortDate(
              reservation.arrival_date
            )} to ${formatShortDate(
              reservation.departure_date
            )}`}
          />

          <Info
            label="Guests"
            value={`${
              reservation.adults
            } Adult${
              reservation.adults ===
              1
                ? ""
                : "s"
            }${
              reservation.children >
              0
                ? ` - ${reservation.children} Child${
                    reservation.children ===
                    1
                      ? ""
                      : "ren"
                  }`
                : ""
            }`}
          />

          <Info
            label="Balance"
            value={`N$${balance.toFixed(
              2
            )}`}
            warning={balance > 0}
          />
        </div>
      </button>

      <button
        type="button"
        disabled={
          actionDisabled
        }
        onClick={onAction}
        style={
          actionLabel ===
            "Check In" ||
          actionLabel ===
            "Check Out"
            ? rowActionPrimary
            : rowActionSecondary
        }
      >
        {actionDisabled
          ? "Please wait..."
          : actionLabel}
      </button>
    </div>
  );
}

// =========================================================
// COMPACT GUEST ROW
// =========================================================

function CompactGuestRow({
  reservation,
  balance,
  disabled,
  onClick,
  onOpen,
}: {
  reservation: Reservation;
  balance: number;
  disabled: boolean;
  onClick: () => void;
  onOpen: () => void;
}) {
  const room =
    reservation.reservation_rooms[0] ??
    null;

  return (
    <div style={compactRow}>
      <button
        type="button"
        onClick={onOpen}
        style={compactOpenButton}
      >
        <div>
          <strong
            style={
              compactGuestName
            }
          >
            {getGuestName(
              reservation
            )}
          </strong>

          <div
            style={compactSubtext}
          >
            {room?.rooms
              ?.room_number
              ? `Room ${room.rooms.room_number}`
              : "Unassigned"}

            {" · "}

            {reservation.property_name
              ? `${reservation.property_name} · ${reservation.reservation_number}`
              : reservation.reservation_number}
          </div>
        </div>

        <div
          style={compactBalance}
        >
          <span>
            Balance
          </span>

          <strong>
            N$
            {balance.toFixed(2)}
          </strong>
        </div>
      </button>

      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        style={
          compactActionButton
        }
      >
        {disabled
          ? "..."
          : "Check Out"}
      </button>
    </div>
  );
}

// =========================================================
// BALANCE ROW
// =========================================================

function BalanceRow({
  reservation,
  balance,
  onClick,
}: {
  reservation: Reservation;
  balance: number;
  onClick: () => void;
}) {
  const room =
    reservation.reservation_rooms[0] ??
    null;

  return (
    <button
      type="button"
      onClick={onClick}
      style={balanceRow}
    >
      <div>
        <strong
          style={balanceGuest}
        >
          {getGuestName(
            reservation
          )}
        </strong>

        <div
          style={compactSubtext}
        >
          {reservation.property_name
            ? `${reservation.property_name} · ${
                room?.rooms?.room_number
                  ? `Room ${room.rooms.room_number}`
                  : reservation.reservation_number
              }`
            : room?.rooms?.room_number
            ? `Room ${room.rooms.room_number}`
            : reservation.reservation_number}
        </div>
      </div>

      <strong
        style={balanceAmount}
      >
        N$
        {balance.toFixed(2)}
      </strong>
    </button>
  );
}

// =========================================================
// ROOM STATUS
// =========================================================

function RoomStatus({
  room,
  status,
}: {
  room: Room;
  status:
    | "Dirty"
    | "Cleaning";
}) {
  return (
    <div
      style={{
        ...roomStatusCard,

        ...(status === "Dirty"
          ? dirtyRoomCard
          : cleaningRoomCard),
      }}
    >
      <div>
        <strong>
          Room {room.room_number}
        </strong>

        {(room.room_name ||
          room.property_name) && (
          <span
            style={roomNameText}
          >
            {[
              room.property_name,
              room.room_name,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </div>

      <span
        style={{
          ...roomStatusBadge,

          ...(status === "Dirty"
            ? dirtyRoomBadge
            : cleaningRoomBadge),
        }}
      >
        {status}
      </span>
    </div>
  );
}

// =========================================================
// INFO
// =========================================================

function Info({
  label,
  value,
  warning = false,
}: {
  label: string;
  value: string;
  warning?: boolean;
}) {
  return (
    <div>
      <span style={infoLabel}>
        {label}
      </span>

      <strong
        style={{
          ...infoValue,

          ...(warning
            ? {
                color:
                  "#0D5FA8",
              }
            : {}),
        }}
      >
        {value}
      </strong>
    </div>
  );
}

// =========================================================
// SUMMARY
// =========================================================

function SummaryCard({
  label,
  value,
  description,
  tone,
}: {
  label: string;
  value: number;
  description: string;
  tone:
    | "blue"
    | "green"
    | "warning";
}) {
  const toneStyle =
    tone === "green"
      ? summaryGreen
      : tone === "warning"
      ? summaryWarning
      : summaryBlue;

  return (
    <div
      style={{
        ...summaryCard,
        ...toneStyle,
      }}
    >
      <div>
        <div
          style={summaryLabel}
        >
          {label}
        </div>

        <div
          style={
            summaryDescription
          }
        >
          {description}
        </div>
      </div>

      <strong
        style={summaryValue}
      >
        {value}
      </strong>
    </div>
  );
}

function SummaryMoneyCard({
  label,
  value,
  description,
  tone,
}: {
  label: string;
  value: number;
  description: string;
  tone: "outstanding" | "revenue";
}) {
  return (
    <div
      style={{
        ...summaryCard,
        ...summaryMoneyCard,
        ...(tone === "revenue"
          ? summaryRevenue
          : summaryOutstanding),
      }}
    >
      <div>
        <div
          style={summaryMoneyLabel}
        >
          {label}
        </div>

        <div
          style={summaryMoneyDescription}
        >
          {description}
        </div>
      </div>

      <strong
        style={summaryMoney}
      >
        N$
        {value.toFixed(2)}
      </strong>
    </div>
  );
}

// =========================================================
// WORKFLOW
// =========================================================

function WorkflowStep({
  number,
  label,
}: {
  number: string;
  label: string;
}) {
  return (
    <div style={workflowStep}>
      <span
        style={workflowNumber}
      >
        {number}
      </span>

      <strong>
        {label}
      </strong>
    </div>
  );
}

// =========================================================
// EMPTY
// =========================================================

function EmptyRow({
  text,
}: {
  text: string;
}) {
  return (
    <div style={emptyRow}>
      <div style={emptyIcon}>
        
      </div>

      <span>
        {text}
      </span>
    </div>
  );
}

// =========================================================
// HELPERS
// =========================================================

function getGuestName(
  reservation: Reservation
) {
  if (
    !reservation.guests
  ) {
    return "Guest";
  }

  return `${reservation.guests.first_name} ${reservation.guests.last_name}`;
}

function normaliseHousekeeping(
  value:
    | string
    | null
    | undefined
) {
  const cleaned =
    String(
      value ?? ""
    )
      .trim()
      .toLowerCase();

  if (
    cleaned === "dirty"
  ) {
    return "dirty";
  }

  if (
    cleaned === "cleaning"
  ) {
    return "cleaning";
  }

  return "clean";
}

function namibiaDate(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Windhoek", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function getLocalDateStringFromTimestamp(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : namibiaDate(date);
}

function getTodayString() {
  return namibiaDate(new Date());
}

function isOpenStay(reservation: Reservation) {
  return reservation.status === "checked_in" && !reservation.checked_out_at;
}

function isCurrentStay(reservation: Reservation, today: string) {
  return isOpenStay(reservation) &&
    reservation.arrival_date <= today && reservation.departure_date >= today;
}

function guestCount(reservations: Reservation[]) {
  return reservations.reduce((total, reservation) =>
    total + Math.max(0, Number(reservation.adults) || 0) +
      Math.max(0, Number(reservation.children) || 0), 0);
}

function currentRoomIds(stays: Reservation[], rooms: Room[], today: string) {
  const activeIds = new Set(rooms.map((room) => room.id));
  const occupied = new Set<string>();
  for (const stay of stays) {
    for (const item of stay.reservation_rooms ?? []) {
      if (item.room_id && activeIds.has(item.room_id) &&
        (item.arrival_date || stay.arrival_date) <= today &&
        (item.departure_date || stay.departure_date) >= today) {
        occupied.add(item.room_id);
      }
    }
  }
  return occupied;
}

function unavailableRoomIds(reservations: Reservation[], rooms: Room[], today: string) {
  const activeIds = new Set(rooms.map((room) => room.id));
  const blocked = new Set<string>();
  for (const reservation of reservations) {
    if (!["provisional", "confirmed"].includes(reservation.status) && !isOpenStay(reservation)) continue;
    for (const item of reservation.reservation_rooms ?? []) {
      if (!item.room_id || !activeIds.has(item.room_id)) continue;
      const arrival = item.arrival_date || reservation.arrival_date;
      const departure = item.departure_date || reservation.departure_date;
      // Departure day is not a reserved night. However, unresolved checked-in
      // stays past departure must be held until reception confirms their status.
      if ((arrival <= today && today < departure) ||
          (isOpenStay(reservation) && reservation.departure_date < today && arrival <= today)) {
        blocked.add(item.room_id);
      }
    }
  }
  return blocked;
}

async function fetchAllRows<T>(query: {
  range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
}): Promise<{ data: T[]; error: { message: string } | null }> {
  const rows: T[] = [];
  const pageSize = 500;
  for (let start = 0; ; start += pageSize) {
    const result = await query.range(start, start + pageSize - 1);
    if (result.error) return { data: [], error: result.error };
    const page = result.data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return { data: rows, error: null };
  }
}

function parseDate(
  value: string
) {
  const [
    year,
    month,
    day,
  ] = value
    .slice(0, 10)
    .split("-")
    .map(Number);

  return new Date(
    Date.UTC(
      year,
      month - 1,
      day
    )
  );
}

function formatFriendlyDate(
  value: string
) {
  return new Intl.DateTimeFormat(
    "en-NA",
    {
      weekday:
        "short",

      day:
        "2-digit",

      month:
        "short",

      year:
        "numeric",

      timeZone:
        "UTC",
    }
  ).format(
    parseDate(value)
  );
}

function formatShortDate(
  value: string
) {
  return new Intl.DateTimeFormat(
    "en-NA",
    {
      day:
        "2-digit",

      month:
        "short",

      timeZone:
        "UTC",
    }
  ).format(
    parseDate(value)
  );
}

// =========================================================
// NETPOS CRYSTAL THEME
// =========================================================

const BLUE = "#0D5FA8";
const DARK_BLUE = "#0D4F91";
const LIGHT_BLUE = "#EDF6FE";
const GREEN = "#1268B3";
const LIGHT_GREEN = "#EDF6FF";
const PAGE_BG = "#F6F9FC";
const TEXT = "#183A59";
const MUTED = "#71869A";

// =========================================================
// STYLES
// =========================================================

const pageStyle: CSSProperties = {
  minHeight: "calc(100vh - 100px)",
  maxWidth: 1500,
  margin: "0 auto",
  padding: "12px 22px 10px",
  fontFamily: 'Inter, "Segoe UI", Arial, sans-serif',
  color: TEXT,
  background:
    "linear-gradient(180deg,#F7FAFD 0%,#F5F8FB 100%)",
  boxSizing: "border-box",
};

const pageHeadingRow: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "flex-end",
  gap: 18,
  marginBottom: 9,
};

const eyebrowStyle: CSSProperties = {
  marginBottom: 4,
  color: GREEN,
  fontSize: 11.5,
  fontWeight: 900,
  letterSpacing: 0.9,
};

const titleStyle: CSSProperties = {
  margin: 0,
  fontSize: 28,
  lineHeight: 1,
  color: DARK_BLUE,
  fontWeight: 900,
};

const subtitleStyle: CSSProperties = {
  color: MUTED,
  fontSize: 13,
  marginTop: 5,
};

const frontDeskActions: CSSProperties = {
  display: "flex",
  alignItems: "flex-end",
  gap: 7,
};

const propertyArea: CSSProperties = {
  width: 235,
};

const propertyLabel: CSSProperties = {
  display: "block",
  color: "#668096",
  fontSize: 11.5,
  fontWeight: 900,
  letterSpacing: 0.65,
  marginBottom: 4,
};

const propertySelect: CSSProperties = {
  width: "100%",
  height: 34,
  padding: "0 10px",
  border: "1px solid #C9DAE7",
  borderRadius: 7,
  background: "#FFFFFF",
  color: TEXT,
  fontSize: 13,
  fontWeight: 800,
  outline: "none",
};

const newReservationButton: CSSProperties = {
  height: 34,
  border: "1px solid #0D5FA8",
  borderRadius: 7,
  background: BLUE,
  color: "#FFFFFF",
  padding: "0 13px",
  fontSize: 13,
  fontWeight: 900,
  cursor: "pointer",
  boxShadow: "0 3px 9px rgba(13,95,168,.14)",
};

const secondaryTopButton: CSSProperties = {
  height: 34,
  border: "1px solid #BFD3E2",
  borderRadius: 7,
  background: "#FFFFFF",
  color: BLUE,
  padding: "0 12px",
  fontSize: 13,
  fontWeight: 900,
  cursor: "pointer",
};

const summaryGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(7,minmax(0,1fr))",
  gap: 7,
  marginBottom: 8,
};

const summaryCard: CSSProperties = {
  minHeight: 67,
  padding: "9px 11px",
  borderWidth: 1,
  borderStyle: "solid",
  borderRadius: 9,
  background: "#FFFFFF",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 7,
  boxShadow: "0 3px 10px rgba(22,62,94,.04)",
};

const summaryBlue: CSSProperties = {
  borderColor: "#CFE0ED",
  background: "#FBFDFF",
};

const summaryGreen: CSSProperties = {
  borderColor: "#CFE7FF",
  background: "#FBFEFC",
};

const summaryWarning: CSSProperties = {
  borderColor: "#D5E1EA",
  background: "#FAFCFD",
};

const summaryOutstanding: CSSProperties = {
  borderColor: "#0A477E",
  background:
    "linear-gradient(135deg,#123F69 0%,#0B4E8A 100%)",
  boxShadow: "0 6px 16px rgba(8,58,107,.20)",
};

const summaryRevenue: CSSProperties = {
  borderColor: "#0D68B3",
  background:
    "linear-gradient(135deg,#0D6DB8 0%,#1680CF 100%)",
  boxShadow: "0 6px 16px rgba(13,109,184,.24)",
};

const summaryMoneyCard: CSSProperties = {
  flexDirection: "column",
  alignItems: "stretch",
  justifyContent: "space-between",
};

const summaryLabel: CSSProperties = {
  color: "#5F778C",
  fontSize: 11.5,
  fontWeight: 900,
  textTransform: "uppercase",
  marginBottom: 3,
  letterSpacing: 0.35,
};

const summaryDescription: CSSProperties = {
  color: "#8A99A7",
  fontSize: 11.5,
};

const summaryValue: CSSProperties = {
  fontSize: 29,
  lineHeight: 1,
  color: DARK_BLUE,
};

const summaryMoney: CSSProperties = {
  fontSize: 21,
  lineHeight: 1,
  color: "#FFFFFF",
  textAlign: "right",
  whiteSpace: "nowrap",
  letterSpacing: -0.35,
  textShadow: "0 1px 2px rgba(0,0,0,.12)",
};

const summaryMoneyLabel: CSSProperties = {
  color: "#FFFFFF",
  fontSize: 11.5,
  fontWeight: 900,
  textTransform: "uppercase",
  marginBottom: 2,
  letterSpacing: 0.4,
};

const summaryMoneyDescription: CSSProperties = {
  color: "rgba(255,255,255,.78)",
  fontSize: 10.5,
};

const propertyPerformancePanel: CSSProperties = {
  marginBottom: 9,
  border: "1px solid #CFE0ED",
  borderRadius: 10,
  background: "#FFFFFF",
  overflow: "hidden",
  boxShadow: "0 4px 14px rgba(19,67,108,.04)",
};

const propertyPerformanceHeader: CSSProperties = {
  minHeight: 38,
  padding: "7px 11px",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  borderBottom: "1px solid #E4ECF2",
  borderLeft: "4px solid #0D5FA8",
  background:
    "linear-gradient(90deg,#F4F9FD 0%,#FFFFFF 100%)",
};

const propertyPerformanceTitle: CSSProperties = {
  color: DARK_BLUE,
  fontSize: 12,
};

const propertyPerformanceSubtitle: CSSProperties = {
  marginTop: 2,
  color: MUTED,
  fontSize: 12,
};

const propertyPerformanceHint: CSSProperties = {
  color: BLUE,
  fontSize: 12,
  fontWeight: 800,
};

const propertyPerformanceTableWrap: CSSProperties = {
  overflowX: "auto",
  overflowY: "visible",
};

const propertyPerformanceTable: CSSProperties = {
  width: "100%",
  minWidth: 1180,
  borderCollapse: "collapse",
  tableLayout: "auto",
};

const propertyPerformanceTh: CSSProperties = {
  padding: "9px 12px",
  borderBottom: "1px solid #E8EEF3",
  background: "#F8FBFD",
  color: "#60778B",
  fontSize: 11.5,
  fontWeight: 900,
  textAlign: "center",
  whiteSpace: "nowrap",
};

const propertyPerformanceThLeft: CSSProperties = {
  ...propertyPerformanceTh,
  width: 250,
  minWidth: 250,
  textAlign: "left",
};

const propertyPerformanceRow: CSSProperties = {
  cursor: "pointer",
  borderBottom: "1px solid #EDF2F6",
};

const propertyPerformanceName: CSSProperties = {
  width: 250,
  minWidth: 250,
  padding: "10px 12px",
  color: TEXT,
  fontSize: 13,
  lineHeight: 1.35,
  textAlign: "left",
};

const propertyPerformanceTd: CSSProperties = {
  minWidth: 88,
  padding: "10px 12px",
  color: TEXT,
  fontSize: 13,
  textAlign: "center",
  whiteSpace: "nowrap",
};

const propertyPerformanceMoney: CSSProperties = {
  ...propertyPerformanceTd,
  color: DARK_BLUE,
  fontWeight: 900,
};

const dashboardGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns:
    "minmax(0,1.58fr) minmax(365px,.82fr)",
  gap: 7,
  alignItems: "start",
};

const leftColumn: CSSProperties = {
  display: "grid",
  gap: 7,
};

const rightColumn: CSSProperties = {
  display: "grid",
  gap: 7,
};

const panelStyle: CSSProperties = {
  border: "1px solid #D2E0EA",
  borderRadius: 10,
  background: "#FFFFFF",
  overflow: "hidden",
  boxShadow: "0 4px 14px rgba(19,67,108,.045)",
};

const panelHeader: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 10,
  padding: "9px 11px",
  borderBottom: "1px solid #E4ECF2",
  borderLeft: "4px solid",
  background:
    "linear-gradient(90deg,#F8FBFD 0%,#FFFFFF 100%)",
};

const panelHeadingRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 7,
};

const panelTitle: CSSProperties = {
  fontSize: 13,
  color: DARK_BLUE,
};

const panelSubtitle: CSSProperties = {
  color: MUTED,
  fontSize: 11.5,
  marginTop: 2,
};

const countBadge: CSSProperties = {
  minWidth: 20,
  height: 20,
  padding: "0 6px",
  borderRadius: 20,
  background: LIGHT_BLUE,
  color: BLUE,
  display: "flex",
  justifyContent: "center",
  alignItems: "center",
  fontSize: 12,
  fontWeight: 900,
};

const smallHeaderButton: CSSProperties = {
  border: "1px solid #BFD4E3",
  borderRadius: 6,
  background: "#FFFFFF",
  color: BLUE,
  padding: "5px 8px",
  fontSize: 11.5,
  fontWeight: 900,
  cursor: "pointer",
};

const guestRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0,1fr) 96px",
  borderBottom: "1px solid #EAF0F5",
};

const guestDetailsButton: CSSProperties = {
  border: 0,
  background: "#FFFFFF",
  padding: "9px 11px",
  textAlign: "left",
  display: "grid",
  gridTemplateColumns: "1.15fr 2.85fr",
  gap: 15,
  alignItems: "center",
  cursor: "pointer",
};

const guestPrimary: CSSProperties = {
  minWidth: 0,
};

const guestNameStyle: CSSProperties = {
  display: "block",
  fontSize: 12,
  color: TEXT,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const reservationNumber: CSSProperties = {
  display: "block",
  marginTop: 2,
  color: MUTED,
  fontSize: 11.5,
};

const guestInfoGroup: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(4,minmax(0,1fr))",
  gap: 10,
};

const infoLabel: CSSProperties = {
  display: "block",
  color: "#8293A2",
  fontSize: 13,
  fontWeight: 900,
  textTransform: "uppercase",
  marginBottom: 2,
};

const infoValue: CSSProperties = {
  display: "block",
  fontSize: 13,
  color: TEXT,
  whiteSpace: "nowrap",
};

const rowActionPrimary: CSSProperties = {
  margin: 7,
  border: 0,
  borderRadius: 6,
  background: GREEN,
  color: "#FFFFFF",
  padding: "7px 5px",
  fontSize: 12,
  fontWeight: 900,
  cursor: "pointer",
};

const rowActionSecondary: CSSProperties = {
  ...rowActionPrimary,
  background: BLUE,
};

const compactRow: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0,1fr) 86px",
  borderBottom: "1px solid #EAF0F5",
};

const compactOpenButton: CSSProperties = {
  border: 0,
  background: "#FFFFFF",
  padding: "8px 10px",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  textAlign: "left",
  cursor: "pointer",
};

const compactGuestName: CSSProperties = {
  fontSize: 11.5,
  color: TEXT,
};

const compactSubtext: CSSProperties = {
  marginTop: 2,
  color: MUTED,
  fontSize: 11.5,
};

const compactBalance: CSSProperties = {
  textAlign: "right",
  color: BLUE,
  fontSize: 11.5,
};

const compactActionButton: CSSProperties = {
  margin: 6,
  border: 0,
  borderRadius: 6,
  background: GREEN,
  color: "#FFFFFF",
  fontSize: 11.5,
  fontWeight: 900,
  cursor: "pointer",
};

const balanceRow: CSSProperties = {
  width: "100%",
  border: 0,
  borderBottom: "1px solid #EAF0F5",
  background: "#FFFFFF",
  padding: "8px 10px",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  textAlign: "left",
  cursor: "pointer",
};

const balanceGuest: CSSProperties = {
  fontSize: 11.5,
  color: TEXT,
};

const balanceAmount: CSSProperties = {
  color: BLUE,
  fontSize: 12,
};

const roomStatusGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2,minmax(0,1fr))",
  gap: 6,
  padding: 8,
};

const roomStatusCard: CSSProperties = {
  minHeight: 40,
  padding: "6px 8px",
  borderRadius: 7,
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 7,
  fontSize: 13,
};

const dirtyRoomCard: CSSProperties = {
  border: "1px solid #D6E1EA",
  background: "#F8FAFC",
};

const cleaningRoomCard: CSSProperties = {
  border: "1px solid #C7DDED",
  background: "#F1F8FD",
};

const roomNameText: CSSProperties = {
  display: "block",
  marginTop: 2,
  color: MUTED,
  fontSize: 11.5,
};

const roomStatusBadge: CSSProperties = {
  padding: "3px 6px",
  borderRadius: 15,
  fontSize: 13,
  fontWeight: 900,
};

const dirtyRoomBadge: CSSProperties = {
  background: "#E9EEF3",
  color: "#566B7E",
};

const cleaningRoomBadge: CSSProperties = {
  background: "#E5F2FB",
  color: BLUE,
};

const housekeepingClear: CSSProperties = {
  padding: "13px 11px",
  display: "flex",
  alignItems: "center",
  gap: 7,
  color: GREEN,
  fontSize: 13,
};

const housekeepingClearIcon: CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: "50%",
  background: LIGHT_GREEN,
  color: GREEN,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: 14,
  fontWeight: 900,
};

const housekeepingFooter: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  padding: "7px 10px",
  borderTop: "1px solid #E4ECF2",
  background: "#F7FCF9",
  color: GREEN,
  fontSize: 13,
};

const emptyRow: CSSProperties = {
  padding: "13px 11px",
  color: MUTED,
  fontSize: 13,
  display: "flex",
  alignItems: "center",
  gap: 8,
};

const emptyIcon: CSSProperties = {
  width: 21,
  height: 21,
  borderRadius: "50%",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: LIGHT_GREEN,
  color: GREEN,
  fontSize: 13,
  fontWeight: 900,
};

const successBox: CSSProperties = {
  marginBottom: 9,
  padding: "8px 11px",
  border: "1px solid #B8D3EA",
  borderRadius: 7,
  background: LIGHT_GREEN,
  color: "#0D5598",
  fontSize: 13,
  fontWeight: 800,
};

const errorBox: CSSProperties = {
  marginBottom: 9,
  padding: "8px 11px",
  border: "1px solid #B8D3EA",
  borderRadius: 7,
  background: "#F5F9FE",
  color: "#0D4F91",
  fontSize: 13,
};

const loadingBox: CSSProperties = {
  padding: 35,
  border: "1px solid #D2E0EA",
  borderRadius: 9,
  textAlign: "center",
  background: "#FFFFFF",
  color: MUTED,
  fontSize: 11.5,
};

const footerStyle: CSSProperties = {
  marginTop: 10,
  padding: "8px 10px",
  border: "1px solid #D2E0EA",
  borderRadius: 9,
  background: "#FFFFFF",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 15,
  boxShadow: "0 3px 10px rgba(22,62,94,.035)",
};

const workflowStrip: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 7,
};

const workflowStep: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 5,
  color: "#60778B",
  fontSize: 11.5,
};

const workflowNumber: CSSProperties = {
  width: 19,
  height: 19,
  borderRadius: "50%",
  background: LIGHT_BLUE,
  color: BLUE,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  fontSize: 11.5,
  fontWeight: 900,
};

const workflowArrow: CSSProperties = {
  color: "#A1AFBD",
  fontSize: 11.5,
};

const footerActions: CSSProperties = {
  display: "flex",
  gap: 6,
};

const footerButton: CSSProperties = {
  border: "1px solid #BFD3E2",
  borderRadius: 6,
  background: "#FFFFFF",
  color: BLUE,
  padding: "7px 10px",
  fontSize: 12,
  fontWeight: 900,
  cursor: "pointer",
};

const footerGreenButton: CSSProperties = {
  ...footerButton,
  borderColor: "#BDD7ED",
  background: LIGHT_GREEN,
  color: GREEN,
};

const footerPrimaryButton: CSSProperties = {
  ...footerButton,
  borderColor: BLUE,
  background: BLUE,
  color: "#FFFFFF",
};
