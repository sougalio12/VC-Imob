export class PropertyMailError extends Error {
  constructor(public code: "retry" | "rejected" | "configuration", message: string) {
    super(message);
  }
}

export function propertyMailAddresses() {
  const from = Deno.env.get("SELL_PROPERTY_FROM_EMAIL");
  const recipient = Deno.env.get("SELL_PROPERTY_RECIPIENT_EMAIL");
  if (!from || !recipient) throw new PropertyMailError("configuration", "Email recipient/from not configured");
  return { from, to: [recipient] };
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

export function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(binary);
}

export async function sendPropertyMail(payload: Record<string, unknown>, idempotencyKey: string) {
  const mode = Deno.env.get("SELL_PROPERTY_EMAIL_MODE") || "disabled";
  if (mode === "mock") {
    if (Deno.env.get("SELL_PROPERTY_ALLOW_MOCK") !== "true") throw new PropertyMailError("configuration", "Mock transport is disabled");
    const url = Deno.env.get("SELL_PROPERTY_EMAIL_MOCK_URL");
    if (!url) throw new PropertyMailError("configuration", "Mock transport not configured");
    const response = await fetch(`${url.replace(/\/$/, "")}/send`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
    });
    if (!response.ok) throw new PropertyMailError("retry", `Mock transport HTTP ${response.status}`);
    return null;
  }
  const key = Deno.env.get("RESEND_API_KEY");
  if (mode !== "resend" || !key) throw new PropertyMailError("configuration", "Email provider not configured");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) {
    const retry = response.status >= 500 || [408, 409, 429].includes(response.status);
    throw new PropertyMailError(retry ? "retry" : "rejected", `Email transport HTTP ${response.status}`);
  }
  const data = await response.json();
  if (typeof data.id !== "string") throw new PropertyMailError("retry", "Email transport response missing ID");
  return data.id;
}
