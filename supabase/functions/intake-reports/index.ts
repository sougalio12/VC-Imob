import { createClient } from "npm:@supabase/supabase-js@2.89.0";
import { PropertyMailError, propertyMailAddresses, sendPropertyMail } from "../_shared/property-mail.ts";
import { buildReport, type Snapshot } from "./pdf.ts";
import { SITE, fileName, makeIntakeEmail } from "./mail.ts";

const apiUrl = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(apiUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const organization = Deno.env.get("SELL_PROPERTY_ORGANIZATION_ID");
const isUuid = (value: unknown): value is string => typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);
const bucket = admin.storage.from("intake-reports");
const basePath = (org: string, id: string) => `${org}/${id}`;

async function readPhoto(snapshot: Snapshot, path: string) {
  if (!organization || !path.startsWith(`${organization}/${snapshot.id}/`) || !/^[\da-f/-]+\.jpg$/.test(path)) {
    throw new Error("invalid_photo_reference");
  }
  const { data, error } = await admin.storage.from("property-intake").download(path);
  if (error || !data || data.size > 1_500_000) throw new Error("photo_unavailable");
  return new Uint8Array(await data.arrayBuffer());
}

async function generateNext() {
  const { data, error } = await admin.rpc("claim_intake_report", { target_organization: organization });
  if (error) throw new Error("generation_claim_failed");
  const report = data?.[0];
  if (!report) return;
  const { id, lease, snapshot, attempts } = report as { id: string; lease: string; snapshot: Snapshot; attempts: number };
  let result;
  try {
    const photos: Uint8Array[] = [];
    for (let offset = 0; offset < snapshot.photos.length; offset += 4) {
      photos.push(...await Promise.all(snapshot.photos.slice(offset, offset + 4).map(path => readPhoto(snapshot, path))));
    }
    const built = await buildReport(snapshot, photos);
    const prefix = basePath(organization!, id);
    const files: [string, Uint8Array][] = [[`${prefix}/${lease}/ficha.pdf`, built.attachment]];
    if (built.photoReport) files.push([`${prefix}/${lease}/fotos.pdf`, built.photoReport]);
    for (const [path, data] of files) {
      const { error } = await bucket.upload(path, data, { contentType: "application/pdf", cacheControl: "0", upsert: false });
      if (error) throw new Error("report_storage_failed");
    }
    result = { status: "ready", pdf_bytes: built.attachment.byteLength, separate_photos: !!built.photoReport, lease_until: null };
  } catch {
    result = { status: attempts >= 4 ? "failed" : "pending", lease: null, lease_until: null,
      available_at: new Date(Date.now() + attempts * 120_000).toISOString() };
  }
  const saved = await admin.from("intake_reports").update(result).eq("id", id).eq("lease", lease);
  if (saved.error) throw new Error("generation_completion_failed");
}

async function sendNext() {
  const { data, error } = await admin.rpc("claim_intake_delivery", { target_organization: organization });
  if (error) throw new Error("delivery_claim_failed");
  const delivery = data?.[0];
  if (!delivery) return;
  let outcome = "accepted";
  let transportId = null;
  try {
    const addresses = propertyMailAddresses();
    const report = await admin.from("intake_reports").select("lease").eq("id", delivery.report_id).eq("status", "ready").single();
    if (report.error || !isUuid(report.data?.lease)) throw new Error("report_unavailable");
    const path = `${basePath(organization!, delivery.report_id)}/${report.data.lease}/ficha.pdf`;
    const { data, error } = await bucket.download(path);
    if (error || !data || data.size !== delivery.pdf_bytes) throw new Error("report_unavailable");
    const payload = makeIntakeEmail(delivery.snapshot, delivery.report_id, new Uint8Array(await data.arrayBuffer()), delivery.separate_photos);
    transportId = await sendPropertyMail({ ...addresses, ...payload }, `property-intake/${delivery.id}`);
  } catch (problem) {
    outcome = problem instanceof PropertyMailError ? problem.code : "retry";
  }
  const finished = await admin.rpc("finish_intake_delivery", { delivery_id: delivery.id, lease_id: delivery.lease, result: outcome, provider_id: transportId });
  if (finished.error) throw new Error("delivery_completion_failed");
}

async function cleanOrphans() {
  const { data, error } = await admin.rpc("intake_report_orphans", { target_organization: organization });
  if (error) throw new Error("report_cleanup_failed");
  if (data?.length && (await bucket.remove(data)).error) throw new Error("report_cleanup_failed");
}

async function validWorker(request: Request) {
  const provided = request.headers.get("x-intake-worker") || "";
  if (!/^[\da-f]{64}$/.test(provided)) return false;
  const { data, error } = await admin.rpc("intake_worker_token");
  if (error || typeof data !== "string" || data.length !== provided.length) return false;
  let difference = 0;
  for (let i = 0; i < provided.length; i++) difference |= provided.charCodeAt(i) ^ data.charCodeAt(i);
  return difference === 0;
}

Deno.serve(async request => {
  const action = new URL(request.url).pathname.split("/").at(-1);
  if (action === "work") {
    if (request.method !== "POST" || !await validWorker(request)) return new Response(null, { status: 403 });
    if (!organization) return new Response(null, { status: 503 });
    const results = await Promise.allSettled([generateNext(), sendNext(), cleanOrphans()]);
    return new Response(null, { status: results.some(result => result.status === "rejected") ? 503 : 204 });
  }

  const origin = request.headers.get("origin");
  if (origin !== SITE && origin !== SITE.replace("://", "://www.")) return new Response(null, { status: 403 });
  const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "apikey, authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Cache-Control": "no-store", Vary: "Origin" };
  const reply = (status: number, body = {}) => Response.json(body, { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (action !== "link" || request.method !== "POST") return reply(404);
  const token = request.headers.get("authorization") || "";
  if (!token.startsWith("Bearer ")) return reply(401);
  if (Number(request.headers.get("content-length")) > 1024) return reply(413);
  const user = await admin.auth.getUser(token.slice(7));
  if (user.error || !user.data.user) return reply(401);
  let body;
  try { body = await request.json(); } catch { return reply(400); }
  const id = body?.report;
  if (!isUuid(id) || !["ficha", "fotos"].includes(body?.part)) return reply(400);
  const userClient = createClient(apiUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: token } }, auth: { persistSession: false }
  });
  const { data, error } = await userClient.from("intake_reports")
    .select("id,request_id,organization_id,status,separate_photos").eq("id", id).maybeSingle();
  if (error || !data) return reply(404);
  if (data.status !== "ready" || (body.part === "fotos" && !data.separate_photos)) return reply(409);
  const key = await admin.from("intake_reports").select("lease").eq("id", id).single();
  if (key.error || !isUuid(key.data?.lease)) return reply(503);
  const name = body.part === "fotos" ? `Relatorio_Fotografico_${data.request_id}.pdf` : fileName(data.request_id);
  const signed = await bucket.createSignedUrl(`${basePath(data.organization_id, id)}/${key.data.lease}/${body.part}.pdf`, 300,
    body.download === true ? { download: name } : undefined);
  if (signed.error || !signed.data) return reply(503);
  return reply(200, { url: signed.data.signedUrl });
});
