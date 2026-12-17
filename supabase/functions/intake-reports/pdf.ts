import { PDFDocument, rgb, type PDFPage } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import { font, logo } from "./brand.ts";
import { sections, options } from "../property-intake/fields.mjs";

export type Snapshot = {
  id: string;
  fields: Record<string, string | number | boolean>;
  photos: string[];
  createdAt: string;
  consentAt: string;
  disclosure: boolean;
};

const width = 595.28;
const height = 841.89;
const margin = 48;
const ink = rgb(0.23, 0.16, 0.11);
const paper = rgb(0.98, 0.95, 0.90);
const gold = rgb(0.67, 0.46, 0.22);
const muted = rgb(0.40, 0.34, 0.29);
export const dateLabel = (iso: string) => new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "long", timeStyle: "short", timeZone: "America/Cuiaba"
}).format(new Date(iso)) + " (horário de Cuiabá)";

type Choices = Array<string | [string, string]>;
type Fields = [string, Array<[string, string, string | Choices, boolean?, string?]>][];

export function fieldValue(value: Snapshot["fields"][string], type: string | Choices) {
  if (Array.isArray(type)) {
    const matched = options(type).find(([key]: [string, string]) => key === value);
    return matched?.[1] ?? String(value);
  }
  if (type === "money" && typeof value === "number") {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
  }
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (type === "cep") return String(value).replace(/^(\d{5})(\d{3})$/, "$1-$2");
  if (type === "tel") return String(value).replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
  return String(value);
}

export function reportRows(snapshot: Snapshot): Array<[string, Array<[string, string]>]> {
  const unknown = new Map(Object.entries(snapshot.fields));
  const groups: Array<[string, Array<[string, string]>]> = (sections as Fields).map(([title, definitions]) => {
    const rows: Array<[string, string]> = [];
    for (const [key, name, type] of definitions) {
      const value = snapshot.fields[key];
      if (value !== undefined && value !== "") rows.push([name, fieldValue(value, type)]);
      unknown.delete(key);
    }
    return [title, rows];
  });
  if (unknown.size) groups.push(["Informações adicionais", [...unknown].map(([name, value]) => [name, String(value)])]);
  return [
    ["Identificação do cadastro", [
      ["Protocolo", snapshot.id], ["Recebido em", dateLabel(snapshot.createdAt)],
      ["Quantidade de fotografias", String(snapshot.photos.length)]
    ]],
    ...groups.filter(([, rows]) => rows.length),
    ["Autorizações e consentimentos", [
      ["Consentimento para avaliação e contato", "Registrado em " + dateLabel(snapshot.consentAt)],
      ["Autorização de divulgação", snapshot.disclosure ? "Concedida pelo proprietário" : "Não concedida"]
    ]]
  ];
}

