---
name: pr-review-preview-core
description: 'Command: /pr-review-preview-core — Review changes in packages/metadata-preview-core (or a given PR) for architectural, design, and security issues specific to the preview engine. Use when the user asks to review a PR touching preview-core, checks the correctness of an orchestrator/step/plugin change, or asks for a design/security review of the host-agnostic SDK. Accepts an optional PR number/URL or a base ref (defaults to `origin/main`).'
---

# /pr-review-preview-core — Architectural, Design & Security Review for preview-core

**When this skill activates, start your response with:**

> `/pr-review-preview-core` — Reviewing preview-core changes for architectural, design, and security issues...

Then execute the workflow below. Do **not** modify code. This is a read-only review — output findings only.

## Scope

This skill reviews changes under [packages/metadata-preview-core/](packages/metadata-preview-core/). Ignore findings that are purely outside this package unless they affect the SDK's contract (e.g. host code that relies on a changed contract).

Key subsystems to keep in mind while reading a diff:

- **SDK surface** ([src/sdk/](packages/metadata-preview-core/src/sdk/)) — `IPreviewStorage`, `IProjectFiles`, `IUIService`, `ILogger`, `PreviewContext`, `PreviewOrgRecord`, `PreviewPlugin`, `PreviewResult`, `PreviewOrgError` hierarchy. This is the **public contract** hosts (VS Code, server) depend on.
- **Engine** ([src/engine/PreviewEngine.ts](packages/metadata-preview-core/src/engine/PreviewEngine.ts)) — the facade. Owns error→result mapping (`toFailedResult`), stage progress emission, plugin selection.
- **Runtime orchestrator** ([src/runtime/orchestrator/](packages/metadata-preview-core/src/runtime/orchestrator/)) — `PreviewOrchestrator`, `StagePlanner`, `SetupStepRegistry`, and the setup steps (`getOrCreateOrg`, `deployMetadata`, `assignPermissions`). These are **internal** — not part of the public surface.
- **Runtime services** ([src/runtime/](packages/metadata-preview-core/src/runtime/)) — `OrgManager`, `PluginManager`, `pathMatcher`, `utils/orgUtilsImpl`.
- **Built-in plugins** ([src/plugins/](packages/metadata-preview-core/src/plugins/)) — file-backed metadata plugins + `previewHome`.

## Step 1: Gather the Diff

Determine what to review, in this priority order:

