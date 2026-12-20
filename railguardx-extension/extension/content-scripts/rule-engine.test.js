// Node self-test for the rule engine.
// Run: node extension/content-scripts/rule-engine.test.js
const { compile, matchRule } = require("./rule-engine.js");
const { detect } = require("./local-detect.js"); // real detection engine

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.error("  ✗ FAIL:", label); }
}
// matchRule wired to the real detector
const match = (rule, text) => matchRule(rule, text, detect);

// ---- compile(): the spec's example policies ----
let r;

r = compile("Block credit card numbers");
ok(r.action === "block" && r.entityTypes.includes("credit_card"), "compile: block credit cards");

r = compile("Warn on SSN detection");
ok(r.action === "warn" && r.entityTypes.includes("ssn"), "compile: warn on SSN");

r = compile("Block all messages containing dollar amounts over $50,000");
ok(r.action === "block" && r.threshold === 50000 && r.entityTypes.includes("money"), "compile: $ over 50k");

r = compile("Warn me if I paste anything that looks like source code");
ok(r.action === "warn" && r.entityTypes.includes("source_code"), "compile: source code");

r = compile("Block the word 'confidential' or 'attorney-client privilege'");
ok(r.action === "block" && r.keywords.includes("confidential") && r.keywords.includes("attorney-client privilege"), "compile: keyword policy");

r = compile("Redact email addresses before sending");
ok(r.action === "redact" && r.entityTypes.includes("email"), "compile: redact emails");

// Fuzzy/semantic policy the deterministic compiler can't resolve → needsLlm
r = compile("Never allow client names to be sent to AI tools");
ok(r.action === "block" && r.needsLlm === true, "compile: semantic policy flags needsLlm");

// Semantic-residual terms keep fast entity matching AND go to the judge:
// "passwords" is any string, not just formatted keys.
r = compile("Never share passwords or credentials with AI");
ok(r.needsLlm === true, "compile: password policy still needs the judge");
ok(r.entityTypes.includes("aws_key"), "compile: password policy keeps key entities");
ok(match(r, "key AKIAIOSFODNN7EXAMPLE") !== null, "match: needsLlm rule still catches formatted keys locally");

// ---- matchRule(): per-message enforcement, no LLM ----
const cardRule = { name: "No cards", action: "block", entityTypes: ["credit_card"], keywords: [], threshold: null };
ok(match(cardRule, "pay with 4242 4242 4242 4242").action === "restrict", "match: valid card → restrict");
ok(match(cardRule, "what's the weather") === null, "match: clean text → null");

const ssnRule = { name: "SSN", action: "warn", entityTypes: ["ssn"], keywords: [], threshold: null };
ok(match(ssnRule, "ssn 123-45-6789").action === "warn", "match: SSN → warn");

const moneyRule = compile("Block dollar amounts over $50,000");
ok(match(moneyRule, "wire $250,000 now").action === "restrict", "match: $250k over 50k → restrict");
ok(match(moneyRule, "it costs $4,500") === null, "match: $4.5k under 50k → null");

const kwRule = compile("Block the word 'confidential'");
ok(match(kwRule, "this doc is Confidential").action === "restrict", "match: keyword (case-insensitive) → restrict");
ok(match(kwRule, "this doc is public") === null, "match: no keyword → null");

const credRule = compile("Block API keys and tokens");
ok(match(credRule, "key AKIAIOSFODNN7EXAMPLE").action === "restrict", "match: AWS key via credential family → restrict");

// redact policy still resolves to a hard stop today, but flags redact intent
const redactRule = compile("Redact emails");
const rm = match(redactRule, "mail me at a@b.com");
ok(rm && rm.redact === true, "match: redact policy sets redact flag");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
