# Backend Requirements-Quality Checklist: Direct Messages

**Purpose**: Validate the *quality* of Spec 012's requirements (completeness, clarity, consistency, measurability, coverage) — "unit tests for the English," NOT implementation tests. Flags requirement gaps and constitution (Articles I–IX) alignment.
**Created**: 2026-07-04
**Feature**: [spec.md](../spec.md)
**Focus**: Self-msg prevention · content validation · soft delete · read receipts · conversation-list query · privacy · unread counts · pagination · blocking/muting · constitution compliance
**Depth**: Standard-to-thorough (pre-`/speckit.plan` gate)

## Requirement Completeness

- [x] CHK001 - Is there an explicit requirement that a user can ONLY read messages/conversations where they are the sender or recipient (read-access authorization)? [Gap, Security, Spec §FR-006, FR-008, FR-035]
- [x] CHK002 - Are all three payload elements — required text, optional single image, optional link preview — each covered by a distinct requirement? [Completeness, Spec §FR-001, FR-021, FR-023]
- [x] CHK003 - Is the account-deletion cascade specified for BOTH directions (deleted user as sender AND as recipient) via `ON DELETE SET NULL`? [Completeness, Spec §FR-029]
- [x] CHK004 - Are rate-limiting, idempotency, and transactional-integrity requirements all present on the send path? [Completeness, Spec §FR-015, FR-016, FR-032]
- [x] CHK005 - Are in-scope (V1) capabilities and deferred items explicitly enumerated to prevent scope drift? [Completeness, Spec §FR-019, §Deferred]

## Requirement Clarity

- [x] CHK006 - Is the self-messaging prevention rule specified with an explicit data-layer semantic that accounts for the nullable `sender_id`/`recipient_id` columns (a `sender_id <> recipient_id` CHECK passes when NULL — is that intended)? [Clarity, Ambiguity, Spec §FR-003, FR-029]
- [x] CHK007 - Is the content trimming/normalization behavior specified (trim-then-validate vs validate-raw; stored trimmed vs raw) and is the minimum length quantified beyond "non-empty"? [Clarity, Gap, Spec §FR-002]
- [x] CHK008 - Are the exact data-layer CHECK constraints for content (length ≤ 2000 inclusive, non-empty after trim) spelled out rather than only referenced as "enforced at the data layer"? [Clarity, Spec §FR-002, §Assumptions]
- [x] CHK009 - Is pagination ordering direction explicitly stated for BOTH the inbox (most-recent-first) and thread history (oldest-first)? [Clarity, Spec §FR-006, FR-008]
- [x] CHK010 - Is the "unordered participant pair" canonicalization defined unambiguously (so the pair has one conversation regardless of sender)? [Clarity, Spec §FR-005]

## Requirement Consistency

