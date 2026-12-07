import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

/*
 * EasyBILL subscription payments (Razorpay).  Actions (POST JSON):
 *   create-order  owner only  -> creates a Razorpay order + a PENDING payment row
 *   verify        owner only  -> checks signature + Razorpay API + amount, then activates/renews
 *   recheck       owner only  -> asks Razorpay about a PENDING/FAILED order (browser closed, etc.)
 *   cancel        owner only  -> records a cancelled/failed attempt (never touches subscriptions)
 * Secrets (Supabase Edge Function secrets, never in the browser):
 *   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, optional ALLOWED_ORIGINS.
 *   SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are injected by Supabase.
 */
const BUILT_IN_ORIGINS = [
  "http://127.0.0.1:5500",
  "http://localhost:5500",
  "http://127.0.0.1:5501", // Electron
  "http://localhost:5501",
];
const normalise = (v: string) => v.trim().replace(/\/+$/, "").toLowerCase();
const cors = (origin: string) => {
  const allowed = new Set(
    [...BUILT_IN_ORIGINS, ...(Deno.env.get("ALLOWED_ORIGINS") || "").split(",")]
      .map(normalise).filter(Boolean),
  );
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json",
    "Vary": "Origin",
  };
  if (origin && allowed.has(normalise(origin))) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
};
const json = (data: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(data), { status, headers });

class HttpError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}
const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, "0"))
    .join("");
const safeEqual = (a: string, b: string) => {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
};

