import { mountIntakeFields } from "./intake-fields.js";
import { validateFields } from "../supabase/functions/property-intake/fields.mjs";

const form = document.querySelector("#cadastro");
const photoStep = document.querySelector("#photos");
const { steps, read } = mountIntakeFields(form, photoStep);
steps.push(photoStep);

const error = document.querySelector("#error");
const next = document.querySelector("#next");
const previous = document.querySelector("#previous");
const progress = document.querySelector("#upload-progress");
const sending = document.querySelector("#sending");
const photoMessage = document.querySelector("#photo-message");
const photoList = document.querySelector("#photo-list");
const photos = [];
let requestId = crypto.randomUUID();
let step = 0;
let preparing = false;
let submitting = false;
let token;
let starting;

async function api(action, body, headers = {}) {
  const response = await fetch(`${PUBLIC_LEAD_CONFIG.supabaseUrl}/functions/v1/property-intake/${action}`, {
    method: "POST", cache: "no-store", referrerPolicy: "no-referrer",
    headers: { apikey: PUBLIC_LEAD_CONFIG.publishableKey, ...headers },
    body, signal: AbortSignal.timeout ? AbortSignal.timeout(45_000) : undefined
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.error || "Não foi possível enviar agora. Tente novamente.");
  return result;
}

function json(action, body) {
  return api(action, JSON.stringify(body), { "Content-Type": "application/json" });
}

function begin() {
  if (!starting) {
    starting = json("start", { requestId, website: form.elements.website.value })
      .then(result => { token = result.token; })
      .finally(() => { starting = null; });
  }
  return starting;
}

function showStep(focus = false) {
  steps.forEach((panel, index) => { panel.hidden = index !== step; });
  document.querySelector("#steps").value = step + 1;
  document.querySelector("#step-label").textContent = `Etapa ${step + 1} de ${steps.length}`;
  previous.hidden = step === 0;
  next.textContent = step === steps.length - 1 ? "Enviar cadastro" : "Continuar";
  if (focus) {
    const heading = steps[step].querySelector("legend");
    heading.tabIndex = -1;
    heading.focus();
  }
}

let cepTimer;
form.elements.cep.addEventListener("input", () => {
  clearTimeout(cepTimer);
  cepTimer = setTimeout(fillAddress, 300);
});

async function fillAddress() {
  const cep = read().cep;
  if (!/^\d{8}$/.test(cep || "")) return;
  const names = { state: "uf", city: "localidade", neighborhood: "bairro", street: "logradouro" };
  const before = Object.fromEntries(Object.keys(names).map(name => [name, form.elements[name].value]));
  try {
    const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { referrerPolicy: "no-referrer" });
    const result = await response.json();
    if (read().cep !== cep || result.erro) return;
    for (const [name, key] of Object.entries(names)) {
      if (before[name] === form.elements[name].value && result[key]) form.elements[name].value = result[key];
    }
  } catch {
    // O endereço pode ser preenchido manualmente.
  }
}

async function compress(file) {
  if (!file.size || file.size > 25 * 1024 * 1024) throw Error("Use imagens de até 25 MB.");
  const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const signature = String.fromCharCode(...header);
  const heic = signature.slice(4, 8) === "ftyp" && /^(hei[cxmsv]|mif1|msf1)/.test(signature.slice(8));
  if (!(heic || signature.startsWith("\xff\xd8\xff") || signature.startsWith("\x89PNG") ||
      (signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP"))) {
    throw Error("Escolha fotos JPEG, PNG, WebP ou HEIC.");
  }
  const decode = blob => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(Error("Não foi possível abrir a foto.")); };
    image.src = url;
  });
  let image;
  try {
    image = await decode(file);
  } catch (problem) {
    if (!heic) throw problem;
    const { heicTo } = await import("./vendor/heic-to-1.6.7.mjs");
    image = await decode(await heicTo({ blob: file, type: "image/jpeg", quality: 0.85 }));
  }
  const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.83));
  if (!blob || blob.type !== "image/jpeg" || blob.size > 1_500_000) throw Error("A foto não pôde ser comprimida.");
  return blob;
}

