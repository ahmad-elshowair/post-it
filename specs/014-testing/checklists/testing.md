# Testing Requirements-Quality Checklist: Server Automated Test Framework & Coverage Backfill

**Purpose**: Validate the *quality* of Spec 014's requirements (completeness, clarity, consistency, measurability, coverage) — "unit tests for the English," NOT implementation tests. Flags requirement gaps before `/speckit.plan`.
**Created**: 2026-12-11
**Feature**: [spec.md](../spec.md)
**Focus**: Runner choice · database isolation and dev-DB safety · three test layers · no mocked database driver · coverage targets · cache, rate limiter and idempotency · parallelism · CI readiness · prioritized coverage scope · constitution compliance
**Depth**: Standard-to-thorough (pre-`/speckit.plan` gate; re-audited in Step 4b)

**Ownership**: reviewer-owned. `[x]` means the reviewer judged the requirement well written; it does not mean any work is done. Every item was left `[ ]` when this checklist was written; each was checked in Step 4b on 2026-12-12, after the gap it flagged was fixed in the spec. `$speckit-implement` reads checklist state and never changes the markers.

## Requirement Completeness

- [x] CHK001 - Is the runner decision written as a requirement with its rationale, is Playwright limited to client browser end-to-end tests and placed out of scope (including its API `request` mode for server tests), and is the tooling marked as a fixed input the plan does not reopen? [Completeness, Spec §FR-001, Assumptions]
- [x] CHK002 - Are all named alternatives to the runner (Jest, Mocha, `node:test`) rejected with a reason or acknowledged, so the choice is justified against each of them? [Completeness, Spec §FR-001]
- [x] CHK003 - Are the three test layers (pure unit, model integration, API) defined by what each may touch, and does every requirement that names tests say which layer it belongs to? [Completeness, Consistency, Spec §Key Entities, FR-011, FR-018–FR-034]
- [x] CHK004 - Is the rejection of a mocked database driver in model tests written as an explicit requirement with its rationale? [Completeness, Spec §FR-018]
- [x] CHK005 - Is the cache strategy complete and singular: rate limiters off in test mode, the idempotency store replaced by an in-process fake (how it is loaded, what it must mimic, how a test makes it unavailable), and the branches that must still be tested? [Completeness, Spec §FR-029, FR-032, FR-033]
- [x] CHK006 - Is isolation required for every kind of state a test touches, not only database rows (cache keys, uploaded files, temporary directories, timers, background jobs)? [Completeness, Spec §FR-014]
- [x] CHK007 - Is the ban on skipped, todo and focused tests stated as a condition of the gate, and is a flaky test defined as one that is never retried? [Completeness, Spec §FR-002, FR-005, FR-039]
- [x] CHK008 - Are the implemented features that get no tests in the initial coverage (login, registration and token refresh; follows; comments; reports and moderation; roles and the audit log) named as not yet covered? [Completeness, Spec §FR-044, FR-037, FR-019–FR-034, SC-007]
- [x] CHK009 - Are the constitution controls this suite does not exercise named as such: upload path safety, and the rate limiter's fail-open behavior when its store is down? [Completeness, Security, Spec §Scope Boundaries, FR-029, FR-031, FR-034]

## Requirement Clarity

- [x] CHK010 - Is the dev-DB safety guard specified as testable behavior (trigger `NODE_ENV=test`, rule: database name ends in `_test`, result on failure: throw before connecting, behavior outside test mode: unchanged), and does the guarantee cover migrations and the test command's own preparation step? [Clarity, Coverage, Spec §FR-007, FR-008, FR-009]
- [x] CHK011 - Is it specified who sets `NODE_ENV=test` for a run, so a shell without it cannot point the suite and its reset step at the development database? [Security, Coverage, Spec §FR-007, FR-009, FR-012]
- [x] CHK012 - Are the coverage targets quantified per layer with the unit of measurement stated (statements, branches, lines, or a combination) and with the code each threshold covers (is code outside the three named layers included or excluded)? [Completeness, Clarity, Spec §FR-037, FR-004, FR-038]
- [x] CHK013 - Is it stated which command enforces the thresholds, whether the merge-gate command collects coverage itself, and that a value exactly on a threshold passes? [Clarity, Spec §FR-004, Edge Cases]
- [x] CHK014 - Is the parallelism rule stated in terms of shared state (which tests may run in parallel and which must not) rather than as a configuration flag? [Clarity, Spec §FR-016]
- [x] CHK015 - Is the single allowed production behavior change named exactly: its endpoints, its rejection criteria, the cases that must keep working, that it needs no schema change and that it uses the standardized error envelope? [Clarity, Conflict, Spec §FR-042, FR-043c]

## Requirement Consistency

