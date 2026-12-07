import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("POST required", { status: 405 });
  }
  try {
    const secret = Deno.env.get("SUBSCRIPTION_CRON_SECRET");
    if (!secret || req.headers.get("x-cron-secret") !== secret) {
      return new Response("Unauthorized", { status: 401 });
    }
    const url = Deno.env.get("SUPABASE_URL")!,
      service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      brevo = Deno.env.get("BREVO_API_KEY"),
      from = Deno.env.get("MAIL_FROM");
    if (!url || !service) {
      throw new Error("Supabase service configuration is missing.");
    }
    const db = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: queueError } = await db.rpc("queue_subscription_reminders");
    if (queueError) throw queueError;
    if (!brevo || !from) {
      return Response.json({
        ok: true,
        email: "not configured; in-app notices queued",
      });
    }
    const { data: items, error } = await db.from("subscription_notifications")
      .select("id,recipient_id,title,body").eq("channel", "email").in(
        "status",
        ["unread", "failed"],
      ).limit(300);
    if (error) throw error;
    let sent = 0;
    for (const n of items || []) {
      const { data: { user } } = await db.auth.admin.getUserById(
        n.recipient_id,
      );
      if (!user?.email) continue;
      const result = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": brevo, "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: { name: "EasyBILL", email: from },
          to: [{ email: user.email }],
          subject: n.title,
          htmlContent: `<p>${
            String(n.body).replace(
              /[&<>]/g,
              (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] || c),
            )
          }</p><p>Sign in to EasyBILL to review your subscription.</p>`,
        }),
      });
      if (result.ok) {
        await db.from("subscription_notifications").update({
          status: "sent",
          sent_at: new Date().toISOString(),
        }).eq("id", n.id);
        sent++;
      } else {await db.from("subscription_notifications").update({
          status: "failed",
        }).eq("id", n.id);}
    }
    return Response.json({ ok: true, sent, queued: (items || []).length });
  } catch (e) {
    return Response.json({
      error: e instanceof Error ? e.message : "Reminder processing failed.",
    }, { status: 500 });
  }
});
