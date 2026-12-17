import { escapeHtml, toBase64 } from "../_shared/property-mail.ts";
import { dateLabel, fieldValue, type Snapshot } from "./pdf.ts";

export const SITE = "https://valdineycapistranoimoveis.com.br";
export const fileName = (id: string) => `Ficha_Captacao_${id}.pdf`;
export function makeIntakeEmail(snapshot: Snapshot, version: string, attachment: Uint8Array, separate: boolean) {
  const f = snapshot.fields;
  const type = f.propertyType || "Imóvel";
  const neighborhood = f.neighborhood || "Bairro não informado";
  const purpose = fieldValue(f.purpose, [["venda", "Venda"], ["locacao", "Locação"], ["venda_locacao", "Venda e locação"]]);
  const address = [f.street, f.number, f.complement, f.condo, f.block && `Bloco ${f.block}`, f.unit && `Unidade ${f.unit}`,
    f.floor && `Andar ${f.floor}`, f.neighborhood, f.city, f.state, f.cep && fieldValue(f.cep, "cep")]
    .filter(Boolean).join(", ");
  const price = [["Venda", f.salePrice], ["Locação", f.rentPrice]].filter(([, amount]) => typeof amount === "number")
    .map(([label, amount]) => `${label}: ${fieldValue(amount, "money")}`).join(" · ");
  const link = `${SITE}/crm/#acquisitions/intake/${snapshot.id}`;
  const rows = [
    ["Protocolo", snapshot.id], ["Recebido em", dateLabel(snapshot.createdAt)], ["Proprietário", f.name],
    ["WhatsApp", fieldValue(f.phone, "tel")], ["Tipo", type], ["Finalidade", purpose], ["Endereço", address],
    ["Valor pretendido", price], ["Fotografias", String(snapshot.photos.length)]
  ];
  const summary = rows.map(([label, value]) => `<tr><th scope="row" style="text-align:left;padding:7px 14px 7px 0">${escapeHtml(String(label))}</th><td>${escapeHtml(String(value || "Não informado"))}</td></tr>`).join("");
  const subject = `Novo imóvel cadastrado | ${type} | ${neighborhood} | ${f.name}`.replace(/[\r\n\u0000-\u001f\u007f]/g, " ");
  return {
    subject,
    html: `<main style="font-family:Arial;color:#39281c"><h1>Novo imóvel cadastrado</h1><table>${summary}</table><p><a href="${link}">Acessar cadastro no CRM</a></p>${separate ? `<p><a href="${link}/report/${version}">Abrir relatório fotográfico no CRM</a>. O CRM gera um link privado válido por cinco minutos após autenticação.</p>` : ""}<p>A Ficha de Captação de Imóvel segue em anexo.</p></main>`,
    attachments: [{ filename: fileName(snapshot.id), content: toBase64(attachment), content_type: "application/pdf" }]
  };
}
