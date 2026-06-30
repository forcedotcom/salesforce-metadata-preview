# Implementation Spec: Preview Progress Webview

## Intent

Replace the bottom-corner toast notifications with a polished, theme-agnostic loading screen
that opens immediately when the user clicks **Preview**, displays a **dynamic "Stage N of M"**
progress indicator that advances as the real pipeline runs, and — on success — closes and hands
off to the Simple Browser showing the preview org (today's mechanism). This gives the developer
real visibility into the preview workflow instead of transient toasts.

**Problem solved:** Users currently see only minimal progress toasts with no sense of pipeline
stages. The new webview anchors preview progress in a dedicated tab with structured, honest
stage advancement that reflects exactly what the pipeline is doing — including showing **fewer
stages when a warm org is reused** (deploy/perms skipped).

**Scope note (this PR = happy path):** Rich in-panel error UX (retry buttons, error
illustrations) is explicitly deferred to a follow-up. On failure/no-plugin this PR disposes the
loading panel and lets the existing `IUIService` toasts/`showError` surface the problem — the
panel must never hang on an infinite spinner, but it does not get a designed error state yet.

## Decisions locked by the human (intake gate)

1. **Stage labels come from the real pipeline strings** (the mockup's "Setting up… / Compiling…"
   labels were demo-only). See the stage table.
2. **Keep a "Stage N of M" indicator** (no per-stage countdown timers in this PR).
3. **Keep Simple Browser** for the final hand-off — we do **not** embed the Salesforce URL in a
   webview iframe (cross-origin framing is expected to be blocked). A future iframe spike is a
   separate follow-up. On success the loading panel disposes and `simpleBrowser.show` opens the
   org, exactly as today.
4. **One PR** for the whole change (core contract + host webview + docs + tests).
5. **Error states deferred** — happy path only (see Scope note above).
6. **Org reuse shows the right message and the corresponding number of stages** — the stepper is
   dynamic: M = the number of stages that will actually run this invocation.

## Files & Packages Touched

### Core package (`packages/metadata-preview-core`)

1. **`src/sdk/uiService.ts`** — extend `IUIService` with optional `reportStage` method.
2. **`src/index.ts`** — already exports `IUIService`; no change (the contract change is additive).
3. **`src/engine/PreviewEngine.ts`** — compute the **stage plan** (total + which stages run) once
   the org record is resolved; emit the final "grab URL / open" stage.
4. **`src/runtime/orgManager/orgManager.ts`** — emit the org stage (create **or** reuse label).
5. **`src/runtime/orchestrator/steps/deployMetadata/deployMetadataStep.ts`** — emit the deploy
   stage (only when the step actually executes).
6. **`src/runtime/orchestrator/steps/assignPermissions/assignPermissionsStep.ts`** — emit the
   perms stage (only when the step actually executes).
7. **`README.md`** — update Critical Invariants / SDK surface with the optional `reportStage`.

### Host package (`packages/salesforcedx-vscode-metadata-preview`)

8. **`media/preview-loading.svg`** (ALREADY CREATED) — the 300×192 plants/sparkles illustration
   (gradient `#A4BCFF→#648EFF`, drop/inner-shadow filters). This is the source of truth; the
   panel reads it at runtime and inlines the markup (see SVG-loading decision below). Ensure
   `media/` is included in the packaged `.vsix` (check `.vscodeignore` does not exclude it).
9. **`src/webview/previewLoadingPanel.ts`** (NEW) — webview panel controller.
10. **`src/adapters/vscodeUIService.ts`** — implement `reportStage`, forward to the panel.
11. **`src/extension.ts`** — open panel before `engine.preview()`; on success dispose + Simple
    Browser; on failure/no-plugin dispose (toasts handle messaging).
12. **`README.md`** — document the webview panel in the command/file-watcher surface.

### Tests (≥80% coverage, mirroring `src/`)

12. **`packages/metadata-preview-core/test/sdk/uiService.test.ts`** (NEW) — optional-method back-compat.
13. **`packages/metadata-preview-core/test/engine/PreviewEngine.test.ts`** — stage-plan total + final stage.
14. **`packages/metadata-preview-core/test/runtime/orgManager/orgManager.test.ts`** — org stage, create vs reuse label.
15. **`.../steps/deployMetadata/deployMetadataStep.test.ts`** — deploy stage emitted only on execute.
16. **`.../steps/assignPermissions/assignPermissionsStep.test.ts`** — perms stage emitted only on execute.
17. **`packages/salesforcedx-vscode-metadata-preview/test/webview/previewLoadingPanel.test.ts`** (NEW) — CSP/HTML/postMessage/theme/dynamic total.
18. **`.../test/adapters/vscodeUIService.test.ts`** — `reportStage` forwarding + no-panel no-op.
19. **`.../test/extension.test.ts`** — panel opens before preview; success → dispose + Simple Browser; failure → dispose.

## Public-Contract Impact

**YES — additive, non-breaking SDK contract change.**

```typescript
export interface IUIService {
  showError(message: string): void;
  showWarning(message: string): void;
  showInfo(message: string): void;
  withProgress<T>(title: string, task: () => Promise<T>): Promise<T>;

  /**
   * Report a discrete stage in a multi-stage operation. Optional — hosts that don't render
   * structured progress can omit it and the core skips stage reporting (optional chaining).
   * `total` is the number of stages that will run THIS invocation (it varies: a warm org that
   * skips deploy/perms reports a smaller total), so the host can render "Stage index of total".
   */
  reportStage?(stage: { index: number; total: number; label: string }): void;
}
```

The `?` makes it optional, so the existing VS Code adapter (and any other host) stays valid with
no change. Hosts without `reportStage` keep seeing only `withProgress` toasts.

**README update required in the same PR** (`packages/metadata-preview-core/README.md`): document
the optional `reportStage`, that `total` is per-invocation/dynamic, and that hosts may omit it.

## SDK Contract Shape Decision

**Choice: optional `reportStage` on `IUIService`** (not a separate `IProgressReporter`).

Rationale (code evidence): `IUIService` is already threaded through `PreviewEngine` →
`OrgManager` / `PreviewOrchestrator` → steps (`SetupContext`/`PreviewContext` already carry
`uiService`). A separate reporter would force a new mandatory field on `PreviewContext` and a
no-op stub on every host. An optional method is the most additive choice (per `CLAUDE.md`
§ Invariants), is semantically a UI concern like `withProgress`, and carries pure data
(`{index,total,label}`) so the core stays host-agnostic — the eslint `no-restricted-imports`
rule on `packages/metadata-preview-core/**/*.ts` stays green.

## Dynamic Stage Model (replaces the old fixed-4 model)

The real pipeline is conditional, so the stepper is **dynamic**: we compute, per invocation, the
ordered list of stages that will run and their count `M`, then report `{index, total: M, label}`
as each fires. **No greyed-out / auto-completed skipped stages** — skipped work simply isn't
shown.

**Stage labels (from the real pipeline strings):**

| Stage role   | Label (real pipeline string)             | Source                        | Runs when                                           |
| ------------ | ---------------------------------------- | ----------------------------- | --------------------------------------------------- |
| Org (create) | `"Creating a new preview org..."`        | `orgManager.ts:146`           | New org needed                                      |
| Org (reuse)  | `"Reusing your existing preview org..."` | NEW label (minimal add)       | Warm org reused                                     |
| Deploy       | `"Deploying metadata to org..."`         | `deployMetadataStep.ts:53`    | `!record.isDeploymentDone`                          |
| Perms        | `"Assigning permission sets..."`         | `assignPermissionsStep.ts:72` | `assignPermsets && !record.isPermsetAssignmentDone` |
| Final        | `"Grabbing the metadata URL..."`         | `PreviewEngine.ts:133`        | Always (after orchestrator success)                 |

> The org stage always runs (create **or** reuse — the human asked that reuse show its own
> message). The final stage always runs. Deploy and perms are conditional. So **M ranges 2–4**:
> warm fully-idempotent org → `M=2` ("Reusing…", "Grabbing…"); cold first preview →
> `M=4`. The permset label drops the interpolated file list it has today for a clean stepper
> label; the detailed `withProgress` toast can keep the full string.

**Computing the plan (recommended implementation):** all inputs are known once the org record is
resolved — create-vs-reuse, `record.isDeploymentDone`, `record.isPermsetAssignmentDone`, and
`context.assignPermsets`. The plan must be computed at that point (not before), because the
record's done-flags aren't known until the org is resolved. Recommended: have the engine/
orchestrator build the ordered stage list right after `getOrCreatePreviewOrg` resolves the
record, assign `index`/`total`, and pass each step its assigned `(index, total)` to report when
it executes.

**Ordering concern the executor MUST handle:** the org stage is the _first_ thing the user sees,
but `M` isn't known until the record is resolved (which happens _inside_ the org flow). Resolve
this by determining create-vs-reuse + reading the record's done-flags **before** the heavy
create/poll work (that decision is cheap and already happens early in `getOrCreatePreviewOrg`),
computing `M` there, then emitting the org stage with the correct `total`. If a clean early
read isn't feasible, the fallback is to emit the org stage first with `total` = the max plausible
(recompute and re-emit once the record is known) — but prefer the precompute.

**Refinement folded in from review:** the org-stage `reportStage` must fire on **both** the
create and the reuse paths. Today `orgManager.ts:146` only emits on create (reuse is silent),
which would hang the stepper at stage 0 on a warm org. Emitting from the org-resolution entry
(where create-vs-reuse is decided) covers both — this is mandatory, not optional.

## Approach

### 1. Extend core SDK (`src/sdk/uiService.ts`)

Add the optional `reportStage` method shown above. No `src/index.ts` change (already exported).

### 2. Compute the plan + emit stages (core pipeline)

- After the org record is resolved, compute the ordered stage list and `M` (org + deploy? +
  perms? + final).
- Emit `reportStage?.({ index, total: M, label })` at each real stage using optional chaining so
  it's a no-op when the host omits the method:
  - **Org stage** (`orgManager`, both create and reuse paths) — label per create/reuse.
  - **Deploy stage** (`deployMetadataStep.doExecute`) — only runs when `shouldExecute` is true,
    so the emission is naturally gated.
  - **Perms stage** (`assignPermissionsStep.doExecute`) — same gating.
  - **Final stage** (`PreviewEngine.preview`, before `getMetadataUIURL`) — always.
- Each emission carries its precomputed `index` and the shared `total: M`.

### 3. Webview panel controller (`src/webview/previewLoadingPanel.ts`, NEW)

`PreviewLoadingPanel` class:

- `static create(context): PreviewLoadingPanel` — creates a `WebviewPanel`:
  `viewType: 'sf.metadata.preview.loading'`, `title: 'Agentforce Preview'`,
  `ViewColumn.One`, `{ enableScripts: true, localResourceRoots: [] }`.
- `updateStage(index, total, label)` — `postMessage({ type: 'stage', index, total, label })`.
- `dispose()` — disposes the panel.
- `getHTML(nonce)` — returns the document:
  - Inlines the SVG from **`media/preview-loading.svg`** (already created — the source of
    truth). **SVG-loading decision:** read the file at runtime
    (`fs.readFileSync(path.join(context.extensionPath, 'media', 'preview-loading.svg'), 'utf8')`)
    and inject the markup directly into the HTML string. This is chosen over
    `webview.asWebviewUri` + `<img>` because the strict CSP is `default-src 'none'` — inlining
    the SVG markup needs **no** `img-src` relaxation and keeps the SVG's inline gradient/filter
    `<defs>` working. The SVG is self-contained (inline `linearGradient` + `feGaussianBlur`
    filters, no external refs), so it satisfies the CSP as-is. (Read once and cache on the
    controller; re-use the cached markup across theme re-renders.)
  - **Theme note for the SVG:** the illustration uses fixed brand colors (`#A4BCFF→#648EFF`,
    `#C1D5FF`, `#2E52B4`) by design — these are the only hard-coded colors allowed (decision #1
    of the brand illustration). They stay constant across themes; everything _around_ the SVG
    (text, stepper, background) uses `var(--vscode-*)`.
  - Renders **"Stage N of M"** plus a simple stepper (numbered list; active highlighted;
    completed checkmarked; no countdown timers).
  - **Theme-agnostic:** only `var(--vscode-*)` variables for color (`--vscode-foreground`,
    `--vscode-editor-background`, `--vscode-descriptionForeground`,
    `--vscode-button-background`, etc.). No hard-coded colors except the SVG's own gradient.
  - **CSP:** `default-src 'none'; style-src 'nonce-{NONCE}'; script-src 'nonce-{NONCE}';`
  - **Nonce:** per-load via Node `crypto.randomBytes(16).toString('base64')`, applied to the
    CSP meta tag and the `<style>`/`<script>` tags.
  - Inline `<script nonce>` listens for `postMessage({ type: 'stage', ... })` and updates the
    DOM ("Stage N of M" + which step is active/done).
- **Theme re-render:** subscribe to `vscode.window.onDidChangeActiveColorTheme`; on change,
  regenerate HTML with a fresh nonce and re-post the current stage state (controller tracks the
  last `{index,total,label}`).

### 4. Implement `reportStage` in the host UI service (`src/adapters/vscodeUIService.ts`)

```typescript
export class VSCodeUIService implements IUIService {
  private panel?: PreviewLoadingPanel;

  setPanel(panel: PreviewLoadingPanel | undefined): void {
    this.panel = panel;
  }

  reportStage(stage: { index: number; total: number; label: string }): void {
    this.panel?.updateStage(stage.index, stage.total, stage.label);
  }
  // existing methods unchanged
}
```

No skip-auto-completion logic is needed any more — the dynamic `total` means the host just
renders whatever `(index, total, label)` it receives. `reportStage` before `setPanel` is a
graceful no-op.

### 5. Wire into the preview command (`src/extension.ts`)

In the `sf.metadata.preview` handler, **before** `engine.preview({ filePath })`:

1. `const panel = PreviewLoadingPanel.create(context);`
2. `(uiServiceInstance as VSCodeUIService).setPanel(panel);`
3. `const result = await engine.preview({ filePath });`
4. On result:
   - `status: 'ok'` → `panel.dispose()` then
     `vscode.commands.executeCommand('simpleBrowser.show', result.frontdoorUrl)` (today's
     mechanism at `extension.ts:64`). The loading tab closes and the org opens in Simple Browser.
   - `status: 'failed'` / `'no-plugin'` → `panel.dispose()`; existing `IUIService` toasts /
     the deploy step's `showError` surface the message (rich in-panel error UX is deferred).
5. **Concurrency:** the existing `isExecuting` guard (`extension.ts:51-54`) must dispose any
   prior loading panel before starting a new preview, so panels don't leak. Always clear the
   UI service's panel reference (`setPanel(undefined)`) after disposing.

### 6. Final hand-off — Simple Browser (no iframe)

Decision #3: we do **not** attempt to render `frontdoorUrl` inside the webview. The webview is
purely the loading/progress experience; on success it disposes and `simpleBrowser.show` opens
the org (unchanged behavior). A future iframe spike (true same-tab redirect) is a separate
follow-up, not in this PR.

### 7. README updates (both packages, same PR)

- **Core README:** add optional `IUIService.reportStage` to the SDK surface; note `total` is
  dynamic/per-invocation; note hosts may omit it (non-breaking).
- **Host README:** document the loading panel in the command surface (opens on preview, shows
  "Stage N of M", disposes and hands off to Simple Browser on success / disposes on failure).

## Test Plan

`test/` mirrors `src/`; host package mocks `vscode`. Every new branch needs a covering test for
the 80% gate.

### Core

1. **`test/sdk/uiService.test.ts`** (NEW): a mock `IUIService` **without** `reportStage` — core
   calling `reportStage?.()` is a no-op, no crash. A mock **with** it — called with correct args.
2. **`test/engine/PreviewEngine.test.ts`** (extend): mock `reportStage`; for a cold preview
   assert the final stage fires with `{ index: M, total: M, label: 'Grabbing the metadata URL...' }`
   and that `total` equals the computed plan size.
3. **`test/runtime/orgManager/orgManager.test.ts`** (extend): assert the org stage fires on the
   **create** path with the create label, and on the **reuse** path with the reuse label (this is
   the anti-hang regression test).
4. **`.../deployMetadataStep.test.ts`** (extend): when `shouldExecute` is true, the deploy stage
   fires with the deploy label; when `record.isDeploymentDone === true`, `shouldExecute` is false
   and **no** deploy stage fires (it's absent from the plan).
5. **`.../assignPermissionsStep.test.ts`** (extend): perms stage fires when executing; when
   `!assignPermsets` or `isPermsetAssignmentDone`, no perms stage fires.
6. **Stage-plan / total test** (in PreviewEngine or a focused planner test): cold org → `M=4`;
   warm org with deploy+perms done → `M=2` and the only stages reported are org-reuse + final
   with correct `index`/`total`.

### Host

7. **`test/webview/previewLoadingPanel.test.ts`** (NEW):
   - Panel created with correct `viewType`/`title`; CSP contains `default-src 'none'` and a nonce.
   - HTML contains the inline SVG markup (read from `media/preview-loading.svg` — assert a
     stable marker is present, e.g. the gradient id `paint0_linear_5831_120765` or
     `viewBox="0 0 300 192"`) and the "Stage N of M" scaffold. In the host test, the `media/`
     path resolves from a stubbed `context.extensionPath`; assert the file is read and inlined.
   - `updateStage(2, 3, 'foo')` → `postMessage({ type: 'stage', index: 2, total: 3, label: 'foo' })`.
   - Theme change regenerates HTML with a fresh nonce and re-posts current stage.
   - Two panels → distinct nonces.
8. **`test/adapters/vscodeUIService.test.ts`** (extend): `setPanel` then `reportStage` forwards to
   `panel.updateStage`; `reportStage` with no panel set is a no-op (no crash).
9. **`test/extension.test.ts`** (extend):
   - `PreviewLoadingPanel.create` and `setPanel` are called **before** `engine.preview`.
   - `status:'ok'` → `panel.dispose()` then `simpleBrowser.show` with the `frontdoorUrl`.
   - `status:'failed'` → `panel.dispose()` (toast path unchanged); `status:'no-plugin'` → dispose.
   - Concurrent preview disposes the prior panel and clears the panel reference.

## Open Questions / Assumptions

1. **SVG handoff:** RESOLVED — the SVG already exists at `media/preview-loading.svg`. The panel
   reads and inlines it at runtime (see SVG-loading decision). No placeholder needed. The
   executor must confirm `.vscodeignore` ships the `media/` folder in the `.vsix`.
2. **Final-stage label:** uses `"Grabbing the metadata URL..."`; the subsequent
   `"Opening org in browser..."` toast/handoff happens after the panel disposes. Executor may
   pick whichever of the two existing strings reads best; default to "Grabbing the metadata URL…".
3. **Reuse label is a new string** (`"Reusing your existing preview org..."`) — the only net-new
   user-facing string; everything else reuses existing pipeline labels per decision #1.

## Risks / Decisions for Human Confirmation

- **CSP self-containment:** RESOLVED — the SVG at `media/preview-loading.svg` is self-contained
  (inline `linearGradient` + `feGaussianBlur`/`feColorMatrix` filters, no external `<image>`/font
  refs), so inlining its markup satisfies `default-src 'none'` with no `img-src` relaxation.
- **Plan-timing:** computing `M` requires the resolved org record; the executor must read
  create-vs-reuse + done-flags before emitting the org stage (see "Ordering concern"). If that
  early read proves awkward, the documented fallback is emit-then-correct `total`.
- **Theme variable coverage:** verify the chosen `var(--vscode-*)` set renders in Light, Dark,
  and High-Contrast without hard-coded fallbacks.
- **Deferred error UX:** this PR only guarantees the panel disposes (no hang) on failure; the
  designed error state is a tracked follow-up.

---

**Deliverable:** one PR — additive `IUIService.reportStage`, dynamic stage-plan emission in the
core pipeline (org create/reuse + conditional deploy/perms + final), a theme-agnostic host
webview rendering "Stage N of M", Simple-Browser hand-off on success, panel-dispose on failure,
updated READMEs, and ≥80% coverage. Error UX and the iframe same-tab redirect are explicit
follow-ups.
