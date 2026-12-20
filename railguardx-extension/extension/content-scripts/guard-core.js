// RailGuardX guard core — shared by every platform content script.
// Strategy: intercept Enter/submit in the capture phase, check the
// message via the background worker, then either re-trigger the send
// or inject an inline warning. No proxying, no MITM.
//
// Resilience contract: if our configured input selector ever goes
// stale (the vendors rename their DOM constantly), we DO NOT fall
// silently open. Instead we fall back to treating any focused editable
// (contenteditable / textarea) as the composer, so a broken selector
// degrades to "still checked" rather than "sent unchecked".

(function () {
  if (window.__rgxLoaded) return;
  window.__rgxLoaded = true;

  const WARNING_ID = "rgx-warning";
  const OVERLAY_ID = "rgx-banned-overlay";
  const PILL_ID = "rgx-checking";

  // Short bypass while we re-trigger the send programmatically, so our
  // own synthetic click/Enter isn't re-intercepted. Kept tight (a real
  // user cannot compose + send a new message this fast) so we never
  // wave a genuine second message through unchecked.
  const BYPASS_MS = 350;
  let bypassUntil = 0;
  let checking = false;

  // --- DOM helpers -------------------------------------------------------

  // Pierce shadow roots: vendors increasingly wrap the composer in web
  // components (Copilot), where document.querySelector returns null.
  function deepQuery(root, sel) {
    const direct = root.querySelector && root.querySelector(sel);
    if (direct) return direct;
    const hosts = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of hosts) {
      if (el.shadowRoot) {
        const found = deepQuery(el.shadowRoot, sel);
        if (found) return found;
      }
    }
    return null;
  }

  function firstMatch(selectors) {
    for (const sel of [].concat(selectors)) {
      const el = document.querySelector(sel) || deepQuery(document, sel);
      if (el) return el;
    }
    return null;
  }

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      return ["text", "search", "url", "email", ""].includes(t);
    }
    return false;
  }

  // Last-ditch composer finder when configured selectors are all stale:
  // the largest visible editable on the page is almost always the chat box.
  function deepFindEditable(root, acc) {
    acc = acc || [];
    const nodes = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (const el of nodes) {
      if (isEditable(el)) acc.push(el);
      if (el.shadowRoot) deepFindEditable(el.shadowRoot, acc);
    }
    return acc;
  }

  function bestEditable() {
    const candidates = deepFindEditable(document, []).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 0 && r.bottom > 0;
    });
    candidates.sort(
      (a, b) =>
        b.getBoundingClientRect().width * b.getBoundingClientRect().height -
        a.getBoundingClientRect().width * a.getBoundingClientRect().height
    );
    return candidates[0] || null;
  }

  function readText(input) {
    if (!input) return "";
    if ("value" in input && typeof input.value === "string" && input.value)
      return input.value;
    return input.innerText || input.textContent || "";
  }

  function removeEl(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  // --- UI ----------------------------------------------------------------

  function showCheckingPill() {
    removeEl(PILL_ID);
    const pill = document.createElement("div");
    pill.id = PILL_ID;
    pill.textContent = "🛡 RailGuardX checking…";
    pill.style.cssText =
      "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);" +
      "z-index:99999;background:#1D1B18;border:1px solid #3A3730;color:#9A8E7E;" +
      "border-radius:99px;padding:6px 14px;font:12px -apple-system,sans-serif;" +
      "box-shadow:0 4px 16px rgba(0,0,0,0.4);";
    document.body.appendChild(pill);
  }

  // Build a styled button via DOM APIs (not innerHTML) so strict page
  // CSP (ChatGPT) can't strip inline style attributes off our UI.
  function styleButton(el, css) {
    el.style.cssText = css;
    return el;
  }

  function showWarning({ violation, blocked, onEdit, onSendAnyway }) {
    removeEl(WARNING_ID);
    const wrap = document.createElement("div");
    wrap.id = WARNING_ID;
    wrap.style.cssText =
      "position:fixed;bottom:100px;left:50%;transform:translateX(-50%);" +
      "z-index:99999;background:#1D1B18;border:1px solid #CF6130;" +
      "border-radius:12px;padding:16px 20px;max-width:480px;width:90%;" +
      "font-family:-apple-system,sans-serif;box-shadow:0 8px 32px rgba(0,0,0,0.4);";

    const reason =
      violation.reason === "policy_engine_unavailable"
        ? "This message couldn't be checked, so it was blocked as a precaution."
        : violation.reason || "This message violates a company policy.";

    const head = document.createElement("div");
    head.style.cssText =
      "display:flex;align-items:center;gap:8px;margin-bottom:8px";
    const icon = document.createElement("span");
    icon.style.cssText = "color:#CF6130;font-size:18px";
    icon.textContent = "⚠";
    const title = document.createElement("span");
    title.style.cssText = "color:#F5EFE4;font-weight:500;font-size:14px";
    title.textContent = "Policy: " + (violation.policy_name || "Company policy");
    head.appendChild(icon);
    head.appendChild(title);

    const body = document.createElement("p");
    body.style.cssText = "color:#9A8E7E;font-size:13px;margin:0 0 14px";
    body.textContent = reason;

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px";
    const editBtn = styleButton(
      document.createElement("button"),
      "flex:1;padding:8px;border-radius:8px;border:1px solid #3A3730;" +
        "background:transparent;color:#F5EFE4;cursor:pointer;font-size:13px"
    );
    editBtn.textContent = "Edit message";
    editBtn.addEventListener("click", () => {
      removeEl(WARNING_ID);
      onEdit();
    });
    row.appendChild(editBtn);

    if (!blocked) {
      const sendBtn = styleButton(
        document.createElement("button"),
        "flex:1;padding:8px;border-radius:8px;border:none;background:#CF6130;" +
          "color:#fff;cursor:pointer;font-size:13px"
      );
      sendBtn.textContent = "Send anyway (logged)";
      sendBtn.addEventListener("click", () => {
        removeEl(WARNING_ID);
        onSendAnyway();
      });
      row.appendChild(sendBtn);
    }

    wrap.appendChild(head);
    wrap.appendChild(body);
    wrap.appendChild(row);

    if (blocked) {
      const note = document.createElement("p");
      note.style.cssText =
        "color:#E04040;font-size:11px;margin:10px 0 0;text-align:center;" +
        "font-family:ui-monospace,monospace";
      note.textContent = "message blocked by company policy";
      wrap.appendChild(note);
    }

    document.body.appendChild(wrap);
  }

  function showBannedOverlay() {
    if (document.getElementById(OVERLAY_ID)) return;
    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:999999;background:rgba(29,27,24,0.97);" +
      "display:flex;align-items:center;justify-content:center;" +
      "font-family:-apple-system,sans-serif;";
    const card = document.createElement("div");
    card.style.cssText = "max-width:420px;text-align:center;padding:32px";
    const shield = document.createElement("div");
    shield.style.cssText = "font-size:40px;margin-bottom:16px";
    shield.textContent = "🛡";
    const h = document.createElement("h1");
    h.style.cssText = "color:#F5EFE4;font-size:20px;margin:0 0 12px";
    h.textContent = "Your AI access is suspended";
    const p = document.createElement("p");
    p.style.cssText = "color:#9A8E7E;font-size:14px;line-height:1.6;margin:0";
    p.textContent =
      "Your company has suspended your access to AI tools through RailGuardX. " +
      "Contact your manager or administrator to discuss reinstatement.";
    card.appendChild(shield);
    card.appendChild(h);
    card.appendChild(p);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  // --- enforcement -------------------------------------------------------

  window.RGX = {
    init(platform, selectors) {
      console.info("[RailGuardX] active on", platform);

      function submitProgrammatically(input) {
        bypassUntil = Date.now() + BYPASS_MS;
        const button = firstMatch(selectors.submit);
        if (button) {
          button.click();
          return;
        }
        // Fallback: synthetic Enter on the composer. keyCode/which are
        // set because some editors still gate on the legacy fields.
        const el = input || firstMatch(selectors.input) || bestEditable();
        if (el) {
          el.focus();
          for (const type of ["keydown", "keypress", "keyup"]) {
            el.dispatchEvent(
              new KeyboardEvent(type, {
                key: "Enter",
                code: "Enter",
                keyCode: 13,
                which: 13,
                bubbles: true,
                cancelable: true,
              })
            );
          }
        }
      }

      async function intercept(input) {
        if (checking) return;
        const composer =
          input || firstMatch(selectors.input) || bestEditable();
        const text = readText(composer).trim();
        if (!text) return;

        const focusComposer = () => {
          const el = composer || firstMatch(selectors.input) || bestEditable();
          if (el) el.focus();
        };

        // Layer 0 — local, on-device detection (no network, runs on any PC).
        // Blocks credentials and structured PII the instant they appear; a
        // restrict-level local hit never needs a network round-trip for its
        // verdict. Fail-closed and always available, even if the backend is
        // unreachable.
        const local =
          (window.RGXLocal && window.RGXLocal.scan(text)) || { violations: [] };
        const localBlock = local.violations.find((v) => v.action === "restrict");
        if (localBlock) {
          showWarning({
            violation: localBlock,
            blocked: true,
            onEdit: focusComposer,
            onSendAnyway() {},
          });
          // Record centrally for the audit trail (server logs it); we ignore
          // the server's UI result since we've already blocked locally.
          try {
            chrome.runtime.sendMessage({
              type: "CHECK_MESSAGE",
              text,
              platform,
              direction: "input",
            });
          } catch {}
          return;
        }

        checking = true;
        showCheckingPill();
        let result;
        try {
          result = await chrome.runtime.sendMessage({
            type: "CHECK_MESSAGE",
            text,
            platform,
            direction: "input",
          });
        } catch {
          result = null;
        }
        removeEl(PILL_ID);
        checking = false;

        if (!result) {
          // Extension context lost (worker asleep/updated). FAIL CLOSED.
          showWarning({
            violation: {
              policy_name: "RailGuardX",
              reason:
                "Couldn't verify this message — the extension may have updated. Reload the page, then try again.",
            },
            blocked: true,
            onEdit: focusComposer,
            onSendAnyway() {},
          });
          return;
        }
        if (result.banned) {
          showBannedOverlay();
          return;
        }
        if (result.not_logged_in) {
          // FAIL CLOSED: an unauthenticated client cannot be governed.
          showWarning({
            violation: {
              policy_name: "RailGuardX",
              reason:
                "Sign in to RailGuardX (click the extension icon) before sending messages here.",
            },
            blocked: true,
            onEdit: focusComposer,
            onSendAnyway() {},
          });
          return;
        }
        if (result.passed) {
          // The verdict applies to the text we checked. If the composer
          // changed while the check ran (e.g. a paste during the pill),
          // re-check the new content instead of sending it unvetted.
          const current = readText(
            composer || firstMatch(selectors.input) || bestEditable()
          ).trim();
          if (current && current !== text) {
            intercept(composer);
            return;
          }
          submitProgrammatically(composer);
          return;
        }

        // Log-only verdicts (including everything on visibility-only
        // plans) record the violation server-side but never block or
        // nag — the send proceeds untouched.
        if (result.highest_action === "log") {
          submitProgrammatically(composer);
          return;
        }

        const top = (result.violations && result.violations[0]) || {
          policy_name: "Company policy",
          reason: "",
        };
        const blocked =
          result.highest_action === "restrict" ||
          result.highest_action === "ban";

        showWarning({
          violation: top,
          blocked,
          onEdit: focusComposer,
          onSendAnyway() {
            if (result.violation_ids && result.violation_ids.length) {
              chrome.runtime.sendMessage({
                type: "CHECK_OVERRIDE",
                violation_ids: result.violation_ids,
              });
            }
            submitProgrammatically(composer);
          },
        });
      }

      // Resolve which editable an Enter belongs to. If our configured
      // selector still matches, require the Enter to be inside it (so we
      // don't hijack unrelated inputs like "rename chat"). If the
      // configured selector is dead, fall back to any editable in the
      // event path — broken selector must still mean "checked".
      function resolveComposer(e) {
        const path = (e.composedPath && e.composedPath()) || [e.target];
        const configured = firstMatch(selectors.input);
        if (configured) {
          if (
            path.includes(configured) ||
            e.target === configured ||
            (configured.contains && configured.contains(e.target))
          )
            return configured;
          return null; // configured exists but Enter is elsewhere → ignore
        }
        return path.find(isEditable) || null;
      }

      // Capture-phase listeners beat the page's own handlers.
      document.addEventListener(
        "keydown",
        (e) => {
          if (Date.now() < bypassUntil) return;
          if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
          const composer = resolveComposer(e);
          if (!composer) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          intercept(composer);
        },
        true
      );

      document.addEventListener(
        "click",
        (e) => {
          if (Date.now() < bypassUntil) return;
          const path = (e.composedPath && e.composedPath()) || [e.target];
          const candidates = [].concat(selectors.submit);
          for (const el of path) {
            if (!el || !el.matches) continue;
            for (const sel of candidates) {
              let hit = false;
              try {
                hit = el.matches(sel);
              } catch {
                hit = false;
              }
              if (hit) {
                // Empty composer means this click isn't a message send
                // (site buttons often match loose selectors) — let it
                // through instead of eating the click.
                const composer = firstMatch(selectors.input) || bestEditable();
                if (!readText(composer).trim()) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                intercept(composer);
                return;
              }
            }
          }
        },
        true
      );

      // Banned users get the overlay immediately on page load.
      chrome.storage.local.get("access_status").then(({ access_status }) => {
        if (access_status === "banned") showBannedOverlay();
      });
    },
  };
})();
