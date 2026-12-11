const el = (id) => document.getElementById(id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let config,
  token,
  online = false,
  busy = false;
function controls() {
  el("send").disabled = !token || !online || busy;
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
const rpc = (name, body = {}) => api("/rest/v1/rpc/pilot_" + name, body);
async function status() {
  try {
    const node = await rpc("status");
    online = Boolean(node?.online);
    el("model").textContent = node?.model || "Awaiting registration";
    el("status").textContent = online ? "Node online" : "Node offline";
  } catch {
    online = false;
    el("status").textContent = "Network unavailable";
  }
  el("lamp").classList.toggle("online", online);
  controls();
}
function entry(author, text) {
  el("empty").hidden = true;
  const item = document.createElement("p"),
    name = document.createElement("b"),
    content = document.createElement("span");
  item.className = "entry";
  name.textContent = author;
  content.textContent = text;
  item.append(name, content);
  el("thread").append(item);
  item.scrollIntoView({ block: "nearest" });
  return content;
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
    token = session.access_token;
    form.reset();
    el("notice").textContent = "";
    controls();
  } catch (err) {
    el("notice").textContent = err.message;
  }
};
el("logout").onclick = () => location.reload();
el("composer").onsubmit = async (event) => {
  event.preventDefault();
  const prompt = el("prompt").value.trim();
  if (!prompt || !token || !online || busy) return;
  busy = true;
  controls();
  const id = crypto.randomUUID();
  entry("You", prompt);
  const message = entry("Spareloom", "Submitting…");
  try {
    await rpc("submit", { request_id: id, message: prompt });
    el("prompt").value = "";
    const until = Date.now() + 260000;
    while (Date.now() < until) {
      const result = await rpc("result", { request_id: id });
      if (!result) throw Error("Request unavailable.");
      if (result.state === "completed") {
        message.textContent = result.answer;
        return;
      }
      if (["expired", "failed"].includes(result.state))
        throw Error(
          "The node could not finish this request. Please try again.",
        );
      message.textContent =
        result.state === "queued"
          ? "Waiting for the node…"
          : "Generating a response…";
      await wait(1500);
    }
    throw Error("Request timed out.");
  } catch (err) {
    message.textContent = err.message;
  } finally {
    busy = false;
    controls();
  }
};
try {
  const res = await fetch("./config.json");
  config = await res.json();
  await status();
  setInterval(status, 8000);
} catch {
  el("status").textContent = "Setup required";
  el("notice").textContent =
    "Configure the Supabase project to connect this workspace.";
  el("login").querySelector("button").disabled = true;
}
