// claude.ai — contenteditable ProseMirror div. Send-button aria-label
// casing flips between builds ("Send message" / "Send Message"), so match
// case-insensitively.
window.RGX.init("claude", {
  input: [
    'div[contenteditable="true"].ProseMirror',
    ".ProseMirror",
    'div[contenteditable="true"][data-placeholder]',
    'div[contenteditable="true"][class*="composer"]',
  ],
  // No bare 'button[type="submit"]' here: the click interceptor matches
  // these selectors anywhere on the page, and claude.ai has unrelated
  // submit buttons (feedback dialogs, settings) that must keep working.
  submit: [
    'button[aria-label="Send message"]',
    'button[aria-label*="Send" i]',
    'button[data-testid*="send" i]',
  ],
});
