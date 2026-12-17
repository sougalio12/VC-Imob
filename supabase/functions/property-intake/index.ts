import { createClient } from "npm:@supabase/supabase-js@2.89.0";
import jpeg from "npm:jpeg-js@0.4.4";
import { validateFields } from "./fields.mjs";

const BUCKET = "property-intake";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const org = Deno.env.get("SELL_PROPERTY_ORGANIZATION_ID") ?? "";
const salt = Deno.env.get("SELL_PROPERTY_RATE_LIMIT_SALT") || key;
const url = Deno.env.get("SUPABASE_URL") ?? "";
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
const allowedOrigins = new Set([
  "https://valdineycapistranoimoveis.com.br", "https://www.valdineycapistranoimoveis.com.br",
  ...(Deno.env.get("SELL_PROPERTY_ALLOWED_ORIGINS") ?? "").split(",").map(origin => origin.trim().replace(/\/$/, ""))
].filter(Boolean));
const encoder = new TextEncoder();

class IntakeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const invalid = () => new IntakeError(422, "Confira os dados informados.");
const unavailable = () => new IntakeError(503, "Envio temporariamente indisponível. Tente novamente.");

function hex(data: ArrayBuffer) {
  return Array.from(new Uint8Array(data), value => value.toString(16).padStart(2, "0")).join("");
}

