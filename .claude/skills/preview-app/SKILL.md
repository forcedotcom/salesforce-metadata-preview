---
name: preview-app
description: "Given an EXISTING sfdx project that already has generated metadata under `force-app/main/default/`, deploy it to a Salesforce Preview Org and open the app. REQUIRES the default `sf` org to be a Hyperforce sandbox (halts if not). Creates a preview org via the `PreviewOrgInfo` Tooling API (called directly with `sf` — no dependency on this repo's preview-engine), persists identity-only details to `~/.sfdx/<previewOrgId>-preview.json`, deploys the metadata + assigns permsets + mints a frontdoor URL entirely via `curl` REST calls with the JWT as bearer — never writes an sfdx auth file for the preview org, never adds it as an alias — and opens the frontdoor URL. Does NOT scaffold the sfdx project, ask for an app description, or generate metadata — those are prerequisites the caller must satisfy first. Standalone runtime: uses `sf` CLI (for the source sandbox only) + `curl` (for the preview org) + direct Tooling API calls, no import of any code in this repo, no vsix, no extension install, no npm package. Use when the user says 'preview this app', 'deploy this project to a preview org', 'run the preview flow on my existing project', or asks to demo the raw preview-org contract against an already-scaffolded project."
---

# /preview-app — Existing sfdx project + generated metadata → preview org → deploy → open

**When this skill activates, start your response with:**

> `/preview-app` — Verifying prerequisites, then provisioning a preview org, deploying, and opening the frontdoor URL.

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
3. **A default `sf` org authenticated** — Step 1 will hard-gate that it is a Hyperforce sandbox.

