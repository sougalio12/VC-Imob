const yesNo = [["sim", "Sim"], ["nao", "Não"], ["nao_sei", "Não sei"]];
const counts = [
  ["bedrooms", "Quartos"], ["suites", "Suítes"], ["bathrooms", "Banheiros"], ["halfBaths", "Lavabos"],
  ["covered", "Vagas cobertas"], ["uncovered", "Vagas descobertas"], ["livingRooms", "Salas"]
];
const amenities = [
  ["pool", "Piscina"], ["heatedPool", "Piscina aquecida"], ["solar", "Energia solar"], ["well", "Poço"],
  ["furniture", "Móveis planejados"], ["ac", "Ar-condicionado"], ["gourmet", "Área gourmet"],
  ["bbq", "Churrasqueira"], ["closet", "Closet"], ["garden", "Jardim"], ["gate", "Portão eletrônico"],
  ["security", "Sistema de segurança"], ["elevator", "Elevador"], ["accessible", "Acessibilidade"],
  ["ev", "Carregador para veículo elétrico"]
];

export const sections = [
  ["Proprietário", [
    ["name", "Nome completo", "text", true], ["phone", "WhatsApp", "tel", true],
    ["email", "E-mail", "email"], ["preferredTime", "Horário preferido", ["Manhã", "Tarde", "Noite"], true]
  ]],
  ["Imóvel e localização", [
    ["purpose", "Finalidade", [["venda", "Venda"], ["locacao", "Locação"], ["venda_locacao", "Venda e locação"]], true],
    ["propertyType", "Tipo de imóvel", ["Casa", "Apartamento", "Terreno", "Comercial", "Chácara", "Sítio", "Fazenda", "Outro"], true],
    ["condition", "Condição", ["Novo", "Usado", "Em construção"], false, "building"],
    ["occupied", "Ocupação", ["Ocupado", "Desocupado"]],
    ["cep", "CEP", "cep"], ["state", "Estado", "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "), true],
    ["city", "Cidade", "text", true], ["neighborhood", "Bairro ou região", "text"],
    ["street", "Rua ou via de acesso", "text"], ["number", "Número", "text"], ["complement", "Complemento", "text"],
    ["condo", "Condomínio", "text", false, "urban"], ["block", "Bloco", "text", false, "unit"],
    ["unit", "Unidade", "text", false, "unit"], ["floor", "Andar", "text", false, "unit"],
    ["latitude", "Latitude no mapa", "latitude"], ["longitude", "Longitude no mapa", "longitude"]
  ]],
  ["Características e diferenciais", [
    ["totalArea", "Área total (m²)", "area"], ["builtArea", "Área construída (m²)", "area", false, "building"],
    ["privateArea", "Área privativa (m²)", "area", false, "urbanBuilding"],
    ...counts.map(([key, label]) => [key, label, "count", false, "urbanBuilding"]),
    ...[["kitchen", "Cozinha"], ["laundry", "Área de serviço"], ["balcony", "Sacada"]].map(([key, label]) => [key, label, "check", false, "urbanBuilding"]),
    ["year", "Ano de construção", "year", false, "building"],
    ...amenities.map(([key, label]) => [key, label, "check", false, ["well", "solar", "gate", "security", "garden"].includes(key) ? undefined : key === "heatedPool" ? "pool" : "urbanBuilding"]),
    ["solarPower", "Potência solar instalada (kWp)", "area", false, "solar"], ["otherFeatures", "Outros diferenciais", "long"]
  ]],
  ["Valores e negociação", [
    ["salePrice", "Valor de venda", "money", true, "sale"], ["rentPrice", "Valor de locação", "money", true, "rent"],
    ["condoFee", "Condomínio mensal", "money", false, "urban"], ["tax", "IPTU anual", "money", false, "urban"],
    ["financeAccepted", "Aceita financiamento", yesNo, false, "sale"], ["exchange", "Aceita permuta", yesNo, false, "sale"],
    ["negotiable", "Aceita negociar", yesNo], ["mortgage", "Situação financeira", ["Quitado", "Financiado"], false, "sale"],
    ["balance", "Saldo devedor", "money", false, "financed"], ["equity", "Valor de ágio", "money", false, "financed"]
  ]],
  ["Documentação", [
    ["registryNumber", "Número da matrícula", "text"], ["deed", "Escritura", yesNo], ["registry", "Registro imobiliário", yesNo],
    ["annotation", "Averbação da construção", yesNo, false, "building"], ["occupancyPermit", "Habite-se", yesNo, false, "urbanBuilding"],
    ["pending", "Pendências documentais", "long"], ["notes", "Observações adicionais", "long"]
  ]]
];

export const options = (values) => values.map(value => Array.isArray(value) ? value : [value, value]);
export function visible(rule, data) {
  const urban = !["Chácara", "Sítio", "Fazenda"].includes(data.propertyType);
  const building = data.propertyType !== "Terreno";
  const sale = data.purpose !== "locacao";
  return !rule || ({
    urban, building, urbanBuilding: urban && building,
    unit: ["Apartamento", "Comercial"].includes(data.propertyType),
    pool: urban && building && data.pool === true, solar: data.solar === true,
    sale, rent: data.purpose !== "venda", financed: sale && data.mortgage === "Financiado"
  })[rule];
}

export const maxLength = (type) => type === "long" ? 2500 : type === "email" ? 254 : 120;
export function validateFields(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Confira os dados informados.");
  const data = {};
  for (const [key, label, type, required, rule] of sections.flatMap(([, fields]) => fields)) {
    if (!visible(rule, input)) continue;
    const value = input[key];
    if (value === undefined || value === "") {
      if (required) throw Error(`Informe ${label.toLowerCase()}.`);
      continue;
    }
    const invalid = () => { throw Error(`Confira o campo ${label}.`); };
    if (Array.isArray(type)) {
      if (!options(type).some(([choice]) => choice === value)) invalid();
    } else if (type === "check") {
      if (typeof value !== "boolean") invalid();
    } else if (["money", "count", "area", "year", "latitude", "longitude"].includes(type)) {
      const ranges = {
        money: [required ? 0.01 : 0, 999999999999.99], area: [0, 999999999999.99],
        count: [0, key === "covered" || key === "uncovered" ? 50 : 100], year: [1000, new Date().getFullYear() + 10],
        latitude: [-90, 90], longitude: [-180, 180]
      };
      const [min, max] = ranges[type];
      if (!Number.isFinite(value) || value < min || value > max || (["count", "year"].includes(type) && !Number.isInteger(value))) invalid();
    } else {
      if (typeof value !== "string" || value.length > maxLength(type) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) invalid();
      if ((key === "name" || key === "city") && value.trim().length < 2) invalid();
      if (type === "tel" && !/^[1-9]{2}(?:9\d{8}|[2-5]\d{7})$/.test(value)) invalid();
      if (type === "cep" && !/^\d{8}$/.test(value)) invalid();
      if (type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) invalid();
    }
    data[key] = typeof value === "string" ? value.trim() : value;
  }
  if ((data.latitude === undefined) !== (data.longitude === undefined)) throw Error("Informe latitude e longitude juntas.");
  return data;
}
