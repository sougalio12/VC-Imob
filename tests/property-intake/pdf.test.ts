import assert from "node:assert/strict";
import jpeg from "npm:jpeg-js@0.4.4";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "npm:pdf-lib@1.17.1";
import { font } from "../../supabase/functions/intake-reports/brand.ts";
import { buildReport, reportRows, type Snapshot } from "../../supabase/functions/intake-reports/pdf.ts";
import { makeIntakeEmail } from "../../supabase/functions/intake-reports/mail.ts";

const jpegPhoto = (index: number) => jpeg.encode({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(index) }).data;
const snapshot: Snapshot = {
  id: "6c010a17-8fb0-44f7-b8d0-5c5b4eb132f9", createdAt: "2026-12-17T11:32:00Z", consentAt: "2026-12-17T11:32:00Z",
  disclosure: false, photos: Array.from({ length: 30 }, (_, index) => String(index)),
  fields: {
    name: "TESTE FICHA João Açucena", email: "teste@example.invalid", phone: "65912345678", preferredTime: "Tarde",
    propertyType: "Apartamento", purpose: "venda_locacao", state: "MT", city: "Município fictício", neighborhood: "Região Ômega",
    street: "Avenida dos Ipês", number: "10", privateArea: 122, heatedPool: true, exchange: "sim", deed: "nao_sei",
    salePrice: 450000, rentPrice: 1700, registryNumber: "A1234", notes: "Primeira linha\n" + "Palavra".repeat(349) + "\nÚltima linha ß Ω."
  }
};
const photos = snapshot.photos.map((_, index) => jpegPhoto(index));

Deno.test("Ficha A4 paginada, todos os dados e 30 imagens; fallback fotográfico privado", async () => {
  const rows = reportRows(snapshot).flatMap(([, rows]) => rows);
  assert.deepEqual(rows.find(([key]) => key === "Observações adicionais"), ["Observações adicionais", snapshot.fields.notes]);
  assert.equal(rows.find(([key]) => key === "Valor de locação")?.[1].replace(/\s/g, ""), "R$1.700,00");
  assert.ok(rows.some(([, value]) => value === "Não concedida"));
  const full = await buildReport(snapshot, photos);
  assert.equal(full.photoReport, null);
  const pdf = await PDFDocument.load(full.attachment);
  assert.equal(pdf.getTitle(), "Ficha de Captação de Imóvel");
  const descriptor = pdf.context.enumerateIndirectObjects().map(([, value]) => value)
    .find((value): value is PDFDict => value instanceof PDFDict && value.has(PDFName.of("FontFile2")));
  assert.ok(descriptor);
  const stream = descriptor.lookup(PDFName.of("FontFile2"));
  assert.ok(stream instanceof PDFRawStream);
  const embedded = await new Response(new Blob([Uint8Array.from(stream.getContents())]).stream()
    .pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  assert.deepEqual(new Uint8Array(embedded), font, "PDF must preserve the glyph IDs in the bundled font");
  assert.ok(pdf.getPageCount() >= 17);
  assert.ok(pdf.getPages().every(page => page.getWidth() === 595.28 && page.getHeight() === 841.89));
  const fallback = await buildReport(snapshot, photos, 1);
  assert.ok(fallback.photoReport);
  assert.equal((await PDFDocument.load(fallback.photoReport)).getPageCount(), 15);
  assert.ok((await PDFDocument.load(fallback.attachment)).getPageCount() < pdf.getPageCount());
  const mail = makeIntakeEmail(snapshot, "version-test", fallback.attachment, true);
  assert.equal(mail.subject, "Novo imóvel cadastrado | Apartamento | Região Ômega | TESTE FICHA João Açucena");
  assert.match(mail.html, /\/crm\/#acquisitions\/intake\/[^/]+\/report\/version-test/);
  assert.equal(mail.attachments[0].filename, `Ficha_Captacao_${snapshot.id}.pdf`);
  assert.equal(atob(mail.attachments[0].content).slice(0, 5), "%PDF-");
});
