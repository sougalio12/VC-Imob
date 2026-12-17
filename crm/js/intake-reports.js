const INTAKE_REPORT_LABELS = {
  pending: "Na fila", generating: "Gerando", ready: "Disponível",
  sending: "Enviando", sent: "Aceito pelo serviço de e-mail", failed: "Falhou"
};
const INTAKE_REPORT_EVENTS = {
  attempt: "Tentativa de envio", accepted: "Aceito pelo serviço de e-mail", retry: "Falha temporária",
  rejected: "Envio rejeitado pelo serviço", configuration: "Transporte indisponível", retry_window_expired: "Fila encerrada"
};

function mountIntakeReports(row, preferredReport) {
  const panel = createElement("section", { className: "crm-panel", attrs: { "aria-label": "Ficha de Captação de Imóvel" } });
  const heading = createElement("h3", { text: "Ficha de Captação de Imóvel", attrs: { tabindex: "-1" } });
  const status = createElement("p", { attrs: { role: "status" } });
  const list = createElement("div");
  const toolbar = createElement("div", { className: "modal-actions" });
  panel.append(heading, toolbar, status, list);

  const button = (text, action) => {
    const control = createElement("button", { type: "button", className: "crm-button crm-button-outline", text });
    control.onclick = async () => {
      control.disabled = true;
      status.textContent = "";
      try { await action(); }
      catch (error) { status.textContent = crmFriendlyError(error, error.message || "Não foi possível concluir a operação."); }
      finally { control.disabled = false; }
    };
    return control;
  };
  async function request(action, report = null) {
    await callCrmRpc("manage_intake_report", { target_request: row.id, target_action: action, target_report: report });
    await load();
    status.textContent = action === "send" ? "Envio solicitado. Atualize para consultar o status." : "Ficha solicitada. Atualize para consultar o status.";
  }
  async function open(report, part, download) {
    const preview = download ? null : window.open("about:blank", "_blank");
    if (preview) preview.opener = null;
    try {
      const session = await getValidSession();
      if (!session?.access_token) throw Error("Entre no CRM para abrir a ficha.");
      const response = await fetch(`${CRM_CONFIG.supabaseUrl}/functions/v1/intake-reports/link`, {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { apikey: CRM_CONFIG.supabasePublishableKey, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ report, part, download })
      });
      const data = await response.json();
      if (!response.ok) throw Error("Ficha temporariamente indisponível.");
      const signed = new URL(data.url);
      if (signed.origin !== CRM_CONFIG.supabaseUrl || !signed.pathname.startsWith("/storage/v1/object/sign/intake-reports/")) {
        throw Error("Link privado inválido.");
      }
      if (preview) preview.location.replace(signed.href);
      else {
        const link = createElement("a", { href: signed.href, text: "Abrir PDF", attrs: { rel: "noopener noreferrer", target: "_blank" } });
        status.replaceChildren(link);
        if (download) link.click();
      }
    } catch (error) {
      preview?.close();
      throw error;
    }
  }
  async function load() {
    const reports = await supabaseRequest(`/rest/v1/intake_reports?request_id=eq.${row.id}&select=id,original,revision,status,separate_photos,created_at&order=revision.desc`);
    const deliveries = reports.length ? await supabaseRequest(`/rest/v1/intake_report_deliveries?report_id=in.(${reports.map(report => report.id).join(",")})&select=report_id,status,automatic,events,created_at,sent_at&order=created_at.desc&limit=100`) : [];
    if (!panel.isConnected) return;
    list.replaceChildren();
    if (!reports.length) list.append(createElement("p", { text: "Gere a primeira ficha com os dados disponíveis do cadastro." }));
    for (const report of reports.sort((a, b) => Number(b.id === preferredReport) - Number(a.id === preferredReport))) {
      const detail = createElement("article", { className: "crm-panel" });
      detail.append(createElement("h4", { text: report.original ? "Ficha original" : `Ficha · revisão ${report.revision}` }),
        createElement("p", { text: `${INTAKE_REPORT_LABELS[report.status]} · ${formatDate(report.created_at, true)}` }));
      const reportsToolbar = createElement("div", { className: "modal-actions" });
      if (report.status === "ready") {
        reportsToolbar.append(button("Visualizar PDF", () => open(report.id, "ficha", false)),
          button("Baixar PDF", () => open(report.id, "ficha", true)),
          button("Reenviar PDF por e-mail", () => request("send", report.id)));
        if (report.separate_photos) reportsToolbar.append(button("Visualizar relatório fotográfico", () => open(report.id, "fotos", false)),
          button("Baixar relatório fotográfico", () => open(report.id, "fotos", true)));
      }
      detail.append(reportsToolbar);
      for (const delivery of deliveries.filter(item => item.report_id === report.id)) {
        const history = createElement("details");
        history.append(createElement("summary", { text: `${delivery.automatic ? "Envio automático" : "Reenvio"} · ${INTAKE_REPORT_LABELS[delivery.status]} · ${formatDate(delivery.sent_at || delivery.created_at, true)}` }));
        const events = createElement("ul");
        for (const event of delivery.events || []) {
          events.append(createElement("li", { text: `${formatDate(event.at, true)} · ${INTAKE_REPORT_EVENTS[event.result] || "Atualização"}` }));
        }
        history.append(events);
        detail.append(history);
      }
      list.append(detail);
    }
  }
  toolbar.append(button("Gerar PDF atualizado", () => request("generate")), button("Atualizar status da ficha", load));
  queueMicrotask(() => {
    if (preferredReport) heading.focus();
    load().catch(() => { status.textContent = "Não foi possível carregar as fichas. Use Atualizar status da ficha."; });
  });
  return panel;
}
