import { redact, restore, emptyMap, summary } from "./redact.js";
const el = (id) => document.getElementById(id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let config,
  token,
  online = false,
  busy = false;
let activeChat, accountId, currentRequest, catalog = [];
let stopping = false, preferredModel = "";
// Placeholder → real value, per chat. Kept only in this browser.
let vault = {};
const vaultKey = () => "spareloom-private:" + accountId;
function loadVault() {
  try { vault = JSON.parse(localStorage.getItem(vaultKey())) || {}; } catch { vault = {}; }
}
function saveVault() {
  try { localStorage.setItem(vaultKey(), JSON.stringify(vault)); } catch {}
}
const chatMap = (chat) => (vault[chat.id] ||= emptyMap());
let hiding = true;
try { hiding = localStorage.getItem("spareloom-redact") !== "off"; } catch {}
function controls() {
  el("credits").hidden = !token;
  el("cancel").hidden = !busy || !currentRequest;
  el("cancel").disabled = stopping;
  el("model").disabled = busy || !catalog.length;
  el("new").disabled = busy;
  for (const link of el("recents").children) link.disabled = busy;
  el("send").disabled = !token || !online || busy;
  el("signin").hidden = Boolean(token);
  el("account").hidden = Boolean(token);
  el("logout").hidden = !token || busy;
}
async function api(path, body, auth = token) {
  const headers = { "Content-Type": "application/json", apikey: config.key };
  if (auth) headers.Authorization = "Bearer " + auth;
  const res = await fetch(config.url + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if ([408, 429, 500, 502, 503, 504].includes(res.status)) {
    throw Object.assign(new Error("Service temporarily unavailable."), {
      retryable: true,
    });
  }
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401 && auth) {
      token = null;
      controls();
    }
    throw Error(
      data.message || data.msg || "Request failed. Please sign in again.",
    );
  }
  return data;
}
const rpc = (name, body = {}) => api("/rest/v1/rpc/net_" + name, body);
async function retryRequest(call, deadline, statusLabel) {
  let delay = 1500;
  while (true) {
    try {
      return await call();
    } catch (error) {
      const interrupted = ["TimeoutError", "AbortError", "TypeError"].includes(
        error.name,
      );
      if (!interrupted && !error.retryable) throw error;
      if (Date.now() + delay >= deadline) {
        throw Object.assign(
          new Error(
            "Connection interrupted. The request status could not be confirmed.",
          ),
          { unconfirmed: true },
        );
      }
      statusLabel.textContent =
        "Connection interrupted. Reconnecting to the same request…";
      await wait(delay);
      delay = Math.min(delay * 2, 8000);
    }
  }
}

function modelStatus() {
  const selected = catalog.find(item => item.model_key === el("model").value);
  online = Boolean(selected);
  el("status").textContent = selected
    ? `${selected.idle}/${selected.nodes} nodes free` : "No nodes online";
  el("lamp").classList.toggle("online", online);
  controls();
}
el("model").onchange = () => { preferredModel = el("model").value; modelStatus(); };