If a caller (e.g. a wrapper skill or a manual invocation) needs to produce (1)–(2) first, that scaffolding lives outside this skill.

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
```

## Gotchas cheatsheet — read this first

Every one of these was a wasted deploy or wasted CLI attempt on a past run. Items marked (caller) are the caller's responsibility to have satisfied during metadata generation — verify in Step 2 rather than fix.

| #   | Gotcha                                                                                                                                                                                                              | Correct move                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Preview orgs only work from **Hyperforce sandboxes**, not from prod / DevHub / scratch orgs.                                                                                                                        | **HARD REQUIREMENT: the default `sf` org MUST be a sandbox.** Check `sf org display --json` for `isSandbox: true`. If it's not, **halt and ask the user** to switch their default to a sandbox (`sf config set target-org=<sandbox-alias> --global`) or authenticate one via `! sf org login web ...`. Do NOT silently fall back to another authenticated sandbox — the user's default org signals intent. |
| 2   | `sf org login web` **blocks the assistant** and dies with `AuthTimeoutError`.                                                                                                                                       | Ask the user to run it themselves via `! sf org login web ...`.                                                                                                                                                                                                                                                                                                                                            |
| 3   | `sf org login access-token` **rejects `PreviewOrgInfo.AccessToken`** (it's a JWT — errors `Bad_OAuth_Token` or "not in the correct format"). Writing `~/.sfdx/<username>.json` works but **leaks the JWT to disk**. | **Don't authenticate the `sf` CLI to the preview org at all.** Use `curl` + `Authorization: Bearer $PREVIEW_TOKEN` for every call against the preview org (deploy, permset assign, frontdoor mint). Matches preview-core's in-memory `AuthInfo` trick — nothing is ever persisted.                                                                                                                         |
| 4   | `sf project deploy start` uses **SOAP by default**, which rejects JWTs. And it can't be used at all when the preview org isn't in `~/.sfdx`.                                                                        | Deploy via **REST Metadata API directly**: `sf project convert source` → zip → `curl -F` to `/services/data/vXX/metadata/deployRequest`.                                                                                                                                                                                                                                                                   |
| 5   | `sf project convert source` refuses to run unless **cwd contains `sfdx-project.json`** (absolute `--root-dir` doesn't override).                                                                                    | `cd "$PROJECT_ROOT"` first.                                                                                                                                                                                                                                                                                                                                                                                |
| 6   | (caller) `<required>true</required>` on a custom field **breaks permset deploy** (`You cannot deploy to a required field`).                                                                                         | Caller-supplied metadata must have `<required>false</required>` everywhere. Verify in Step 2.                                                                                                                                                                                                                                                                                                              |
| 7   | (caller) Lightning apps require **`<formFactors>Large</formFactors>`** or deploy fails.                                                                                                                             | Caller-supplied `<CustomApplication>` must include it. Verify in Step 2.                                                                                                                                                                                                                                                                                                                                   |
| 8   | (caller) LWC templates **reject JS expressions in attribute values** (`LWC1058`). E.g. `icon-name={completed ? 'a' : 'b'}` fails.                                                                                   | Caller must have precomputed in a JS getter. Verify in Step 2.                                                                                                                                                                                                                                                                                                                                             |
| 9   | `CustomApplication` **is not SOQL-queryable** (`sObject type ... is not supported`).                                                                                                                                | Query `AppDefinition.DurableId` or `AppMenuItem` instead.                                                                                                                                                                                                                                                                                                                                                  |
| 10  | Hand-built `/secur/frontdoor.jsp?sid=<PREVIEW_TOKEN>&retURL=...` shows the **login page** (frontdoor rejects JWT sids).                                                                                             | Mint an OTP via `POST /services/oauth2/singleaccess` with `Authorization: Bearer $PREVIEW_TOKEN`. Returns an `otp`-based URL that authenticates.                                                                                                                                                                                                                                                           |
| 11  | `sf config set target-org=<alias>` writes to project config; without `--global`, it errors if there's no `sfdx-project.json` in cwd.                                                                                | Run from `$PROJECT_ROOT` or pass `--global`. Only ever set the SOURCE-sandbox as target — never the preview org.                                                                                                                                                                                                                                                                                           |
| 12  | `PreviewOrgInfo` requires **15-char IDs** for `SourceOrg` and `User`. `sf org display` returns 18-char.                                                                                                             | Truncate: `${ID:0:15}`.                                                                                                                                                                                                                                                                                                                                                                                    |
| 13  | Writing `~/.sfdx/<username>.json` **leaks the JWT to disk** and pollutes `sf org list` with a phantom org that goes stale in 2 hours.                                                                               | Don't write a `<username>.json` auth file. Everything preview-org-side goes through `curl` with `Authorization: Bearer $PREVIEW_TOKEN`. Re-mint the token from `PreviewOrgInfo.AccessToken` when it expires. The one file we DO write, `~/.sfdx/<previewOrgId>-preview.json`, is identity-only (never contains a token).                                                                                   |

## The hard rules

**1. Do not import, require, or shell out to `PreviewEngine`, `OrgManager`, `PluginManager`, or any file under `packages/metadata-preview-core/` or `packages/salesforcedx-vscode-metadata-preview/`. Do not build the vsix. Do not install the extension. Do not add `@salesforce/metadata-preview-core` as a dependency.**

Everything the engine does — hitting `PreviewOrgInfo` via Tooling API, polling until `Status=CREATED`, deploying source with the JWT bearer, assigning permsets, minting a frontdoor URL — is doable directly with `sf` (for the SOURCE sandbox only) plus `curl` (for the preview org). That is what this skill does. The `packages/` code is a peer implementation, not a dependency.

**2. Never persist the preview-org token or an sfdx auth file for the preview org.** Every preview-org call is `curl` with `Authorization: Bearer $PREVIEW_TOKEN`. The only local file is `~/.sfdx/<previewOrgId>-preview.json` (keyed by the preview org's 18-char org ID), which contains identity fields only (orgId, recordId, username, instanceUrl, sourceOrgId, timestamps) — never a token. The filename suffix `-preview.json` keeps it out of `sf`'s auth loader (which looks for `<username>.json`).

**3. Do not edit the caller's metadata files** when validation or deploy fails. Surface which file to fix and stop — the caller decides what to change.

## The job — in order

Prerequisites (project scaffold, metadata generation) are the caller's responsibility. This skill only:

1. Resolves the source org: **the default `sf` org MUST be a Hyperforce sandbox**. Halt if not.
2. Validates the caller-supplied metadata locally (XML well-formed + cross-references intact) before touching the network.
3. Creates or reuses a preview org via the `PreviewOrgInfo` Tooling API.
4. Verifies the preview-org token works (no `sf` auth file, no alias).
5. Deploys the metadata via REST Metadata API directly (curl).
6. Assigns permsets via REST sObject insert (curl).
7. Mints a frontdoor URL via `POST /services/oauth2/singleaccess` and opens it.

## Step 1 — Resolve the source org (HARD GATE: default must be sandbox)

Preview orgs require a **Hyperforce sandbox**. Anything else (production, DevHub, scratch org, EDA sandbox) fails at Step 3 with `FUNCTIONALITY_NOT_ENABLED: Preview functionality is only available for Hyperforce sandboxes`.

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

  Populate the list under option 1 by running `sf org list --json | jq -r '.result.nonScratchOrgs[]? | select(.isSandbox == true) | "\(.alias // .username)  \(.instanceUrl)"'`. If empty, say "none authenticated — use option 2." **Stop here.** Do not create a preview org — return control to the user.

**Do not run `sf org login web` from inside the assistant** — it blocks on a browser callback and hits `AuthTimeoutError` after ~5 minutes. Always ask the user to run it themselves with the `!` prefix.

Verify the resolved sandbox is Hyperforce-eligible by looking at the instance URL: real Hyperforce sandbox URLs look like `orgfarm-*.sandbox.test1.my.pc-rnd.salesforce.com` or `<domain>.sandbox.my.salesforce.com`. If it's a `test.salesforce.com` login URL only, proceed — the eligibility check is server-side at Step 3 anyway.

At the end of Step 1 you have:

- `PROJECT_ROOT` — absolute path to the caller-supplied sfdx project
- `SANDBOX_ALIAS` — the default `sf` org, verified to be a Hyperforce sandbox

## Step 2 — Validate the caller-supplied metadata

Before hitting the network, sanity-check what the caller wrote. If anything fails, **halt and tell the user which file needs to be fixed** — do not attempt to fix it yourself.

Local checks (no network):

- Every LWC field reference points to a real field in `objects/<ObjectName>/fields/`.
- Every field name in the permset's `fieldPermissions` exists.
- The permset's `applicationVisibilities` name matches the app filename.
- The tab referenced in the app matches the tab filename.
- Every custom field has `<required>false</required>` (gotcha #6).
- The `CustomApplication` includes `<formFactors>Large</formFactors>` (gotcha #7).
- No LWC template has a JS expression in an attribute value (`{ … ? … : … }`) (gotcha #8).
- Every XML file is well-formed.

Preferred (if quick): `sf project deploy validate --source-dir "$PROJECT_ROOT/force-app" --target-org "$SANDBOX_ALIAS"` — server-side dry-run. Skip if slow.

If any check fails, **stop and tell the caller which file to fix** before Step 3. Do not deploy known-broken metadata.

## Step 3 — Create the preview org (direct Tooling API — no engine)

**Get 15-char IDs.** `PreviewOrgInfo` requires 15-char IDs for `SourceOrg` and `User`. `sf org display` returns 18-char. Truncate — the first 15 chars of an 18-char Salesforce ID are the raw 15-char form.

```bash
SOURCE_ORG_ID_18=$(sf org display --json --target-org "$SANDBOX_ALIAS" | jq -r '.result.id')
SOURCE_USERNAME=$(sf org display --json --target-org "$SANDBOX_ALIAS" | jq -r '.result.username')
USER_ID_18=$(sf data query --query "SELECT Id FROM User WHERE Username='$SOURCE_USERNAME'" --target-org "$SANDBOX_ALIAS" --json | jq -r '.result.records[0].Id')

