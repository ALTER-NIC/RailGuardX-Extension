// RailGuardX detection engine — the client-side core of Feature 1.
//
// Runs entirely in the browser: NO network call, NO model download, works on
// any PC. The more that is detected here, the less anything has to leave the
// device.
//
// US-first, with a few validated international types that are universal
// (cards, IBAN). Each detector reports a
// span so the UI can highlight and reversibly redact it.
//
// Severity → default action:
//   high  → "restrict"  (credentials + validated SSN/cards: block at send)
//   medium→ "warn"      (softer PII: surfaced, never hard-blocked by default)
// The plain-English policy layer (Feature 2) overrides these per rule.
//
// Public API (window.RGXLocal):
//   detect(text)  → [{ type,label,severity,action,start,end,tag,matched_text }]
//   redact(text)  → { text, count }   (replaces spans with [REDACTED-…] tags)
//   scan(text)    → { violations }     (back-compat shape for guard-core)
//
// Dual-target: attaches to window for the content script, exports for Node test.

(function () {
  // --- validators --------------------------------------------------------

  function digitsOnly(s) {
    return s.replace(/\D/g, "");
  }

  // Luhn (mod-10): payment-card check digit.
  function luhn(num) {
    const d = digitsOnly(num);
    let sum = 0;
    let alt = false;
    for (let i = d.length - 1; i >= 0; i--) {
      let n = d.charCodeAt(i) - 48;
      if (alt) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      sum += n;
      alt = !alt;
    }
    return d.length >= 13 && d.length <= 19 && sum % 10 === 0;
  }

  // US SSN rules: area != 000/666/900-999, group != 00, serial != 0000.
  function ssnValid(raw) {
    const d = digitsOnly(raw);
    if (d.length !== 9) return false;
    const area = d.slice(0, 3);
    const group = d.slice(3, 5);
    const serial = d.slice(5);
    if (area === "000" || area === "666" || area[0] === "9") return false;
    if (group === "00") return false;
    if (serial === "0000") return false;
    return true;
  }

  // IPv4: four octets, each 0–255.
  function ipv4Valid(raw) {
    const parts = raw.split(".");
    if (parts.length !== 4) return false;
    return parts.every((p) => {
      if (!/^\d{1,3}$/.test(p)) return false;
      const n = Number(p);
      return n >= 0 && n <= 255 && String(n) === String(Number(p));
    });
  }

  // ABA routing number checksum (used only with nearby bank context).
  function abaValid(raw) {
    const d = digitsOnly(raw);
    if (d.length !== 9) return false;
    const w = [3, 7, 1, 3, 7, 1, 3, 7, 1];
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += (d.charCodeAt(i) - 48) * w[i];
    return sum % 10 === 0;
  }

  // UK NHS number: 10 digits, weighted mod-11.
  function nhsValid(raw) {
    const d = digitsOnly(raw);
    if (d.length !== 10) return false;
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += (d.charCodeAt(i) - 48) * (10 - i);
    let check = 11 - (sum % 11);
    if (check === 11) check = 0;
    if (check === 10) return false;
    return check === d.charCodeAt(9) - 48;
  }

  function cardBrand(raw) {
    const d = digitsOnly(raw);
    if (/^4\d{12}(\d{3})?(\d{3})?$/.test(d)) return "Visa";
    if (/^(5[1-5]\d{14}|2(2[2-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12})$/.test(d))
      return "Mastercard";
    if (/^3[47]\d{13}$/.test(d)) return "Amex";
    if (/^6(011|5\d{2}|4[4-9]\d)\d{12,15}$/.test(d)) return "Discover";
    return "Card";
  }

  // Dollar amount > $10,000.
  function bigDollar(raw) {
    const n = Number(raw.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 10000;
  }

  // Heuristic: does the WHOLE message look like source code? Needs >=2 distinct
  // strong signals to fire, to avoid flagging ordinary prose.
  function looksLikeCode(text) {
    let hits = 0;
    const signals = [
      /\b(?:function|const|let|var)\b.*[={]/,
      /=>\s*[{(]/,
      /\bdef\s+\w+\s*\(/,
      /\b(?:import|from)\b.+\b(?:import|require)\b|^\s*import\s+\w/m,
      /\bclass\s+\w+\s*[:({]/,
      /#include\s*<\w+>/,
      /\b(?:console\.log|print|printf|System\.out)\s*\(/,
      /[;{}]\s*$/m,
    ];
    for (const re of signals) if (re.test(text)) hits++;
    return hits >= 2;
  }

  function redactValue(s) {
    const t = String(s);
    if (t.length <= 8) return "••••";
    return `${t.slice(0, 4)}…${t.slice(-4)}`;
  }

  // True if any keyword appears within `win` chars around [start,end].
  function nearContext(text, start, end, words) {
    const ctx = text
      .slice(Math.max(0, start - 24), Math.min(text.length, end + 24))
      .toLowerCase();
    return words.some((w) => ctx.includes(w));
  }

  // --- entity definitions ------------------------------------------------
  // re must be global. validate(match) and context(text,start,end) are
  // optional gates that suppress false positives.

  const ENTITIES = [
    // Credentials — always block. Mirrors lib/detectors/secrets.ts + tokens.
    { type: "openai_key", label: "OpenAI Key", sev: "high", tag: "API-KEY", re: /sk-[a-zA-Z0-9]{20,}/g },
    { type: "aws_key", label: "AWS Access Key", sev: "high", tag: "API-KEY", re: /AKIA[0-9A-Z]{16}/g },
    { type: "github_token", label: "GitHub Token", sev: "high", tag: "API-KEY", re: /ghp_[a-zA-Z0-9]{36}/g },
    { type: "stripe_key", label: "Stripe Secret Key", sev: "high", tag: "API-KEY", re: /sk_live_[a-zA-Z0-9]+/g },
    { type: "bearer", label: "Bearer Token", sev: "high", tag: "API-KEY", re: /Bearer\s+[A-Za-z0-9\-._~+/]{16,}=*/g },
    { type: "jwt", label: "JWT Token", sev: "high", tag: "API-KEY", re: /eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g },
    { type: "private_key", label: "Private Key", sev: "high", tag: "API-KEY", re: /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/g },
    { type: "db_url", label: "Database URL", sev: "high", tag: "API-KEY", re: /postgres(?:ql)?:\/\/[^\s]+/gi },

    // US identifiers.
    {
      type: "ssn",
      label: "Social Security Number",
      sev: "high",
      tag: "SSN",
      re: /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/g,
      validate: ssnValid,
    },
    {
      type: "credit_card",
      label: "Credit card",
      sev: "high",
      tag: "CC",
      re: /\b(?:\d[ -]?){13,19}\b/g,
      validate: luhn,
      describe: (m) => cardBrand(m),
    },
    {
      type: "passport",
      label: "Passport number",
      sev: "medium",
      tag: "PASSPORT",
      re: /\b[A-Z]?\d{8,9}\b/g,
      context: (t, s, e) => nearContext(t, s, e, ["passport"]),
    },
    {
      type: "drivers_license",
      label: "Driver's license",
      sev: "medium",
      tag: "DL",
      // Common state shapes (CA: 1 alpha + 7 digits; many states: 7–9 digits).
      re: /\b(?:[A-Z]\d{7}|\d{7,9})\b/g,
      context: (t, s, e) =>
        nearContext(t, s, e, ["license", "licence", "dl ", "driver"]),
    },
    {
      type: "bank_routing",
      label: "Bank routing/account",
      sev: "medium",
      tag: "BANK",
      re: /\b\d{9}\b/g,
      validate: abaValid,
      context: (t, s, e) =>
        nearContext(t, s, e, ["rout", "aba", "bank", "account", "acct"]),
    },

    // Universal PII.
    {
      type: "email",
      label: "Email address",
      sev: "medium",
      tag: "EMAIL",
      re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    },
    {
      type: "phone_us",
      label: "Phone number",
      sev: "medium",
      tag: "PHONE",
      re: /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g,
    },
    {
      type: "address",
      label: "Street address",
      sev: "medium",
      tag: "ADDRESS",
      re: /\b\d{1,5}\s+(?:[A-Za-z0-9.]+\s){1,4}(?:Street|St|Avenue|Ave|Boulevard|Blvd|Road|Rd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Ter|Circle|Cir|Highway|Hwy)\b\.?/gi,
    },
    {
      type: "ip",
      label: "IP address",
      sev: "medium",
      tag: "IP",
      re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
      validate: ipv4Valid,
    },
    {
      type: "money",
      label: "Large dollar amount",
      sev: "medium",
      tag: "AMOUNT",
      re: /\$\s?\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\s?\d{5,}(?:\.\d{2})?/g,
      validate: bigDollar,
    },
    { type: "iban", label: "IBAN", sev: "medium", tag: "IBAN", re: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g },

    // UK identifiers (validated, kept for international users).
    // NHS is context-gated: its 10-digit shape collides with US phone
    // numbers and mod-11 alone passes ~9% of random numbers — without
    // the gate, ordinary phone numbers would hard-block.
    {
      type: "nhs",
      label: "UK NHS number",
      sev: "high",
      tag: "NHS",
      re: /\b\d{3}[ -]?\d{3}[ -]?\d{4}\b/g,
      validate: nhsValid,
      context: (t, s, e) => nearContext(t, s, e, ["nhs"]),
    },
    { type: "uk_postcode", label: "UK postcode", sev: "medium", tag: "POSTCODE", re: /\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b/gi },
  ];

  // high → restrict (block), medium → warn (surface only).
  function actionFor(sev) {
    return sev === "high" ? "restrict" : "warn";
  }

  // --- detection ---------------------------------------------------------

  function detect(text) {
    if (!text) return [];
    const found = [];

    for (const ent of ENTITIES) {
      const re = new RegExp(ent.re.source, ent.re.flags);
      let m;
      while ((m = re.exec(text)) !== null) {
        const raw = m[0];
        if (m.index === re.lastIndex) re.lastIndex++; // zero-width guard
        if (ent.validate && !ent.validate(raw)) continue;
        if (ent.context && !ent.context(text, m.index, m.index + raw.length))
          continue;
        const label = ent.describe ? `${ent.describe(raw)} (card)` : ent.label;
        found.push({
          type: ent.type,
          label,
          severity: ent.sev,
          action: actionFor(ent.sev),
          start: m.index,
          end: m.index + raw.length,
          tag: ent.tag,
          matched_text: redactValue(raw),
        });
      }
    }

    // Whole-message source-code signal (no span to redact).
    if (looksLikeCode(text)) {
      found.push({
        type: "source_code",
        label: "Source code",
        severity: "medium",
        action: "warn",
        start: -1,
        end: -1,
        tag: "CODE",
        matched_text: null,
      });
    }

    // Resolve overlaps: keep the higher-severity (then earlier) span.
    found.sort((a, b) => a.start - b.start || rank(b) - rank(a));
    const kept = [];
    for (const d of found) {
      if (d.start < 0) { kept.push(d); continue; }
      const clash = kept.some(
        (k) => k.start >= 0 && d.start < k.end && k.start < d.end
      );
      if (!clash) kept.push(d);
    }
    return kept;
  }

  function rank(d) {
    return d.severity === "high" ? 1 : 0;
  }

  // Replace each detected span with its [REDACTED-…] tag (right-to-left so
  // indices stay valid). Reversible at the UI layer, which keeps the original.
  function redact(text) {
    const spans = detect(text)
      .filter((d) => d.start >= 0)
      .sort((a, b) => b.start - a.start);
    let out = text;
    for (const d of spans) {
      out = out.slice(0, d.start) + `[REDACTED-${d.tag}]` + out.slice(d.end);
    }
    return { text: out, count: spans.length };
  }

  // Back-compat shape consumed by guard-core today.
  function scan(text) {
    const violations = detect(text).map((d) => ({
      policy_id: null,
      policy_name:
        d.severity === "high" ? `Sensitive data: ${d.label}` : d.label,
      severity: d.action, // log/warn/restrict vocabulary
      action: d.action,
      reason:
        d.action === "restrict"
          ? `Message contains what looks like a ${d.label}. This must not be shared with AI tools.`
          : `Message contains a ${d.label}.`,
      matched_text: d.matched_text,
    }));
    return { violations };
  }

  const api = {
    detect,
    redact,
    scan,
    // exposed for tests
    luhn,
    ssnValid,
    ipv4Valid,
    abaValid,
    nhsValid,
    cardBrand,
  };
  if (typeof window !== "undefined") window.RGXLocal = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