Deno.serve(async (req) => {
  const headers = cors(req.headers.get("origin") || "");
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") {
    return json({ error: "POST required" }, 405, headers);
  }
  try {
    const url = Deno.env.get("SUPABASE_URL"),
      anon = Deno.env.get("SUPABASE_ANON_KEY"),
      service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
      key = Deno.env.get("RAZORPAY_KEY_ID"),
      secret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!url || !anon || !service || !key || !secret) {
      throw new HttpError(
        "Online payment is not configured yet. Ask EasyBILL support.",
        503,
      );
    }
    const auth = req.headers.get("authorization");
    if (!auth?.startsWith("Bearer ")) {
      throw new HttpError("Authentication required", 401);
    }
    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) throw new HttpError("Invalid session", 401);
    const body = await req.json().catch(() => ({}));
    const admin = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const rzAuth = { Authorization: `Basic ${btoa(`${key}:${secret}`)}` };
    const rz = async (path: string, init: RequestInit = {}) => {
      const r = await fetch(`https://api.razorpay.com/v1${path}`, {
        ...init,
        headers: {
          ...rzAuth,
          "Content-Type": "application/json",
          ...(init.headers || {}),
        },
      });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, data };
    };
    const requireOwner = async (businessId: string) => {
      const { data: m } = await admin.from("business_members").select(
        "role,is_active",
      ).eq("business_id", businessId).eq("user_id", user.id).maybeSingle();
      if (!m || m.role !== "owner" || m.is_active === false) {
        throw new HttpError("Business owner access is required.", 403);
      }
    };
    // Loads a payment row and proves the caller is an active owner of ITS business.
    const loadOwnedPayment = async (paymentId: unknown) => {
      if (typeof paymentId !== "string" || !paymentId) {
        throw new HttpError("Payment reference is required.");
      }
      const { data: row } = await admin.from("subscription_payments").select(
        "id,business_id,plan_id,amount,currency,status,method,gateway_order_id,subscription_id",
      ).eq("id", paymentId).maybeSingle();
      if (!row || row.method !== "razorpay" || !row.gateway_order_id) {
        throw new HttpError("Payment record was not found.", 404);
      }
      await requireOwner(row.business_id);
      return row;
    };
    // Confirms with Razorpay itself (not the browser) that this exact payment is captured for this order,
    // then asks the database to activate/renew. Used by both `verify` and `recheck`.
    const confirmAndApply = async (
      row: Record<string, any>,
      orderId: string,
      paymentIdAtGateway: string,
    ) => {
      if (row.gateway_order_id !== orderId) {
        throw new HttpError("Order does not match this payment.");
      }
      const order = await rz(`/orders/${encodeURIComponent(orderId)}`);
      if (!order.ok) {
        throw new HttpError("Razorpay could not confirm this order.", 502);
      }
      const planOk = order.data.notes?.plan_id === row.plan_id &&
        order.data.notes?.business_id === row.business_id;
      if (
        !planOk || Number(order.data.amount) !== Math.round(Number(row.amount) * 100) ||
        order.data.currency !== row.currency
      ) {
        throw new HttpError(
          "The Razorpay order does not match the selected plan.",
        );
      }
      let pay = await rz(`/payments/${encodeURIComponent(paymentIdAtGateway)}`);
      if (!pay.ok || pay.data.order_id !== orderId) {
        throw new HttpError("Razorpay has no such payment for this order.");
      }
      if (
        Number(pay.data.amount) !== Math.round(Number(row.amount) * 100) ||
        pay.data.currency !== row.currency
      ) {
        throw new HttpError(
          "The verified amount does not match the selected plan.",
        );
      }
      if (pay.data.status === "authorized") { // account not on auto-capture: capture the EXACT verified amount
        const cap = await rz(
          `/payments/${encodeURIComponent(paymentIdAtGateway)}/capture`,
          {
            method: "POST",
            body: JSON.stringify({
              amount: pay.data.amount,
              currency: pay.data.currency,
            }),
          },
        );
        if (!cap.ok) {
          return { state: "pending" as const };
        }
        pay = await rz(`/payments/${encodeURIComponent(paymentIdAtGateway)}`);
      }
      if (pay.data.status !== "captured") {
        return {
          state: pay.data.status === "failed" ? "failed" as const : "pending" as const,
          reason: pay.data.error_description || null,
        };
      }
      const { data: subId, error } = await admin.rpc(
        "apply_verified_razorpay_payment",
        {
          p_payment_id: row.id,
          p_order_id: orderId,
          p_gateway_payment_id: paymentIdAtGateway,
          p_amount_paise: Number(pay.data.amount),
          p_currency: pay.data.currency,
        },
      );
      if (error) throw new HttpError(error.message);
      const { data: sub } = await admin.from("business_subscriptions").select(
        "starts_at,expires_at",
      ).eq("id", subId).maybeSingle();
      return {
        state: "verified" as const,
        subscription_id: subId,
        expires_at: sub?.expires_at ?? null,
      };
    };

    if (body.action === "create-order") {
      const { business_id, plan_id } = body;
      if (!business_id || !plan_id) {
        throw new HttpError("Company and plan are required.");
      }
      await requireOwner(business_id);
      const { data: plan, error: pe } = await admin.from("subscription_plans")
        .select("id,name,price,currency,enabled").eq("id", plan_id)
        .maybeSingle(); // price ALWAYS comes from the database, never from the browser
      if (pe || !plan?.enabled) {
        throw new HttpError("Selected subscription plan is unavailable.");
      }
      const amount = Math.round(Number(plan.price) * 100);
      if (!Number.isFinite(amount) || amount < 100) {
        throw new HttpError("Razorpay requires a minimum payment of INR 1.");
      }
      const order = await rz("/orders", {
        method: "POST",
        body: JSON.stringify({
          amount,
          currency: plan.currency || "INR",
          receipt: `eb_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`,
          notes: { business_id, plan_id, user_id: user.id },
        }),
      });
      if (!order.ok) {
        throw new HttpError(
          order.data.error?.description || "Razorpay could not create an order.",
          502,
        );
      }
      // Owner JWT: the database re-checks owner role, plan and price (p_amount) itself.
      const { data: paymentId, error } = await userClient.rpc(
        "owner_create_razorpay_order",
        {
          p_business_id: business_id,
          p_plan_id: plan_id,
          p_order_id: order.data.id,
          p_amount: Number(plan.price),
        },
      );
      if (error) throw new HttpError(error.message);
      return json({
        key_id: key, // public key id only; the secret never leaves this function
        order_id: order.data.id,
        amount: order.data.amount,
        currency: order.data.currency,
        payment_id: paymentId,
        plan_name: plan.name,
      }, 200, headers);
    }

    if (body.action === "verify") {
      const {
        payment_id,
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      } = body;
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        throw new HttpError("Razorpay verification fields are incomplete.");
      }
      const row = await loadOwnedPayment(payment_id);
      const mac = await crypto.subtle.sign(
        "HMAC",
        await crypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(secret),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        ),
        new TextEncoder().encode(`${razorpay_order_id}|${razorpay_payment_id}`),
      );
      if (!safeEqual(hex(mac), String(razorpay_signature).toLowerCase())) {
        throw new HttpError("Payment signature verification failed.");
      }
      const result = await confirmAndApply(
        row,
        String(razorpay_order_id),
        String(razorpay_payment_id),
      );
      if (result.state === "failed") {
        await admin.rpc("mark_razorpay_payment_failed", {
          p_payment_id: row.id,
          p_order_id: row.gateway_order_id,
          p_reason: (result as any).reason || "Payment failed at Razorpay",
        });
      }
      return json({ ok: result.state === "verified", ...result }, 200, headers);
    }

    if (body.action === "recheck") { // no browser callback needed: Razorpay is asked directly
      const row = await loadOwnedPayment(body.payment_id);
      if (row.status === "verified") {
        return json({ ok: true, state: "verified", subscription_id: row.subscription_id }, 200, headers);
      }
      const list = await rz(
        `/orders/${encodeURIComponent(row.gateway_order_id)}/payments`,
      );
      if (!list.ok) {
        throw new HttpError("Razorpay could not be reached. Try again shortly.", 502);
      }
      const items: any[] = list.data.items || [];
      const paid = items.find((p) => p.status === "captured") ||
        items.find((p) => p.status === "authorized");
      if (!paid) return json({ ok: false, state: "pending" }, 200, headers);
      const result = await confirmAndApply(row, row.gateway_order_id, paid.id);
      return json({ ok: result.state === "verified", ...result }, 200, headers);
    }

    if (body.action === "cancel") { // modal closed or payment.failed callback: history only
      const row = await loadOwnedPayment(body.payment_id);
      const { data: state, error } = await admin.rpc(
        "mark_razorpay_payment_failed",
        {
          p_payment_id: row.id,
          p_order_id: row.gateway_order_id,
          p_reason: String(body.reason || "Payment was cancelled").slice(0, 300),
        },
      );
      if (error) throw new HttpError(error.message);
      return json({ ok: true, state }, 200, headers);
    }
    throw new HttpError("Unsupported payment action.");
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    if (!(e instanceof HttpError)) console.error("subscription-payments:", e);
    return json({
      error: e instanceof Error ? e.message : "Payment processing failed.",
    }, status, headers);
  }
});
