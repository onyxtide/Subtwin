# Subtwin: notes for coding agents

- Never write an em dash (U+2014) or an en dash used the same way (with spaces around it) anywhere: UI strings in
  every locale, docs, code comments, AI prompts. Use a period, comma, colon or parentheses.
  `node tools/check-text.js` enforces it (CI runs it on every push; the pre-commit hook in
  tools/hooks does it locally: `git config core.hooksPath tools/hooks`).
- AI-generated text shown to the user (word cards, summaries) goes through `noDash()` before
  display, and prompts ask the model not to use em dashes.
- UI strings live in `_locales/<lang>/messages.json`; add a new key to every locale.
