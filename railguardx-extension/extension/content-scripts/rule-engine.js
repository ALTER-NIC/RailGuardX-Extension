// RailGuardX rule engine — the "compiled policy" layer.
//
// This is how the mature guardrail systems avoid an LLM call per message:
// a written policy is COMPILED ONCE into a structured rule, then matched
// locally against the detection engine on every send. No network, no model
// in the hot path.
//
//   compile(ruleText) → CompiledRule        (deterministic; cheap path)
//   matchRule(rule, text, detect) → violation | null   (per-message, local)
//
// CompiledRule:
//   { action:    "block" | "warn" | "redact" | "log",
//     entityTypes: string[],   // detection-engine `type` values to match
//     keywords:    string[],   // literal phrases (lowercased) to match
//     threshold:   number|null,// dollar threshold for "amount over $X" rules
//     needsLlm:    boolean,    // deterministic compile couldn't parse it →
//                              // escalate THIS policy to the optional
//                              // customer hosted model, once
//     source:      "deterministic" }
//
// "Deterministic first, LLM only for the hard residual" applies even at
// compile time: clear policies compile here for free; only the fuzzy ones
// (needsLlm) ever reach the model — and only when the admin saves them.
//
// Dual-target: attaches to window for the content script, exports for Node.

(function () {
  // Map policy phrasing → the detection engine's `type` values.
  const ENTITY_PHRASES = [
    { re: /\b(?:credit ?card|payment card|card number|cc number|\bcards?\b)/, types: ["credit_card"] },
    { re: /\b(?:ssn|social security)/, types: ["ssn"] },
    { re: /\be-?mails?\b/, types: ["email"] },
    { re: /\b(?:phone|telephone|mobile number|cell number)/, types: ["phone_us"] },
    { re: /\b(?:street address|home address|physical address|mailing address|\baddress\b)/, types: ["address"] },
    { re: /\bip address(?:es)?\b/, types: ["ip"] },
    {
      re: /\b(?:api ?keys?|access keys?|secret keys?|auth ?tokens?|bearer tokens?|\btokens?\b|\bsecrets?\b|\bcredentials?\b|\bpasswords?\b)/,
      types: ["openai_key", "aws_key", "github_token", "stripe_key", "bearer", "jwt", "private_key", "db_url"],
    },
    { re: /\b(?:bank accounts?|account numbers?|routing numbers?|sort codes?|\bacct\b)/, types: ["bank_routing"] },
    { re: /\bpassports?\b/, types: ["passport"] },
    { re: /\b(?:driver'?s? licen[cs]e|driving licen[cs]e)/, types: ["drivers_license"] },
    { re: /\b(?:source code|code snippets?|\bsnippets?\b)/, types: ["source_code"] },
    { re: /\b(?:dollar amounts?|\bdollars?\b|\bamounts?\b|\bsums?\b)|\$/, types: ["money"] },
    { re: /\bibans?\b/, types: ["iban"] },
    { re: /\bnhs\b/, types: ["nhs"] },
  ];

  function pickAction(text) {
    if (/\b(?:redact|mask|anonymi[sz]e|scrub)\b/.test(text)) return "redact";
    if (/\b(?:block|never|prevent|prohibit|forbid|deny|do ?n['o]?t allow|disallow)\b/.test(text))
      return "block";
    if (/\b(?:warn|alert|flag|notify|confirm|caution)\b/.test(text)) return "warn";
    if (/\b(?:log|record|monitor|audit)\b/.test(text)) return "log";
    return "warn"; // safe default: surface, don't silently block
  }

  function pickThreshold(text) {
    const m = text.match(
      /(?:over|above|greater than|more than|exceed(?:s|ing)?|at least|>=?)\s*\$?\s*([\d,]+(?:\.\d+)?)/
    );
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function pickKeywords(rawText) {
    const out = [];
    // Quoted phrases: 'confidential', "attorney-client privilege", curly quotes.
    const re = /["“”'‘’]([^"“”'‘’]{2,})["“”'‘’]/g;
    let m;
    while ((m = re.exec(rawText)) !== null) out.push(m[1].trim().toLowerCase());
    return out;
  }

  function compile(ruleText) {
    const text = String(ruleText || "").toLowerCase();
    const action = pickAction(text);
    const threshold = pickThreshold(text);
    const keywords = pickKeywords(ruleText);

    const entitySet = new Set();
    for (const { re, types } of ENTITY_PHRASES) {
      if (re.test(text)) types.forEach((t) => entitySet.add(t));
    }
    if (threshold !== null) entitySet.add("money");
    const entityTypes = [...entitySet];

    // Terms like "passwords"/"secrets" exceed deterministic coverage —
    // keep the fast entity matching but ALSO send these to the judge, or
    // plaintext credentials would sail past a "block passwords" policy.
    const SEMANTIC_RESIDUAL =
      /\b(?:password|passphrase|credentials?|secrets?|p\.?i\.?i\.?\b|personal (?:data|information)|confidential|privileged|proprietary)\b/i;
    const needsLlm =
      (entityTypes.length === 0 && keywords.length === 0 && threshold === null) ||
      SEMANTIC_RESIDUAL.test(text);

    return { action, entityTypes, keywords, threshold, needsLlm, source: "deterministic" };
  }

  // block/redact → restrict (hard stop, with redact offered), warn → warn.
  function mapAction(a) {
    if (a === "block" || a === "redact") return "restrict";
    if (a === "log") return "log";
    return "warn";
  }

  // Match a compiled rule against the message. `detect` defaults to the
  // detection engine (window.RGXLocal.detect); pass one explicitly for tests.
  function matchRule(rule, text, detect) {
    if (!rule || !text) return null;
    const detectFn =
      detect ||
      (typeof window !== "undefined" && window.RGXLocal && window.RGXLocal.detect) ||
      (() => []);

    const lower = text.toLowerCase();
    let matched = null;

    // Threshold policies: a money entity counts only if it clears the bar.
    if (rule.threshold !== null && rule.threshold !== undefined) {
      const amounts = text.match(/\$\s?([\d,]+(?:\.\d{2})?)/g) || [];
      const over = amounts.find(
        (a) => Number(a.replace(/[^0-9.]/g, "")) > rule.threshold
      );
      if (over) matched = { label: `amount over $${rule.threshold}`, text: over };
    }

    if (!matched && rule.entityTypes && rule.entityTypes.length) {
      // Don't double-count money here when a threshold already gates it.
      const wanted = rule.threshold != null
        ? rule.entityTypes.filter((t) => t !== "money")
        : rule.entityTypes;
      const hit = detectFn(text).find((d) => wanted.includes(d.type));
      if (hit) matched = { label: hit.label, text: hit.matched_text };
    }

    if (!matched && rule.keywords && rule.keywords.length) {
      const kw = rule.keywords.find((k) => k && lower.includes(k));
      if (kw) matched = { label: `blocked term "${kw}"`, text: kw };
    }

    if (!matched) return null;

    const action = mapAction(rule.action);
    return {
      policy_id: rule.id ?? null,
      policy_name: rule.name || "Company policy",
      severity: action,
      action,
      redact: rule.action === "redact",
      reason:
        action === "restrict"
          ? `Message matches "${rule.name || matched.label}" and can't be sent to AI tools.`
          : `Message matches "${rule.name || matched.label}".`,
      matched_text: matched.text || null,
    };
  }

  const api = { compile, matchRule, mapAction };
  if (typeof window !== "undefined") window.RGXRules = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