SOURCE_ORG_15="${SOURCE_ORG_ID_18:0:15}"
USER_15="${USER_ID_18:0:15}"
```

**On rerun**, we don't know the preview org ID yet — look it up by scanning for a record whose `sourceOrgId` matches the current sandbox:

```bash
EXISTING=$(grep -l "\"sourceOrgId\": \"$SOURCE_ORG_ID_18\"" "$HOME"/.sfdx/*-preview.json 2>/dev/null | head -n1)
```

If `EXISTING` is set and its `expiresAt` is in the future, **re-fetch** the current `AccessToken` from `PreviewOrgInfo` (the server re-mints it) and reuse the preview org:

```bash
RECORD_ID=$(jq -r '.recordId' "$EXISTING")
PREVIEW_ORG_ID=$(jq -r '.orgId' "$EXISTING")
PREVIEW_LOGIN_URL=$(jq -r '.instanceUrl' "$EXISTING")
PREVIEW_USERNAME=$(jq -r '.username' "$EXISTING")
PREVIEW_TOKEN=$(sf data query \
  --query "SELECT AccessToken FROM PreviewOrgInfo WHERE Id='$RECORD_ID'" \
  --use-tooling-api --target-org "$SANDBOX_ALIAS" --json \
  | jq -r '.result.records[0].AccessToken')
```

Otherwise, **create a new `PreviewOrgInfo` record via Tooling API:**

```bash
RECORD_ID=$(sf data create record \
  --sobject PreviewOrgInfo \
  --values "SourceOrg=$SOURCE_ORG_15 User=$USER_15" \
  --use-tooling-api \
  --target-org "$SANDBOX_ALIAS" \
  --json | jq -r '.result.id')
```

If this call rejects with a Salesforce error, surface it verbatim and stop — the org is not eligible for preview orgs.

**Poll until `Status='CREATED'` with credentials present.** Poll every 10s, time out at 5 min:

```bash
DEADLINE=$(( $(date +%s) + 300 ))
while [ $(date +%s) -lt $DEADLINE ]; do
  ROW=$(sf data query \
    --query "SELECT Id, Status, PreviewOrg, Username, LoginUrl, AccessToken, ExpirationDate, ErrorCode, ErrorMessage FROM PreviewOrgInfo WHERE Id='$RECORD_ID'" \
    --use-tooling-api \
    --target-org "$SANDBOX_ALIAS" \
    --json)
  STATUS=$(echo "$ROW" | jq -r '.result.records[0].Status')
  case "$STATUS" in
    CREATED)
      HAS_TOKEN=$(echo "$ROW" | jq -r '.result.records[0].AccessToken != null and .result.records[0].Username != null and .result.records[0].LoginUrl != null')
      if [ "$HAS_TOKEN" = "true" ]; then break; fi ;;
    FAILED|EXPIRED)
      ERR_CODE=$(echo "$ROW" | jq -r '.result.records[0].ErrorCode')
      ERR_MSG=$(echo "$ROW"  | jq -r '.result.records[0].ErrorMessage')
      echo "Preview org creation failed: $ERR_CODE — $ERR_MSG" >&2
      # If ErrorCode = TEMPORARILY_UNAVAILABLE, wait 30s and retry the create ONCE.
      exit 1 ;;
  esac
  sleep 10
done
```

**Extract and persist.** Read the record fields:

```bash
PREVIEW_ORG_ID=$(echo "$ROW" | jq -r '.result.records[0].PreviewOrg')
PREVIEW_USERNAME=$(echo "$ROW" | jq -r '.result.records[0].Username')
PREVIEW_LOGIN_URL=$(echo "$ROW" | jq -r '.result.records[0].LoginUrl')
PREVIEW_TOKEN=$(echo "$ROW"    | jq -r '.result.records[0].AccessToken')
PREVIEW_EXPIRES=$(echo "$ROW"  | jq -r '.result.records[0].ExpirationDate')
```

Persist to `~/.sfdx/<PREVIEW_ORG_ID>-preview.json` (keyed by the preview org's 18-char ID):

```bash
mkdir -p "$HOME/.sfdx"
cat > "$HOME/.sfdx/${PREVIEW_ORG_ID}-preview.json" <<EOF
{
  "orgId": "$PREVIEW_ORG_ID",
  "recordId": "$RECORD_ID",
  "username": "$PREVIEW_USERNAME",
  "instanceUrl": "$PREVIEW_LOGIN_URL",
  "sourceOrgId": "$SOURCE_ORG_ID_18",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "expiresAt": "$PREVIEW_EXPIRES"
}
EOF
```

Never persist the token — only the record identity.

## Step 4 — Verify the token works (NO auth file, NO alias)

**Do NOT run `sf org login access-token`. Do NOT write `~/.sfdx/<username>.json`. Do NOT create an sfdx alias for the preview org.** Writing the auth file leaks a live JWT to disk, pollutes `sf org list` with a stale phantom org that expires in ~2 hours, and requires cleanup. Bash can achieve the same "in-memory only" behavior by never handing the token to `sf` at all — every preview-org call goes through `curl` with an `Authorization: Bearer $PREVIEW_TOKEN` header.

**Verify the token is live** with a single userinfo call (also fetches the 18-char org id, which downstream calls will need):

```bash
USERINFO=$(curl -sS -H "Authorization: Bearer $PREVIEW_TOKEN" \
  "$PREVIEW_LOGIN_URL/services/oauth2/userinfo")
FULL_ORG_ID_18=$(echo "$USERINFO" | jq -r '.organization_id')
if [ -z "$FULL_ORG_ID_18" ] || [ "$FULL_ORG_ID_18" = "null" ]; then
  echo "Preview-org token rejected by /oauth2/userinfo — re-fetch AccessToken from PreviewOrgInfo and retry." >&2
  exit 1
fi
API_VERSION="60.0"   # any recent version works; deploy/permset endpoints are version-suffixed
```

Keep `PREVIEW_TOKEN`, `PREVIEW_LOGIN_URL`, `FULL_ORG_ID_18`, and `API_VERSION` in shell variables. **They are the only handle to the preview org. Never write them to disk.**

If a later call fails with HTTP 401 (`INVALID_SESSION_ID`), the JWT expired (they have ~2 hour TTL). Re-fetch:

```bash
PREVIEW_TOKEN=$(sf data query \
  --query "SELECT AccessToken FROM PreviewOrgInfo WHERE Id='$RECORD_ID'" \
  --use-tooling-api --target-org "$SANDBOX_ALIAS" --json \
  | jq -r '.result.records[0].AccessToken')
```

The server re-mints on retrieve — no state on our side.

## Step 5 — Deploy the metadata (REST Metadata API via curl)

`sf project deploy start` can't be used here — it requires a persisted auth for the target org, and we deliberately don't have one for the preview org. Instead, we do exactly what the CLI does under the hood when `SF_ORG_METADATA_REST_DEPLOY=true`: package source → zip → `POST /metadata/deployRequest` with a bearer token.

**1. Convert source → mdapi format.** This still uses `sf` because it's a local file operation (no auth needed):

```bash
cd "$PROJECT_ROOT"
CONVERT_DIR="$(mktemp -d)/mdapi"
sf project convert source \
  --root-dir force-app \
  --output-dir "$CONVERT_DIR" \
  --json
```

`sf project convert source` reads `sfdx-project.json` from cwd — `cd $PROJECT_ROOT` first.

**2. Zip the mdapi output.**

```bash
DEPLOY_ZIP="$(mktemp -u).zip"
(cd "$CONVERT_DIR" && zip -qr "$DEPLOY_ZIP" .)
```

The zip's root must contain `package.xml` — `sf project convert source` produces that layout.

**3. POST the zip to the REST Metadata API.**

```bash
DEPLOY_OPTS='{"deployOptions":{"rollbackOnError":true,"singlePackage":true}}'
DEPLOY_REQ=$(curl -sS -X POST \
  -H "Authorization: Bearer $PREVIEW_TOKEN" \
  -F "entity_content=${DEPLOY_OPTS};type=application/json" \
  -F "file=@$DEPLOY_ZIP;type=application/zip" \
  "$PREVIEW_LOGIN_URL/services/data/v$API_VERSION/metadata/deployRequest")
DEPLOY_ID=$(echo "$DEPLOY_REQ" | jq -r '.id')
```

**4. Poll `/metadata/deployRequest/<id>?includeDetails=true` until `done=true`:**

```bash
DEADLINE=$(( $(date +%s) + 600 ))     # 10 min timeout
while [ $(date +%s) -lt $DEADLINE ]; do
  STATUS=$(curl -sS -H "Authorization: Bearer $PREVIEW_TOKEN" \
    "$PREVIEW_LOGIN_URL/services/data/v$API_VERSION/metadata/deployRequest/$DEPLOY_ID?includeDetails=true")
  DONE=$(echo "$STATUS" | jq -r '.deployResult.done')
  if [ "$DONE" = "true" ]; then break; fi
  sleep 5
done

SUCCESS=$(echo "$STATUS" | jq -r '.deployResult.success')
if [ "$SUCCESS" != "true" ]; then
  echo "Deploy failed. Component failures:" >&2
  echo "$STATUS" | jq -r '.deployResult.details.componentFailures[]? | "\(.componentType) \(.fullName) — \(.problem)"' >&2
  exit 1
fi
```

**5. Clean up temp files** (`rm -rf` the `mdapi` dir and `.zip`).

Common component failures — the caller must fix, not this skill:

- `FormFactors is required for Lightning apps` → the caller's app is missing `<formFactors>Large</formFactors>`. Surface and stop.
- `You cannot deploy to a required field: <Object>.<Field>` → the caller's field has `<required>true</required>` and the permset lists it in `fieldPermissions`. Surface and stop.
- `LWC1058: Invalid HTML syntax: unexpected-character-in-attribute-name` → the caller's template contains a JS expression in an attribute value. Surface and stop.
- `no CustomApplication named <X> found` (on the permset) → the app failed to deploy earlier in the same run; the permset is a downstream victim, not the root cause.

HTTP 401 during polling means the JWT expired. Re-fetch `PREVIEW_TOKEN` from `PreviewOrgInfo` (Step 4) and continue the same deploy — the deploy id is server-side and outlives the token.

## Step 6 — Assign permsets (REST sObject insert via curl)

`sf org assign permset` also needs a persisted auth, so we bypass it and insert `PermissionSetAssignment` rows directly via REST.

**1. Get the running user's Id** (the preview-org user):

```bash
PREVIEW_USER_ID=$(echo "$USERINFO" | jq -r '.user_id')
```

`USERINFO` was fetched in Step 4. `user_id` is 18-char.

**2. For each permset, look up its Id then create the assignment:**

```bash
for f in "$PROJECT_ROOT/force-app/main/default/permissionsets"/*.permissionset-meta.xml; do
  name=$(basename "$f" .permissionset-meta.xml)
  ENC=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "SELECT Id FROM PermissionSet WHERE Name='$name'")
  PS_ID=$(curl -sS -H "Authorization: Bearer $PREVIEW_TOKEN" \
    "$PREVIEW_LOGIN_URL/services/data/v$API_VERSION/query?q=$ENC" \
    | jq -r '.records[0].Id')
  if [ -z "$PS_ID" ] || [ "$PS_ID" = "null" ]; then
    echo "Permset $name not found in preview org (deploy may not have propagated yet)" >&2
    continue
  fi
  RESP=$(curl -sS -X POST \
    -H "Authorization: Bearer $PREVIEW_TOKEN" \
    -H "Content-Type: application/json" \
    -d "{\"AssigneeId\":\"$PREVIEW_USER_ID\",\"PermissionSetId\":\"$PS_ID\"}" \
    "$PREVIEW_LOGIN_URL/services/data/v$API_VERSION/sobjects/PermissionSetAssignment")
  # Idempotent handling: DUPLICATE_VALUE means "already assigned" — treat as success.
  ERR_CODE=$(echo "$RESP" | jq -r '.[0].errorCode // empty')
  if [ -n "$ERR_CODE" ] && [ "$ERR_CODE" != "DUPLICATE_VALUE" ]; then
    echo "Permset assign failed for $name: $(echo "$RESP" | jq -r '.[0].message')" >&2
  fi
done
```

`DUPLICATE_VALUE` is the code returned when the assignment already exists — it means idempotent success. Any other `errorCode` is a real failure; surface it and continue with the remaining permsets.

## Step 7 — Mint the frontdoor URL (POST /services/oauth2/singleaccess)

**Do not hand-build `/secur/frontdoor.jsp?sid=<PREVIEW_TOKEN>&retURL=...`.** The frontdoor endpoint rejects JWT `sid` values — the user sees a login prompt instead of the app. Also don't use `sf org open` — it requires a persisted auth we deliberately don't have.

The working approach: call `/services/oauth2/singleaccess` on the preview org with the JWT as bearer. The response is a one-time-use OTP-based URL that the frontdoor endpoint DOES accept.

**1. Resolve the app's `DurableId`** via REST query (`CustomApplication` is not SOQL-queryable, so use `AppDefinition`). Pick the app name from the caller-supplied metadata:

```bash
APP_NAME=$(basename "$(ls "$PROJECT_ROOT/force-app/main/default/applications"/*.app-meta.xml | head -n1)" .app-meta.xml)

ENC=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "SELECT DurableId FROM AppDefinition WHERE DeveloperName='$APP_NAME'")
APP_DURABLE_ID=$(curl -sS -H "Authorization: Bearer $PREVIEW_TOKEN" \
  "$PREVIEW_LOGIN_URL/services/data/v$API_VERSION/query?q=$ENC" \
  | jq -r '.records[0].DurableId // empty')

if [ -z "$APP_DURABLE_ID" ]; then
  # Fallback: use the object tab. Not as good — it opens in whatever app is active.
  OBJECT_NAME=$(basename "$(ls -d "$PROJECT_ROOT/force-app/main/default/objects"/*/ | head -n1)")
  START_PATH="/lightning/n/$OBJECT_NAME"
