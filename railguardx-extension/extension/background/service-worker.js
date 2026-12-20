// RailGuardX background service worker (MV3).
// Holds the extension JWT, proxies guard checks for content scripts,
// and refreshes the token on a 23-hour alarm.

const DEFAULT_API_BASE = "https://www.railguardx.ai";
const REFRESH_ALARM = "rgx-refresh";
const REFRESH_PERIOD_MINUTES = 23 * 60;

async function getState() {
  return chrome.storage.local.get([
    "token",
    "org_name",
    "access_status",
    "email",
    "api_base",
  ]);
}

async function apiBase() {
  const { api_base } = await chrome.storage.local.get("api_base");
  return api_base || DEFAULT_API_BASE;
}

function ensureAlarm() {
  chrome.alarms.get(REFRESH_ALARM, (alarm) => {
    if (!alarm) {
      chrome.alarms.create(REFRESH_ALARM, {
        periodInMinutes: REFRESH_PERIOD_MINUTES,
      });
    }
  });
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== REFRESH_ALARM) return;
  await refreshToken();
});

async function refreshToken() {
  const { token } = await getState();
  if (!token) return;
  try {
    const res = await fetch(`${await apiBase()}/api/auth/extension-refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const data = await res.json();
      await chrome.storage.local.set({
        token: data.token,
        access_status: data.access_status,
      });
    } else if (res.status === 401 || res.status === 403) {
      // Revoked or banned — drop the session, popup shows login.
      await chrome.storage.local.remove(["token"]);
      const data = await res.json().catch(() => ({}));
      if (data.access_status) {
        await chrome.storage.local.set({ access_status: data.access_status });
      }
    }
  } catch (err) {
    // Network hiccup: keep the current token, retry on next alarm.
    console.warn("[RailGuardX] Token refresh failed:", err);
  }
}

async function handleLogin({ email, password }) {
  // Network failures must surface in the popup, not leave it stuck on
  // "Connecting…" — so the fetch is wrapped, not just the JSON parse.
  try {
    const res = await fetch(`${await apiBase()}/api/auth/extension-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || "Login failed" };
    }
    await chrome.storage.local.set({
      token: data.token,
      org_name: data.org_name,
      access_status: data.access_status,
      email,
    });
    ensureAlarm();
    return { ok: true, org_name: data.org_name };
  } catch {
    return {
      ok: false,
      error: "Couldn't reach RailGuardX — check your connection and try again.",
    };
  }
}

async function handleCheck({ text, platform, direction }) {
  const { token } = await getState();
  if (!token) return { not_logged_in: true };
  try {
    const res = await fetch(`${await apiBase()}/api/guard/check`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text,
        platform,
        direction: direction || "input",
        test_mode: false,
      }),
    });
    if (res.status === 403) {
      const data = await res.json().catch(() => ({}));
      if (data.banned) {
        await chrome.storage.local.set({ access_status: "banned" });
        return { banned: true };
      }
    }
    if (res.status === 401) {
      await chrome.storage.local.remove(["token"]);
      return { not_logged_in: true };
    }
    if (!res.ok) {
      // FAIL CLOSED: an unreachable policy engine blocks the message.
      return {
        passed: false,
        fail_closed: true,
        violations: [
          {
            policy_name: "RailGuardX unavailable",
            severity: "restrict",
            action: "restrict",
            reason:
              "Your message couldn't be checked against company policy, so it was blocked as a precaution. Try again in a moment.",
          },
        ],
        highest_action: "restrict",
        violation_ids: [],
      };
    }
    return await res.json();
  } catch (err) {
    console.warn("[RailGuardX] Check failed:", err);
    return {
      passed: false,
      fail_closed: true,
      violations: [
        {
          policy_name: "RailGuardX unreachable",
          severity: "restrict",
          action: "restrict",
          reason:
            "Your message couldn't be checked against company policy, so it was blocked as a precaution. Check your connection and try again.",
        },
      ],
      highest_action: "restrict",
      violation_ids: [],
    };
  }
}

// Popup stats: counters plus per-event platform/action/time only —
// never message content, mirroring the employee-privacy rule. Best
// effort: stats must never break enforcement.
async function recordCheck(platform, result) {
  if (!result || result.not_logged_in) return;
  try {
    const { rgx_stats, rgx_events } = await chrome.storage.local.get([
      "rgx_stats",
      "rgx_events",
    ]);
    const stats = rgx_stats || { checked: 0, warned: 0, blocked: 0 };
    stats.checked += 1;
    let action = "passed";
    if (result.banned) {
      action = "blocked";
      stats.blocked += 1;
    } else if (!result.passed) {
      const hard =
        result.highest_action === "restrict" ||
        result.highest_action === "ban";
      action = hard ? "blocked" : "warned";
      if (hard) stats.blocked += 1;
      else stats.warned += 1;
    }
    const events = [
      { platform: platform || "unknown", action, ts: Date.now() },
      ...(rgx_events || []),
    ].slice(0, 10);
    await chrome.storage.local.set({ rgx_stats: stats, rgx_events: events });
  } catch {
    // stats are cosmetic; never interfere with the check result
  }
}

async function handleOverride({ violation_ids }) {
  const { token } = await getState();
  if (!token || !violation_ids?.length) return { ok: false };
  try {
    await fetch(`${await apiBase()}/api/guard/override`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ violation_ids }),
    });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "CHECK_MESSAGE": {
        const result = await handleCheck(message);
        void recordCheck(message.platform, result);
        sendResponse(result);
        break;
      }
      case "CHECK_OVERRIDE":
        sendResponse(await handleOverride(message));
        break;
      case "LOGIN":
        sendResponse(await handleLogin(message));
        break;
      case "LOGOUT":
        await chrome.storage.local.remove([
          "token",
          "org_name",
          "access_status",
          "email",
        ]);
        sendResponse({ ok: true });
        break;
      case "GET_STATE":
        sendResponse(await getState());
        break;
      default:
        sendResponse({ error: "unknown_message" });
    }
  })().catch((err) => {
    // A rejected handler must still respond, or the caller hangs forever
    // (popup frozen on "Connecting…", content script stuck fail-closed).
    console.warn("[RailGuardX] message handler failed:", err);
    try {
      sendResponse({ ok: false, error: "Something went wrong — try again." });
    } catch {
      // channel already closed
    }
  });
  return true; // async sendResponse
});
