// www.perplexity.ai — a real <textarea> (placeholder "Ask anything"); some
// follow-up surfaces swap to a contenteditable. Send button aria-label is
// "Submit", not "Send".
window.RGX.init("perplexity", {
  input: [
    'textarea[placeholder*="Ask" i]',
    'textarea[placeholder*="Search" i]',
    "textarea[placeholder]",
    'div[contenteditable="true"]',
  ],
  submit: [
    'button[aria-label="Submit"]',
    'button[aria-label*="Submit" i]',
    'button[data-testid*="submit" i]',
    'button[type="submit"]',
  ],
});