function drawPhotos(focusIndex, actionIndex = 0) {
  photoList.replaceChildren();
  photos.forEach((photo, index) => {
    const item = document.createElement("li");
    const image = new Image();
    image.src = photo.url;
    image.alt = index === 0 ? "Foto principal" : `Foto ${index + 1}`;
    const label = document.createElement("strong");
    label.textContent = image.alt;
    const actions = document.createElement("div");
    actions.className = "photo-actions";
    const button = (label, run, unavailable = false) => {
      const control = document.createElement("button");
      control.type = "button";
      control.textContent = label;
      control.setAttribute("aria-label", `${label} · foto ${index + 1}`);
      control.disabled = submitting || unavailable;
      control.onclick = run;
      actions.append(control);
    };
    const move = (position, action) => {
      photos.splice(index, 1);
      photos.splice(position, 0, photo);
      drawPhotos(position, action);
    };
    button("Principal", () => move(0, 1), index === 0);
    button("Subir", () => move(index - 1, 1), index === 0);
    button("Descer", () => move(index + 1, 2), index === photos.length - 1);
    button("Excluir", () => {
      photos.splice(index, 1);
      URL.revokeObjectURL(photo.url);
      drawPhotos(Math.min(index, photos.length - 1), 3);
      if (!photos.length) document.querySelector("#gallery").focus();
    });
    item.append(image, label, actions);
    photoList.append(item);
  });
  const buttons = photoList.children[focusIndex]?.querySelectorAll("button");
  (buttons?.[actionIndex]?.disabled ? buttons?.[3] : buttons?.[actionIndex])?.focus();
}

async function addPhotos(event) {
  const files = [...event.target.files];
  event.target.value = "";
  if (preparing || submitting || !files.length) return;
  preparing = true;
  next.disabled = true;
  const available = 30 - photos.length;
  const warnings = new Set();
  if (files.length > available) warnings.add("O limite é de 30 fotos.");
  for (const [index, file] of files.slice(0, available).entries()) {
    photoMessage.textContent = `Preparando foto ${index + 1} de ${Math.min(files.length, available)}…`;
    try {
      const blob = await compress(file);
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (!photos.some(photo => photo.hash === hash)) photos.push({ blob, hash, url: URL.createObjectURL(blob) });
    } catch (problem) {
      warnings.add(problem.message || "Uma foto não pôde ser preparada.");
    }
  }
  preparing = false;
  next.disabled = false;
  photoMessage.textContent = [...warnings, `${photos.length} de 30 fotos selecionadas.`].join(" ");
  drawPhotos();
}

document.querySelector("#gallery").addEventListener("change", addPhotos);
document.querySelector("#camera").addEventListener("change", addPhotos);
previous.addEventListener("click", () => { error.textContent = ""; step--; showStep(true); });
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (preparing || submitting) return;
  error.textContent = "";
  const invalid = [...steps[step].elements].find(element => !element.checkValidity());
  if (invalid) { invalid.reportValidity(); return; }
  if (step < steps.length - 1) {
    if (step === 0 && !token) begin().catch(() => {});
    step++;
    showStep(true);
    return;
  }
  let fields;
  try {
    fields = validateFields(read());
  } catch (problem) {
    error.textContent = problem.message;
    return;
  }
  submitting = true;
  const controls = [...form.querySelectorAll("input, select, textarea, button")].filter(control => !control.disabled);
  controls.forEach(control => { control.disabled = true; });
  sending.hidden = false;
  progress.max = photos.length + 1;
  progress.value = 0;
  const uploadLabel = document.querySelector("#upload-label");
  const consent = form.elements.consent.checked;
  const publish = form.elements.publish.checked;
  try {
    uploadLabel.textContent = "Preparando envio…";
    const timestamp = Number(token?.split(".")[0]);
    if (!timestamp || Date.now() - timestamp > 23 * 60 * 60 * 1000) {
      if (timestamp) requestId = crypto.randomUUID();
      await begin();
      await new Promise(resolve => setTimeout(resolve, 1050));
    }
    for (const [index, photo] of photos.entries()) {
      uploadLabel.textContent = `Enviando foto ${index + 1} de ${photos.length}…`;
      if (photo.uploaded !== requestId) {
        await api("upload", photo.blob, {
          "Content-Type": "image/jpeg", "X-Intake-Token": token,
          "X-Intake-Id": requestId, "X-Photo-Hash": photo.hash
        });
        photo.uploaded = requestId;
      }
      progress.value = index + 1;
    }
    uploadLabel.textContent = "Registrando cadastro…";
    const result = await json("submit", { requestId, token, fields, photos: photos.map(photo => photo.hash), consent, publish, website: form.elements.website.value });
    if (!result.protocol) throw Error("Não foi possível confirmar o recebimento. Tente novamente.");
    progress.value = progress.max;
    document.querySelector("#protocol").value = result.protocol;
    document.querySelector("#form-panel").hidden = true;
    const success = document.querySelector("#success");
    success.hidden = false;
    success.focus();
    photos.forEach(photo => URL.revokeObjectURL(photo.url));
    photos.length = 0;
    form.reset();
  } catch (problem) {
    error.textContent = problem instanceof TypeError || problem.name === "TimeoutError"
      ? "A conexão foi interrompida. Toque em Enviar cadastro para retomar." : problem.message;
  } finally {
    submitting = false;
    controls.forEach(control => { control.disabled = false; });
    sending.hidden = true;
  }
});
showStep();
form.hidden = false;
