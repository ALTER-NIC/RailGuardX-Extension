// github.com/copilot — GitHub Copilot Chat. A real <textarea> inside a
// <form> (React + Primer), light DOM. The input id/name and send aria-label
// both vary across builds, so match a list. Avoid the hashed Primer
// CSS-module classes (they change every deploy).
window.RGX.init("github-copilot", {
  input: [
    "textarea#copilot-chat-textarea",
    'textarea[name="user-message"]',
    'form textarea[placeholder*="message" i]',
    "textarea",
  ],
  submit: [
    'button[aria-label="Send question"]',
    'button[aria-label*="Send message" i]',
    'button[aria-label*="Send" i]',
    'form button[type="submit"]',
  ],
});
