import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function productionConfig() {
  const context = vm.createContext({});
  vm.runInContext(
    readFileSync(new URL("../crm/js/config.js", import.meta.url), "utf8"),
    context,
  );
  const config = vm.runInContext("CRM_CONFIG", context);
  return {
    site: "https://valdineycapistranoimoveis.com.br",
    supabaseUrl: config.supabaseUrl,
    key: config.supabasePublishableKey,
  };
}
function failureKind(error) {
  const code = error?.cause?.code || error?.code || "";
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return "dns";
  if (/Timeout|Abort/.test(error?.name || "")) return "timeout";
  return "connection";
}
export async function checkAvailability(config, fetchImpl = fetch) {
  const headers = { apikey: config.key, "Content-Type": "application/json" };
  const specs = [
    {
      name: "site",
      url: config.site + "/",
      format: "html",
      marker: "vc-imob-2",
    },
    {
      name: "crm",
      url: config.site + "/crm/login.html",
      format: "html",
      marker: "loginForm",
    },
    {
      name: "crm-script",
      url: config.site + "/crm/js/supabase.js",
      format: "text",
      marker: "getValidSession",
    },
    {
      name: "auth",
      url: config.supabaseUrl + "/auth/v1/health",
      headers,
      format: "auth",
    },
    {
      name: "database-api",
      url: config.supabaseUrl + "/rest/v1/rpc/list_public_properties",
      method: "POST",
      headers,
      body: JSON.stringify({ target_hostname: new URL(config.site).hostname }),
      format: "catalog",
    },
  ];
  return Promise.all(
    specs.map(async (spec) => {
      const started = Date.now();
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetchImpl(spec.url, {
            method: spec.method || "GET",
            headers: spec.headers,
            body: spec.body,
            signal: AbortSignal.timeout(10000),
            redirect: "follow",
            cache: "no-store",
          });
          if (!response.ok) {
            if (
              attempt === 0 &&
              (response.status >= 500 || response.status === 429)
            )
              continue;
            return {
              name: spec.name,
              ok: false,
              status: response.status,
              kind:
                response.status === 540
                  ? "paused"
                  : response.status === 402
                    ? "restricted"
                    : response.status === 401 || response.status === 403
                      ? "configuration"
                      : "http",
              durationMs: Date.now() - started,
            };
          }
          // Consume the body within the same timeout; never log or persist its contents.
          const text = await response.text();
          let valid = false;
          if (spec.format === "auth") {
            const data = JSON.parse(text);
            valid =
              typeof data?.version === "string" || data?.name === "GoTrue";
          } else if (spec.format === "catalog")
            valid = Array.isArray(JSON.parse(text));
          else
            valid =
              text.includes(spec.marker) &&
              (spec.format !== "html" || /<html/i.test(text));
          return {
            name: spec.name,
            ok: valid,
            status: response.status,
            kind: valid ? "healthy" : "unexpected_response",
            durationMs: Date.now() - started,
          };
        } catch (error) {
          if (error instanceof SyntaxError)
            return {
              name: spec.name,
              ok: false,
              status: 200,
              kind: "unexpected_response",
              durationMs: Date.now() - started,
            };
          if (attempt === 1)
            return {
              name: spec.name,
              ok: false,
              status: 0,
              kind: failureKind(error),
              durationMs: Date.now() - started,
            };
        }
      }
    }),
  );
}
const MARKER = "<!-- vc-imob-availability-v1 -->";
export async function syncIncident(
  checks,
  { request, repository, runUrl, checkedAt = new Date().toISOString() },
) {
  const failed = checks.filter((check) => !check.ok);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(checks.map((c) => [c.name, c.ok, c.status, c.kind])))
    .digest("hex");
  const table = checks
    .map(
      (c) =>
        `| ${c.name} | ${c.ok ? "OK" : "FALHA"} | ${c.status || "sem resposta"} | ${c.kind} |`,
    )
    .join("\n");
  const body = `${MARKER}\n<!-- fingerprint:${fingerprint} -->\n\nMonitoramento de disponibilidade da VC Imob. Verificado em ${checkedAt}.\n\n| Componente | Resultado | HTTP | Diagnóstico |\n| --- | --- | --- | --- |\n${table}\n\n[Execução e diagnóstico](${runUrl})\n\nSe houver pausa, o administrador deve consultar https://supabase.com/dashboard/project/isbkhhobutbdtdtpaavn e usar Resume project. Nenhum dado ou credencial é alterado pelo monitor. Esta verificação não substitui um login autenticado nem garante SLA do plano gratuito.`;
  let incident;
  for (let page = 1; !incident; page++) {
    const issues = await request(
      "GET",
      `/repos/${repository}/issues?state=open&per_page=100&page=${page}`,
    );
    incident = issues.find(
      (issue) =>
        !issue.pull_request &&
        issue.user?.login === "github-actions[bot]" &&
        issue.body?.includes(MARKER),
    );
    if (issues.length < 100) break;
  }
  if (failed.length) {
    if (!incident) {
      await request("POST", `/repos/${repository}/issues`, {
        title: "[Disponibilidade] Falha na VC Imob",
        body,
      });
      return "opened";
    }
    if (!incident.body.includes(`fingerprint:${fingerprint}`)) {
      await request(
        "POST",
        `/repos/${repository}/issues/${incident.number}/comments`,
        { body },
      );
      await request("PATCH", `/repos/${repository}/issues/${incident.number}`, {
        body,
      });
      return "updated";
    }
    return "unchanged";
  }
  if (incident) {
    await request(
      "POST",
      `/repos/${repository}/issues/${incident.number}/comments`,
      {
        body: `Recuperação detectada em ${checkedAt}: todos os componentes responderam corretamente. [Execução](${runUrl}). Valide também o acesso autenticado ao CRM.`,
      },
    );
    await request("PATCH", `/repos/${repository}/issues/${incident.number}`, {
      state: "closed",
      state_reason: "completed",
    });
    return "recovered";
  }
  return "healthy";
}
async function main() {
  const checks = await checkAvailability(productionConfig());
  const report = { checkedAt: new Date().toISOString(), checks };
  console.log(JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Disponibilidade VC Imob\n\n${checks.map((c) => `- ${c.name}: ${c.ok ? "OK" : "FALHA"} (${c.kind}, HTTP ${c.status})`).join("\n")}\n`,
    );
  }
  const token = process.env.GITHUB_TOKEN,
    repository = process.env.GITHUB_REPOSITORY;
  if (token && repository) {
    if (repository !== "sougalio12/VC-Imob")
      throw Error("Repositório não autorizado para alertas de produção.");
    const request = async (method, path, body) => {
      const response = await fetch(`https://api.github.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok)
        throw Error(`Falha ao publicar alerta GitHub: HTTP ${response.status}`);
      return response.status === 204 ? null : response.json();
    };
    console.log(
      "incident:",
      await syncIncident(checks, {
        request,
        repository,
        runUrl: `https://github.com/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
        checkedAt: report.checkedAt,
      }),
    );
  }
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch(() => {
    console.error(
      "Falha no monitor ou na publicação do alerta; consulte as permissões de Actions/issues.",
    );
    process.exitCode = 1;
  });
