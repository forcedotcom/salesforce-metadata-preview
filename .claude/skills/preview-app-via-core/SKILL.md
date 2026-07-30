---
name: preview-app-via-core
description: "Given an EXISTING sfdx project that already has (a) `@salesforce/metadata-preview-core` installed in its `node_modules` and (b) generated metadata under `force-app/main/default/`, drive `PreviewEngine.preview()` end-to-end: validate the metadata, REQUIRE the default `sf` org to be a Hyperforce sandbox (halt if not), write a small Node driver script that wires `IPreviewStorage` (disk-backed at `~/.sfdx/<previewOrgId>-preview.json`, identity fields only), `IProjectFiles` (fs-backed), and `getSourceConnection`, run `engine.preview({ filePath })`, and open the returned frontdoor URL. Does NOT scaffold the sfdx project, ask for an app description, generate metadata, or `npm install` the tarball — those are prerequisites the caller must satisfy first. Standalone runtime: uses `sf` CLI (for the source sandbox only) + `node` (to drive the packaged engine) — no import from this repo's `packages/`, no vsix, no extension install. Use when the user says 'preview via the core package', 'run the preview driver on this project', 'demo the SDK against my existing project', or anything that asks the packaged engine to do the org work against an already-scaffolded project."
---

# /preview-app-via-core — Existing sfdx project + generated metadata → `PreviewEngine.preview()` → open

**When this skill activates, start your response with:**

> `/preview-app-via-core` — Verifying prerequisites, then handing off to `@salesforce/metadata-preview-core` for provisioning, deploy, and frontdoor URL.

Then execute the workflow below.

## Prerequisites (caller-supplied)

This skill does **not** scaffold or generate anything. Before invoking it, the caller must have already produced all of the following. If any are missing, **halt and tell the user which prerequisite is unmet** — do not attempt to create them.

1. **An sfdx project directory** — `$PROJECT_ROOT` contains an `sfdx-project.json` at its root.
2. **Generated metadata** under `$PROJECT_ROOT/force-app/main/default/` that includes at least:
   - one `CustomApplication` (`applications/<AppName>.app-meta.xml`) with `<formFactors>Large</formFactors>`,
   - one `CustomObject` and its fields (all `<required>false</required>`),
   - one `CustomTab`,
   - one `LightningComponentBundle` (`lwc/<LwcName>/…`),
   - one `PermissionSet` covering the app + object + fields + tab.
3. **`@salesforce/metadata-preview-core` installed** in `$PROJECT_ROOT/node_modules/@salesforce/metadata-preview-core` (e.g. `npm install ~/packages/salesforce-metadata-preview-core-*.tgz @salesforce/core --no-save` was already run there).
4. **`@salesforce/core` installed** in the same `node_modules` (the driver imports `Org` / `AuthInfo` from it).
5. **A default `sf` org authenticated** — Step 1 will hard-gate that it is a Hyperforce sandbox.

If a caller (e.g. a wrapper skill or a manual invocation) needs to produce (1)–(3) first, that scaffolding lives outside this skill.

**Prerequisite check up front — run this before anything else. If any check fails, halt and print which one:**

```bash
# 1. sfdx project?
[ -f "$PROJECT_ROOT/sfdx-project.json" ] \
  || { echo "Missing prerequisite: $PROJECT_ROOT/sfdx-project.json (not an sfdx project)"; exit 1; }

# 2. Generated metadata?
[ -d "$PROJECT_ROOT/force-app/main/default" ] \
  && ls "$PROJECT_ROOT/force-app/main/default/applications"/*.app-meta.xml >/dev/null 2>&1 \
  && ls "$PROJECT_ROOT/force-app/main/default/objects"/*/*.object-meta.xml >/dev/null 2>&1 \
  && ls "$PROJECT_ROOT/force-app/main/default/lwc"/*/ >/dev/null 2>&1 \
  && ls "$PROJECT_ROOT/force-app/main/default/permissionsets"/*.permissionset-meta.xml >/dev/null 2>&1 \
  || { echo "Missing prerequisite: generated metadata under $PROJECT_ROOT/force-app/main/default/ (need application + object + lwc + permset)"; exit 1; }

# 3 + 4. Packages installed?
[ -d "$PROJECT_ROOT/node_modules/@salesforce/metadata-preview-core" ] \
  || { echo "Missing prerequisite: @salesforce/metadata-preview-core not installed in $PROJECT_ROOT/node_modules"; exit 1; }
[ -d "$PROJECT_ROOT/node_modules/@salesforce/core" ] \
  || { echo "Missing prerequisite: @salesforce/core not installed in $PROJECT_ROOT/node_modules"; exit 1; }
```

