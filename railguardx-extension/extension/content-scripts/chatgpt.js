// chatgpt.com — input is a contenteditable ProseMirror div (#prompt-textarea),
// NOT a textarea; guard-core reads it via innerText. Selectors ordered
// most-stable → least-stable.
window.RGX.init("chatgpt", {
  input: [
    "#prompt-textarea",
    'div.ProseMirror[contenteditable="true"]',
    '[contenteditable="true"][data-testid="prompt-textarea"]',
    '[contenteditable="true"][aria-label="Message"]',
  ],
  submit: [
    '[data-testid="send-button"]',
    "#composer-submit-button",
    'button[data-testid="composer-send-button"]',
    'button[aria-label*="Send" i]',
  ],
});