async function wallet() {
  if (!token) return;
  const data = await rpc("wallet");
  if (!data) return;
  el("balance").textContent = `${data.available} available · ${data.held} reserved · ${data.spent} used`;
  el("receipts").replaceChildren(...(data.recent || []).map(row => {
    const li = document.createElement("li");
    li.textContent = `${row.model.split("@")[0]} · ${row.charge} credits · ${new Date(row.time).toLocaleTimeString()}`;
    return li;
  }));
}
async function refreshWallet() {
  try { await wallet(); } catch { el("balance").textContent = "Balance unavailable."; }
}
async function status() {
  try {
    const rows = await rpc("catalog");
    const selected = preferredModel || el("model").value;
    if (JSON.stringify(rows) !== JSON.stringify(catalog) || !rows.length || !el("model").options.length) {
      catalog = rows;
      const choices = rows.map(row => {
        const [name, hash] = row.model_key.split("@");
        return new Option(`${name} · ${hash.slice(0,8)}`, row.model_key);
      });
      if (selected && !rows.some(row => row.model_key === selected)) {
        choices.push(new Option(selected.split("@")[0] + " · offline", selected));
      }
      if (!choices.length) choices.push(new Option("No models available", ""));
      el("model").replaceChildren(...choices);
      if (selected) el("model").value = selected;
      preferredModel = el("model").value;
    }
    modelStatus();
  } catch {
    online = false;
    el("status").textContent = "Network unavailable";
    el("lamp").classList.remove("online");
    controls();
  }
}
el("credits").ontoggle = () => { if (el("credits").open) refreshWallet(); };
el("cancel").onclick = async () => {
  if (!currentRequest || stopping) return;
  stopping = true;
  controls();
  try { await rpc("cancel", {request_id: currentRequest}); }
  catch { el("notice").textContent = "Could not confirm cancellation. Try again."; stopping = false; controls(); }
};
function selectChat(chat) {
  if (activeChat) {
    activeChat.draft = el("prompt").value;
    activeChat.panel.hidden = true;
    activeChat.link.removeAttribute("aria-current");
  }
  activeChat = chat;
  el("empty").hidden = Boolean(chat);
  el("prompt").value = chat?.draft || "";
  el("chat-title").textContent = chat?.link.textContent || "New chat";
  if (chat) {
    chat.panel.hidden = false;
    chat.link.setAttribute("aria-current", "page");
    if (!chat.loaded) loadChat(chat);
  }
  if (compact.matches) sidebar(false);
  el("thread").scrollTop = el("thread").scrollHeight;
}
const chats = new Map();
function addChat({ id = crypto.randomUUID(), title, loaded = true, expires = null }, atTop = true) {
  const panel = document.createElement("section");
  const link = document.createElement("button");
  link.textContent = title;
  link.title = expires
    ? `${title}\nDeleted ${new Date(expires).toLocaleDateString()} if not used again`
    : title;
  link.disabled = busy;
  panel.hidden = true;
  const chat = {id, panel, link, previousId: null, draft: "", loaded};
  link.onclick = () => selectChat(chat);
  el("entries").append(panel);
  if (atTop) el("recents").prepend(link); else el("recents").append(link);
  chats.set(id, chat);
  return chat;
}
function createChat(title) {
  const chat = addChat({ title });
  chat.draft = el("prompt").value;
  selectChat(chat);
}
function clearChats() {
  selectChat(null);
  el("entries").querySelectorAll("section").forEach(panel => panel.remove());
  el("recents").replaceChildren();
  chats.clear();
}
async function loadHistory() {
  try {
    const rows = await rpc("chats");
    for (const row of rows || []) {
      const title = restore(row.title, vault[row.id]);
      if (!chats.has(row.id)) addChat({ id: row.id, title, loaded: false, expires: row.expires_at }, false);
    }
    // Forget hidden values of chats the server has already deleted.
    for (const id of Object.keys(vault)) if (!chats.has(id)) delete vault[id];
    saveVault();
    el("history-note").hidden = false;
  } catch {
    el("notice").textContent = "Could not load your chat history.";
  }
}
async function loadChat(chat) {
  chat.panel.querySelectorAll(".loading").forEach(old => old.remove());
  const note = document.createElement("p");
  note.className = "loading";
  note.textContent = "Loading chat…";
  chat.panel.append(note);
  try {
    const turns = await rpc("chat", { chat: chat.id });
    note.remove();
    if (!turns) {
      note.className = "loading";
      note.textContent = "This chat is no longer available.";
      chat.panel.append(note);
      return;
    }
    for (const row of turns) {
      const turn = document.createElement("article");
      turn.className = "turn";
      chat.panel.append(turn);
      entry(turn, "You", restore(row.prompt, vault[chat.id]));
      const message = entry(turn, "Spareloom", restore(row.answer || "", vault[chat.id]));
      const info = document.createElement("small");
      if (row.state === "completed") {
        info.textContent = `${(row.model || "").split("@")[0]} · ${row.charge ?? 0} test credits · ${new Date(row.time).toLocaleString()}`;
        chat.previousId = row.id;
      } else {
        info.className = "problem";
        info.textContent = row.reason === "cancelled" ? "Stopped."
          : row.state === "queued" || row.state === "running" ? "Still in progress when this chat was opened."
          : row.answer ? "Partial response." : "No response.";
      }
      message.after(info);
    }
    chat.loaded = true;
    el("thread").scrollTop = el("thread").scrollHeight;
  } catch {
    note.textContent = "Could not load this chat. Select it again to retry.";
  }
}
function entry(turn, author, text) {
  const item = document.createElement("div");
  const name = document.createElement("b");
  const content = document.createElement("span");
  item.className = author === "You" ? "entry user" : "entry assistant";
  name.textContent = author;
  content.textContent = text;
  item.append(name, content);
  turn.append(item);
  item.scrollIntoView({ block: "nearest" });
  return content;
}
function sidebar(open) {
  el("sidebar").hidden = !open;
  el("menu").setAttribute("aria-expanded", String(open));
}
const compact = matchMedia("(max-width:720px)");
sidebar(!compact.matches);
compact.addEventListener("change", () => sidebar(!compact.matches));
el("menu").onclick = () => sidebar(el("sidebar").hidden);
el("close").onclick = () => {
  sidebar(false);
  el("menu").focus();
};
el("new").onclick = () => {
  if (busy) return;
  selectChat(null);
  el("prompt").focus();
};
el("hide").checked = hiding;
el("hide").onchange = () => {
  hiding = el("hide").checked;
  try { localStorage.setItem("spareloom-redact", hiding ? "on" : "off"); } catch {}
};
el("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.ctrlKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat && !el("send").disabled) el("composer").requestSubmit();
  }
});
el("signin").onclick = () => {
  sidebar(true);
  el("login").elements.email.focus();
};
async function signedIn(session) {
  if (accountId && accountId !== session.user.id) clearChats();
  accountId = session.user.id;
  loadVault();
  token = session.access_token;
  refreshWallet();
  el("notice").textContent = "";
  controls();
  const access = await rpc("access").catch(() => null);
  if (access && !access.tester) {
    el("notice").textContent = access.request === "pending"
      ? "Your access request is pending approval. You can sign in again once the organizer approves it."
      : access.request === "declined"
        ? "Your access request was not approved for this pilot."
        : access.operator
          ? "This account is an operator only. Use Spareloom Operator to serve models."
          : "This account needs a tester invitation.";
  } else {
    if (compact.matches) sidebar(false);
    loadHistory();
  }
}
el("login").onsubmit = async (event) => {
  event.preventDefault();
  if (!config) return;
  const form = event.currentTarget;
  try {
    const session = await api(
      "/auth/v1/token?grant_type=password",
      Object.fromEntries(new FormData(form)),
      null,
    );
    form.reset();
    await signedIn(session);
  } catch (err) {
    el("notice").textContent = err.message;
  }
};
el("logout").onclick = () => location.reload();
el("composer").onsubmit = async (event) => {
  event.preventDefault();
  const prompt = el("prompt").value.trim();
  if (!prompt || !token || !online || busy) return;
  const model = el("model").value;
  busy = true;
  controls();
  const id = crypto.randomUUID();
  const start = performance.now();
  const visible = hiding ? prompt.replace(/\[\[([\s\S]+?)\]\]/g, "$1") : prompt;
  if (!activeChat) createChat(visible);
  const chat = activeChat;
  el("recents").prepend(chat.link);
  const turn = document.createElement("article");
  turn.className = "turn";
  activeChat.panel.append(turn);
  const you = entry(turn, "You", visible);
  let outgoing = prompt;
  if (hiding) {
    const result = redact(prompt, chatMap(chat));
    outgoing = result.text;
    saveVault();
    if (result.hidden.length) {
      const note = document.createElement("small");
      note.className = "hidden-note";
      note.textContent = "Hidden from the operator: " + summary(result.hidden);
      note.title = "Sent as: " + outgoing;
      you.after(note);
    }
  }
  const map = vault[chat.id];
  const message = entry(turn, "Spareloom", "");
  const info = document.createElement("small");
  info.setAttribute("role", "status");
  message.after(info);
  info.textContent = "Sending…";
  let first, shown = "";
  const elapsed = () => ((performance.now() - start) / 1000).toFixed(1);
  try {
    try {
      await retryRequest(
        () => rpc("send", { request_id: id, message: outgoing, previous_id: chat.previousId, model, chat: chat.id }),
        Date.now() + 60000,
        info,
      );
      el("prompt").value = "";
    } catch (error) {
      if (!error.unconfirmed) throw error;
      // The server may have queued the job even if every acknowledgement was lost.
    }
    currentRequest = id;
    controls();
    refreshWallet();
    const until = Date.now() + 35 * 60 * 1000;
    while (Date.now() < until) {
      const result = await retryRequest(
        () => rpc("result", { request_id: id }),
        until,
        info,
      );
      if (!result) throw Error("Request unavailable.");
      if (result.answer && result.answer !== shown) {
        shown = result.answer;
        const thread = el("thread");
        const following =
          thread.scrollHeight - thread.scrollTop - thread.clientHeight < 70;
        message.textContent = restore(result.answer, map);
        first ??= elapsed();
        if (following) thread.scrollTop = thread.scrollHeight;
      }
      if (result.state === "completed") {
        chat.previousId = id;
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Response details";
        const timing = document.createElement("small");
        timing.textContent = `First text ${first}s · Total ${elapsed()}s`;
        const usage = document.createElement("small");
        const input = result.input_tokens, output = result.output_tokens;
        const total = Number.isInteger(input) && Number.isInteger(output)
          ? ` · Total ${input + output}` : "";
        usage.textContent = `Tokens · Input ${input ?? "unavailable"} · Output ${output ?? "unavailable"}${total}`;
        const history = document.createElement("small");
        history.textContent = Number.isInteger(result.context_turns)
          ? `Previous exchanges sent: ${result.context_turns}`
          : "Context unavailable with this operator version.";
        const receipt = document.createElement("small");
        receipt.textContent = `${model.split("@")[0]} · ${result.charge ?? 0} test credits · ${result.attempts} attempt(s) · assigned after ${Math.round(result.queue_s || 0)}s`;
        details.append(summary, timing, usage, history, receipt);
        info.replaceWith(details);
        return;
      }
      if (result.state === "expired" || result.state === "failed") {
        const reason = result.reason === "cancelled" ? "Stopped. No credits used." : result.state === "expired" || result.reason === "expired"
          ? "Request expired."
          : "Generation stopped before the answer was complete.";
        info.className = "problem";
        info.textContent = first
          ? `Partial response · ${reason}`
          : reason;
        return;
      }
      info.textContent = first
        ? "Writing…"
        : result.state === "queued"
          ? (result.reason === "rerouting" ? "Waiting for another matching node…" : "Waiting for a matching node…")
          : `Waiting for the first words… ${Math.floor(performance.now() / 1000 - start / 1000)}s`;
      await wait(1500);
    }
    throw Error("Request timed out.");
  } catch (err) {
    info.className = "problem";
    info.textContent = err.message;
  } finally {
    busy = false;
    currentRequest = null;
    stopping = false;
    controls();
    refreshWallet();
  }
};
if (/access_token|type=signup/.test(location.hash)) {
  history.replaceState(null, "", location.pathname);
  el("notice").textContent = "Email confirmed. Your request will be reviewed; sign in once it is approved.";
} else if (/error_description/.test(location.hash)) {
  history.replaceState(null, "", location.pathname);
  el("notice").textContent = "The confirmation link is invalid or expired.";
}
try {
  const res = await fetch("./config.json");
  config = await res.json();
  // A sign-in from the landing page hands over its session once, for this tab only.
  let handoff = null;
  try {
    handoff = JSON.parse(sessionStorage.getItem("spareloom-session"));
    sessionStorage.removeItem("spareloom-session");
  } catch {}
  if (handoff?.access_token && handoff.user?.id && handoff.expires_at * 1000 > Date.now() + 60000) {
    signedIn(handoff);
  }
  await status();
  setInterval(status, 8000);
} catch {
  el("status").textContent = "Setup required";
  el("notice").textContent =
    "Configure the Supabase project to connect this workspace.";
  el("login").querySelector("button").disabled = true;
}