- [x] CHK016 - Is faking the idempotency store reconciled with forbidding a mocked database driver, so the two strategies do not read as a contradiction? [Consistency, Spec §FR-018, FR-033]
- [x] CHK017 - Does the spec state that the constitution's server-testing deferral is already lifted (constitution v1.4.0), that this spec is what makes that gate pass without changing it, and that client tests remain deferred? [Consistency, Spec §Assumptions, FR-002, Scope Boundaries]
- [x] CHK018 - Is the effect of test mode on production behavior bounded and stated (the guard and the disabled limiters apply only under `NODE_ENV=test`)? [Consistency, Security, Spec §FR-007, FR-029]
- [x] CHK019 - Is each constitution article the test work touches mapped to the requirement that honors it, including V (standard envelope) and VII (upload validation)? The adherence note names I, II, IV, VI, VIII and IX. [Traceability, Spec §Assumptions, Scope Boundaries]

## Acceptance Criteria Quality

- [x] CHK020 - Does every user story have an independent test and pass-or-fail acceptance scenarios, and are the success criteria expressed as counts or percentages that can be measured in one run? [Measurability, Spec §User Stories, SC-001–SC-009]
- [x] CHK021 - Are the counter and trigger tests given concrete expected numbers (100 concurrent shares end at exactly 100; unshares return to exactly 0 and never below), and are the error-mapping cases enumerated by SQLSTATE code and expected status, including the unmapped fallback? [Measurability, Spec §FR-020, FR-034]
- [x] CHK022 - Is the mechanism that proves the suite catches real regressions specified as a sample of deliberately introduced faults in the high-risk areas? [Measurability, Spec §SC-008]
- [x] CHK023 - Is a time budget for the full run and for the unit layer quantified, with the machine it refers to? [Measurability, Spec §FR-036, SC-005, Assumptions]

## Scenario Coverage

- [x] CHK024 - Is each priority area (triggers, counters, unified feed, `ON CONFLICT` idempotency, error mapping, Direct Messages) tied to at least one requirement that demands a test, with the Direct Message parts enumerated to the level a test can be named for each, and are the tasks deferred by specs 011 and 012 each closed by a test or recorded as a known gap? [Traceability, Coverage, Spec §FR-019–FR-025, FR-034, FR-041, SC-007]
- [x] CHK025 - Is a priority order between the coverage areas stated, so the plan can deliver the highest-risk tests first? [Completeness, Spec §FR-045, User Story 3, SC-007]
- [x] CHK026 - Is the fail-closed rule complete: a failing test, an aborted run, zero tests executed, and a run that cannot start each give a non-zero exit? [Coverage, Spec §FR-002, FR-009]
- [x] CHK027 - Are API tests required to go through the real middleware chain (authentication, CSRF, validation, idempotency, error handler) with no bypass and no stubbed authentication? [Coverage, Security, Spec §FR-028]
- [x] CHK028 - Are tests that deliberately create concurrency (100 parallel shares, concurrent toggles) told apart from accidental concurrency, with a bound on it? [Coverage, Spec §FR-020, FR-022, Edge Cases]
- [x] CHK029 - Is the boundary with CI explicit: what this spec delivers (one command, one exit code) and what it does not (pipeline configuration, services)? [Coverage, Spec §Scope Boundaries]

## Edge Case Coverage

- [x] CHK030 - Is the fail-closed behavior for a missing, unreachable or not-fully-migrated test database specified with its exit code and a message naming the fix, and is it stated that the suite never falls back to the developer's settings when the test environment file is missing or the developer's `.env` is present? [Edge Case, Spec §FR-009, FR-010, Edge Cases]
- [x] CHK031 - Is the effect of the reset on reference data seeded by migrations (roles and permissions) specified, so tests that depend on it stay order-independent? [Edge Case, Spec §FR-013]
- [x] CHK032 - Are cursor edge cases specified for both cursor families (timestamp ties, microsecond precision, malformed input), including the new `400` for a malformed activity cursor with absent and empty cursors still accepted? [Edge Case, Spec §FR-021, FR-023, FR-034, FR-043c, Observed behaviors O5]

## Non-Functional Requirements

- [x] CHK033 - Is the suite's determinism specified for the clock, random fixture values and time zones (explicit timestamps, both time zones fixed to UTC, no assertions on generated values)? [Non-Functional, Spec §FR-017, FR-035, FR-043a]
- [x] CHK034 - Is it specified that a run always ends on its own (every connection, socket, file handle and timer closed) and never relies on a forced process exit? [Non-Functional, Spec §FR-003]
- [x] CHK035 - Is it specified that tests make no real outbound network requests, and that SSRF-guard tests touch no real internal or external target? [Non-Functional, Security, Spec §FR-015, FR-034]
- [x] CHK036 - Is it required that test code meets the production standards (TypeScript strict, no `any`, lint, formatting, type-check) and that every test query is parameterized? [Non-Functional, Security, Spec §FR-039]