else
  START_PATH="/lightning/app/$APP_DURABLE_ID"
fi
```

**2. POST to `/services/oauth2/singleaccess`:**

```bash
ENC_START=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1], safe=""))' "$START_PATH")
SINGLEACCESS=$(curl -sS -X POST \
  -H "Authorization: Bearer $PREVIEW_TOKEN" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  --data "startURL=$ENC_START" \
  "$PREVIEW_LOGIN_URL/services/oauth2/singleaccess")
FRONTDOOR_URL=$(echo "$SINGLEACCESS" | jq -r '.frontdoor_uri // empty')
if [ -z "$FRONTDOOR_URL" ]; then
  echo "singleaccess did not return a frontdoor_uri: $SINGLEACCESS" >&2
  exit 1
fi
```

The returned `frontdoor_uri` contains an `otp=<token>` param that the frontdoor endpoint accepts. It's **one-time use** — a second click after the browser has consumed it will hit the login page. Re-mint by calling `singleaccess` again with the latest `PREVIEW_TOKEN`.

**3. Open in the default browser** (once — do not persist the URL):

```bash
case "$(uname)" in
  Darwin) open  "$FRONTDOOR_URL" ;;
  Linux)  xdg-open "$FRONTDOOR_URL" ;;
  *)      start "$FRONTDOOR_URL" ;;
