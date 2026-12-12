const { invoke } = window.__TAURI__.core;
const el = (id) => document.getElementById(id);
let previousModels, generatingSince, latestError = "";
const labels = {ready:"Ready", connecting:"Connecting…", generating:"Generating", offline:"Offline"};
function render(s) {
  const status = s.status || "offline";
  if (status === "generating") generatingSince ??= Date.now();
  else generatingSince = null;
  el("status").textContent = s.draining ? "Going offline…" : labels[status] || "Updating…";
  el("details").textContent = generatingSince ? "Processing request · " + Math.floor((Date.now()-generatingSince)/1000) + "s" :
    status === "ready" ? "Waiting for a request." : s.busy ? "Checking the pilot connection…" : "Connect your local Ollama model to the pilot.";
  const models = JSON.stringify(s.models);
  if (models !== previousModels) {
    const selected = el("model").value;
    el("model").replaceChildren(...s.models.map(m => new Option(m,m)));
    if (s.models.includes(selected)) el("model").value = selected;
    previousModels = models;
  }
  el("connect").disabled = s.busy || !s.models.length;
  el("refresh").disabled = s.busy;
  for (const id of ["email","password","model"]) el(id).disabled = s.busy;
  el("stop").hidden = !s.busy;
  el("stop").disabled = s.draining;
  el("stop").textContent = generatingSince ? "Finish request and go offline" : "Go offline";
  el("notice").textContent = s.message || latestError;
  el("earnings").textContent = Number(s.earnings || 0).toFixed(1) + " simulated credits earned · no cash value";
  el("empty").hidden = Boolean(s.activity.length);
  el("activity").replaceChildren(...s.activity.map(a => {
    const item = document.createElement("li");
    item.textContent = (a.state === "completed" ? "Completed" : "Failed") +
      " · " + (a.earned || 0) + " test credits · " + a.elapsed + "s total" + (a.first == null ? "" : " · first text " + a.first + "s");
    return item;
  }));
}
async function call(name,args) {
  latestError = "";
  try { await invoke(name,args); } catch (e) { latestError = String(e); }
  render(await invoke("snapshot"));
}
el("settings").onsubmit = e => {
  e.preventDefault();
  const args = {email:el("email").value.trim(),password:el("password").value,model:el("model").value};
  call("connect",args);
};
el("refresh").onclick = () => call("detect");
el("stop").onclick = () => call("disconnect");
call("detect");
setInterval(async () => render(await invoke("snapshot")),500);
