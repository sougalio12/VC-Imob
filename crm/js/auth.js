function intakeCrmRoute() {
  const match = location.hash.match(/^#acquisitions\/intake\/([a-f0-9-]{36})(?:\/report\/([a-f0-9-]{36}))?$/);
  return match ? { requestId: match[1], reportId: match[2], hash: match[0] } : null;
}

function isDemoMode() {
  return sessionStorage.getItem("vc-imob-demo") === "true";
}

function enterDemoMode() {
  sessionStorage.setItem("vc-imob-demo", "true");
  clearStoredSession();
}

function leaveDemoMode() {
  sessionStorage.removeItem("vc-imob-demo");
}

function isAuthenticated() {
  return isDemoMode() || Boolean(getStoredSession()?.access_token);
}

async function requireCrmSession() {
  if (isDemoMode()) return true;
  const session = await getValidSession({ verify: true });
  const failure = getCrmSessionFailure();
  if (failure) { renderCrmAvailabilityError(failure); return false; }
  if (session) return true;

  window.location.replace("./login.html" + (intakeCrmRoute()?.hash || ""));
  return false;
}

async function logoutCrm() {
  leaveDemoMode();
  resetOrganizationContext();
  await signOutFromSupabase();
  window.location.replace("./login.html");
}

function renderCrmAvailabilityError(error) {
  const root = document.getElementById("crmContent");
  if (!root) return;
  const state = crmErrorPresentation(error);
  const section = document.createElement("section");
  section.className = "empty-state"; section.setAttribute("role", "alert");
  const title = document.createElement("h2"); title.textContent = state.title;
  const message = document.createElement("p"); message.textContent = state.message;
  const retry = document.createElement("button"); retry.type = "button"; retry.className = "crm-button crm-button-primary"; retry.textContent = "Tentar novamente";
  retry.addEventListener("click", () => window.location.reload());
  const logout = document.createElement("button"); logout.type = "button"; logout.className = "crm-button crm-button-outline"; logout.textContent = "Sair";
  logout.addEventListener("click", logoutCrm);
  section.append(title, message, retry, logout); root.replaceChildren(section);
}
