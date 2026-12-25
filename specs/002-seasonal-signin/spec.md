# Feature: Seasonal sign-in with editable greeting

## Requirements

- FR-001: Optional procedural V5 Christmas tree, without media files or runtime dependencies, restricted to sign-in.
- FR-002: Light particle → green tree → spiral garland → star at its completion → ornaments → gifts → optional golden greeting → sign-in.
- FR-003: Preserve the coordinated 1.8-second scale/slide transition; decoration remains above the original form with at least 20 CSS px gap.
- FR-004: Existing login hydration, server authentication, session redirect and branding remain independent. Failure, skip, context loss or deadline returns access to the existing form.
- FR-005: Respect reduced motion and keyboard access. No inaccessible hidden controls.
- FR-006: Compact settled rendering at up to 15 FPS; suspend when hidden; release resources on disposal. No TV runtime changes.
- FR-007: Fit narrow, short and landscape screens; natural scrolling rather than clipping.
- FR-008: Wall-clock timeline, 19-second start, 20.8-second end, 22-second fail-open deadline.
- FR-009: Administrator can enable or disable through existing site settings. Default false; omitted settings field preserves the existing value. Disabled sign-in loads no seasonal code or stylesheet. No change to session data or Docker volumes.
- FR-010: Dedicated frontend directory js/pages/signin/seasonal and stylesheet css/auth/seasonal-signin.css; no duplicate login implementation.
- FR-011: Administrator can edit the golden greeting (plain single-line input, up to 32 UTF-16 code units, initial value 2027, blank hides only the greeting). Persist in site_settings; omitted fields preserve the saved value. Fit the glyph mask within its original bounds, allowing two lines if necessary. No hardcoded year in the renderer.

## Acceptance

- SC-001: Star begins after spiral completion and before ornaments. Gifts and the configured greeting follow; transition uses the approved timeline.
- SC-002: Decoration/card gap ≥20 CSS px at 320×568, 390×844, 852×393, 768×1024, 1366×768 and 1920×1080.
- SC-003: Default/disabled, skip, reduced motion and graphics failure leave original form available.
- SC-004: No new Player work; verify compact canvas, resource lifecycle, hidden-page behavior and browser performance before release.
- SC-005: Persisted toggle is available through the existing administrator settings; ordinary sign-in without seasonal assets is regression-tested.
- SC-006: Settings save/reload and public config preserve 2028, Cyrillic greetings and blank. Browser verifies actual mask bounds and that the configured text is passed to the particle renderer. Blank leaves all tree particles unchanged.
