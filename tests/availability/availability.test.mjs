import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  checkAvailability,
  syncIncident,
} from "../../scripts/monitor-availability.mjs";
const source = readFileSync("crm/js/supabase.js", "utf8");
const original = {
  access_token: "cached-access",
  refresh_token: "cached-refresh",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: "u1" },
};
function harness(responses, session = original) {
  const local = new Map(
      session ? [["vc-imob-session", JSON.stringify(session)]] : [],
    ),
    temporary = new Map(),
    calls = [];
  const storage = (map) => ({
    getItem: (k) => map.get(k) || null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  });
  const context = vm.createContext({
    console: { error() {} },
    Date,
    Error,
    JSON,
    TypeError,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage: storage(local),
    sessionStorage: storage(temporary),
    CRM_CONFIG: {
      supabaseUrl: "https://example.invalid",
      supabasePublishableKey: "public-test-key",
    },
    isSupabaseConfigured: () => true,
    fetch: async (url, options) => {
      calls.push({ url, options });
      const r = responses.shift();
      if (r instanceof Error) throw r;
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: async () => r.data || {},
        text: async () => JSON.stringify(r.data || {}),
      };
    },
  });
  vm.runInContext(source, context);
  return {
    context,
    local,
    calls,
    run: (code) => vm.runInContext(code, context),
  };
}
test("server pause is distinct from authentication and does not erase a session", async () => {
  const h = harness([{ status: 540 }]);
  assert.ok(await h.run("getValidSession({verify:true})"));
  assert.equal(h.run("getCrmSessionFailure().category"), "server");
  assert.match(h.run("getCrmSessionFailure().message"), /pausado/);
  assert.equal(
    JSON.parse(h.local.get("vc-imob-session")).refresh_token,
    "cached-refresh",
  );
});
test("transport failure is a connection error, preserving tokens", async () => {
  const h = harness([new TypeError("DNS failure")]);
  await h.run("getValidSession({verify:true})");
  assert.equal(h.run("getCrmSessionFailure().category"), "connection");
  assert.ok(h.local.has("vc-imob-session"));
});
test("invalid credentials, permission, rate limit and server errors have different categories", async () => {
  for (const [status, data, category] of [
    [400, { code: "invalid_credentials" }, "authentication"],
    [403, {}, "authorization"],
    [429, {}, "rate_limit"],
    [503, {}, "server"],
    [401, { message: "Invalid API key" }, "configuration"],
  ]) {
    const h = harness([{ status, data }], null);
    await assert.rejects(
      h.run("signInWithPassword('test@example.invalid','test-password')"),
      (e) => e.category === category,
    );
  }
});
test("expired refresh token is cleared only after explicit auth rejection", async () => {
  const h = harness([{ status: 401 }, { status: 400 }]);
  assert.equal(await h.run("getValidSession({verify:true})"), null);
  assert.equal(h.local.has("vc-imob-session"), false);
});
test("invalid API key does not destroy the existing refresh token", async () => {
  const h = harness([{ status: 401, data: { message: "Invalid API key" } }], {
    ...original,
    expires_at: 1,
  });
  await h.run("getValidSession({verify:true})");
  assert.equal(h.run("getCrmSessionFailure().category"), "configuration");
  assert.ok(h.local.has("vc-imob-session"));
});
test("temporary refresh failure stops a write before sending a stale token", async () => {
  const h = harness([{ status: 503 }], { ...original, expires_at: 1 });
  await assert.rejects(
    h.run("supabaseRequest('/rest/v1/leads',{method:'POST',body:'{}'})"),
    (e) => e.category === "server",
  );
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /refresh_token/);
});
test("business writes are never automatically retried", async () => {
  const h = harness([{ status: 503 }]);
  await assert.rejects(
    h.run("supabaseRequest('/rest/v1/leads',{method:'POST',body:'{}'})"),
    (e) => e.category === "server",
  );
  assert.equal(h.calls.length, 1);
});
test("bounded fetch timeout reports connection failure", async () => {
  const h = harness([]);
  h.context.setTimeout = (fn) => setTimeout(fn, 5);
  h.context.fetch = (url, options) =>
    new Promise((resolve, reject) =>
      options.signal.addEventListener("abort", () =>
        reject(new Error("aborted")),
      ),
    );
  await assert.rejects(
    h.run("signInWithPassword('test@example.invalid','test')"),
    (e) => e.category === "connection" && e.code === "REQUEST_TIMEOUT",
  );
});
test("server recovery verifies the preserved session without re-login", async () => {
  const h = harness([{ status: 503 }, { status: 200, data: { id: "u1" } }]);
  await h.run("getValidSession({verify:true})");
  assert.ok(h.run("getCrmSessionFailure()"));
  assert.equal((await h.run("getValidSession({verify:true})")).user.id, "u1");
  assert.equal(h.run("getCrmSessionFailure()"), null);
});
test("gateway 404 cannot grant legacy plan access", async () => {
  const context = vm.createContext({
    Error,
    isDemoMode: () => false,
    getActiveOrganizationId: async () => "org",
    supabaseRequest: async () => {
      const e = new Error("gateway unavailable");
      e.status = 404;
      throw e;
    },
  });
  vm.runInContext(readFileSync("crm/js/data.js", "utf8"), context);
  await assert.rejects(
    vm.runInContext(
      "getActiveOrganizationId=async()=>'org';getMyAccessState()",
      context,
    ),
    /gateway/,
  );
});
const config = {
  site: "https://site.invalid",
  supabaseUrl: "https://db.invalid",
  key: "public-test-key",
};
function healthyFetch(url) {
  let body = url.includes("/health")
    ? JSON.stringify({ name: "GoTrue" })
    : url.includes("/rpc/")
      ? "[]"
      : url.includes(".js")
        ? "function getValidSession(){}"
        : url.includes("/crm/")
          ? "<html>loginForm</html>"
          : "<html>vc-imob-2</html>";
  return Promise.resolve({ ok: true, status: 200, text: async () => body });
}
test("monitor checks hosting, CRM, auth and real database API without writing records", async () => {
  const calls = [];
  const checks = await checkAvailability(config, (url, options) => {
    calls.push({ url, options });
    return healthyFetch(url);
  });
  assert.ok(checks.every((c) => c.ok));
  assert.equal(calls.filter((c) => c.options.method === "POST").length, 1);
  assert.match(
    calls.find((c) => c.options.method === "POST").url,
    /list_public_properties/,
  );
  assert.doesNotMatch(
    JSON.stringify(checks),
    /public-test-key|getValidSession|GoTrue/,
  );
});
test("empty published catalog is healthy but an HTML 200 response is not", async () => {
  const good = await checkAvailability(config, healthyFetch);
  assert.ok(good.find((c) => c.name === "database-api").ok);
  const bad = await checkAvailability(config, (url) =>
    url.includes("/rpc/")
      ? Promise.resolve({
          ok: true,
          status: 200,
          text: async () => "<html>fallback</html>",
        })
      : healthyFetch(url),
  );
  assert.equal(
    bad.find((c) => c.name === "database-api").kind,
    "unexpected_response",
  );
});
test("monitor distinguishes paused project and DNS and retries reads only once", async () => {
  let attempts = 0;
  const checks = await checkAvailability(config, (url) => {
    if (url.includes("/health")) {
      attempts++;
      return Promise.resolve({ ok: false, status: 540 });
    }
    if (url.includes("/rpc/")) {
      const e = new Error("lookup");
      e.cause = { code: "ENOTFOUND" };
      throw e;
    }
    return healthyFetch(url);
  });
  assert.equal(attempts, 2);
  assert.equal(checks.find((c) => c.name === "auth").kind, "paused");
  assert.equal(checks.find((c) => c.name === "database-api").kind, "dns");
});
test("alerts open once, deduplicate, update only on changes and close on recovery", async () => {
  const issues = [],
    calls = [];
  const request = async (method, path, data) => {
    calls.push({ method, path, data });
    if (method === "GET") return issues.filter((i) => i.state === "open");
    if (method === "POST" && path.endsWith("/issues")) {
      const issue = {
        ...data,
        number: 1,
        user: { login: "github-actions[bot]" },
        state: "open",
      };
      issues.push(issue);
      return issue;
    }
    if (method === "PATCH") Object.assign(issues[0], data);
    return {};
  };
  const options = {
    request,
    repository: "sougalio12/VC-Imob",
    runUrl: "https://github.com/example/actions/1",
  };
  const bad = [
      { name: "auth", ok: false, status: 540, kind: "paused", durationMs: 5 },
    ],
    good = [
      { name: "auth", ok: true, status: 200, kind: "healthy", durationMs: 4 },
    ];
  assert.equal(await syncIncident(bad, options), "opened");
  assert.equal(
    await syncIncident([{ ...bad[0], durationMs: 20 }], options),
    "unchanged",
  );
  assert.equal(
    calls.filter((c) => c.method === "POST" && c.path.endsWith("/issues"))
      .length,
    1,
  );
  assert.equal(
    await syncIncident([{ ...bad[0], status: 503, kind: "http" }], options),
    "updated",
  );
  assert.equal(await syncIncident(good, options), "recovered");
  assert.equal(issues[0].state, "closed");
});

test("a response body that stalls is also bounded and does not erase the session", async () => {
  const h = harness([]);
  h.context.setTimeout = (fn) => setTimeout(fn, 5);
  h.context.fetch = async () => ({
    ok: true,
    status: 200,
    json: () => new Promise(() => {}),
  });
  await assert.rejects(
    h.run("signInWithPassword('test@example.invalid','test')"),
    (e) => e.category === "connection" && e.code === "REQUEST_TIMEOUT",
  );
  assert.ok(h.local.has("vc-imob-session"));
});
test("validation errors preserve useful business messages without calling them outages", async () => {
  const h = harness([{ status: 409, data: { code: "23505" } }]);
  await assert.rejects(
    h.run("supabaseRequest('/rest/v1/leads',{method:'POST',body:'{}'})"),
    (e) => e.category === "validation" && /Já existe/.test(e.message),
  );
  assert.equal(
    h.run("crmFriendlyError(new Error('private detail'),'Mensagem segura')"),
    "Mensagem segura",
  );
});