esac
```

Print the URL to the terminal too so the user can share it, but note in the report that it's single-use.

Never persist `PREVIEW_TOKEN` or `FRONTDOOR_URL` to disk. The record ID in `~/.sfdx/<previewOrgId>-preview.json` is enough — re-mint tokens from `PreviewOrgInfo.AccessToken` and re-mint the frontdoor URL from `singleaccess` on demand.

## Step 8 — Report

Print, in this order:

1. **Project** used at `<PROJECT_ROOT>` (caller-supplied).
2. **Source sandbox**: `SANDBOX_ALIAS` + username.
3. **Prerequisites verified**: sfdx project + metadata (app, object, LWC, permset).
4. **Preview org**: orgId + username, persisted at `~/.sfdx/<previewOrgId>-preview.json`.
5. **Deploy**: succeeded; permsets assigned: `<comma-separated names>`.
6. **Frontdoor URL** on its own line: "Click this to land in the deployed `<AppName>` app. Single-use — re-run the skill to re-mint."
7. Confirmation the browser was opened.

Keep it tight — the URL is what the user is watching for.

## Step 9 — Teardown (when the user asks to delete the preview org)

If the user says "delete the preview org" or similar:

```bash
# 1. Delete the PreviewOrgInfo record on the SOURCE sandbox (this releases the preview org).
sf data delete record \
  --sobject PreviewOrgInfo \
  --record-id "$RECORD_ID" \
  --use-tooling-api \
  --target-org "$SANDBOX_ALIAS" \
  --json

