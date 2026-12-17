const { chromium, webkit, devices } = require("playwright");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const base = process.env.BASE_URL || "http://127.0.0.1:8000";
const protocol = "b83aa44d-1bcc-46b3-9f59-2ca3ccdde4e6";

async function run(engine, device, flow) {
  const browser = await engine.launch(process.env.BROWSER_EXECUTABLE && engine === chromium
    ? { executablePath: process.env.BROWSER_EXECUTABLE } : {});
  try {
    const context = await browser.newContext(devices[device]);
    const page = await context.newPage();
    const failures = [];
    page.on("pageerror", error => failures.push(error.message));
    const uploads = [];
    let rejected = false;
    let submission;
    await page.route("https://viacep.com.br/ws/*/json/", route => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { uf: "MT", localidade: "Cidade de Teste", bairro: "Bairro de Teste", logradouro: "Rua de Teste" }
    }));
    await page.route("**/functions/v1/property-intake/*", async route => {
      const action = new URL(route.request().url()).pathname.split("/").at(-1);
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "apikey, content-type, x-intake-token, x-intake-id, x-photo-hash",
        "access-control-allow-methods": "POST, OPTIONS"
      };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (action === "start") return route.fulfill({ headers, json: { token: `${Date.now() - 2000}.${"a".repeat(64)}` } });
      if (action === "upload") {
        const body = route.request().postDataBuffer();
        const hash = route.request().headers()["x-photo-hash"];
        assert.equal(createHash("sha256").update(body).digest("hex"), hash);
        assert.equal(body.subarray(0, 2).toString("hex"), "ffd8");
        uploads.push(hash);
        if (uploads.length === 2 && !rejected) {
          rejected = true;
          return route.abort("connectionreset");
        }
        return route.fulfill({ headers, json: { ok: true } });
      }
      submission = route.request().postDataJSON();
      return route.fulfill({ headers, json: { protocol } });
    });

    await page.goto(`${base}/cadastro-imovel.html`);
    await page.getByRole("heading", { name: "Cadastre seu imóvel" }).waitFor();
    await page.getByRole("button", { name: "Continuar" }).click();
    assert.equal(await page.locator("#steps").getAttribute("value"), "1");
    await page.getByLabel("Nome completo").fill("TESTE Cadastro");
    await page.getByLabel("WhatsApp").fill("65912345678");
    assert.equal(await page.getByLabel("WhatsApp").inputValue(), "(65) 91234-5678");
    await page.getByLabel("Horário preferido").selectOption("Tarde");
    const advance = () => page.getByRole("button", { name: "Continuar" }).click();
    await advance();
    await page.getByLabel("Finalidade").selectOption(flow === "Apartamento" ? "locacao" : "venda");
    await page.getByLabel("Tipo de imóvel").selectOption(flow);
    await page.getByLabel("CEP", { exact: true }).fill("78455000");
    await page.waitForFunction(() => document.querySelector("[name=city]").value === "Cidade de Teste");
    await advance();
    await page.getByLabel("Área total").fill("200");
    const bedrooms = page.locator("[name=bedrooms]");
    if (flow === "Terreno") assert.equal(await bedrooms.isVisible(), false);
    else await bedrooms.fill("3");
    await advance();
    const price = page.locator(flow === "Apartamento" ? "[name=rentPrice]" : "[name=salePrice]");
    await price.fill("200000");
    assert.match(await price.inputValue(), /2\.000,00/);
    assert.equal(await page.locator(flow === "Apartamento" ? "[name=salePrice]" : "[name=rentPrice]").isVisible(), false);
    await advance();
    await page.getByLabel("Observações adicionais").fill("TESTE " + "a".repeat(850));
    await advance();
    await page.getByLabel("Concordo com o tratamento").check();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    if (flow === "Casa") {
      const files = await page.evaluate(() => ["red", "blue", "green"].map((color, index) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 32, 32);
        const mimeType = index === 0 ? "image/png" : "image/jpeg";
        return { name: `teste-${index}.${mimeType.split("/")[1]}`, mimeType, data: canvas.toDataURL(mimeType).split(",")[1] };
      }));
      await page.locator("#gallery").setInputFiles(files.map(file => ({ ...file, buffer: Buffer.from(file.data, "base64") })));
      await page.getByText("3 de 30 fotos selecionadas.").waitFor();
      await page.getByRole("button", { name: "Principal · foto 2", exact: true }).click();
      await page.getByRole("button", { name: "Excluir · foto 3", exact: true }).click();
      assert.equal(await page.locator("#photo-list li").count(), 2);
    }
    const send = page.getByRole("button", { name: "Enviar cadastro" });
    await send.click();
    if (flow === "Casa") {
      await page.locator("#error").filter({ hasText: /interrompida|envio|fetch|load failed/i }).waitFor();
      await send.click();
    }
    await page.getByRole("heading", { name: "Cadastro recebido" }).waitFor();
    assert.equal(await page.locator("#protocol").textContent(), protocol);
    assert.equal(submission.fields.propertyType, flow);
    assert.equal(submission.fields.notes.length, 856);
    assert.equal(submission.fields.phone, "65912345678");
    assert.equal(submission.consent, true);
    assert.equal(submission.publish, false);
    if (flow === "Casa") assert.deepEqual(uploads, [submission.photos[0], submission.photos[1], submission.photos[1]]);
    assert.deepEqual(failures, []);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    console.log(`${engine.name()} · ${device} · ${flow} ✓`);
  } finally {
    await browser.close();
  }
}

(async () => {
  await run(chromium, "Pixel 7", "Casa");
  await run(chromium, "Pixel 7", "Terreno");
  if (process.env.SKIP_WEBKIT !== "1") await run(webkit, "iPhone 13", "Apartamento");
})().catch(error => { console.error(error); process.exitCode = 1; });