- [x] CHK011 - Is soft-delete scoping consistent across the conversation list, message history, AND unread-count requirements? [Consistency, Spec §FR-012, FR-014, FR-031]
- [x] CHK012 - Do read-receipt requirements (only the viewer's incoming messages are marked read) remain consistent inside the message-requests inbox flow? [Consistency, Gap, Spec §FR-011, FR-034]
- [x] CHK013 - Is the blocking requirement (FR-034) consistent with FR-020's "no hard-reject on the follower graph; non-mutual DMs are routed, not blocked"? [Consistency, Spec §FR-020, FR-034]
- [x] CHK014 - Are the constitution-article references in the spec's Assumptions consistent with the actual amended constitution (Articles I–IX, v1.3.0 incl. Article IX)? [Consistency, Spec §Assumptions]

## Acceptance Criteria / Measurability

- [x] CHK015 - Is the conversation-list query performance target quantified measurably (SC-008 says "responsive at scale" — can that be objectively verified)? [Measurability, Spec §SC-008]
- [x] CHK016 - Is the send-latency success criterion (SC-001 < 3s) stated to apply to ALL payload types (text, text+image, text+URL), including image upload? [Measurability, Spec §SC-001, SC-009]
- [x] CHK017 - Is the unread-count behavior specified as per-conversation (not global) and is that distinction testable? [Measurability, Spec §FR-007]

## Scenario Coverage

- [x] CHK018 - Are exception-flow requirements defined for every send-path rejection (self, non-existent recipient, blocked sender, oversized/empty content, invalid image)? [Coverage, Exception, Spec §FR-002..004, FR-022, FR-034]
- [x] CHK019 - Are recovery-flow requirements defined for link-preview fetch failure/timeout/SSRF-block (graceful degradation, no delivery failure)? [Coverage, Recovery, Spec §FR-027]
- [x] CHK020 - Are alternate-flow requirements defined for the message-requests accept/decline lifecycle (promote to main inbox, allow future DMs)? [Coverage, Alternate, Spec §FR-034]
- [x] CHK021 - Are concurrency scenarios specified (concurrent opens marking read exactly once; concurrent sends)? [Coverage, Spec §FR-011, FR-016]

## Edge Case Coverage

- [x] CHK022 - Is the edge case defined for a user soft-deleting ALL messages in a conversation on their side (the conversation disappears from their inbox)? [Edge Case, Spec §Edge Cases]
- [x] CHK023 - Is the edge case defined for read-receipts interacting with soft delete (deleting a message unread does NOT mark it read)? [Edge Case, Spec §Edge Cases]
- [x] CHK024 - Are content-length boundary values specified inclusively (exactly 2000 accepted, 2001 rejected)? [Edge Case, Spec §FR-002]
- [x] CHK025 - Is the edge case defined for a revoked block (new DMs resume; prior history and requests-inbox state preserved)? [Edge Case, Spec §Edge Cases]

## Non-Functional: Security & Privacy

- [x] CHK026 - Is an SSRF-protection requirement present and aligned to Constitution Article IX (private/internal/cloud-metadata ranges, redirect re-validation, timeouts, scheme/port allow-list)? [NFR-Security, Spec §FR-024]
- [x] CHK027 - Is a per-user read-privacy requirement present (a user cannot read another user's conversations)? [NFR-Security, Gap, Spec §FR-006, FR-008, FR-035]
- [x] CHK028 - Are image/attachment safety requirements aligned to Constitution Article VII (magic-byte MIME allow-list, 5 MB cap, path safety, non-enumerable storage)? [NFR-Security, Spec §FR-022, FR-025, FR-033]
- [x] CHK029 - Is the rate-limiting requirement quantified or explicitly sourced from the shared content-creation tier? [NFR-Security, Spec §FR-015]
- [x] CHK030 - Are cursor-pagination requirements aligned to Constitution Article VIII (keyset pagination, no `COUNT(*)` for list size)? [NFR-Performance, Spec §FR-009]

## Constitution Compliance (Articles I–IX)

- [x] CHK031 - Is a parameterized-query requirement (Article II) referenced for this feature, or only relied on project-wide? [Gap, Spec §Assumptions]
- [x] CHK032 - Is migration-first delivery (Article IV) explicitly required for the `messages`, `blocks`, and `link_previews` schema? [Assumption, Spec §Assumptions]
- [x] CHK033 - Are the transactional-integrity (Art IV), REST-envelope (Art V), and rate-limit (Art VI) requirements each backed by a DM-specific FR? [Traceability, Spec §FR-016, FR-017, FR-015]
- [x] CHK034 - Are file-upload (Art VII) and cursor-pagination (Art VIII) requirements each backed by DM-specific FRs? [Traceability, Spec §FR-022, FR-009]
- [x] CHK035 - Is the new outbound-request/SSRF principle (Art IX) both ratified in the constitution (v1.3.0) AND referenced by a DM requirement? [Traceability, Spec §FR-024, §Assumptions]

## Ambiguities & Flagged Gaps

- [x] CHK036 - Is block symmetry specified — can the blocker still DM the blocked user, and is the block silent or visible to the blocked user? [Ambiguity, Gap, Spec §FR-034]
- [x] CHK037 - Is it specified whether message-request (non-mutual) messages contribute to the recipient's unread counts? [Gap, Spec §FR-007, FR-034]
- [x] CHK038 - Is a global unread-total requirement intentionally omitted, or missing (only per-conversation is specified)? [Gap, Spec §FR-007]
- [x] CHK039 - Is the behavior specified when BOTH parties soft-delete a message (row retained forever vs cleanup), given physical deletion is out of scope? [Ambiguity, Gap, Spec §FR-012]
- [x] CHK040 - Is the response contract for the send endpoint fully specified (created Message shape incl. image + link_preview fields) for all payload types? [Gap, Spec §FR-001]

## Notes

- This checklist tests REQUIREMENT QUALITY, not implementation correctness — every item asks "is X clearly/completely specified?", never "does X work?".
- Items marked **[Gap]** identify requirements that are missing or underspecified and should be resolved in `/speckit.clarify` (round 2) or captured in `/speckit.plan` before implementation.
- Highest-priority gaps to resolve before planning: **CHK001/CHK027** (read-access authorization/privacy — security), **CHK036** (block symmetry — UX + abuse), **CHK006** (self-msg CHECK vs nullable FKs — data integrity), **CHK037** (request-inbox unread accounting).
- **Status (40/40 passed)**: All previously flagged gaps were resolved in [spec.md](../spec.md) (`FR-001`–`FR-003`, `FR-005`, `FR-007`, `FR-011`–`FR-012`, `FR-023`, `FR-029`, `FR-034`, `FR-035`, `SC-001`, `SC-008`, and `Assumptions`/`Deferred`), ready for `/speckit.plan`.