export async function generateReport(snapshot: Snapshot, photos: Uint8Array[], mode: "full" | "data" | "photos") {
  if (mode !== "data" && photos.length !== snapshot.photos.length) throw new Error("missing_photos");
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  // The bundled font is already reduced. Embedding it intact keeps glyph IDs stable across viewers.
  const body = await doc.embedFont(font, { subset: false, features: { liga: false, clig: false } });
  const brand = await doc.embedJpg(logo);
  const glyphs = new Set(body.getCharacterSet());
  const printable = (value: string) => [...value].map(char => glyphs.has(char.codePointAt(0)!) ? char :
    char === "\n" ? "\n" : char === "\t" ? "    " : `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`).join("");
  doc.setTitle(mode === "photos" ? "Relatório Fotográfico" : "Ficha de Captação de Imóvel");
  doc.setAuthor("Valdiney Capistrano Imóveis");
  doc.setCreationDate(new Date(snapshot.createdAt));
  doc.setModificationDate(new Date(snapshot.createdAt));
  let page: PDFPage;
  let cursor = 0;
  const addPage = () => {
    page = doc.addPage([width, height]);
    page.drawRectangle({ x: 0, y: height - 118, width, height: 118, color: paper });
    page.drawImage(brand, { x: margin, y: height - 70, width: 103, height: 103 * brand.height / brand.width });
    page.drawText("Valdiney Capistrano", { x: 171, y: height - 45, font: body, size: 12, color: ink });
    page.drawText("CRECI-MT 15368  ·  CNAI 43379", { x: 171, y: height - 63, font: body, size: 9, color: muted });
    page.drawText(mode === "photos" ? "Relatório Fotográfico" : "Ficha de Captação de Imóvel",
      { x: margin, y: height - 101, font: body, size: 20, color: ink });
    cursor = height - 145;
  };
  const ensure = (points: number) => { if (cursor < 64 + points) addPage(); };
  function drawValue(text: string) {
    const size = 10;
    const max = width - margin * 2;
    for (const paragraph of printable(text.replace(/\r\n?/g, "\n")).split("\n")) {
      let line = "";
      const draw = () => {
        ensure(15);
        if (line) page.drawText(line, { x: margin, y: cursor, font: body, size, color: ink });
        cursor -= 15;
        line = "";
      };
      for (const part of paragraph.match(/\s+|\S+/g) || []) {
        if (body.widthOfTextAtSize(line + part, size) > max) draw();
        if (body.widthOfTextAtSize(part, size) <= max) { line += part; continue; }
        for (const char of part) {
          if (body.widthOfTextAtSize(line + char, size) > max) draw();
          line += char;
        }
      }
      draw();
    }
  }

  if (mode !== "photos") {
    addPage();
    for (const [title, rows] of reportRows(snapshot)) {
      ensure(64);
      page!.drawRectangle({ x: margin, y: cursor - 6, width: width - margin * 2, height: 22, color: paper });
      page!.drawText(title, { x: margin + 8, y: cursor, font: body, size: 10, color: ink });
      cursor -= 24;
      for (const [label, value] of rows) {
        ensure(31);
        page!.drawText(printable(label), { x: margin, y: cursor, font: body, size: 9, color: muted });
        cursor -= 15;
        drawValue(value);
        cursor -= 7;
      }
      cursor -= 10;
    }
    if (mode === "data" && photos.length === 0 && snapshot.photos.length) {
      drawValue("O relatório fotográfico completo está disponível na área autenticada de Captação do CRM.");
    }
  }

  if (mode !== "data") {
    for (const [index, bytes] of photos.entries()) {
      if (index % 2 === 0) addPage();
      const jpeg = await doc.embedJpg(bytes);
      const slot = index % 2 === 0 ? height - 444 : height - 748;
      const fit = jpeg.scaleToFit(width - 2 * margin, 250);
      page!.drawText(index === 0 ? `Fotografia principal · 1 de ${photos.length}` :
        `Fotografia ${index + 1} de ${photos.length}`, { x: margin, y: slot + 270, font: body, size: 10, color: ink });
      page!.drawImage(jpeg, { x: (width - fit.width) / 2, y: slot + (250 - fit.height) / 2, ...fit });
    }
  }

  const pages = doc.getPages();
  for (const [index, pdfPage] of pages.entries()) {
    pdfPage.drawLine({ start: { x: margin, y: 52 }, end: { x: width - margin, y: 52 }, thickness: 1, color: gold });
    pdfPage.drawText(snapshot.id, { x: margin, y: 34, font: body, size: 8, color: muted });
    pdfPage.drawText(`${index + 1} / ${pages.length}`, { x: width - margin - 27, y: 34, font: body, size: 8, color: muted });
  }
  return doc.save();
}

export async function buildReport(snapshot: Snapshot, photos: Uint8Array[], attachmentLimit = 8_000_000) {
  const imageBytes = photos.reduce((sum, photo) => sum + photo.byteLength, 0);
  if (imageBytes <= attachmentLimit && photos.length) {
    const complete = await generateReport(snapshot, photos, "full");
    if (complete.byteLength <= attachmentLimit) return { attachment: complete, photoReport: null };
  }
  return {
    attachment: await generateReport(snapshot, [], "data"),
    photoReport: photos.length ? await generateReport(snapshot, photos, "photos") : null
  };
}
