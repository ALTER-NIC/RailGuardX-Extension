// copilot.microsoft.com — current React app uses a real <textarea#userInput>
// in light DOM. Legacy Bing-era surfaces hid the composer in nested cib-*
// shadow roots; guard-core's deepQuery pierces those as a fallback.
window.RGX.init("copilot", {
  input: [
    "textarea#userInput",
    "#searchbox",
    'textarea[placeholder*="Message Copilot" i]',
    "cib-text-input textarea",
    'div[contenteditable="true"]',
  ],
  submit: [
    'button[aria-label="Submit"]',
    'button[aria-label*="Submit" i]',
    'button[aria-label*="Send" i]',
    'button[type="submit"]',
  ],
});
