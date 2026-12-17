const INTAKE_STATUS = {
  pending: "Aguardando análise", review: "Em análise", information: "Aguardando informações",
  approved: "Aprovado", rejected: "Recusado", converted: "Convertido em imóvel"
};
const INTAKE_LIST_FIELDS = "id,intake_fields,intake_photos,intake_status,intake_disclosure,intake_consent_at,intake_acquisition_id,intake_version,created_at";
const INTAKE_MEDIA_PREFIX = "private-intake:";

async function loadPropertyIntakeImage(image, path) {
  if (!/^[\da-f-]{36}\/[\da-f-]{36}\/[\da-f]{64}\.jpg$/.test(path)) throw Error("Caminho de foto inválido.");
  const result = await supabaseRequest(`/storage/v1/object/sign/property-intake/${path}`, {
    method: "POST", cache: "no-store", body: JSON.stringify({ expiresIn: 300 })
  });
  if (!result?.signedURL?.startsWith("/object/sign/property-intake/")) throw Error("Foto indisponível.");
  if (image.isConnected) image.src = `${CRM_CONFIG.supabaseUrl}/storage/v1${result.signedURL}`;
}

async function renderIntakeQueue(root, onSaved) {
  const panel = createElement("section", { className: "crm-panel premium-list" });
  const title = createElement("h2", { text: "Captação de imóveis" });
  const status = createElement("p", { className: "muted", text: "Carregando cadastros…", attrs: { role: "status" } });
  const list = createElement("div");
  const more = createElement("button", { type: "button", className: "crm-button crm-button-outline", text: "Carregar mais" });
  more.hidden = true;
  panel.append(title, status, list, more);
  root.append(panel);
  let offset = 0;
  const size = 30;
  const load = async () => {
    more.disabled = true;
    try {
      const rows = await captureRows("property_ad_requests",
        `&select=${INTAKE_LIST_FIELDS}&intake_status=not.is.null&order=created_at.desc,id.desc&limit=${size}&offset=${offset}`);
      status.textContent = rows.length || offset ? "" : "Nenhum cadastro público recebido.";
      for (const row of rows) {
        const button = createElement("button", { type: "button", className: "notification-row" });
        const data = row.intake_fields;
        button.append(createElement("strong", { text: `${data.propertyType} · ${data.city}` }),
          createElement("span", { text: `${data.name} · ${INTAKE_STATUS[row.intake_status]}` }),
          createElement("small", { text: formatDate(row.created_at, true) }));
        button.onclick = () => openPropertyIntake(row, onSaved).catch(() => showToast("Não foi possível abrir o cadastro.", "error"));
        list.append(button);
      }
      offset += rows.length;
      more.hidden = rows.length < size;
      more.textContent = "Carregar mais";
    } catch {
      status.textContent = "Não foi possível carregar os cadastros.";
      more.textContent = "Tentar novamente";
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  };
  more.onclick = load;
  await load();
  const route = intakeCrmRoute();
  if (route && root.isConnected) {
    const [row] = await captureRows("property_ad_requests", `&id=eq.${route.requestId}&select=${INTAKE_LIST_FIELDS}`);
    if (row && root.isConnected) await openPropertyIntake(row, onSaved, route.reportId);
    else if (root.isConnected) status.textContent = "Cadastro indisponível nesta organização.";
  }
}

async function openPropertyIntake(row, onSaved, preferredReport) {
  const [{ mountIntakeFields }, { validateFields }] = await Promise.all([
    import("../../js/intake-fields.js"), import("../../supabase/functions/property-intake/fields.mjs")
  ]);
  const modal = document.getElementById("crmModal");
  const card = createElement("section", { className: "modal-card", attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "intake-title" } });
  const heading = createElement("h2", { text: "Cadastro de proprietário", attrs: { id: "intake-title", tabindex: "-1" } });
  const status = createElement("p", { text: INTAKE_STATUS[row.intake_status] });
  const protocol = createElement("p", { text: `Protocolo ${row.id}` });
  const authorization = createElement("p", { text: `Consentimento registrado em ${formatDate(row.intake_consent_at, true)}. Divulgação ${row.intake_disclosure ? "autorizada" : "sem autorização"}.` });
  const gallery = createElement("div", { className: "intake-photo-grid" });
  const form = createElement("form", { className: "crm-form intake-edit" });
  const noteLabel = createElement("label", { text: "Motivo ou informação a solicitar" });
  const note = createElement("textarea", { attrs: { maxlength: "1000", rows: "2" } });
  noteLabel.append(note);
  const error = createElement("p", { className: "form-error", attrs: { role: "alert" } });
  const actions = createElement("div", { className: "modal-actions" });
  const timeline = createElement("ul");
  form.append(noteLabel, error, actions);
  const { read } = mountIntakeFields(form, noteLabel, row.intake_fields);
  const converted = row.intake_status === "converted";
  for (const field of form.querySelectorAll("fieldset")) field.disabled = converted;
  noteLabel.hidden = converted;
  card.append(heading, status, protocol, authorization, gallery, form, mountIntakeReports(row, preferredReport), createElement("h3", { text: "Histórico" }), timeline);
  modal.replaceChildren(card);
  modal.classList.add("is-open");
  modal.setAttribute("aria-hidden", "false");
  heading.focus();

  function addButton(text, callback, type = "button") {
    const button = createElement("button", { type, className: "crm-button crm-button-outline", text });
    button.onclick = callback;
    actions.append(button);
  }
  const openWhatsApp = (message = "") => {
    const phone = String(read().phone || row.intake_fields.phone);
    if (!/^\d{10,11}$/.test(phone)) { error.textContent = "Confira o WhatsApp do proprietário."; return; }
    window.open(`https://wa.me/55${phone}${message ? `?text=${encodeURIComponent(message)}` : ""}`, "_blank", "noopener,noreferrer");
  };
  let busy = false;
  async function update(action) {
    if (busy) return;
    error.textContent = "";
    const reason = note.value.trim();
    if (["information", "rejected"].includes(action) && reason.length < 2) {
      error.textContent = "Informe o motivo ou os dados a solicitar.";
      note.focus();
      return;
    }
    let fields = null;
    if (action === "edit") {
      try {
        fields = validateFields(read());
      } catch (problem) {
        error.textContent = problem.message;
        return;
      }
    }
    const buttons = [...actions.querySelectorAll("button")];
    busy = true;
    buttons.forEach(button => { button.disabled = true; });
    try {
      const result = await callCrmRpc("review_property_intake", {
        target_request: row.id, target_version: row.intake_version, action,
        fields,
        reason: ["information", "rejected"].includes(action) ? reason : null
      });
      closeModal();
      showToast(result.code ? `Imóvel ${result.code} criado como rascunho.` : "Cadastro atualizado.");
      await onSaved();
    } catch (problem) {
      error.textContent = problem.code === "40001" ? "Outro usuário atualizou o cadastro. Reabra e confira os dados." : crmFriendlyError(problem, "Não foi possível atualizar o cadastro.");
    } finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }
  addButton("Fechar", closeModal);
  addButton("WhatsApp", () => openWhatsApp());
  if (!converted) {
    addButton("Salvar edição", null, "submit");
    if (row.intake_status !== "review") addButton("Iniciar análise", () => update("review"));
    if (row.intake_status !== "information") addButton("Marcar como aguardando informações", () => update("information"));
    if (row.intake_status === "information") addButton("Pedir pelo WhatsApp", () => openWhatsApp(note.value.trim() || "Olá! Preciso confirmar algumas informações sobre seu cadastro de imóvel."));
    if (row.intake_status !== "rejected") addButton("Recusar", () => update("rejected"));
    if (row.intake_status !== "approved") addButton("Aprovar", () => update("approved"));
    if (row.intake_status === "approved") addButton("Converter em imóvel", () => update("convert"));
    form.onsubmit = event => { event.preventDefault(); update("edit"); };
  }
  for (const [index, path] of (row.intake_photos || []).entries()) {
    gallery.append(createPropertyThumbnail(INTAKE_MEDIA_PREFIX + path, index === 0 ? "Foto principal" : `Foto ${index + 1}`));
  }
  if (row.intake_acquisition_id) {
    try {
      const entries = await captureRows("property_acquisition_history",
        `&acquisition_id=eq.${row.intake_acquisition_id}&select=action,to_value,metadata,created_at&order=created_at.desc&limit=100`);
      for (const item of entries) {
        const label = item.action === "updated" ? "Dados editados"
          : item.action === "property_linked" ? "Imóvel vinculado" : (INTAKE_STATUS[item.to_value] || "Captação atualizada");
        timeline.append(createElement("li", { text: [formatDate(item.created_at, true), label, item.metadata?.reason].filter(Boolean).join(" · ") }));
      }
    } catch {
      timeline.append(createElement("li", { text: "Histórico temporariamente indisponível." }));
    }
  }
}
