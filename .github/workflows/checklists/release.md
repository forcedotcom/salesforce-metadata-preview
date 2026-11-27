# Release Checklist

> Workflows: [prepareRelease.yml](../prepareRelease.yml) opens the release PR, and [releasePackage.yml](../releasePackage.yml) runs when it is merged.

## Before Starting

- [ ] All intended changes are merged to `main`
- [ ] CI is green on `main`
- [ ] You have confirmed the correct bump type (patch/minor/major) for this release

## Already Completed (by Prepare Release workflow)

The `prepareRelease.yml` workflow has already:

- [x] Created the `release/<package>@<version>` branch from `main`
- [x] Bumped the version in the package's `package.json`
- [x] Generated an initial CHANGELOG entry
- [x] Opened this PR targeting `main`

## Review

- [ ] Version in `package.json` matches the expected release version
- [ ] CHANGELOG entry is accurate and complete -- add any missing items
- [ ] No unintended file changes in the diff
- [ ] If `preview-core`: the extension's dependency on `@salesforce/metadata-preview-core` was updated to the new version

## After Merge

> Do **not** squash merge this PR. Use a regular merge commit.

After merging, `releasePackage.yml` triggers automatically. You should:

- [ ] Monitor the workflow run in the **Actions** tab

## Publishing

Each registry publishes only when its repository variable is set to `true`. Unset means the release is tagged and released on GitHub, but nothing is published.

| Registry            | Variable                  | Secret                       | Package        |
| ------------------- | ------------------------- | ---------------------------- | -------------- |
| VS Code Marketplace | `VSCE_PUBLISHING_ENABLED` | `VSCE_PERSONAL_ACCESS_TOKEN` | `vscode-ext`   |
| Open VSX            | `OVSX_PUBLISHING_ENABLED` | `IDEE_OVSX_PAT`              | `vscode-ext`   |
| npm                 | `NPM_PUBLISHING_ENABLED`  | `NPM_TOKEN`                  | `preview-core` |

## Verify

- [ ] Git tag `<package>@<version>` was created
- [ ] GitHub Release exists with correct release notes
- [ ] For `vscode-ext`: verify VSIX artifact is attached to the GitHub Release
- [ ] For each enabled registry: verify the new version is listed there
- [ ] Communicate the release to the team
