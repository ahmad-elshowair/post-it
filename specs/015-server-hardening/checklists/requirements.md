# Specification Quality Checklist: Server Hardening & Known Gaps

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-21
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- **Every item is left unchecked on purpose.** Items inside `checklists/` are reviewer-owned and are ticked only in Step 4b or Step 9 (playbook rule 3). What follows is the author's own validation of 2026-12-21 and 2026-12-22, for the reviewer to confirm or overturn.
- **One item fails by design: "No markers remain".** Three requirements carry `[NEEDS CLARIFICATION: …]` and are left open for Step 3 (`/speckit-clarify`) by the tech lead's instruction, as spec 014 left its markers: FR-008 (what maintains the counters), FR-019 (what the feed orders a post by) and FR-027 (the upload tier). Every other requirement around them is written to hold whichever way Step 3 decides. Step 3 is expected to tick this item.
- **How "no implementation details" was read.** As in the checklists of specs 011, 012 and 014. The feature is the hardening of an existing server, so its requirements name the behavior under change: columns, endpoints, status codes, file names and the lines they live at today. They name no design beyond the three markers and the defaults recorded under Assumptions; the plan chooses triggers or recounting, the lock, the cursor encoding, the storage layout and the shape of the single-connection check. FR-035 and FR-036, added on 2026-12-22, are held to the same reading: they name the fields and the limits under change and no design. The first validation pass found two places where the author had slipped a design detail in (how a cursor issued before the spec keeps working); both now state only that it keeps working.
- **How "non-technical stakeholders" was read.** The stakeholders are the backend engineer, operator, API client and security administrator named in the tech lead's five stories; the spec is written for that audience and gives each story a business rationale ("Why this priority").
- **What the first validation pass changed.** Four fixes, all in the author's own text: the two design details named above; one acceptance scenario that stated today's behavior of the message-request list by inference from its sibling endpoint (it now says only that a malformed key is not refused); and two acceptance scenarios added, so that FR-033 (the coverage ratchet and the test guide) and FR-034 (nothing else changes; every gate passes) each have one.
- **What the session of 2026-12-22 added.** On Ahmad's answers through the question tool: two requirements from his findings of 2026-12-13 that no spec recorded (FR-035, FR-036), with acceptance scenarios 24 to 29 and success criteria SC-017 and SC-018; a `GLOSSARY.md` at the repository root; and the cap on the page size of the global post list kept (FR-018). Reading the code for them corrected a requirement already written: FR-022 had described the login model and not the route, whose request validation answers an unknown email and a wrong password with two different `400`s before the model runs. FR-022 now names that validation, and scenarios 9 and 10 state today's answers.
- **Validation results.** Content Quality: all four pass, the first and third under the readings above. Requirement Completeness: all pass except the marker item; there are 36 functional requirements, 18 success criteria, acceptance scenarios per story of 5, 7, 6, 10 and 29, and 21 edge cases. Feature Readiness: all four pass, the last under the reading above.
- **What the second validation pass changed.** A traceability check found six requirements named only inside the Requirements section (FR-002, FR-003, FR-007, FR-010, FR-020, FR-034), so a reader could not reach them from a story. Each story's closing tag now names its requirement range and its success criteria. Checked mechanically in the same pass: exactly three markers and no bare marker bracket, no duplicate requirement or criterion id, no unbalanced code span, and no template placeholder left. The same check after the additions of 2026-12-22 gave the same result: exactly three markers, FR-001 to FR-036 with no gap and no duplicate, SC-001 to SC-018, no unbalanced code span.
- **Decisions taken by default, listed for Step 3.** Under "Open for Step 3" in [spec.md](../spec.md) and under Assumptions: `O3` is settled by evidence from the client (FR-023); preview thumbnails stay behind unguessable names, the rule spec 012 decided (FR-029); all 45 dead guards are removed (FR-031); no dedicated database role for the test database; suspending the only super admin is not covered by the lockout rule; the user name takes the profile route's alphabet at registration and the minimum lengths stay as they are (FR-035); the other fields of the three user responses stay as they are (FR-036). Not covered, and undecided by him since 2026-12-13, so listed with them: the profile update asks for no current password when it changes the password or the email address. The cap on the page size of the global post list (FR-018) was such a default until Ahmad kept it on 2026-12-22.
- **Found while specifying, beyond the Evidence Base of the playbook.** Recorded in the last section of [spec.md](../spec.md). The one a constitution article depends on: `RefreshTokenModel.rotateToken` revokes the consumed token and issues its successor on two connections, so the rotation is not atomic (FR-012, FR-013; Article II). Found on 2026-12-22, both wider than the note they came from: three endpoints send whole user rows with the password hash to any signed-in user, not the one of the finding (FR-036); and the login route's request validation discloses whether an email is registered before the login model runs (FR-022).
- **Verification status of cited facts.** Every line citation in the spec was read on `main` at `b2ebcbe`, on 2026-12-21 and again on 2026-12-22 for what was added that day, the author's own reading for the security-relevant files and a check of each line reported by four read-only sweeps for the rest. Nothing was executed against a database or a server; the one thing executed was a measurement on the installed password library, alone, to settle a claim about it. The behaviors are otherwise established by reading, and reproducing them is the suite's job.
- **Step 3 (`/speckit-clarify`) completed on 2026-12-25.** Resolved all three `[NEEDS CLARIFICATION]` markers (`FR-008` DB triggers with `GREATEST(0, ...)` and deterministic lock ordering on `follows`; `FR-019` keep `posts.updated_at` as post `activity_at`; `FR-027` dedicated `uploadLimiter` at 10 req/min/user), added `FR-037`/`SC-019` (`current_password` required for `password`/`email` changes on `PUT /api/users/update/:user_id`), expanded `FR-020` (block assigning `banned` to the last active `super_admin` and exclude `banned` holders from active counts) and `FR-036` (omit `email` from `GET /api/users` and `GET /api/users/:user_name`), mapped `'image/gif': 'gif'` in `MIME_TO_EXT` (`FR-026`), and added `PostModel.update`/`delete` to `FR-012` (7 methods across 4 models). Spec 015 now has 37 FRs, 19 SCs, and 0 `[NEEDS CLARIFICATION]` markers.
- **Step 4b (`/speckit-reconcile`) completed on 2026-12-25.** Reconciled all 15 approved findings (G1–G15) across `spec.md`, `specs/011-shares-reposts/contracts/shares-api.md`, `AGENTS.md`, and the four checklist files. Verified and ticked all 102/102 items across `backend.md` (30/30), `api.md` (26/26), `security.md` (30/30), and `requirements.md` (16/16). Zero unaddressed gaps remain before Step 5 (`/speckit-plan`).
- **Scope is bounded** by "Scope Boundaries (Out of Scope)" and by FR-034.
