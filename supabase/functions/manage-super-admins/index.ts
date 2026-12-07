import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const origins = (Deno.env.get("ALLOWED_ORIGINS") ||
  "http://127.0.0.1:5501,http://localhost:5500").split(",").map((s) =>
    s.trim()
  );
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  const headers = {
    "Access-Control-Allow-Origin": origins.includes(origin) ? origin : "null",
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  try {
    const url = Deno.env.get("SUPABASE_URL")!,
      anon = Deno.env.get("SUPABASE_ANON_KEY")!,
      service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    if (!url || !anon || !service) {
      throw new Error("Supabase function secrets are not configured.");
    }
    const auth = req.headers.get("authorization");
    if (!auth?.startsWith("Bearer ")) {
      return new Response(
        JSON.stringify({ error: "Authentication required" }),
        { status: 401, headers },
      );
    }
    const caller = createClient(url, anon, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    const { data: { user } } = await caller.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: "Invalid session" }), {
        status: 401,
        headers,
      });
    }
    const { data: allowed, error: ae } = await caller.rpc("is_super_admin");
    if (ae || allowed !== true) {
      return new Response(
        JSON.stringify({ error: "Super Admin access required" }),
        { status: 403, headers },
      );
    }
    const email = String((await req.json()).email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid administrator email.");
    }
    const serviceClient = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await serviceClient.auth.admin.inviteUserByEmail(
      email,
      { redirectTo: `${origin}/super-admin.html` },
    );
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error("No user was created by the invitation.");
    const { error: insertError } = await serviceClient.from("super_admins")
      .upsert({ user_id: data.user.id, created_by: user.id, active: true });
    if (insertError) {
      throw new Error(
        `Invite sent but administrator authorization failed: ${insertError.message}`,
      );
    }
    await serviceClient.from("super_admin_activity").insert({
      admin_id: user.id,
      action: "super_admin_created",
      details: { user_id: data.user.id, email },
    });
    return new Response(JSON.stringify({ ok: true, email }), {
      status: 200,
      headers,
    });
  } catch (e) {
    return new Response(
      JSON.stringify({
        error: e instanceof Error
          ? e.message
          : "Unable to invite administrator.",
      }),
      { status: 400, headers },
    );
  }
});
