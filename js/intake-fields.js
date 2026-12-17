import { sections, options, maxLength, visible } from "../supabase/functions/property-intake/fields.mjs";

const digits = value => value.replace(/\D/g, "");
const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function mountIntakeFields(form, before, values = {}) {
  const controls = new Map();
  const steps = sections.map(([title, fields]) => {
    const section = document.createElement("fieldset");
    const heading = document.createElement("legend");
    heading.textContent = title;
    const grid = document.createElement("div");
    grid.className = "field-grid";
    section.append(heading, grid);
    for (const [key, label, type, required, rule] of fields) {
      const wrapper = document.createElement("label");
      wrapper.textContent = label + (required ? " *" : "");
      const element = document.createElement(Array.isArray(type) ? "select" : type === "long" ? "textarea" : "input");
      element.name = key;
      if (Array.isArray(type)) {
        element.append(new Option("Selecione", ""));
        options(type).forEach(([value, text]) => element.append(new Option(text, value)));
      } else {
        const numbers = ["count", "area", "year", "latitude", "longitude"];
        if (type !== "long") element.type = type === "check" ? "checkbox" : numbers.includes(type) ? "number" : ["tel", "email"].includes(type) ? type : "text";
        if (numbers.includes(type)) element.step = ["count", "year"].includes(type) ? "1" : "any";
        else element.maxLength = ({ cep: 9, tel: 15, money: 23 })[type] || maxLength(type);
        if (["cep", "money"].includes(type)) element.inputMode = "numeric";
        if (type === "check") wrapper.className = "check";
      }
      element.autocomplete = ({ name: "name", phone: "tel-national", email: "email", cep: "postal-code", city: "address-level2", state: "address-level1" })[key] || "off";
      if (type === "check") element.checked = values[key] === true;
      else if (values[key] !== undefined) element.value = type === "money" ? money.format(values[key]) : values[key];
      wrapper.append(element);
      grid.append(wrapper);
      controls.set(key, { element, wrapper, type, required, rule });
    }
    form.insertBefore(section, before);
    return section;
  });
  function read(includeDisabled = false) {
    const data = {};
    for (const [key, { element, type }] of controls) {
      if (!includeDisabled && element.disabled) continue;
      if (type === "check") data[key] = element.checked;
      else if (element.value.trim()) data[key] = type === "money" ? Number(digits(element.value)) / 100
        : ["cep", "tel"].includes(type) ? digits(element.value)
        : element.type === "number" ? element.valueAsNumber : element.value.trim();
    }
    return data;
  }
  function refresh() {
    const values = read(true);
    for (const { element, wrapper, required, rule } of controls.values()) {
      element.disabled = wrapper.hidden = !visible(rule, values);
      element.required = !!required && !element.disabled;
    }
  }
  for (const [key, { element, type }] of controls) {
    if (!["tel", "cep", "money"].includes(type)) continue;
    const mask = () => {
      const value = digits(element.value);
      if (type === "money") element.value = value ? money.format(Number(value.slice(0, 14)) / 100) : "";
      if (type === "cep") element.value = value.slice(0, 8).replace(/^(\d{5})(\d)/, "$1-$2");
      if (type === "tel") {
        const local = value.length >= 12 && value.startsWith("55") ? value.slice(2, 13) : value.slice(0, 11);
        element.value = local.replace(/^(\d{2})(\d)/, "($1) $2").replace(/(\d{4,5})(\d{4})$/, "$1-$2");
      }
    };
    element.addEventListener("input", mask);
    if (values[key] !== undefined) mask();
  }
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  refresh();
  return { steps, read };
}
