# PB3 UX source status — 2026-12-01

**Normative entry point for new development.** This registry supersedes visual precedence statements embedded in the historical `docs/ux/` snapshot. Do not edit or copy historical visual rules over the new Native UI. Preserve the original 117-file snapshot and source-integrity gate. This is a status overlay, not a claim that every screen is implemented or device-tested.

## Active visual baseline — owner approved

[Native UI specification](NATIVE-UI-20261201.md). Exact source HTML, imported without modification from the recovered owner-approved ZIP:

| Screen | Active visual source | Historical source — SUPERSEDED VISUALLY |
|---|---|---|
| Assignments | [Native Assignments](native-20261201/PB3-Assignments-Concept-v2.html) | [Fieldwork 5.0](../ux/assignments/v5/README.md), [4.2 archive](../ux/assignments/README.md) |
| Assignment Editor | [Native Assignment Editor](native-20261201/PB3-Assignment-Editor-Concept.html) | [Editor Media 2.2](../ux/assignments/editor/README.md) |
| Browser | [Native Browser](native-20261201/PB3-Browser-Concept.html) | [Browser v3](../ux/browser/README.md) |
| Camera | [Native Camera](native-20261201/PB3-Camera-Concept.html) | [historical Camera](../ux/camera/README.md) |
| File Viewer (photo reference) | [Native Photo Viewer](native-20261201/PB3-Photo-Viewer-Concept.html) | [File Viewer](../ux/browser/viewer/README.md) |
| Photo Editor | [Native Photo Editor](native-20261201/PB3-Photo-Editor-Concept.html) | [Photo editor](../ux/browser/editor/README.md), [Media Editor](../ux/browser/media-editor/README.md) for photo visual treatment only |
| Shared Shell | [Native common system](NATIVE-UI-20261201.md) | [Fieldwork Shell](../ux/UI-SHELL-CONTRACT.md) visual geometry, colors and navigation chrome |

All HTML/CSS/JS and README files under the listed historical screen directories inherit this visual status, not just the standalone HTML. Historical video/audio-specific functional contracts remain applicable where no new design exists.

## Other screens

Contacts/Teams, Notifications, Messages, Settings/Profile, Appearance, Data/Storage, Security/Privacy, Help/Legal and Payments/Checkout inherit the Native system for shared Header/Dock, semantic colors, typography, controls, list/menu/sheet treatments and navigation. Their existing screen-specific functional contracts remain applicable; no separate new owner-approved standalone mock is asserted for them. Welcome, Loader, PIN, authorization error and Public Card remain standalone without authenticated Shell; do not add Dock or regress security boundaries. Their historical functional/structural UX remains applicable unless explicitly superseded. The older `docs/_uiux/` is historical evidence only.

## Assignments — current interaction and policy rules

- List row opens the action menu: Capture, View files, Edit, Archive (or Restore when archived), subject to actual authorization and state. Search, list mode and sorting take effect immediately without Apply/Sync. Compact mode shows only aggregate target progress; do not invent progress without goals.
- Assignment editing uses General / Files / Participants / Rules, signed verified baseline, local-first outbox, no second save required on reconnect. Keep the approved editor structure and real data; do not add demo controls. Ordinary form save remains the explicit header action in the approved editor, distinct from immediate list preferences.
- Rules for original retention: preserve originals by default, including legacy signed policies. If editing is forbidden, original-retention options cannot authorize edits. Explicit replacement is restricted to the assignment context and authorized media owner; preserve the prior file until ciphertext and replacement association are durably confirmed. Independent originals, other assignments, grants, public links and other account copies must not be silently deleted or transferred. Keep stable assignment progress/number across revisions. Expose the effective delete-original toggle only for the implemented owner P2 photo scope, subject to the authenticated server capability and explicit confirmation.
- Preview-only and transfer rules require actual key and server authorization; no CSS-only restrictions or fake toggles. The outstanding scope is tracked in PR #428.

## Status and verification