1. If the user passed a PR number/URL: use `gh pr diff <number>` and `gh pr view <number> --json title,body,files`.
2. Else if the user passed a base ref (e.g. `origin/main`, a commit SHA): diff `HEAD` against that ref.
3. Else: diff `HEAD` against `origin/main` (the repo's main branch).

Run in parallel:

```bash
git rev-parse --abbrev-ref HEAD
```

```bash
git log --oneline origin/main..HEAD
```

```bash
git diff --stat origin/main...HEAD -- packages/metadata-preview-core
```

```bash
git diff origin/main...HEAD -- packages/metadata-preview-core
```

If the diff scoped to `packages/metadata-preview-core` is empty, stop early and tell the user: no preview-core changes on this branch.

## Step 2: Read Changed Files in Full

For every file with a substantive change (not just whitespace/import reorder), Read the whole file (not just the diff). Preview-core has dense contract comments in [PreviewEngine.ts](packages/metadata-preview-core/src/engine/PreviewEngine.ts) and [previewResult.ts](packages/metadata-preview-core/src/sdk/previewResult.ts) that encode invariants the diff can silently break — you cannot spot those from hunks alone.

Also read the [README.md](packages/metadata-preview-core/README.md) — it is the authoritative statement of the SDK's public contract and progress-reporting invariants.

## Step 3: Review Against the Checklists

For each finding, cite `file:line` using markdown links (see the VSCode extension context at the top of this session).

### A. Architecture — Layer & Boundary Integrity

- [ ] **SDK-vs-runtime boundary.** The SDK (`src/sdk/*`) is the public surface; the runtime (`src/runtime/*`, `src/engine/*` internals) is not. Flag any:
  - Runtime type re-exported from [src/index.ts](packages/metadata-preview-core/src/index.ts) that isn't a documented public export (README lists the sanctioned surface).
  - SDK type/interface importing from `src/runtime/*` (leaks internals into the contract).
  - Runtime class getting a public method that hosts might depend on but that isn't exposed via `PreviewEngine`.
- [ ] **Host-implemented vs core-owned.** `IPreviewStorage`, `IProjectFiles`, `getSourceConnection`, and `IUIService` are implemented by hosts. Flag changes that widen these interfaces without a default/optional shim (breaks every host implementation).
- [ ] **Additive vs breaking changes.** The README repeatedly asserts changes are "non-breaking, additive". Cross-check: any required→required signature change, removed method, narrowed return type, or new required field on `PreviewOrgRecord`/`PreviewContext`/`PreviewResult` is potentially breaking. Call it out explicitly.
- [ ] **Step registry / stage planner discipline.** Setup steps must have a single `readonly name`; `StagePlanner` totals are dynamic per-invocation. Flag hardcoded stage counts, duplicate step names, or a stage-boundary map that references a name not owned by the same step instance registered.
- [ ] **Plugin surface.** Plugins receive `PluginOrgContext` and must log via `orgContext.logger` (a per-plugin-tagged `ILogger`). Flag any built-in plugin that logs via `console.*` or a smuggled-in logger, or a plugin that reaches for runtime internals through the context.

### B. Design — Correctness of Contract Invariants

Read these invariants from the README + [PreviewEngine.ts](packages/metadata-preview-core/src/engine/PreviewEngine.ts) doc comments and check the diff against each one:

- [ ] **`failed` result contract.** `reason` is always human-usable — never `"[object Object]"`, never a leaked sentinel. `detail` is diagnostic only, never a raw top-level JS stack. `fixable=true` marks user-code errors an agent can repair (deploy component failures) — NOT preview-org lifecycle errors. Verify any new `failed`-result construction obeys this.
- [ ] **Failure surfacing exactly once.** Core surfaces a pipeline failure **once**, and only when the host does not advertise `rendersPreviewFailures`. The `no-plugin` message is always surfaced. Any new `showError`/toast path must respect this.
- [ ] **`reportStage` is optional.** `IUIService.reportStage?` is optional; every call site must use optional chaining. The `total` is dynamic per-invocation (2–4) and reflects only the stages that actually run.
- [ ] **`hasValidPreviewOrg()` is network-free (expiry-only).** No new tooling-API probe, no `connection.query`, no side-effectful check may leak into this path. If a change adds a probe, that's a regression.
- [ ] **`preview({ filePath? })` widening.** `filePath` is optional; no-file invocations must select the home plugin (`salesforce.home`, empty `filePatterns`) and run the same provision→frontdoor path. Flag any branch that assumes `filePath` is defined.
- [ ] **Error typing.** New failure paths for org-lifecycle problems should throw the appropriate `PreviewOrgError` subclass (`Ineligible`, `TemporarilyUnavailable`, `CreationFailed`, `Expired`) — not a bare `Error`. Type guards are `isPreviewOrgError` / `isRetryablePreviewOrgError`.
- [ ] **Deploy component-failure extraction.** `extractComponentErrors` reads `response.details.componentFailures` directly (not `getFileResponses()`) to preserve Metadata API failure ordering (root cause first) and to normalize the single-object case to an array. Flag any refactor that switches this to `getFileResponses()` or drops the single-object normalization.

### C. Design — Code Quality (preview-core-specific)

- [ ] **Comments justify non-obvious "why".** This package's style is heavy WHY-comments (see [PreviewEngine.ts:12-47](packages/metadata-preview-core/src/engine/PreviewEngine.ts#L12-L47)). New code that changes a subtle invariant without updating its comment is a review nit. Conversely, new WHAT-comments narrating obvious code are noise.
- [ ] **Logger tagging.** Every runtime class should hold `this.logger = rootLogger.child('ClassName')` and pass the un-tagged root down to children so tags accumulate correctly. Flag double-tagging or missing tagging.
- [ ] **Optional chaining on host hooks.** Every call to an optional `IUIService` method (`reportStage`, `withProgress`, etc.) must be `?.()`.
- [ ] **Dead code / half-finished implementations.** The repo's CLAUDE-guidance forbids leaving TODOs or `_unused` shims. Flag them.

### D. Security — What actually matters here

Preview-core runs inside a host process (VS Code extension, server) against a user's Salesforce org connection. Focus review on:

- [ ] **URL construction & startURL handling.** The frontdoor / `resolveAppUrl` path builds absolute URLs from an untrusted metadata name. Any new URL builder must:
  - Not allow an attacker-controlled `startURL` to escape the org's domain (open-redirect surface).
  - URL-encode components (`encodeURIComponent`) rather than string-concatenate.
  - Prefer `new URL(base, ...)` over string concat when building absolute URLs.
- [ ] **Injection into deploy metadata / SOQL.** Any new SOQL string built from a plugin/user-supplied name must go through the SDK's SOQL helper ([src/sdk/soql.ts](packages/metadata-preview-core/src/sdk/soql.ts)) — flag raw `` `SELECT ... WHERE Name = '${x}'` `` templates.
- [ ] **Secrets in logs.** `ILogger` output can be surfaced by hosts. Flag any log that includes: access tokens, session IDs, refresh tokens, JWTs, full `Connection` objects, or full HTTP headers. `connection.accessToken` in a `logger.debug` is a defect.
- [ ] **Error message leakage.** `PreviewResult.reason` is user-facing. A change that puts a raw server response, stack trace, or credential into `reason` is a defect — those belong (redacted) in `detail`, and even there never with a JS stack from the top-level error.
- [ ] **Path traversal / arbitrary file read.** `IProjectFiles` implementations read from the host's project. Core code must not accept an absolute path from a plugin and dispatch it back through `IProjectFiles` without validation — flag any new `readFile(absolutePath)` fed by external input.
- [ ] **Prototype pollution / unsafe merge.** Any new `Object.assign({}, host, untrusted)` or spread of a JSON-parsed untrusted object into a config record needs a look — but only flag if the merged object is later used as a lookup key or as a class instance.
- [ ] **Redirect / deep-link handling.** `PreviewAppUrlResult` returns a URL a host will open. If the diff changes how that URL is minted, verify it can't be tricked into a non-Salesforce host by a malicious plugin.

### E. Testing hygiene

- [ ] Every new/changed public method on `PreviewEngine`, `OrgManager`, `PluginManager`, or a step has a jest test under [packages/metadata-preview-core/test/](packages/metadata-preview-core/test/) that exercises both the success and typed-failure paths.
- [ ] Failure-result invariants (§B above) have assertions — `reason` shape, `detail` provenance, `fixable` presence — not just "status === 'failed'".

## Step 4: Report Findings

Output a single markdown report. Use this structure:

```markdown
# preview-core PR Review

**Diff base:** `origin/main` (or the ref/PR reviewed)
**Files changed under packages/metadata-preview-core:** N
**Commits reviewed:** M

## Summary

<1–3 sentences: what this change is doing and the top-line assessment>

## 🔴 Blocking issues

<Findings that break a public contract, introduce a security defect, or violate a documented invariant. Each finding: title, file:line link, why it's blocking, suggested fix.>

## 🟡 Should fix before merge

<Design or architecture issues that aren't strictly wrong but risk regressions or drift.>

## 🔵 Nits / suggestions

<Comment/style/naming — take-it-or-leave-it.>

## ✅ Things done well

<Non-obvious good calls in this diff — validated approaches worth reinforcing.>

## Not reviewed

<Any files/areas you skipped and why (e.g. purely generated, out-of-scope).>
```

Every finding uses this shape:

```markdown
### <title>

- **Where:** [file.ts:LN](relative/path/file.ts#LLN)
- **Issue:** <one-paragraph explanation, cite the invariant/contract it violates>
- **Suggested fix:** <concrete change>
```

## Guardrails

- **Read-only.** Do not run `git checkout`, `git commit`, or edit any file. This skill only reports.
- **Cite the invariant, don't invent one.** If you flag something as violating a contract, the contract must be traceable to [README.md](packages/metadata-preview-core/README.md), a doc comment in the SDK/engine, or an existing test. If not, downgrade the finding from Blocking to Nit and phrase it as an observation.
- **Cap output to real signal.** If the checklist finds nothing in a category, omit the category — don't emit "✅ No issues" for every heading.
- **Prefer fewer, high-confidence findings over long speculative lists.** A blocking issue you can't defend against a specific line of code is not a blocking issue.
- **Don't restate the diff.** The reader can read the diff. Explain the _consequence_, not the change.
