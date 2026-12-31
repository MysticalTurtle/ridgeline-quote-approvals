# PRD: Ridgeline Quote Approvals

Build a service that takes AI-generated draft quotes, prices them, checks stock, and sends each one to the right person at once. A person still approves every quote, and every action is recorded.

**Status:** built and tested locally on the 10 samples. Decisions are in [section 9](#9-decisions).

## 1. Problem and goal

About 400 RFQs arrive each week, and about 30% of quotes wait 4 to 6 hours for a regional manager to approve a discount. The wait is the problem, not typing or AI work.

| Goal | How this service contributes |
|---|---|
| Shorter wait | Routes immediately, skips approvers who are out, and shows the approver everything needed to decide |
| No wrong approvals | Routes on the *effective* discount against list price, not the discount written on the draft |
| Full accountability | Append-only record of who did what, when, with before and after values |

**Success metric:** time from draft received to final approval (median and p90), split by approval tier.

### Out of scope

- Writing to SAP or to the reporting database
- Sending quotes to customers
- Extracting quotes from RFQs (another team owns this)
- A production user interface. A simple demo page is included

## 2. The decision that matters most

**Route on effective discount: `1 - net total / total at list price`.** Contract prices are already below list, so the proposed discount understates what Ridgeline gives away. Two of the ten samples would go to the wrong person otherwise:

| Draft | Proposed | Effective | Wrong route | Right route |
|---|---|---|---|---|
| DQ-24103 | 22% | 26.22% | Regional manager | VP of Sales |
| DQ-24107 | 12% | 15.38% | Specialist only | Regional manager |

## 3. Users

| Role | Can do |
|---|---|
| Quote specialist (S01-S03) | List quotes, resolve flags, sign off or reject |
| Regional manager (U01-U03) | Approve or reject quotes routed to them |
| Sales operations director (U04) | Same, as backup for the regional managers |
| VP of Sales (U05) | Same, for discounts over 25%, and as backup for U04 |

## 4. Flow

```mermaid
stateDiagram-v2
    [*] --> duplicate: same RFQ and lines within 24 h
    [*] --> pending_specialist: priced, stock checked, routed
    pending_specialist --> rejected: specialist rejects
    pending_specialist --> approved: sign-off, no approver needed
    pending_specialist --> pending_approver: sign-off, approver needed
    pending_approver --> approved: approver approves
    pending_approver --> rejected: approver rejects
```

The approver's decision is final (D1). `approved` means ready to send; this service never sends.

## 5. Requirements

### 5.1 Pricing

| ID | Requirement |
|---|---|
| P1 | Use the contract price when `valid_from <= today <= valid_to`; otherwise use list price |
| P2 | If a contract price exists but has expired, use list price and flag the line |
| P3 | Apply `proposed_discount_pct` on top of the line price |
| P4 | Use decimal arithmetic. Round only for output (half up, 2 decimals) and compare thresholds on unrounded values |
| P5 | Flag the whole quote when the reporting export is older than 36 hours |
| P6 | A part or customer missing from the reporting data is never guessed: flag it and hold the quote for the specialist |

### 5.2 Stock

| ID | Requirement |
|---|---|
| S1 | Read stock through the API only, using the batch endpoint (max 50 parts per call) |
| S2 | Retry on timeout, network error, 429 and 5xx, with exponential backoff and jitter. Honor `retry_after_seconds` |
| S3 | After the last attempt, flag the quote "stock unavailable after retries" and continue. Never block or guess |
| S4 | Flag a line when the part is out of stock in all warehouses or not found in the API |
| S5 | Flag a line when its reading is older than 24 hours |
| S6 | Flag a line when total stock covers the quantity but no single warehouse does: it needs a split shipment |
| S7 | Flag a line when there is some stock, but less than the quantity |

S6 and S7 go beyond the written policy. Like all flags, they inform the specialist and never change the approver.

### 5.3 Approval routing

The first matching rule wins, from strictest to least strict.

| Order | Condition | Approver |
|---|---|---|
| 1 | Effective discount over 25% | VP of Sales |
| 2 | Effective discount over 15%, or net total of $25,000 or more | Regional manager for the customer's region |
| 3 | Everything else | Specialist only |

| ID | Requirement |
|---|---|
| R1 | Thresholds, roles and time limits live in `config/approval-rules.json`, validated at startup. Invalid rules stop the service |
| R2 | If the approver is out today (dates inclusive, Central time), use the backup, and follow the chain if the backup is out too |
| R3 | If nobody in the chain is available, hold the quote visibly as unroutable. Never auto-approve |
| R4 | Resolve the approver again at specialist sign-off, because availability can change after intake |
| R5 | Lines with confidence below 0.85 are flagged. Every quote goes to a specialist before any approver |
| R6 | Store the rules version used with each routing decision |
| R7 | If the approver goes out while a quote is waiting for them, move it to the backup and audit the change |

### 5.4 Review API

| Endpoint | Purpose |
|---|---|
| `POST /v1/drafts` | Take in drafts, then price, check and route them |
| `GET /v1/quotes` | List quotes, filtered by status or approver |
| `GET /v1/quotes/:id` | Quote detail with lines, flags and routing reason |
| `POST /v1/quotes/:id/approve` | Specialist sign-off or approver approval, depending on state |
| `POST /v1/quotes/:id/reject` | Reject, with a required reason |
| `GET /v1/quotes/:id/audit` | History of the quote |
| `GET /v1/users` | People the demo page can act as |
| `GET /health` | Service status and age of the pricing data |
| `PATCH /v1/quotes/:id` | **Stub**, returns 501 |

- The `X-User-Id` header identifies the user. Unknown user: 401. Wrong role or not the routed approver: 403. Action not valid in the current state: 409.
- Only the user ID `extraction-service` can send drafts.
- A specialist must acknowledge open flags to sign off.
- A specialist cannot sign off a quote they prepared (`prepared_by`): 403 (D2).
- A quote waiting longer than `overdue_after_minutes` is listed as overdue and stays with the same approver (D4). The starting value of 120 minutes is an assumption.

### 5.5 Audit

Record who, what, when, status before and after, and before/after values of changed fields. Each entry is written in the same transaction as the change. Database triggers reject updates and deletes on the audit table. Automated steps use the actor `system`.

### 5.6 Duplicates

A draft with the same `rfq_id` and the same lines as one received in the last 24 hours is a duplicate. "Same lines" compares part number, quantity and unit, ignoring line order, description and confidence. The duplicate is stored and audited, but never creates an approval request.

This applies whatever the status of the original, including rejected (D3). `duplicate_of` always points to the original, and the 24 hours count from the original, not from later copies.

## 6. Expected results for the samples

Calculated from the data pack with the clock at 2026-10-12 09:30 Central. These become the acceptance test for `outputs/routing_results.json`.

| Draft | Status | Net total | Effective % | Approver | Flags |
|---|---|---|---|---|---|
| DQ-24101 | specialist_only | 435.23 | 8.00 | - | Line 1 split shipment |
| DQ-24102 | approver_required | 132.46 | 18.00 | U01 | - |
| DQ-24103 | approver_required | 728.80 | 26.22 | U05 | Line 3 not found in stock API |
| DQ-24104 | approver_required | 2191.00 | 30.00 | U05 | Line 1 stale stock |
| DQ-24105 | specialist_only | 471.20 | 5.00 | - | Line 1 split shipment, line 3 confidence 0.62 |
| DQ-24106 | approver_required | 47652.00 | 5.00 | U04 (U02 is out) | Lines 1, 2 and 3 split shipment |
| DQ-24107 | approver_required | 456.54 | 15.38 | U01 | Line 1 expired contract price |
| DQ-24108 | specialist_only | 1517.40 | 10.00 | - | Line 1 out of stock |
| DQ-24109 | approver_required | 1409.86 | 18.36 | U04 (U02 is out) | Line 3 confidence 0.79, line 6 stale stock |
| DQ-24110 | duplicate | null | null | - | Duplicate of DQ-24102 |

## 7. Edge cases found in the data

| Case | Handling |
|---|---|
| The export is 31.5 hours old, so it missed Monday's 02:00 refresh but is under the 36-hour limit | No quote flag. Report the age and the missed refresh in `/health` |
| Rounding each line first turns DQ-24102's exact 18% into 18.0017%. At exactly 15% this would wrongly add a manager | Compare unrounded values (P4) |
| DQ-24106 needs 40 motors; the total is 44, but no single warehouse has 40. In all, five lines have this problem, across DQ-24101, DQ-24105 and DQ-24106 | Flag each line as a split shipment (S6, D5) |
| The requested quantity exceeds total stock (not in the samples) | Flag as insufficient stock (S7) |
| Removing DQ-24103 line 3 would raise the effective discount from 26.22% to about 28% | Any edit reprices, reroutes and cancels earlier approvals |
| The VP has no backup | Hold as unroutable when the VP is out (R3) |
| The policy does not say what values a duplicate reports | Use `null` for net total, discount and approver. Assumption |

## 8. Technical approach

See [ARCHITECTURE.md](ARCHITECTURE.md) for the local and production diagrams.

**Stack:** Node 24, TypeScript, Express 5, SQLite through the built-in `node:sqlite` (no native dependency), Zod for validation, decimal.js for money, Vitest for tests.

| Layer | Contents |
|---|---|
| `src/domain` | Pricing, routing, duplicate and state-transition rules. No I/O and no system clock |
| `src/application` | Use cases: process drafts, approve, reject, list |
| `src/infrastructure` | SQLite, reporting CSV reader, stock API client, clock |
| `src/web` | Express routes, user check, error-to-status mapping |

The clock is configurable, so samples run at the policy's assumed time.

### Stubs

| Stub | Production version |
|---|---|
| Editing a quote | New quote version, repriced and rerouted, with earlier approvals cancelled |
| `X-User-Id` header | Company single sign-on with roles from the identity provider |
| Mock stock API | Ridgeline's API over a private connection |
| Reporting CSV files | Read-only connection to the reporting database |
| Notifications | Slack messages to specialists and approvers |

Double approval is prevented in the build, not stubbed: a status change only succeeds if the quote is still in the expected state.

## 9. Decisions

Decided on 2026-12-31.

| # | Question | Decision | Consequence |
|---|---|---|---|
| D1 | Policy says the specialist gives "final approval", but also that approvers act "after specialist review". Who acts last? | The specialist reviews first; the approver's decision is final | No third wait. Confirm the reading with Ridgeline |
| D2 | Can a specialist sign off a quote they prepared? | No, another specialist must | Stricter than the written policy; two people see every quote |
| D3 | Is a resubmission a duplicate if the original was rejected? | Yes, as the policy is written | An otherwise identical resubmission with a new discount is not processed if it arrives within 24 hours of the original. Show the original's status next to the duplicate so it isn't overlooked |
| D4 | What if an approver is in the office but does not respond? | Show the quote as overdue; do not reassign | Stays within policy. Automatic reassignment is a proposal for Ridgeline |
| D5 | Flag a line that no single warehouse can fill, even if total stock is enough? | Yes | Adds flags to three sample drafts; no approver changes |

## 10. Progress checklist

### Setup
- [x] Project skeleton
- [x] AI chat logging
- [x] PRD drafted
- [x] Open questions answered
- [x] Architecture document drafted

### Part 1: Plan (3 min)
- [ ] Record what is built, what is stubbed, and why, before writing code

### Part 2: Service (30 min)
- [x] Configurable approval rules
- [x] Contract and list pricing, with expired-contract flag
- [x] Stock check through the API
- [x] Routing by tier, region and backup
- [x] Specialist-first handling of flagged lines
- [x] List, approve and reject endpoints
- [x] Audit log
- [x] Edit stub in the API
- [ ] Explain on the recording how an edit reprices and reroutes
- [x] Demo page

### Part 3: Reliability (10 min)
- [x] Stock API timeout, retry and backoff
- [x] "Stock unavailable" shown after retries run out
- [x] Stale stock and stale reporting data handled
- [x] Split-shipment and insufficient-stock flags
- [x] Duplicate detection
- [x] Double-approval protection
- [x] Role check, including no self sign-off
- [x] Overdue quotes visible
- [x] Tests: specialist, regional manager and VP tiers
- [x] Tests: backup approver and duplicate
- [x] Tests: exact 15%, 25% and $25,000 boundaries

### Part 4: Production (8 min)
- [x] Production diagram from ARCHITECTURE.md added to the README
- [ ] Monitoring, including draft-to-approval time
- [ ] Rule changes without a code release
- [ ] Plan for two more weeks

### Part 5: Demo (5 min)
- [ ] Process all 10 samples
- [ ] Show specialist-only, manager and VP quotes
- [ ] Explain the decision that matters most

### Deliverables
- [x] `outputs/routing_results.json`: 10 objects, in draft order, matching section 6
- [x] Tests pass with the command given in the README
- [x] `README.md` with the exact required headings, in order
- [x] Repository linked in the README
- [ ] Repository pushed and confirmed public
- [ ] `.chat-history/` committed, with no secrets
- [ ] `.env.example` with the variable names from the README and no values

### Submission
- [ ] Every stub explained in the recording
- [ ] Final work committed and pushed
- [ ] `ridgeline-quote-approvals.zip` includes `.chat-history/` and `.env.example`, and excludes `.env`
- [ ] MP4 on Google Drive with a public link
- [ ] Form submitted with the video link and zip
