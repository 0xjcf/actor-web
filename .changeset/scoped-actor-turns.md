---
"@actor-web/runtime": patch
---

Prevent queued messages and late mailbox processing from affecting stopped or replacement actors. Message handlers now receive a typed, turn-bound `ask(ref, message, timeout?)` for nested requests, including in browsers.