async function sign(value: string) {
  const secret = await crypto.subtle.importKey("raw", encoder.encode(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", secret, encoder.encode(value)));
}

async function limited(key: string, maximum: number, seconds: number) {
  const { data, error } = await admin!.rpc("consume_site_lead_rate_limit", {
    target_key: await sign(`intake-rate:${key}`), max_requests: maximum, window_seconds: seconds
  });
  if (error) throw unavailable();
  return data === true;
}

async function requireRate(key: string, maximum: number, seconds = 3600) {
  if (!await limited(key, maximum, seconds)) {
    throw new IntakeError(429, "Limite de envios atingido. Aguarde e tente novamente.");
  }
}

async function verifyToken(id: string, token: unknown) {
  if (!UUID.test(id) || typeof token !== "string" || !/^\d{13}\.[0-9a-f]{64}$/.test(token)) throw invalid();
  const [timestamp, provided] = token.split(".");
  const age = Date.now() - Number(timestamp);
  if (age < 1000 || age > 24 * 60 * 60 * 1000) throw new IntakeError(422, "O envio ainda não está pronto ou expirou. Tente novamente.");
  const expected = await sign(`intake-session:${org}:${id}:${timestamp}`);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ provided.charCodeAt(index);
  if (difference !== 0) throw invalid();
}

async function readBytes(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) throw new IntakeError(413, "O envio excede o tamanho permitido.");
  if (!request.body) throw invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new IntakeError(413, "O envio excede o tamanho permitido.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

async function readJson(request: Request) {
  const bytes = await readBytes(request, 30_000);
  try {
    const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw invalid();
    return result;
  } catch {
    throw invalid();
  }
}

function stripJpeg(bytes: Uint8Array) {
  const bad = () => new IntakeError(422, "A foto é inválida. Exclua-a e selecione a imagem novamente.");
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw bad();
  const clean = new Uint8Array(bytes.length);
  clean.set(bytes.subarray(0, 2));
  let output = 2;
  let position = 2;
  let scan = false;
  let ended = false;
  while (position < bytes.length) {
    const start = position;
    if (bytes[position++] !== 0xff) throw bad();
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    if (marker === 0xd9) {
      clean.set([0xff, 0xd9], output);
      output += 2;
      ended = true;
      break;
    }
    const length = bytes[position] * 256 + bytes[position + 1];
    const end = position + length;
    if (!(length >= 2) || end > bytes.length) throw bad();
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = bytes[position + 3] * 256 + bytes[position + 4];
      const width = bytes[position + 5] * 256 + bytes[position + 6];
      if (!(width > 0 && height > 0 && width <= 1280 && height <= 1280)) throw bad();
    }
    position = end;
    if (marker === 0xda) {
      scan = true;
      while (position < bytes.length - 1) {
        if (bytes[position] !== 0xff) { position++; continue; }
        const next = bytes[position + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) position += 2;
        else break;
      }
    }
    if ((marker < 0xe0 || marker > 0xef) && marker !== 0xfe) {
      clean.set(bytes.subarray(start, position), output);
      output += position - start;
    }
  }
  if (!scan || !ended) throw bad();
  const result = clean.slice(0, output);
  try {
    const decoded = jpeg.decode(result, { useTArray: true, tolerantDecoding: false, maxResolutionInMP: 2, maxMemoryUsageInMB: 32 });
    if (!(decoded.width > 0 && decoded.height > 0 && decoded.width <= 1280 && decoded.height <= 1280)) throw bad();
  } catch { throw bad(); }
  return result;
}

async function cleanOrphans() {
  try {
    if (!await limited(`cleanup:${org}`, 1, 600)) return;
    const { data, error } = await admin!.rpc("intake_orphan_paths", { target_organization: org });
    if (!error && data?.length) await admin!.storage.from(BUCKET).remove(data);
  } catch {
    // A coleta é independente do envio e volta a rodar em uma próxima sessão.
  }
}

Deno.serve(async request => {
  const origin = request.headers.get("origin") || "";
  if (!allowedOrigins.has(origin)) return new Response(null, { status: 403 });
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "apikey, content-type, x-intake-id, x-intake-token, x-photo-hash",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  const respond = (data: Record<string, unknown>, status = 200) => Response.json(data, { status, headers });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return respond({ error: "Método não permitido." }, 405);
  if (!admin || !salt || !org) return respond({ error: "Envio temporariamente indisponível." }, 503);

  try {
    const action = new URL(request.url).pathname.split("/").at(-1);
    const ip = (request.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim().slice(0, 128);
    if (action === "start") {
      await requireRate(`start:${ip}`, 15);
      const { requestId, website } = await readJson(request);
      if (typeof requestId !== "string" || !UUID.test(requestId) || website !== "") throw invalid();
      const timestamp = Date.now();
      const signature = await sign(`intake-session:${org}:${requestId}:${timestamp}`);
      const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<void>): void } }).EdgeRuntime;
      runtime?.waitUntil(cleanOrphans());
      return respond({ token: `${timestamp}.${signature}` });
    }

    if (action === "upload") {
      const id = request.headers.get("x-intake-id") || "";
      const hash = request.headers.get("x-photo-hash") || "";
      await verifyToken(id, request.headers.get("x-intake-token"));
      if (!HASH.test(hash) || request.headers.get("content-type") !== "image/jpeg") throw invalid();
      await requireRate(`upload:${ip}`, 180);
      await requireRate(`upload-request:${id}`, 45, 86400);
      const bytes = await readBytes(request, 1_500_000);
      if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== hash) throw invalid();
      const clean = stripJpeg(bytes);
      const { error } = await admin.storage.from(BUCKET).upload(`${org}/${id}/${hash}.jpg`, clean, {
        contentType: "image/jpeg", cacheControl: "0", upsert: false
      });
      if (error) {
        const apiError = error as { status?: number; statusCode?: string; message: string };
        if (apiError.status !== 409 && apiError.statusCode !== "409" && apiError.message !== "The resource already exists") throw unavailable();
      }
      return respond({ ok: true });
    }

    if (action !== "submit") return respond({ error: "Rota indisponível." }, 404);
    const { requestId, token, fields, photos, consent, publish, website } = await readJson(request);
    if (typeof requestId !== "string") throw invalid();
    await verifyToken(requestId, token);
    if (website !== "" || consent !== true || typeof publish !== "boolean" || !Array.isArray(photos) ||
      photos.length > 30 || photos.some(hash => typeof hash !== "string" || !HASH.test(hash)) ||
      new Set(photos).size !== photos.length) throw invalid();
    let validated: Record<string, unknown>;
    try { validated = validateFields(fields); }
    catch (problem) { throw new IntakeError(422, (problem as Error).message); }
    await requireRate(`submit:${ip}`, 12);
    await requireRate(`phone:${validated.phone}`, 6);
    const { data, error } = await admin.rpc("submit_property_intake", {
      target_organization: org, request_id: requestId, fields: validated, photo_hashes: photos, disclosure: publish
    });
    if (error?.message === "INTAKE_PHOTO_MISSING") throw new IntakeError(422, "Uma foto não chegou ao servidor. Exclua-a e selecione-a novamente.");
    if (error || !data) throw unavailable();
    return respond({ protocol: data });
  } catch (problem) {
    const error = problem instanceof IntakeError ? problem : unavailable();
    return respond({ error: error.message }, error.status);
  }
});