## Gotchas cheatsheet — read this first

Every one of these was a wasted deploy or wasted CLI attempt on a past run. Items marked (SDK) are handled inside the package — you only need to obey them at scaffold time (which happened before this skill ran); you don't call the underlying API yourself.

| #   | Gotcha                                                                                                                                            | Correct move                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Preview orgs only work from **Hyperforce sandboxes**, not from prod / DevHub / scratch orgs.                                                      | **HARD REQUIREMENT: the default `sf` org MUST be a sandbox.** Check `sf org display --json` for `isSandbox: true`. If it's not, **halt and ask the user** to switch their default (`sf config set target-org=<sandbox-alias> --global`) or authenticate one via `! sf org login web ...`. Do NOT silently fall back to another authenticated sandbox — the user's default org signals intent. |
| 2   | `sf org login web` **blocks the assistant** and dies with `AuthTimeoutError`.                                                                     | Ask the user to run it themselves via `! sf org login web ...`.                                                                                                                                                                                                                                                                                                                               |
| 3   | The preview-org token is a JWT with a ~2h TTL. Writing an sfdx auth file (`~/.sfdx/<username>.json`) leaks it to disk and pollutes `sf org list`. | (SDK) The package's `OrgManager.buildConnection` uses a synthetic opaque-shaped username so `AuthInfo.save` no-ops — nothing lands on disk. Our host `IPreviewStorage` writes **identity fields only** (never `AccessToken`).                                                                                                                                                                 |
| 4   | (SDK) Deploying to the preview org via SOAP / `sf project deploy start` doesn't work: SOAP rejects JWTs, and the CLI needs a persisted auth.      | The package deploys via REST Metadata API with the JWT bearer. Nothing for the driver to do.                                                                                                                                                                                                                                                                                                  |
| 5   | `<required>true</required>` on a custom field **breaks permset deploy** (`You cannot deploy to a required field`).                                | Caller-supplied metadata must have `<required>false</required>` everywhere. Verify in Step 2.                                                                                                                                                                                                                                                                                                 |
| 6   | Lightning apps require **`<formFactors>Large</formFactors>`** or deploy fails.                                                                    | Caller-supplied `<CustomApplication>` must include it. Verify in Step 2.                                                                                                                                                                                                                                                                                                                      |
| 7   | LWC templates **reject JS expressions in attribute values** (`LWC1058`). E.g. `icon-name={completed ? 'a' : 'b'}` fails.                          | Caller must have precomputed in a JS getter. Verify in Step 2.                                                                                                                                                                                                                                                                                                                                |
| 8   | `CustomApplication` **is not SOQL-queryable** (`sObject type ... is not supported`).                                                              | (SDK) The package uses `AppDefinition.DurableId` for the frontdoor `startURL`.                                                                                                                                                                                                                                                                                                                |
| 9   | (SDK) Hand-built `/secur/frontdoor.jsp?sid=<JWT>` shows the login page (frontdoor rejects JWT sids).                                              | The package mints an OTP via `POST /services/oauth2/singleaccess`.                                                                                                                                                                                                                                                                                                                            |
| 10  | (SDK) `PreviewOrgInfo` requires 15-char IDs for `SourceOrg` and `User`; `sf org display` returns 18-char.                                         | The package truncates.                                                                                                                                                                                                                                                                                                                                                                        |

## The two hard rules

**1. Do not silently fall back to another authenticated sandbox.** The user's default `sf` org is authoritative — if `isSandbox=true`, use it; otherwise HALT and ask them to switch (see Step 1).

**2. Never persist the preview-org token to disk.** The package already guarantees this — its `OrgManager.buildConnection` uses a synthetic opaque-shaped username so `AuthInfo.save` no-ops, and the host `IPreviewStorage` we wire below writes **identity fields only** (never `AccessToken`).

## The job — in order

Prerequisites (project scaffold, metadata generation, `npm install`) are the caller's responsibility. This skill only:

