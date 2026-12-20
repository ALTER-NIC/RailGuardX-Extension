const loginView = document.getElementById("login-view");
const connectedView = document.getElementById("connected-view");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const loginButton = document.getElementById("login-button");
const orgName = document.getElementById("org-name");
const statusNote = document.getElementById("status-note");
const statusDot = document.getElementById("status-dot");
const statusTitle = document.getElementById("status-title");
const signoutButton = document.getElementById("signout-button");
const dashboardLink = document.getElementById("dashboard-link");
const eventList = document.getElementById("event-list");
const eventsEmpty = document.getElementById("events-empty");

document.getElementById("version").textContent =
  "v" + chrome.runtime.getManifest().version;

function timeAgo(ts) {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function renderStatus(accessStatus) {
  statusDot.className = "dot ok";
  statusTitle.textContent = "Protected";
  statusNote.classList.add("hidden");
  if (accessStatus === "restricted") {
    statusDot.className = "dot warn";
    statusTitle.textContent = "Restricted";
    statusNote.textContent =
      "Your AI access is currently restricted — messages will be blocked.";
    statusNote.classList.remove("hidden");
  } else if (accessStatus === "banned" || accessStatus === "deactivated") {
    statusDot.className = "dot danger";
    statusTitle.textContent = "Suspended";
    statusNote.textContent =
      "Your AI access is suspended. Contact your administrator.";
    statusNote.classList.remove("hidden");
  }
}

// Stats and events hold platform/action/time only — never message
// content, mirroring the product's employee-privacy rule.
function renderActivity(stats, events) {
  document.getElementById("stat-checked").textContent = stats.checked || 0;
  document.getElementById("stat-warned").textContent = stats.warned || 0;
  document.getElementById("stat-blocked").textContent = stats.blocked || 0;

  eventList.textContent = "";
  const recent = (events || []).slice(0, 3);
  eventsEmpty.classList.toggle("hidden", recent.length > 0);
  for (const ev of recent) {
    const li = document.createElement("li");
    const site = document.createElement("span");
    site.className = "event-site";
    site.textContent = ev.platform || "unknown";
    const meta = document.createElement("span");
    meta.className = "event-meta";
    const pill = document.createElement("span");
    pill.className = `pill ${ev.action}`;
    pill.textContent = ev.action;
    const when = document.createElement("span");
    when.textContent = timeAgo(ev.ts);
    meta.appendChild(pill);
    meta.appendChild(when);
    li.appendChild(site);
    li.appendChild(meta);
    eventList.appendChild(li);
  }
}

async function render() {
  const state = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  const { rgx_stats, rgx_events, api_base } = await chrome.storage.local.get([
    "rgx_stats",
    "rgx_events",
    "api_base",
  ]);

  dashboardLink.href = (api_base || "https://www.railguardx.ai") + "/dashboard";

  if (state && state.token) {
    loginView.classList.add("hidden");
    connectedView.classList.remove("hidden");
    orgName.textContent = state.org_name || "";
    renderStatus(state.access_status);
    renderActivity(rgx_stats || {}, rgx_events || []);
  } else {
    connectedView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  loginButton.disabled = true;
  loginButton.textContent = "Connecting…";

  const result = await chrome.runtime.sendMessage({
    type: "LOGIN",
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  });

  loginButton.disabled = false;
  loginButton.textContent = "Connect to RailGuardX";

  if (result && result.ok) {
    render();
  } else {
    loginError.textContent = (result && result.error) || "Login failed";
    loginError.classList.remove("hidden");
  }
});

signoutButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "LOGOUT" });
  render();
});

render();
