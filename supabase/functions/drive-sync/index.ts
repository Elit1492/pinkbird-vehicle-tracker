// Feeds the Google Apps Script that copies service photos/documents into Erik's Google Drive.
// Auth: x-sync-secret header must equal the Vault secret "drive_sync_secret".
//   GET            -> { files: [{ id, folder, name, mime, url }] }  (up to 20 not-yet-copied files; url valid 15 min)
//   POST {id, drive_file_id} -> marks that file as copied
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  const { data: secret } = await sb.rpc("get_drive_sync_secret");
  if (!secret || req.headers.get("x-sync-secret") !== secret) return json({ error: "unauthorized" }, 401);

  if (req.method === "POST") {
    const { id, drive_file_id } = await req.json().catch(() => ({}));
    if (!id) return json({ error: "id required" }, 400);
    const { error } = await sb.from("service_files").update({ drive_synced_at: new Date().toISOString(), drive_file_id: drive_file_id ?? null }).eq("id", id);
    return error ? json({ error: error.message }, 500) : json({ ok: true });
  }

  const { data, error } = await sb.from("service_files")
    .select("id, file_name, title, doc_type, mime, path, uploaded_at, units(name), service_logs(performed_on, description, service_items(name))")
    .is("drive_synced_at", null).order("uploaded_at").limit(20);
  if (error) return json({ error: error.message }, 500);
  const files = [];
  for (const f of data ?? []) {
    // deno-lint-ignore no-explicit-any
    const r = f as any;
    const { data: signed } = await sb.storage.from("service-files").createSignedUrl(r.path, 900);
    if (!signed) continue;
    const date = r.service_logs?.performed_on ?? new Date(r.uploaded_at).toLocaleDateString("en-CA", { timeZone: "America/Denver" });
    const base = r.file_name.replace(/\.[A-Za-z0-9]{1,6}$/, "");
    const ext = (r.file_name.match(/\.[A-Za-z0-9]{1,6}$/) ?? [""])[0];
    // service file: "2026-12-16 Oil change - receipt.pdf"; paper: "2026-12-16 Insurance card - Progressive - scan.pdf"
    const what = r.service_logs ? (r.service_logs.service_items?.name ?? (r.service_logs.description ?? "Service").slice(0, 40)) : (r.title ?? r.doc_type ?? "Paper");
    const label = base.slice(0, 60);
    files.push({ id: r.id, folder: (r.units?.name ?? "Unknown").replace(/[\\/]/g, "-") + (r.service_logs ? "" : "/Papers"), name: `${date} ${what} - ${label}${ext}`.replace(/[\\/:*?"<>|]/g, "-"), mime: r.mime, url: signed.signedUrl });
  }
  return json({ files });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
