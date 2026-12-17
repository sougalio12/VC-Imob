const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const base = process.env.BASE_URL || "http://127.0.0.1:8000";
const report = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";

(async () => {
  const browser = await chromium.launch(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/crm/__intake-reports-test.html", route => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><meta charset="utf-8">
        <div id="root"></div><script src="./js/utils.js"></script><script src="./js/auth.js"></script>
        <script src="./js/intake-reports.js"></script><script>
          const CRM_CONFIG = {supabaseUrl: "https://example.invalid",supabasePublishableKey:"test"};
          window.calls = [];
          const getValidSession = async () => ({access_token:"test-token"});
          const crmFriendlyError = (error, fallback) => error.message || fallback;
          const supabaseRequest = async path => path.includes("intake_report_deliveries")
            ? [{report_id:"${report}",automatic:true,status:"sent",created_at:"2026-01-01T14:00:00Z",events:[{at:"2026-01-01T14:00:00Z",result:"accepted"}]}]
            : [{id:"${report}",original:true,revision:0,status:"ready",separate_photos:true,created_at:"2026-01-01T14:00:00Z"}];
          const callCrmRpc = async (name, body) => {window.calls.push([name,body]);};
          window.open = () => ({location:{replace:url=>window.calls.push(["open",url])}});
          HTMLAnchorElement.prototype.click=function(){window.calls.push(["download",this.href]);};
          window.fetch=async (url, options)=>{
            window.calls.push(["link",JSON.parse(options.body),options.headers.Authorization]);
            return new Response(JSON.stringify({url:"https://example.invalid/storage/v1/object/sign/intake-reports/file.pdf?token=test"}));
          };
          window.route = intakeCrmRoute();
          document.querySelector("#root").append(mountIntakeReports({id:"${requestId}"}, "${report}"));
        </script>`
    }));
    await page.goto(`${base}/crm/__intake-reports-test.html#acquisitions/intake/${requestId}/report/${report}`);
    await page.getByRole("heading", { name: "Ficha original" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.route), {
      requestId, reportId: report, hash: `#acquisitions/intake/${requestId}/report/${report}`
    });
    await page.getByRole("button", { name: "Visualizar PDF" }).click();
    await page.waitForFunction(() => window.calls.some(([event]) => event === "open"));
    await page.getByRole("button", { name: "Baixar PDF" }).click();
    await page.waitForFunction(() => window.calls.some(([event]) => event === "download"));
    await page.getByRole("button", { name: "Visualizar relatório fotográfico" }).click();
    await page.waitForFunction(() => window.calls.some(([event, data]) => event === "link" && data.part === "fotos"));
    await page.getByRole("button", { name: "Reenviar PDF por e-mail" }).click();
    await page.getByText("Envio solicitado.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Gerar PDF atualizado" }).click();
    await page.getByText("Ficha solicitada.", { exact: false }).waitFor();
    await page.getByText("Envio automático · Aceito pelo serviço de e-mail", { exact: false }).click();
    await page.getByRole("listitem").filter({ hasText: "Aceito pelo serviço de e-mail" }).waitFor();
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(calls.filter(([verb]) => verb === "manage_intake_report").map(([, body]) => body.target_action), ["send", "generate"]);
    assert.ok(calls.some(([verb, body, authorization]) => verb === "link" && body.download && authorization === "Bearer test-token"));
    assert.deepEqual(errors, []);
    console.log("CRM: ficha original, visualização, PDF, fotos, reenvio, revisão e histórico ✓");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
