// Daily phone reminders: sends one notification per subscribed phone listing what's overdue / due soon.
// Called by pg_cron (job "daily-reminders") with the x-cron-secret header. ?test=1 sends to all phones even if nothing is due.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  const { data: conf, error: confErr } = await sb.rpc("get_push_config");
  if (confErr || !conf) return json({ error: "config" }, 500);
  if (req.headers.get("x-cron-secret") !== conf.cron_secret) return json({ error: "unauthorized" }, 401);
  const test = new URL(req.url).searchParams.get("test") === "1";

  webpush.setVapidDetails("https://pinkbird-fleet.netlify.app", conf.vapid_public, conf.vapid_private);

  const [{ data: status }, { data: units }, { data: idle }, { data: subs }] = await Promise.all([
    sb.from("service_status").select("unit_id,name,status").in("status", ["overdue", "due_soon"]),
    sb.from("units").select("id,name,sort_order").eq("active", true),
    sb.from("idle_units").select("name,days_idle"),
    sb.from("push_subscriptions").select("*"),
  ]);
  const nameOf = new Map((units ?? []).map((u) => [u.id, u.name]));
  const over = (status ?? []).filter((s) => s.status === "overdue");
  const soon = (status ?? []).filter((s) => s.status === "due_soon");
  const idleList = idle ?? [];
  if (!over.length && !soon.length && !idleList.length && !test) return json({ sent: 0, reason: "nothing due" });

  const parts: string[] = [];
  if (over.length) parts.push(`${over.length} overdue`);
  if (soon.length) parts.push(`${soon.length} due soon`);
  if (idleList.length) parts.push(`${idleList.length} sitting 30+ days`);
  const top = [...over, ...soon].slice(0, 3).map((s) => `${nameOf.get(s.unit_id)}: ${s.name}`);
  const payload = JSON.stringify({
    title: parts.length ? `Maintenance: ${parts.join(", ")}` : "Pink Bird Fleet: reminders are working",
    body: top.length ? top.join("\n") + (over.length + soon.length > 3 ? "\n…and more" : "") : (idleList.length ? `Run: ${idleList.map((i) => i.name).join(", ")}` : "Nothing is due right now."),
    url: "./#/home", tag: "daily",
  });

  let sent = 0, removed = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { await sb.from("push_subscriptions").delete().eq("id", s.id); removed++; }
    }
  }
  return json({ sent, removed, overdue: over.length, due_soon: soon.length, idle: idleList.length });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
