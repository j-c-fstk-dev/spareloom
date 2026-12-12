const el = (id) => document.getElementById(id);
const text = {
  en: {
    title: "Spareloom · Shared local inference (pilot)",
    checking: "Checking the network…",
    online: (m, n) => `${n} node${n === 1 ? "" : "s"} online · ${m} model${m === 1 ? "" : "s"} available now`,
    idle: "No nodes online right now. Check back later.",
    offline: "Network status unavailable.",
    sending: "Sending…",
    fields: "Fill in your name, a valid email and a password with at least 8 characters.",
    agree: "Please confirm you understand the pilot terms.",
    hardware: "Tell us a bit about your machine.",
    confirm: "Request received! Check your inbox and confirm your email. We'll review your request after that.",
    pending: "Request received! It's pending approval — once approved, sign in at the chat with this email and password.",
    closed: "Sign-ups are closed at the moment. Ask the organizer for an invitation.",
    exists: "This email already has an account. Sign in at the chat, or ask the organizer if you're waiting for approval.",
    weak: "Choose a stronger password.",
    rate: "Too many attempts. Wait a few minutes and try again.",
    failed: "Could not send the request. Try again later.",
    setup: "Sign-up is not configured on this site yet.",
  },
  pt: {
    title: "Spareloom · Inferência local compartilhada (piloto)",
    checking: "Verificando a rede…",
    online: (m, n) => `${n} nó${n === 1 ? "" : "s"} online · ${m} modelo${m === 1 ? "" : "s"} disponíve${m === 1 ? "l" : "is"} agora`,
    idle: "Nenhum nó online agora. Volte mais tarde.",
    offline: "Status da rede indisponível.",
    sending: "Enviando…",
    fields: "Preencha seu nome, um e-mail válido e uma senha com pelo menos 8 caracteres.",
    agree: "Confirme que entendeu as condições do piloto.",
    hardware: "Conte um pouco sobre sua máquina.",
    confirm: "Pedido recebido! Confira sua caixa de entrada e confirme seu e-mail. Depois disso analisamos seu pedido.",
    pending: "Pedido recebido! Ele aguarda aprovação — depois de aprovado, entre no chat com este e-mail e senha.",
    closed: "Os cadastros estão fechados no momento. Peça um convite ao organizador.",
    exists: "Este e-mail já tem conta. Entre no chat, ou fale com o organizador se estiver aguardando aprovação.",
    weak: "Escolha uma senha mais forte.",
    rate: "Muitas tentativas. Aguarde alguns minutos e tente de novo.",
    failed: "Não foi possível enviar o pedido. Tente mais tarde.",
    setup: "O cadastro ainda não está configurado neste site.",
  },
};
let config, network;
const t = () => text[document.documentElement.lang.startsWith("pt") ? "pt" : "en"];

function setLang(lang) {
  document.documentElement.lang = lang;
  document.title = t().title;
  for (const b of document.querySelectorAll("[data-set-lang]"))
    b.setAttribute("aria-pressed", String(b.dataset.setLang === lang));
  try { localStorage.setItem("spareloom-lang", lang); } catch {}
  renderNetwork();
}
for (const b of document.querySelectorAll("[data-set-lang]"))
  b.onclick = () => setLang(b.dataset.setLang);
let saved;
try { saved = localStorage.getItem("spareloom-lang"); } catch {}
const query = new URLSearchParams(location.search).get("lang");
setLang(query === "pt" || query === "pt-BR" ? "pt-BR" : query === "en" ? "en"
  : saved || (navigator.language?.toLowerCase().startsWith("pt") ? "pt-BR" : "en"));

// Guide tabs
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const other of tabs) {
    const on = other === tab;
    other.setAttribute("aria-selected", String(on));
    other.tabIndex = on ? 0 : -1;
    el(other.getAttribute("aria-controls")).hidden = !on;
  }
}
tabs.forEach((tab, i) => {
  tab.onclick = () => selectTab(tab);
  tab.onkeydown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  };
});
selectTab(tabs[0]);

// Signup form
const form = el("signup");
const status = el("signup-status");
function say(message, problem = false) {
  status.textContent = message;
  status.classList.toggle("problem", problem);
}
form.addEventListener("change", () => {
  const role = form.elements.role.value;
  el("hardware-field").hidden = role === "tester";
  if (role !== "tester") selectTab(el("tab-operator"));
});
form.onsubmit = async (event) => {
  event.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const name = (f.name || "").trim();
  if (!name || !form.elements.email.checkValidity() || (f.password || "").length < 8) return say(t().fields, true);
  if (f.role !== "tester" && !(f.hardware || "").trim()) return say(t().hardware, true);
  if (!f.agree) return say(t().agree, true);
  if (!config) return say(t().setup, true);
  const button = el("signup-button");
  button.disabled = true;
  say(t().sending);
  try {
    const redirect = new URL("chat.html", location.href).href;
    const res = await fetch(`${config.url}/auth/v1/signup?redirect_to=${encodeURIComponent(redirect)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.key },
      body: JSON.stringify({
        email: f.email.trim(),
        password: f.password,
        data: {
          spareloom_role: f.role,
          name,
          hardware: (f.hardware || "").trim(),
          note: (f.note || "").trim(),
          lang: document.documentElement.lang,
        },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = data.error_code || data.code || "";
      const msg = String(data.msg || data.message || "");
      if (res.status === 429 || /rate/.test(code)) return say(t().rate, true);
      if (code === "signup_disabled" || /not allowed/i.test(msg)) return say(t().closed, true);
      if (/exists|already/i.test(code + msg)) return say(t().exists, true);
      if (/weak|password/i.test(code + msg)) return say(t().weak, true);
      return say(t().failed, true);
    }
    // With email confirmation on, Supabase answers an existing email with a user without identities.
    const user = data.user || data;
    if (Array.isArray(user.identities) && !user.identities.length) return say(t().exists, true);
    form.reset();
    el("hardware-field").hidden = true;
    say(data.access_token ? t().pending : t().confirm);
  } catch {
    say(t().failed, true);
  } finally {
    button.disabled = false;
  }
};

// Live network status (public catalogue)
function renderNetwork() {
  const live = el("live");
  if (!live) return;
  if (network === undefined) live.textContent = t().checking;
  else if (network === null) live.textContent = t().offline;
  else {
    const nodes = network.reduce((sum, row) => sum + Number(row.nodes), 0);
    live.textContent = network.length ? t().online(network.length, nodes) : t().idle;
  }
  el("lamp").classList.toggle("online", Boolean(network?.length));
}
async function refreshNetwork() {
  try {
    const res = await fetch(`${config.url}/rest/v1/rpc/net_catalog`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: config.key },
      body: "{}",
      signal: AbortSignal.timeout(10000),
    });
    network = res.ok ? await res.json() : null;
  } catch {
    network = null;
  }
  renderNetwork();
}
try {
  config = await (await fetch("./config.json")).json();
  await refreshNetwork();
  setInterval(refreshNetwork, 20000);
} catch {
  network = null;
  renderNetwork();
}
