# Implementation plan

Constitution: reliability, isolation, minimal diff, performance and verification. Reuse the existing sign-in form and public config. Add a backward-compatible boolean setting and an editable 32-character greeting with additive migrations. Existing clients omitting either field preserve its value.

Frontend: dedicated geometry, renderer and lifecycle modules under js/pages/signin/seasonal; isolated lazy-loaded stylesheet under css/auth. Use procedural WebGL V5 geometry with one bounded, measured greeting mask generated at initialization, static cached sky, wall-clock scheduling, normal-flow final slot and CSS transform transition. Failure and reduced motion use classic sign-in. No production dependencies, Player changes or authentication protocol changes.

Verification: unit geometry/timeline tests; browser tests for disabled load, transition, six viewports, skip and failure; verify persisted settings, greeting validation and actual glyph-mask fitting, visibility lifecycle and performance before release. One Final CI on final head, then tree parity, production smoke and release gates.