## Dependencies & Assumptions

- [x] CHK037 - Are the suite's external dependencies stated (a local PostgreSQL built from the committed migrations, and nothing else: no running cache, no Docker), and is a per-worker or containerized test database recorded as out of scope with a reason? [Dependency, Spec §Assumptions, FR-033, Scope Boundaries]
- [x] CHK038 - Is each assumption the plan may rely on marked as decided or still open (CSRF kept on, time budgets, example environment file, migrations not applied silently), and is the baseline the tests pin stated? [Assumption, Dependency, Spec §Assumptions]

## Ambiguities & Conflicts

- [x] CHK039 - Is each known hazard given one unambiguous decision (fix or pin) with the resulting requirement stated, no "decided later" wording left, and a clearly named test required for each pinned hazard so the current behavior is recorded and never asserted as correct? [Ambiguity, Spec §FR-043, Key Entities, Clarifications]
- [x] CHK040 - Are the six observed behaviors (O1–O6) each recorded with their effect on the tests and an explicit decision to defer them, and do the tests follow the implemented responses where the contract document disagrees? [Ambiguity, Consistency, Spec §Observed Behaviors, Assumptions]

## Notes

- This checklist tests REQUIREMENT QUALITY, not implementation correctness. Every item asks "is X clearly, completely and measurably specified?", never "does X work?".
- **Closed in Step 4b (2026-12-12).** Six items were marked as gaps when this checklist was written, because the requirement they ask about was missing from [spec.md](../spec.md). All six were added to the spec, none was waived, and every item was then re-verified against the updated spec:
  - **CHK011** (highest impact): FR-007 now makes the command set `NODE_ENV=test` itself and makes the reset step re-check the `_test` suffix. The audit showed why it matters: `server/.env` defines `NODE_ENV`, so a shell without it would have left the suite in `development`.
  - **CHK008**: FR-044 names the implemented features that get no tests, so the baseline can no longer be read as complete.
  - **CHK009**: Scope Boundaries lists the constitution controls the suite does not exercise, and FR-034 adds unit tests for the upload validators (folder allow-list and magic bytes).
  - **CHK012**: FR-037 states the unit (lines, statements, functions and branches) and the exact files each threshold covers. Over whole directories the targets were unreachable: by line count the tested files were 24% of controllers, at most 51% of models and 48% of utilities.
  - **CHK002**: FR-001 rejects Jest, `node:test`, Mocha and Playwright, each with its reason.
  - **CHK025**: FR-045 gives the risk order between coverage areas.
- **Eight more items failed the audit and were fixed the same way:** CHK001 (FR-001 names Playwright's `request` fixture), CHK003 (every test-bearing requirement now names its layer, FR-011's safety tests are a fourth kind, and the commentary normalization case moved from FR-019 to FR-030), CHK007 (the ban on skipped, todo and focused tests is a gate condition in FR-002 and FR-039), CHK016 (FR-033 reconciles the Redis fake with FR-018), CHK019 (the adherence note maps Articles V and VII), CHK020 (SC-002 and SC-004 name a run count), CHK032 (microsecond precision is required of the Direct Message cursor only; the millisecond feed cursor is recorded as O5), CHK039 (the pin test for hazard (a) is the one exception to UTC).
- **Step 7 remediation (2026-12-12).** CHK040 asked about four behaviors (O1–O4); the spec has recorded six since Step 4b added O5 and O6. The item's wording was corrected and its tick re-checked against the spec's "Known Hazards and Observed Behaviors". Nothing else in this file changed in that step: the Step 7 audit edited no requirement, so no other tick was re-verified.
- The ten focus areas of the Step 4 prompt map to these items: runner choice CHK001–CHK002 · database isolation and dev-DB safety CHK010–CHK011, CHK030 · three layers CHK003, CHK027 · no mocked driver CHK004, CHK016 · coverage targets CHK012–CHK013, CHK021–CHK023 · cache, rate limiter and idempotency CHK005, CHK009, CHK016 · parallelism CHK014, CHK028 · CI readiness CHK007, CHK026, CHK029, CHK034 · coverage scope CHK008, CHK024–CHK025 · constitution CHK009, CHK017–CHK019, CHK036.
- [requirements.md](./requirements.md) in this folder is the separate spec-quality checklist maintained by `/speckit.specify` and `/speckit.clarify`. It is 16/16; its Notes were refreshed in the same reconciliation. No item in either file is waived, so the gate for `/speckit.plan` is met with 40 of 40 and 16 of 16 items checked.
