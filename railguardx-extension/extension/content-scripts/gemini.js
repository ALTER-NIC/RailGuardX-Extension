// gemini.google.com — Quill editor (.ql-editor) inside a <rich-textarea>
// Angular custom element. These are light-DOM custom elements (not shadow
// roots), so document.querySelector reaches them.
window.RGX.init("gemini", {
  input: [
    'rich-textarea .ql-editor[contenteditable="true"]',
    "rich-textarea [contenteditable]",
    ".ql-editor",
    'div[contenteditable="true"][role="textbox"]',
  ],
  submit: [
    "button.send-button",
    'button[aria-label="Send message"]',
    'button[aria-label*="Send" i]',
    'button[mattooltip*="Send" i]',
  ],
});
