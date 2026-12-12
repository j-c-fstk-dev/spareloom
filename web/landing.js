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
    terms: "Operators must accept the confidentiality commitment.",
    hardware: "Tell us a bit about your machine.",
    confirm: "Request received! Check your inbox and confirm your email. We'll review your request after that.",
    pending: "Request received! It's pending approval — once approved, sign in at the chat with this email and password.",
    closed: "Sign-ups are closed at the moment. Ask the organizer for an invitation.",
    exists: "This email already has an account. Sign in at the chat, or ask the organizer if you're waiting for approval.",
    weak: "Choose a stronger password.",
    rate: "Too many attempts. Wait a few minutes and try again.",
    failed: "Could not send the request. Try again later.",
    setup: "Sign-up is not configured on this site yet.",
    loginFields: "Enter your email and password.",
    signingIn: "Signing in…",
    badLogin: "Wrong email or password.",
    unconfirmed: "Confirm your email first — check your inbox for the link.",
    loginPending: "Signed in, but your request is still pending approval. Try again once the organizer approves it.",
    loginDeclined: "Your access request was not approved for this pilot.",
    operatorOnly: "This is an operator account. Sign in with it in the Spareloom Operator desktop app.",
    noAccess: "This account has no pilot access yet. Request access or ask the organizer.",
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
    terms: "Operadores precisam aceitar o compromisso de sigilo.",
    hardware: "Conte um pouco sobre sua máquina.",
    confirm: "Pedido recebido! Confira sua caixa de entrada e confirme seu e-mail. Depois disso analisamos seu pedido.",
    pending: "Pedido recebido! Ele aguarda aprovação — depois de aprovado, entre no chat com este e-mail e senha.",
    closed: "Os cadastros estão fechados no momento. Peça um convite ao organizador.",
    exists: "Este e-mail já tem conta. Entre no chat, ou fale com o organizador se estiver aguardando aprovação.",
    weak: "Escolha uma senha mais forte.",
    rate: "Muitas tentativas. Aguarde alguns minutos e tente de novo.",
    failed: "Não foi possível enviar o pedido. Tente mais tarde.",
    setup: "O cadastro ainda não está configurado neste site.",
    loginFields: "Informe seu e-mail e senha.",
    signingIn: "Entrando…",
    badLogin: "E-mail ou senha incorretos.",
    unconfirmed: "Confirme seu e-mail primeiro — procure o link na sua caixa de entrada.",
    loginPending: "Login feito, mas seu pedido ainda aguarda aprovação. Tente de novo quando o organizador aprovar.",
    loginDeclined: "Seu pedido de acesso não foi aprovado para este piloto.",
    operatorOnly: "Esta é uma conta de operador. Entre com ela no app Spareloom Operator.",
    noAccess: "Esta conta ainda não tem acesso ao piloto. Peça acesso ou fale com o organizador.",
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

// Tab groups (guide and account forms)
function tabGroup(list) {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const select = (tab) => {
    for (const other of tabs) {
      const on = other === tab;
      other.setAttribute("aria-selected", String(on));
      other.tabIndex = on ? 0 : -1;
      el(other.getAttribute("aria-controls")).hidden = !on;
    }
  };
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(tab);
    tab.onkeydown = (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    };
  });
  select(tabs.find(tab => tab.getAttribute("aria-selected") === "true") || tabs[0]);
  return select;
}
const lists = document.querySelectorAll('[role="tablist"]');
const selectGuide = tabGroup(lists[0]);
const selectAuth = tabGroup(lists[1]);
const selectTab = (tab) => (tab.closest(".auth") ? selectAuth : selectGuide)(tab);
function openLogin() {
  if (location.hash !== "#login") return;
  selectAuth(el("tab-login"));
  el("join").scrollIntoView();
  el("login").elements.email.focus({ preventScroll: true });
}
addEventListener("hashchange", openLogin);
for (const link of document.querySelectorAll('a[href="#login"]')) {
  link.onclick = (event) => {
    event.preventDefault();
    history.replaceState(null, "", "#login");
    openLogin();
  };
}
openLogin();

// Signup form
const form = el("signup");
function report(node, message, problem = false) {
  node.textContent = message;
  node.classList.toggle("problem", problem);
}
const say = (message, problem) => report(el("signup-status"), message, problem);
form.addEventListener("change", () => {
  const role = form.elements.role.value;
  el("hardware-field").hidden = role === "tester";
  el("terms-field").hidden = role === "tester";
  if (role !== "tester") selectTab(el("tab-operator"));
});
form.onsubmit = async (event) => {
  event.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const name = (f.name || "").trim();
  if (!name || !form.elements.email.checkValidity() || (f.password || "").length < 8) return say(t().fields, true);
  if (f.role !== "tester" && !(f.hardware || "").trim()) return say(t().hardware, true);
  if (f.role !== "tester" && !f.operator_terms) return say(t().terms, true);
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
          operator_terms: f.role !== "tester" && f.operator_terms ? "v1" : null,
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
    el("terms-field").hidden = true;
    say(data.access_token ? t().pending : t().confirm);
  } catch {
    say(t().failed, true);
  } finally {
    button.disabled = false;
  }
};

// Sign in: check access, then hand the session to the chat for this tab only.
el("login").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const tell = (message, problem = true) => report(el("login-status"), message, problem);
  const { email = "", password = "" } = Object.fromEntries(new FormData(form));
  if (!email.trim() || !password) return tell(t().loginFields);
  if (!config) return tell(t().setup);
  const button = el("login-button");
  button.disabled = true;
  tell(t().signingIn, false);
  const call = (path, body, token) => fetch(config.url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: config.key,
      ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  try {
    const res = await call("/auth/v1/token?grant_type=password", { email: email.trim(), password });
    const session = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = String(session.error_code || session.code || "") + (session.msg || session.error_description || "");
      if (res.status === 429 || /rate/i.test(code)) return tell(t().rate);
      if (/not.confirmed/i.test(code)) return tell(t().unconfirmed);
      if (res.status === 400) return tell(t().badLogin);
      return tell(t().failed);
    }
    const accessRes = await call("/rest/v1/rpc/net_access", {}, session.access_token);
    const access = accessRes.ok ? await accessRes.json() : null;
    if (access && !access.tester) {
      return tell(access.request === "pending" ? t().loginPending
        : access.request === "declined" ? t().loginDeclined
        : access.operator ? t().operatorOnly : t().noAccess);
    }
    sessionStorage.setItem("spareloom-session", JSON.stringify({
      access_token: session.access_token,
      expires_at: session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600),
      user: { id: session.user.id },
    }));
    form.reset();
    location.href = "chat.html";
  } catch {
    tell(t().failed);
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