# 2. Remove the persisted record so the next skill invocation creates a fresh preview.
rm -f "$HOME/.sfdx/${PREVIEW_ORG_ID}-preview.json"
```

Because we never wrote `~/.sfdx/<username>.json` or an alias entry in `~/.sfdx/alias.json`, there's nothing to clean up in the `sf` auth store. The sfdx project files themselves stay — teardown only removes the preview org and the identity record.

Discover the record by scanning `~/.sfdx/*-preview.json` for a `sourceOrgId` matching the current sandbox, then read `orgId` and `recordId` from it.

## Failure handling

- **Prerequisite check fails**: halt with the message from the prerequisite section — do not try to generate metadata yourself.
- **Step 1 `sf org login web` times out with `AuthTimeoutError`**: this always happens when run from inside the assistant. Ask the user to run the command themselves with the `!` prefix.
- **Step 3 `sf data create record` returns `FUNCTIONALITY_NOT_ENABLED: Preview functionality is only available for Hyperforce sandboxes`**: the Step 1 gate should have caught this — the default org is not a Hyperforce sandbox despite `isSandbox=true`, or the URL isn't Hyperforce-eligible. Halt and ask the user to switch their default to a Hyperforce sandbox.
- **Poll shows `Status='FAILED'` with `ErrorCode='TEMPORARILY_UNAVAILABLE'`**: wait 30s and retry the create **once**. If it fails again, stop.
- **Poll shows `Status='FAILED'` with any other `ErrorCode`**: surface `ErrorCode` + `ErrorMessage`; stop.
- **Poll shows `Status='EXPIRED'`**: creation aged out; stop.
- **Poll timeout (5 min, no CREATED)**: surface "preview org creation timed out"; stop. Do not silently retry.
- **You catch yourself typing `sf org login access-token` or writing to `~/.sfdx/<username>.json`**: stop. This skill deliberately does not authenticate `sf` to the preview org.
- **`curl` returns HTTP 401 `INVALID_SESSION_ID`**: the JWT expired (~2h TTL). Re-fetch from `PreviewOrgInfo.AccessToken` via the SOURCE sandbox and retry the failing call.
- **`sf project convert source` returns `InvalidProjectWorkspaceError: <cwd> does not contain a valid Salesforce DX project`**: `cd` into `$PROJECT_ROOT` first. Absolute path in `--root-dir` doesn't override the cwd check.
- **Deploy `POST /metadata/deployRequest` returns HTTP 400 with `INVALID_TYPE`**: the multipart body is malformed. Verify `entity_content` is a `type=application/json` part and `file` is a `type=application/zip` part; both are required.
- **Deploy `componentFailures` includes `FormFactors is required for Lightning apps`**: caller's app is missing `<formFactors>Large</formFactors>`. Surface and stop.
- **Deploy `componentFailures` includes `You cannot deploy to a required field: <Field>`**: caller's field has `<required>true</required>`. Surface and stop.
- **Deploy `componentFailures` includes `LWC1058: Invalid HTML syntax`**: caller's template has a JS expression in an attribute value. Surface and stop.
- **Deploy `componentFailures` includes `no CustomApplication named X found` on the permset**: the app failed to deploy in the same run — the permset error is a cascade. Fix the app failure first.
- **Browser opens frontdoor URL but shows login page**: you either (a) built the URL with `sid=<PREVIEW_TOKEN>` (JWTs are rejected — mint via `/services/oauth2/singleaccess` instead), or (b) reused an already-consumed OTP URL (they're single-use — re-mint).
- **`/services/oauth2/singleaccess` returns HTTP 401**: token expired. Re-fetch and retry.
- **`AppDefinition` query returns zero rows**: deploy hasn't propagated yet. Wait 10s and re-query. `CustomApplication` is NOT SOQL-queryable, so don't fall back to that.

## Idempotency

- Same sandbox, same `PROJECT_ROOT`: preview org reused (discovered by scanning `~/.sfdx/*-preview.json` for a matching `sourceOrgId`), deploy repeats.
- Force a new preview org: delete `~/.sfdx/<previewOrgId>-preview.json` before rerun.

## What NOT to do

- **Do not scaffold the sfdx project, ask for an app description, or generate metadata.** Those are prerequisites — the caller is responsible for them. If any is missing, halt and say which one.
- **Do not edit the caller's metadata files** when the deploy fails. Surface `componentFailures[]` verbatim and stop — the caller decides what to fix.
- **Do not import from `packages/metadata-preview-core/` or `packages/salesforcedx-vscode-metadata-preview/`.** Not by relative path, not by `file://` URL, not via `require`. This skill is standalone.
- **Do not build the vsix.** No `npm run package`, no `code --install-extension`.
- **Do not add `@salesforce/metadata-preview-core` or `@salesforce/metadata-preview-vsce` as dependencies.**
- **Do not proceed if the default `sf` org isn't a sandbox.** This is a hard gate. Do not silently fall back to another authenticated sandbox from `sf org list`.
- **Do not call `PreviewOrgInfo` against a non-sandbox org** and rely on the server error — check `isSandbox` locally first.
- **Do not run `sf config set target-org=<alias>`.** Pass `--target-org "$SANDBOX_ALIAS"` explicitly to every `sf` command instead.
- **Do not open `/lightning/n/<ObjectName>` when you can open the app itself.** Query `AppDefinition.DurableId` and open `/lightning/app/<DurableId>` for the deployed app.
- **Do not run `sf org login web` from inside the assistant.** It blocks; hand it to the user with the `!` prefix.
- **Do not use `sf org login access-token` with `PreviewOrgInfo.AccessToken`.** The token is a JWT and this CLI command rejects JWTs.
- **Do not write `~/.sfdx/<username>.json` or add the preview org to `~/.sfdx/alias.json`.** That leaks a live JWT to disk and pollutes `sf org list` with a phantom org.
- **Do not use `sf project deploy start`, `sf org assign permset`, or `sf org open` against the preview org.** All three need a persisted auth for the target org and we deliberately don't have one. Use REST (curl) directly.
- **Do not deploy from outside the project root.** `sf project convert source` requires `sfdx-project.json` in cwd.
- **Do not SOQL-query `CustomApplication`.** It's not queryable. Use `AppDefinition` or `AppMenuItem`.
- **Do not hand-build `/secur/frontdoor.jsp?sid=<JWT>`.** The endpoint rejects JWTs and shows a login page. Use `singleaccess` instead.
- **Do not persist the preview-org `AccessToken`.** It's a live bearer credential; re-fetch from `PreviewOrgInfo.AccessToken` on rerun.
- **Do not skip validation** (Step 2). Deploying known-broken metadata wastes a network roundtrip.

## Reference — what the underlying API looks like

The `PreviewOrgInfo` Tooling sObject has these fields (all read by name, no engine code involved):

| Field            | Type       | Notes                                                                                                |
| ---------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| `Id`             | id         | The record ID (18-char in query results).                                                            |
| `SourceOrg`      | string(15) | Sandbox org ID, 15-char form.                                                                        |
| `User`           | string(15) | Requesting user ID, 15-char form.                                                                    |
| `Status`         | picklist   | `IN_PROGRESS` / `CREATED` / `FAILED` / `EXPIRED`.                                                    |
| `PreviewOrg`     | string(15) | Created preview org ID. Present when `Status='CREATED'`.                                             |
| `Username`       | string     | Preview-org user username. Present when `Status='CREATED'`.                                          |
| `LoginUrl`       | string     | Preview-org instance URL. Present when `Status='CREATED'`.                                           |
| `AccessToken`    | string     | Preview-org OAuth access token — server re-mints on retrieve, never persist.                         |
| `ExpirationDate` | datetime   | Preview-org lifetime (typically 30 days).                                                            |
| `ErrorCode`      | string     | Present when `Status='FAILED'`. `TEMPORARILY_UNAVAILABLE` is retryable; everything else is terminal. |
| `ErrorMessage`   | string     | Human-readable failure detail.                                                                       |

Create with `sf data create record --sobject PreviewOrgInfo --values "SourceOrg=<15> User=<15>" --use-tooling-api`. Poll with `sf data query --use-tooling-api`. Both go through the source (sandbox) connection.