1. Resolves the source org: **the default `sf` org MUST be a Hyperforce sandbox**. Halt if not.
2. Validates the caller-supplied metadata locally (XML well-formed + cross-references intact) before touching the network.
3. Writes a Node driver script that wires the three host-implemented contracts (`IPreviewStorage`, `IProjectFiles`, `getSourceConnection`), constructs a `PreviewEngine`, and calls `preview({ filePath })`.
4. Runs the driver and opens the `frontdoorUrl` from the returned `{ status: 'ok', frontdoorUrl }`.

Everything else — Tooling-API create, polling for `Status='CREATED'`, REST Metadata deploy, permset assignment, `POST /singleaccess` for the frontdoor URL, JWT re-mint on 401, deploy-diff short-circuit — is done **inside** the package. Do not reimplement any of it in the driver.

## Step 1 — Resolve the source org (HARD GATE: default must be sandbox)

Preview orgs require a **Hyperforce sandbox**. Anything else (production, DevHub, scratch org, EDA sandbox) fails inside the package with `PREVIEW_ORG_INELIGIBLE`.

**MANDATORY: The default `sf` org MUST be a Hyperforce sandbox.** If it is not, halt and ask the user to switch. Do NOT silently fall back to another authenticated sandbox in `sf org list` — that hides the fact that their default is wrong, and any other `sf` command they run in their terminal will still hit the non-sandbox default. Make them fix it explicitly.

**Check the default:**

```bash
DEFAULT_INFO=$(sf org display --json 2>/dev/null)
DEFAULT_IS_SANDBOX=$(echo "$DEFAULT_INFO" | jq -r '.result.isSandbox // false')
DEFAULT_ALIAS=$(echo "$DEFAULT_INFO" | jq -r '.result.alias // .result.username // empty')
DEFAULT_INSTANCE_URL=$(echo "$DEFAULT_INFO" | jq -r '.result.instanceUrl // empty')
```

**Decision:**

- **`DEFAULT_IS_SANDBOX == "true"`** → use `DEFAULT_ALIAS` as `SANDBOX_ALIAS`. Proceed. Say: "Default org `<alias>` is a Hyperforce sandbox — using it."

- **`DEFAULT_IS_SANDBOX == "false"` OR `sf org display` fails** → **HALT.** Do not scan for other orgs. Do not proceed. Show the user what you found and what to do:

  ```
  Default `sf` org is not a Hyperforce sandbox — this skill requires one.

  Current default: <alias> (<instanceUrl>)  [isSandbox=<false|unset>]

  To continue, either:

  1. Switch your default to an already-authenticated sandbox:
     Available sandboxes:
       <list from `sf org list --json` filter `isSandbox: true`, or "none authenticated">

     Run:
       sf config set target-org=<sandbox-alias> --global

  2. Or log into a Hyperforce sandbox (blocks — run it yourself with `!` prefix):
       ! sf org login web --instance-url <your-sandbox-url> --alias <alias> --set-default

  Then re-invoke the skill.
  ```

  Populate the list under option 1 by running `sf org list --json | jq -r '.result.nonScratchOrgs[]? | select(.isSandbox == true) | "\(.alias // .username)  \(.instanceUrl)"'`. If empty, say "none authenticated — use option 2." **Stop here.** Do not proceed — return control to the user.

**Do not run `sf org login web` from inside the assistant** — it blocks on a browser callback and hits `AuthTimeoutError` after ~5 minutes. Always ask the user to run it themselves with the `!` prefix.

Also capture the 18-char org ID for the report (the driver reads its own from `Org.create`, but the report references it):

```bash
SOURCE_ORG_ID_18=$(echo "$DEFAULT_INFO" | jq -r '.result.id')
```

At the end of Step 1 you have:

- `PROJECT_ROOT` — absolute path to the caller-supplied sfdx project
- `SANDBOX_ALIAS` — the default `sf` org, verified to be a Hyperforce sandbox
- `SOURCE_ORG_ID_18` — the 18-char sandbox org ID (from `sf org display --json`)

## Step 2 — Validate the caller-supplied metadata

Before hitting the network, sanity-check what the caller wrote. If anything fails, **halt and tell the user which file needs to be fixed** — do not attempt to fix it yourself.

Local checks (no network):

