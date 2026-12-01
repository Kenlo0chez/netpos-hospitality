import { createClient } from "@supabase/supabase-js";

export async function POST(request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const accessToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";

  if (!accessToken) {
    return Response.json({ error: "Sign in to remove rooms, room types, or rates." }, { status: 401 });
  }

  const body: { id?: unknown; propertyId?: unknown; kind?: unknown } | null =
    await request.json().catch(() => null);
  const { id, propertyId, kind } = body ?? {};
  const labels = { room: "room", roomType: "room type", rate: "rate" };
  if (!isUuid(id) || !isUuid(propertyId) || (kind !== "room" && kind !== "roomType" && kind !== "rate")) {
    return Response.json({ error: "Select a valid room, room type, or rate." }, { status: 400 });
  }

  const label = labels[kind];
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    return Response.json({ error: "Property administration is unavailable." }, { status: 503 });
  }

  const db = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const { data: removedId, error } = await db.rpc("netpos_remove_setup_room", {
    requested_property_id: propertyId,
    requested_id: id,
    requested_kind: kind,
  });

  if (error?.code === "42501") {
    return Response.json({ error: "Only an owner can remove rooms, room types, or rates." }, { status: 403 });
  }
  if (error?.code === "PGRST301" || error?.code === "PGRST303") {
    return Response.json({ error: "Your sign-in session is invalid or has expired." }, { status: 401 });
  }
  if (error?.code === "23503") {
    return Response.json(
      { error: error.message.startsWith("Remove or reassign")
        ? error.message
        : `This ${label} is linked to booking, quotation, or housekeeping records.` },
      { status: 409 }
    );
  }
  if (error) {
    return Response.json({ error: `Could not remove the ${label}.` }, { status: 500 });
  }
  if (!removedId) {
    return Response.json({ error: `This ${label} is no longer in the selected property.` }, { status: 404 });
  }

  return Response.json({ id: removedId });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}
