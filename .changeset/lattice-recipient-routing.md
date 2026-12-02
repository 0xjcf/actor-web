---
"@actor-web/lattice": patch
---

Route activations, timeout notifications, and retries only to the declared dependency actor. Equivalent re-registration no longer resets acknowledgments, including after journal replay. Ordinary event subscriptions and at-most-once transport are unchanged.
