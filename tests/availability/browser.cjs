const { chromium, webkit, devices } = require("playwright");
const assert = require("node:assert/strict");
const base = process.env.BASE_URL || "http://127.0.0.1:3000";
const session = {
  access_token: "test-only-access",
  refresh_token: "test-only-refresh",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: "test-user" },
};
(async () => {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({
      headless: true,
      executablePath:
        engine === webkit ? process.env.WEBKIT_EXECUTABLE : undefined,
    });
    for (const mobile of [false, true]) {
      const context = await browser.newContext({
        ...(mobile
          ? devices["iPhone 13"]
          : { viewport: { width: 1440, height: 1000 } }),
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      let mode = "server",
        planFailure = false;
      await page.route(
        "**/isbkhhobutbdtdtpaavn.supabase.co/**",
        async (route) => {
          const url = route.request().url();
          if (mode === "network") return route.abort();
          if (mode === "paused")
            return route.fulfill({
              status: 540,
              json: { message: "Project paused" },
            });
          if (mode === "server")
            return route.fulfill({
              status: 503,
              json: { message: "Service unavailable" },
            });
          if (mode === "bad-login")
            return route.fulfill({
              status: 400,
              json: { code: "invalid_credentials" },
            });
          if (mode === "revoked")
            return route.fulfill({
              status: url.includes("refresh_token") ? 400 : 401,
              json: { message: "Expired token" },
            });
          if (url.includes("/auth/v1/token"))
            return route.fulfill({ json: session });
          if (url.includes("/auth/v1/user"))
            return route.fulfill({ json: session.user });
          if (url.includes("/profiles?"))
            return route.fulfill({
              json: [
                {
                  id: "test-user",
                  organization_id: "test-org",
                  full_name: "Conta de teste",
                },
              ],
            });
          if (url.includes("/get_my_active_memberships"))
            return route.fulfill({
              status: mode === "permission" ? 403 : 200,
              json:
                mode === "permission"
                  ? { code: "42501" }
                  : [
                      {
                        organization_id: "test-org",
                        organization_name: "Organização de teste",
                        role: "owner",
                        status: "active",
                      },
                    ],
            });
          if (url.includes("/get_my_access_state"))
            return route.fulfill({
              status: planFailure ? 503 : 200,
              json: planFailure
                ? {}
                : [
                    {
                      status: "active",
                      is_entitled: true,
                      can_manage_billing: true,
                    },
                  ],
            });
          return route.fulfill({ json: [] });
        },
      );
      await page.goto(base + "/crm/login.html", {
        waitUntil: "domcontentloaded",
      });
      await page.locator("[name=email]").fill("only-test@example.invalid");
      await page.locator("[name=password]").fill("only-test-password");
      for (const [value, pattern] of [
        ["server", /temporariamente indisponível/],
        ["paused", /pausado/],
        ["network", /conectar/],
        ["bad-login", /E-mail ou senha incorretos/],
      ]) {
        mode = value;
        await page.getByRole("button", { name: "Entrar", exact: true }).click();
        await page.waitForFunction(
          () =>
            !document.querySelector("#loginForm button[type=submit]").disabled,
        );
        assert.match(await page.locator("#loginError").innerText(), pattern);
      }
      mode = "server";
      await page.evaluate(
        (session) =>
          localStorage.setItem("vc-imob-session", JSON.stringify(session)),
        session,
      );
      await page.goto(base + "/crm/index.html#leads", {
        waitUntil: "domcontentloaded",
      });
      await page
        .getByRole("heading", { name: "Serviço temporariamente indisponível" })
        .waitFor();
      assert.equal(
        await page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("vc-imob-session")).refresh_token,
        ),
        "test-only-refresh",
      );
      await page.screenshot({
        path: `artifacts/vc-imob-2/availability-${engine.name()}-${mobile ? "iphone" : "desktop"}-outage.png`,
      });
      mode = "healthy";
      await page
        .getByRole("button", { name: "Tentar novamente", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector("#pageTitle").textContent === "Leads" &&
          !document
            .querySelector("#crmContent")
            .textContent.includes("Carregando"),
      );
      assert.equal(await page.locator("#crmContent [role=alert]").count(), 0);
      assert.ok(
        await page.evaluate(() =>
          Boolean(localStorage.getItem("vc-imob-session")),
        ),
      );
      planFailure = true;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page
        .getByRole("heading", { name: "Serviço temporariamente indisponível" })
        .waitFor();
      assert.equal(
        await page
          .locator("body")
          .evaluate((e) => e.classList.contains("is-restricted")),
        false,
      );
      assert.doesNotMatch(
        await page.locator("#crmContent").innerText(),
        /assinatura expirada/i,
      );
      planFailure = false;
      mode = "permission";
      await page.reload({ waitUntil: "domcontentloaded" });
      await page
        .getByRole("heading", { name: "Permissão insuficiente" })
        .waitFor();
      mode = "revoked";
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForURL(/\/crm\/login(?:\.html)?$/);
      assert.equal(
        await page.evaluate(() => localStorage.getItem("vc-imob-session")),
        null,
      );
      assert.deepEqual(errors, []);
      await context.close();
      console.log(
        `PASS availability ${engine.name()} ${mobile ? "iPhone" : "desktop"}`,
      );
    }
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
