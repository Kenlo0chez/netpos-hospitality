import { createClient } from "@supabase/supabase-js";

export async function POST(request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const accessToken = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";

  if (!accessToken) {
    return Response.json({ error: "Sign in to remove a property." }, { status: 401 });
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
    return Response.json({ error: "Only an owner can remove a property." }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const id = body?.id;
  if (typeof id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    return Response.json({ error: "Select a valid property." }, { status: 400 });
  }

  // Archive the property by retaining its ID and all linked records.
  const { data: property, error } = await admin
    .from("properties")
    .update({ is_active: false })
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error) {
    return Response.json({ error: "Could not remove the property." }, { status: 500 });
  }
  if (!property) {
    return Response.json({ error: "Property was not found." }, { status: 404 });
  }

  return Response.json({ id: property.id });
}
