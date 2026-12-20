// Node self-test for the detection engine.
// Run: node extension/content-scripts/local-detect.test.js
const RGX = require("./local-detect.js");
const { detect, redact, scan, luhn, ssnValid, ipv4Valid } = RGX;

// Built at runtime so secret-scanning push protection doesn't flag the fixture.
const SKLIVE = "sk_" + "live_";

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.error("  ✗ FAIL:", label); }
}
const types = (t) => detect(t).map((d) => d.type);
const has = (t, type) => types(t).includes(type);

// --- validators ---
ok(luhn("4242 4242 4242 4242"), "Luhn accepts valid Visa test card");
ok(!luhn("4242 4242 4242 4241"), "Luhn rejects bad check digit");
ok(ssnValid("123-45-6789"), "SSN accepts valid");
ok(!ssnValid("000-12-3456"), "SSN rejects 000 area");
ok(!ssnValid("666-12-3456"), "SSN rejects 666 area");
ok(!ssnValid("900-12-3456"), "SSN rejects 9xx area");
ok(ipv4Valid("192.168.1.1"), "IPv4 accepts valid");
ok(!ipv4Valid("999.1.1.1"), "IPv4 rejects octet > 255");

// --- US identifiers ---
ok(has("my ssn is 123-45-6789", "ssn"), "detects SSN (demo value)");
ok(has("card 4242 4242 4242 4242", "credit_card"), "detects valid card");
ok(!has("order 1234 5678 9012 3450", "credit_card"), "ignores non-Luhn 16-digit");
ok(has("email me at jane.doe@example.com", "email"), "detects email");
ok(has("call 415-555-0132", "phone_us"), "detects US phone");
ok(has("ship to 1600 Pennsylvania Ave", "address"), "detects street address");
ok(has("server 10.0.0.5 is down", "ip"), "detects IP");
ok(has("wire $250,000 today", "money"), "detects $ over 10k");
ok(!has("it cost $4,500", "money"), "ignores $ under 10k");

// --- NHS context gate (10-digit shape collides with US phones) ---
ok(has("patient NHS number 943 476 5919", "nhs"), "detects NHS with context");
ok(!has("call me at 943 476 5919", "nhs"), "no NHS hit without context");

// --- credentials ---
ok(has("key sk-abcdefghijklmnopqrstuvwxyz12", "openai_key"), "detects OpenAI key");
ok(has("AKIAIOSFODNN7EXAMPLE", "aws_key"), "detects AWS key");
ok(has("token " + SKLIVE + "FAKEkey0123456789abc", "stripe_key"), "detects Stripe key");

// --- context-gated (no false positives without context) ---
ok(has("routing number 021000021 please", "bank_routing"), "detects routing WITH context");
ok(!has("the年 number 021000021", "bank_routing"), "no routing WITHOUT context");
ok(has("passport 123456789", "passport"), "detects passport WITH context");
ok(!has("ticket 123456789", "passport"), "no passport WITHOUT context");

// --- source code heuristic ---
ok(has("function add(a,b){ return a+b; }", "source_code"), "detects JS source");
ok(has("def foo():\n  import os\n  print(os.getcwd())", "source_code"), "detects Python source");
ok(!has("Please summarize this contract for me.", "source_code"), "prose is not code");

// --- clean text ---
ok(detect("what is the capital of France?").length === 0, "clean message → nothing");
ok(detect("").length === 0, "empty → nothing");

// --- redaction ---
const r = redact("SSN 123-45-6789 and card 4242 4242 4242 4242");
ok(r.text.includes("[REDACTED-SSN]"), "redacts SSN with tag");
ok(r.text.includes("[REDACTED-CC]"), "redacts card with tag");
ok(!r.text.includes("123-45-6789"), "original SSN gone after redact");
ok(r.count === 2, "redact reports 2 spans");

// --- back-compat scan() for guard-core ---
const s = scan("ssn 123-45-6789");
ok(s.violations.length >= 1 && s.violations[0].action === "restrict", "SSN scan() → restrict");
ok(scan("email a@b.com").violations.every((v) => v.action === "warn"), "email scan() → warn");
ok(!scan("AKIAIOSFODNN7EXAMPLE").violations[0].matched_text.includes("IOSFODNN7"), "matched_text redacted");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