- Every LWC field reference points to a real field in `objects/<ObjectName>/fields/`.
- Every field name in the permset's `fieldPermissions` exists.
- The permset's `applicationVisibilities` name matches the app filename.
- The tab referenced in the app matches the tab filename.
- Every custom field has `<required>false</required>` (gotcha #5).
- The `CustomApplication` includes `<formFactors>Large</formFactors>` (gotcha #6).
- No LWC template has a JS expression in an attribute value (`{ … ? … : … }`) (gotcha #7).
- Every XML file is well-formed.

Preferred (if quick): `sf project deploy validate --source-dir "$PROJECT_ROOT/force-app" --target-org "$SANDBOX_ALIAS"` — server-side dry-run. Skip if slow.

If any check fails, **stop and tell the caller which file to fix** before Step 3. Do not deploy known-broken metadata.

## Step 3 — Write the driver script

Write [preview-driver.mjs](preview-driver.mjs) into `$PROJECT_ROOT`. This is the ENTIRE integration surface with the package — everything else is package-internal.

```javascript
// $PROJECT_ROOT/preview-driver.mjs
// Node driver: wires PreviewEngine with disk-backed storage + fs-backed
// project files and runs one preview against the file passed via argv[2].
//
// Usage: node preview-driver.mjs <absolute-path-to-file-inside-force-app>

import { PreviewEngine } from '@salesforce/metadata-preview-core';
import { AuthInfo, Connection, Org } from '@salesforce/core';
import { readFile, readdir, writeFile, unlink, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';

const PROJECT_ROOT = resolve(process.cwd());
const SFDX_DIR = join(homedir(), '.sfdx');
const SANDBOX_ALIAS = process.env.SANDBOX_ALIAS;
const SOURCE_ORG_ID_18 = process.env.SOURCE_ORG_ID_18;

if (!SANDBOX_ALIAS || !SOURCE_ORG_ID_18) {
  console.error('SANDBOX_ALIAS and SOURCE_ORG_ID_18 env vars are required');
  process.exit(1);
}

// -- IPreviewStorage: one JSON file per preview org at ~/.sfdx/<orgId>-preview.json.
// Identity fields only (orgId, recordId, username, instanceUrl, sourceOrgId,
// createdAt, expiresAt, isDeploymentDone, isPermsetAssignmentDone). Never a token.
const storage = {
  async list() {
    if (!existsSync(SFDX_DIR)) return [];
    const files = await readdir(SFDX_DIR);
    const records = [];
    for (const f of files) {
      if (!f.endsWith('-preview.json')) continue;
      try {
        const rec = JSON.parse(await readFile(join(SFDX_DIR, f), 'utf8'));
        records.push(rec);
      } catch {
        /* skip malformed */
      }
    }
    return records;
  },
  async get(orgId) {
    const p = join(SFDX_DIR, `${orgId}-preview.json`);
    if (!existsSync(p)) return undefined;
    return JSON.parse(await readFile(p, 'utf8'));
  },
  async save(record) {
    await mkdir(SFDX_DIR, { recursive: true });
    await writeFile(join(SFDX_DIR, `${record.orgId}-preview.json`), JSON.stringify(record, null, 2), 'utf8');
  },
  async delete(orgId) {
    const p = join(SFDX_DIR, `${orgId}-preview.json`);
    if (existsSync(p)) await unlink(p);
  }
};

// -- IProjectFiles: fs-backed. getSourcePaths returns force-app; listPermissionSets
// discovers files under permissionsets/; readFile reads any project file the plugin
// was already handed.
const FORCE_APP = join(PROJECT_ROOT, 'force-app');
const PERMSETS_DIR = join(FORCE_APP, 'main', 'default', 'permissionsets');
const projectFiles = {
  async getSourcePaths() {
    return { fsPaths: [FORCE_APP] };
  },
  async listPermissionSets() {
    if (!existsSync(PERMSETS_DIR)) return [];
    const files = await readdir(PERMSETS_DIR);
    return files
      .filter(f => f.endsWith('.permissionset-meta.xml'))
      .map(f => f.replace(/\.permissionset-meta\.xml$/, ''));
  },
  async readFile(path) {
    return readFile(path, 'utf8');
  }
};

// -- getSourceConnection: rebuild a Connection to the sandbox on each call.
// The AuthInfo lookup uses the alias-or-username the sandbox is registered as
// in the user's sfdx auth store — SANDBOX_ALIAS from the shell.
async function getSourceConnection() {
  const org = await Org.create({ aliasOrUsername: SANDBOX_ALIAS });
  return org.getConnection();
}

// -- Run one preview.
const filePath = process.argv[2];
if (!filePath) {
  console.error('Usage: node preview-driver.mjs <absolute-path-to-file>');
  process.exit(1);
}

const engine = new PreviewEngine({
  storage,
  projectFiles,
  getSourceConnection,
  // Scope preview reuse to (sourceOrgId, projectId). The absolute project root
  // is a stable, project-unique key — two demos side-by-side get independent orgs.
  projectId: PROJECT_ROOT
});

const result = await engine.preview({ filePath });
// Emit the result as JSON on stdout so the shell can parse it.
process.stdout.write(JSON.stringify(result) + '\n');
process.exit(result.status === 'ok' ? 0 : 1);
```

Key wiring notes:

- **`storage` schema stays identity-only.** `PreviewOrgRecord.recordId` is the `PreviewOrgInfo` Tooling ID — the package re-fetches `AccessToken` from that record on every reuse, so we never write a token to disk.
- **`projectId: PROJECT_ROOT`** scopes reuse to (sourceOrgId, projectId). Without it, two scaffold projects sharing the same sandbox would fight over one preview org.
- **`getSourceConnection` rebuilds per-call.** Cheap (a lookup in the sfdx auth store) and lets the package refresh the source-org token transparently. `Org.create({ aliasOrUsername })` is the same API path the VS Code host uses.
- **No `logger` / `ui` passed.** The engine falls back to a console logger and a no-op UI — fine for a CLI driver. Add a small `ILogger` wrapper only if the user asks for structured logs.

## Step 4 — Drive it

Pick the app's LWC as the entry file — it's the most user-facing plugin match and forces the deploy step to run:

```bash
export SANDBOX_ALIAS SOURCE_ORG_ID_18
# Pick the single LWC in the project (there is exactly one per prerequisite).
LWC_DIR=$(ls -d "$PROJECT_ROOT/force-app/main/default/lwc"/*/ | head -n1)
LWC_NAME=$(basename "$LWC_DIR")
LWC_JS="$LWC_DIR$LWC_NAME.js"

cd "$PROJECT_ROOT"
RESULT=$(node preview-driver.mjs "$LWC_JS")
echo "$RESULT"

STATUS=$(echo "$RESULT" | jq -r '.status')
case "$STATUS" in
  ok)
    FRONTDOOR_URL=$(echo "$RESULT" | jq -r '.frontdoorUrl')
    ;;
  no-plugin)
    echo "No preview plugin handled $LWC_JS — check the file path" >&2
    exit 1 ;;
  failed)
    echo "Preview failed: $(echo "$RESULT" | jq -r '.reason')" >&2
    echo "$RESULT" | jq -r '.detail[]? // empty' >&2
    exit 1 ;;
esac
```

The package's `preview()` provisions or reuses the preview org, deploys the metadata (with dirty-diff short-circuit on rerun), assigns permsets, mints the frontdoor URL — and returns `{ status: 'ok', frontdoorUrl }` (or a typed failure). No polling loop, no zip building, no `singleaccess` call in the shell.

**If `status === 'failed'`, the `reason` and `detail` are already surfaced by the package.** Do not retry blindly — inspect the failure. Common cases the package flags:

- `code: 'PREVIEW_ORG_INELIGIBLE'` — the sandbox isn't preview-eligible (custom-domain-off, wrong org type). The Step 1 gate should have caught this, but the eligibility check is ultimately server-side.
- `code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE'` — retryable; wait 30s and rerun the same command.
- `fixable: true` on a deploy failure — a component-level error the user can fix (formFactors, required-field mismatch, LWC1058). Show `detail[]` verbatim. **Do not attempt to edit the caller's metadata** — surface the failure and stop.

## Step 5 — Open the frontdoor URL

The URL from the package is a **one-time-use OTP-based** URL from `POST /services/oauth2/singleaccess`:

```bash
case "$(uname)" in
  Darwin) open "$FRONTDOOR_URL" ;;
  Linux)  xdg-open "$FRONTDOOR_URL" ;;
  *)      start "$FRONTDOOR_URL" ;;
esac
```

Print it to the terminal too. Do NOT persist it — re-mint by re-running the driver.

## Step 6 — Report

Print, in this order:

1. **Project** used at `<PROJECT_ROOT>` (caller-supplied).
2. **Source sandbox**: `SANDBOX_ALIAS` + username.
3. **Prerequisites verified**: sfdx project + metadata (app, object, LWC, permset) + `@salesforce/metadata-preview-core` in node_modules.
4. **Driver**: `preview-driver.mjs` written; exit status + `status` from the JSON result.
5. **Preview org**: `orgId` + username (parse from `~/.sfdx/*-preview.json` matching `sourceOrgId=$SOURCE_ORG_ID_18` and `projectId=$PROJECT_ROOT`).
6. **Frontdoor URL** on its own line: "Click this to land in the deployed app. Single-use — re-run the driver to re-mint."
7. Confirmation the browser was opened.

## Step 7 — Teardown

If the user says "delete the preview org":

```bash
# The package's engine.deleteAll() releases every preview org for the current
# source org (calls PreviewOrgInfo delete + IPreviewStorage.delete). Invoke it
# via a tiny one-liner driver — no need for a separate script file.
cd "$PROJECT_ROOT"
node --input-type=module -e "
  import('@salesforce/metadata-preview-core').then(async ({ PreviewEngine }) => {
    const { Org } = await import('@salesforce/core');
    // (repeat storage/projectFiles/getSourceConnection wiring — inline or import
    // from preview-driver.mjs by refactoring the wiring into a shared module)
    ...
    await new PreviewEngine(ctx).deleteAll();
  });
"
```

For a demo the simpler path is: parse `~/.sfdx/*-preview.json` for records matching `sourceOrgId=$SOURCE_ORG_ID_18`, then for each, delete the `PreviewOrgInfo` record on the source sandbox and remove the JSON file.

## Failure handling

The package handles most failure classification. The shell driver only needs to route on the returned `PreviewResult`:

| Package outcome                                                                      | Shell action                                                                                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `{ status: 'ok', frontdoorUrl }`                                                     | Open it, print, exit 0.                                                                                                                    |
| `{ status: 'no-plugin' }`                                                            | The file passed to `--file` isn't handled by any plugin. Check the path — most likely you passed a file outside `force-app/main/default/`. |
| `{ status: 'failed', code: 'PREVIEW_ORG_INELIGIBLE', reason }`                       | The sandbox isn't Hyperforce-eligible. Halt and ask the user to switch (Step 1).                                                           |
| `{ status: 'failed', code: 'PREVIEW_ORG_TEMPORARILY_UNAVAILABLE', retryable: true }` | Wait 30s and rerun once.                                                                                                                   |
| `{ status: 'failed', fixable: true, detail }`                                        | A metadata-level deploy failure. Print `detail[]` verbatim and stop — the caller must fix the source, not the driver.                      |
| `{ status: 'failed', reason, detail? }`                                              | Generic failure. Print `reason` + `detail[]`; do not retry blindly.                                                                        |

Shell-level / pre-package failures worth naming:

- **Prerequisite check fails**: halt with the message from the prerequisite section — do not try to install packages or generate metadata yourself.
- **`node preview-driver.mjs` exits with `MODULE_NOT_FOUND: @salesforce/metadata-preview-core`** → the prerequisite install is broken. Halt and ask the caller to re-run `npm install ~/packages/salesforce-metadata-preview-core-*.tgz @salesforce/core --no-save` in `$PROJECT_ROOT`.
- **Step 1 `sf org login web` times out with `AuthTimeoutError`**: always happens when run from inside the assistant. Ask the user to run it themselves with the `!` prefix.
- **Deploy `componentFailures` includes `FormFactors is required for Lightning apps`**: caller's app is missing `<formFactors>Large</formFactors>`. Surface and stop.
- **Deploy `componentFailures` includes `You cannot deploy to a required field: <Field>`**: caller has a `<required>true</required>` on some field. Surface and stop.
- **Deploy `componentFailures` includes `LWC1058: Invalid HTML syntax`**: caller's template has a JS expression in an attribute value. Surface and stop.
- **Deploy `componentFailures` includes `no CustomApplication named X found` on the permset**: the app failed to deploy in the same run — the permset error is a cascade. Fix the app failure first.

## Idempotency

- Same sandbox, same `PROJECT_ROOT`: package reuses the preview org (looked up by `sourceOrgId + projectId`), skips redeploy if source hasn't changed since the last deploy, mints a fresh frontdoor URL.
- Different `PROJECT_ROOT` on same sandbox: fresh preview org (different `projectId`), independent identity file at `~/.sfdx/<newOrgId>-preview.json`.
- Force a new preview org: `rm ~/.sfdx/<previewOrgId>-preview.json` (identify by `jq -s 'map(select(.sourceOrgId=="'$SOURCE_ORG_ID_18'" and .projectId=="'$PROJECT_ROOT'"))'`) — the package will provision a new one on next run.

## What NOT to do

- **Do not scaffold the sfdx project, ask for an app description, generate metadata, or `npm install` the tarball.** Those are prerequisites — the caller is responsible for them. If any is missing, halt and say which one.
- **Do not edit the caller's metadata files** when the deploy fails. Surface `detail[]` verbatim and stop — the caller decides what to fix.
- **Do not reimplement anything the package does in the driver.** No `curl`, no `sf data create record`, no zip building, no `POST /singleaccess`. That's the whole point of using the package.
- **Do not import from `packages/metadata-preview-core/src/...` directly.** Import from `@salesforce/metadata-preview-core` (the tarball's public entry point). The runtime classes are deliberately not exported.
- **Do not persist `AccessToken` in the `IPreviewStorage.save()` payload.** The `PreviewOrgRecord` type doesn't include it — the package refuses to save one anyway, but keep the driver's `save` a pass-through so future field additions don't accidentally leak.
- **Do not skip the sandbox gate.** The package will throw `PREVIEW_ORG_INELIGIBLE` server-side, but making the user pay a network roundtrip when we can check `isSandbox` locally is a regression.
- **Do not proceed if the default `sf` org isn't a sandbox.** Halt and ask the user to switch their default (`sf config set target-org=<sandbox-alias> --global`) or log into a sandbox. Do not silently fall back to another authenticated sandbox from `sf org list`.
- **Do not run `sf org login web` from inside the assistant.** It blocks; hand it to the user with the `!` prefix.
- **Do not add `logger` / `ui` implementations unless the user asks.** The console + no-op fallbacks are enough for a scripted demo; adding a full `IUIService` (progress bars, error dialogs) is scope creep for what should be a bash-driven pipeline.
- **Do not run the driver from outside `$PROJECT_ROOT`.** `node_modules/@salesforce/metadata-preview-core` is resolved relative to cwd via Node's module resolution.
- **Do not skip validation** (Step 2). Deploying known-broken metadata wastes a network roundtrip.

## Reference — the public surface you use

From `@salesforce/metadata-preview-core` (public entry point exported by the installed tarball):

- `PreviewEngine` — the facade. Construct once with a `PreviewContext`.
- `PreviewContext` — `{ storage, projectFiles, getSourceConnection, logger?, ui?, projectId? }`.
- `IPreviewStorage` — `list() / get(orgId) / save(record) / delete(orgId)`. Host-owned persistence.
- `IProjectFiles` — `getSourcePaths() / listPermissionSets() / readFile?(path)`. Host-owned project shape.
- `PreviewOrgRecord` — identity-only shape you save/load in `IPreviewStorage` (no tokens).
- `PreviewResult` — `{ status: 'ok', frontdoorUrl } | { status: 'no-plugin' } | { status: 'failed', reason, code?, retryable?, errorCode?, detail?, fixable? }`.

Methods on `PreviewEngine` the driver uses:

- `preview({ filePath })` — the atomic provision + deploy + frontdoor pipeline. Returns `PreviewResult`.

Methods available if teardown or a warmup flow is asked for:

- `provision()` — reuse-or-create the preview org WITHOUT deploying. Returns `PreviewProvisionResult`.
- `deploy({ filePath })` — provision + deploy, no frontdoor mint. Returns `PreviewDeployResult`.
- `resolveAppUrl({ filePath })` — mint a frontdoor URL against an EXISTING preview org (no deploy). Returns `PreviewAppUrlResult`.
- `markDirty()` — force the next deploy to redeploy from scratch.
- `deleteAll()` — release every preview org for the current source org.
- `hasValidPreviewOrg()` — cheap existence check for the source org's preview.
