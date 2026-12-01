import { createClient } from "@supabase/supabase-js";

export async function POST(request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const accessToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";

  if (!accessToken) {
    return Response.json({ error: "Sign in to remove rooms or room types." }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    return Response.json({ error: "Property administration is unavailable." }, { status: 503 });
  }

  const admin = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: auth, error: authError } = await admin.auth.getUser(accessToken);
  if (authError || !auth.user) {
    return Response.json({ error: "Your sign-in session has expired." }, { status: 401 });
  }

  const { data: owner, error: ownerError } = await admin
    .from("staff_users")
    .select("id")
    .eq("auth_user_id", auth.user.id)
    .eq("role", "owner")
    .eq("is_active", true)
    .maybeSingle();

  if (ownerError) {
    return Response.json({ error: "Could not verify property permissions." }, { status: 500 });
  }
  if (!owner) {
    return Response.json({ error: "Only an owner can remove rooms or room types." }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const { id, propertyId, kind } = body ?? {};
  if (!isUuid(id) || !isUuid(propertyId) || (kind !== "room" && kind !== "roomType")) {
    return Response.json({ error: "Select a valid room or room type." }, { status: 400 });
  }

  const label = kind === "room" ? "room" : "room type";
  // Foreign keys prevent deletion while any records still use the room or type.
  const { data, error } = await admin
    .from(kind === "room" ? "rooms" : "room_types")
    .delete()
    .eq("property_id", propertyId)
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error?.code === "23503") {
    return Response.json(
      { error: `This ${label} is linked to other records and cannot be removed.` },
      { status: 409 }
    );
  }
  if (error) {
    return Response.json({ error: `Could not remove the ${label}.` }, { status: 500 });
  }
  if (!data) {
    return Response.json({ error: `This ${label} is no longer in the selected property.` }, { status: 404 });
  }

  return Response.json({ id: data.id });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}