Source bytes are owner-approved design, not production acceptance. Existing integration and security checks stay enabled. New Native SHA-256 verification is additive; no changes to the historical source manifest. Runtime/physical iOS acceptance remains separate. No merge or deployment authorized.

### Original-retention implementation slice (2026-12-01)
Ordinary owner P2 photo edits now queue a separately encrypted, signed `source:edit` derivative in the same assignment. Existing original is preserved, no grants are inherited, and the derivative receives a distinct stable file number but contributes zero new confirmed capture progress. Backend validates current edit permission and exact assignment/source ownership; pending local source registration must settle before the derivative is sent. Explicit Safe exports remain separate. This paragraph describes the earlier keep-original slice only; owner P2 replacement is covered by the v10 section below. P1/contributor and other-media edit lifecycle remain open. CI/device acceptance is tracked in PR #428.

### Owner photo replacement v10 (2026-12-01)
The Native Rules tab now exposes a real signed opt-in `replaceOriginal` for owner P2 photos only. Legacy v1–v9 keep originals; disabling photo or editing clears replacement, v10 cannot downgrade. Create/edit/duplicate use the same signed policy. The switch is unavailable until the authenticated server reports both cleanup and replacement operator gates enabled; no production flags changed. Ordinary editing signs an exact source+target replacement proof, confirms destructive intent in the editor and durably queues encrypted bytes; originals remain until verified server ACK. The transaction transfers the existing progress slot/number, preserves the original expiry ceiling, denies shared/published/version-linked files and creates the existing tombstone. Reconciliation requires positive owner-signed receipts; other devices purge cached ciphertext only when online and after verification. Existing physical S3 cleanup is independent and must not be described as complete from logical ACK. P1/contributor, video/audio replacement, preview-only and role/transfer scope remain open. Physical-device and multi-device acceptance remain separate.

### Assignment photo preview grants (2026-12-01)
Implemented slice: explicit owner-to-accepted-contributor P2 photo preview grant v4 (`preview_read`), distinct from v3 Safe/Public Card drafts. The sending client re-encodes 80×80 JPEG pixels, omits original private metadata, uses a newly encrypted MediaFile and wraps only its DEK. The server verifies assignment/source ownership, accepted membership, exact source/derivative hashes, byte ceiling, TTL and retention; the receiving client checks JPEG shape and metadata before display. Recipient access to source manifests/chunks is not granted. Member removal and retention deny new reads; already delivered pixels cannot be recalled. Server cannot attest plaintext dimensions under E2EE. The existing protected transfer panel offers a separate explicit preview action; it does not yet implement a global assignment viewing ceiling or participant-wide automatic distribution. Video/audio preview, P1, full viewing/transfer policy and role expansion remain open. Independent personal grants are not retroactively revoked. Real two-account test added; CI/device acceptance tracked in PR #428. Historical HTML snapshots remain untouched.

### Member viewing policy v11 (2026-12-01)
Native Create/Edit Rules now expose `viewAllowed` and dependent `thumbnailsOnly`, serialized as a single owner-signed `viewMode: full|preview|none` in policy v11. Legacy v1–v10 retain full-view semantics, v11 cannot downgrade. Owner P2 file sharing in the protected Browser sheet now uses v5 assignment-bound original grants to accepted contributors; v4 independently encrypted photo previews remain allowed in full/preview modes, neither mode permits them in none. Server re-evaluates the signed current ceiling for every scoped grant manifest/chunk read and replay. New unscoped P2 grants on known restricted assignment media/revisions (including source-bound Safe grants) are refused. Existing independent grants, owner access and contributor-to-owner submission grants remain separate. Widening the policy restores access to still-live scoped grants; it cannot revoke already delivered bytes/DEKs. No automatic distribution. Video/audio full-file grants are supported by the same v5 transport; their preview-only derivatives/metadata and legacy P1 viewing/role expansion remain open. This is not DRM. Two-account browser regression exercises full→preview→none→full and removal. Final CI and device acceptance are separate.
