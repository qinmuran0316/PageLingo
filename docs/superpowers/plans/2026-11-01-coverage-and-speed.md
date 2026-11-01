# PageLingo Coverage and Speed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the four approved coverage, speed and stability improvements in v0.11.0.

**Architecture:** Extend the existing single-file pipeline. All accessible content roots share batching, cancellation, deduplication and atomic render rounds; settings use field-level merging against the last local snapshot.

**Tech Stack:** JavaScript userscript, GM storage/request APIs, Node.js tests and Playwright/Edge.

**Spec:** `docs/superpowers/specs/2026-11-01-coverage-and-speed-design.md`

## Global Constraints

- Keep one installable `.user.js` file and the existing free providers.
- Preserve adaptive scope, protected inputs/code, cancellation and unified rendering.
- No closed Shadow DOM, cross-origin frames, PDF or OCR in this release.

## Review Focus

- Concurrent tabs editing distinct fields or website rules must retain both changes.
- Unmarked Han text must not silently suppress Traditional Chinese conversion.
- Retrying one segment must bypass its cache without restarting other segments.
- Excluded/hidden outer components must protect nested content roots as well.
- Removed/reloaded frames must release their old targets, listeners and observers.

### Task 1: Settings, cache and request filtering

**Files:** `edge-translator.user.js`, `tests/browser.cjs`, `tests/translation.cjs`.
**Interfaces:** `saveSettings()` merges changed fields; `setupStorageSync()` applies remote updates; existing cache and `isWorthTranslating(text, el)` keep their public interfaces.

- [x] Add failing tests for stale-tab writes, remote changes, sequential cache merging, numeric filtering and marked Simplified Chinese filtering.
- [x] Run focused tests and confirm old behavior fails at the intended assertions.
- [x] Implement field-level settings merging, optional GM change listeners, bounded cache merging and conservative text filtering.
- [x] Run focused tests and the complete suite; record evidence and commit. 101/101 passed.

### Task 2: Segment retry and visible-content rescan

**Files:** `edge-translator.user.js`, `tests/translation.cjs`.
**Interfaces:** `retryElement(el)` replaces just one target and invalidates its cache entries; `rescanVisible()` starts translation when needed or rescans eligible content; picker uses composed event targets.

- [x] Add failing tests for retrying a completed paragraph, preserving unrelated translations, protected targets and rescanning missed visible content.
- [x] Run focused tests and confirm failure; add picker controls and Esc cancellation, implement shared-queue retry and rescan.
- [x] Run focused tests and the complete suite; record evidence and commit. 104/104 passed before content-root work; integrated in Task 3 commit.

### Task 3: Accessible content roots

**Files:** `edge-translator.user.js`, `tests/translation.cjs`, `tests/browser.cjs`.
**Interfaces:** A session content-root registry supplies scan roots, mutation targets and injected styles; root registration/disposal belongs to start/restart/stop lifecycle.

- [x] Add failing tests for open components, same-origin frames, batching, dynamic content, restoration, host exclusions and iframe removal/reload.
- [x] Verify failures; extend scanning, cross-boundary guards, style injection, mutation observation and lifecycle cleanup.
- [x] Verify viewport constraints, stop during a nested request and original interactions; preserve the existing source-edit checks.
- [x] Run the complete suite; record evidence and commit. 116/116 passed, with additional nested-prose and language-metadata RED→GREEN cases.

### Task 4: Release and independent review

**Files:** script metadata, package files, README.md, REVIEW.md, tests/README.md.

- [x] Sync version 0.11.0 and accurate bilingual feature/limitation documentation.
- [x] Run complete suite, syntax, diff checks and the existing batch benchmark. Final 121/121 pass; three alternating benchmark rounds retain one Microsoft request for 120 paragraphs and comparable batch timing.
- [x] Obtain one independent whole-change review, resolve substantive findings with reproducing tests and fresh validation. Four P2 findings resolved; five additional RED→GREEN cases cover input drafts, slots and late roots, including hidden native hosts.
- [x] Integrate the verified work into the user checkout and report exact results. Fast-forwarded `main` to the tested source commit `ce8ad8a`; syntax/diff checks pass in the user checkout. Final suite and benchmark logs are preserved locally under `tests/results/2026-11-01-v0.11.0/`.
