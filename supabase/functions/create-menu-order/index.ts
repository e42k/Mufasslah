import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply(405, { message: "طريقة الطلب غير مدعومة." });

  if (!request.headers.get("apikey")) return reply(401, { message: "تعذر التحقق من التطبيق." });

  // Cloudflare's client-IP header is present in the project's gateway logs.
  const clientIp = (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0] ||
    ""
  ).trim();
  if (!clientIp) return reply(400, { message: "تعذر التحقق من مصدر الاتصال. حاول مرة أخرى." });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return reply(400, { message: "بيانات الطلب غير صالحة." });
  }

  const items = body.p_items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
    return reply(400, { message: "السلة غير صالحة. حدّث الصفحة وحاول مجدداً." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return reply(500, { message: "خدمة الطلبات غير مهيأة حالياً." });
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientIp));
  const ipHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: allowed, error: rateError } = await supabase.rpc(
    "consume_menu_order_rate_limit",
    { p_ip_hash: ipHash },
  );
  if (rateError) return reply(503, { message: "تعذر التحقق من الطلب الآن. حاول بعد قليل." });
  if (allowed !== true) {
    return reply(429, { message: "وصلت للحد المؤقت للطلبات من هذا الاتصال. انتظر قليلاً ثم حاول مجدداً." });
  }

  const customerName = typeof body.p_customer_name === "string" ? body.p_customer_name.slice(0, 80) : null;
  const notes = typeof body.p_notes === "string" ? body.p_notes.slice(0, 500) : null;

  const { data, error } = await supabase.rpc("create_counter_order", {
    p_items: items,
    p_customer_name: customerName,
    p_notes: notes,
  });

  if (error) return reply(400, { message: error.message || "تعذر إنشاء الطلب." });
  return reply(201, data as Record<string, unknown>);
});
