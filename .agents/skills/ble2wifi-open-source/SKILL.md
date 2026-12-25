---
name: ble2wifi-open-source
description: Follow the BLE2WiFi contribution workflow for feature development, fixes, tests, documentation, dependencies, CI, packaging, pull request review and merging, and releases in this repository.
---

# BLE2WiFi open-source workflow

Use [CONTRIBUTING.md](../../../CONTRIBUTING.md) for contribution and bilingual documentation rules, [SECURITY.md](../../../SECURITY.md) for private vulnerability reporting, and [the PR template](../../../.github/PULL_REQUEST_TEMPLATE.md) for review evidence.

## Scope and branch

- Define the intended behavior and acceptance criteria. For a non-trivial change, link the existing issue or discussion and use it to track scope. Check affected simulator, Electron, iOS, Android, and WebSocket/DeviceProfile contracts before changing shared behavior.
- Inspect the worktree, staged changes, current branch, and remotes first. Fetch the canonical upstream and use its current `main` as the base. Create one branch per change, for example `feat/capture-preview`, `fix/replay-timeout`, `docs/profile-examples`, `chore/update-ci`, or `release/v0.2.0`. Reuse an existing branch for the same change. For a fork, use upstream `main` as the base and push the topic branch to the fork.
- Preserve existing user edits. If a branch switch risks disturbing them, use a separate Git worktree. Stage explicit paths or hunks for the task, inspect `git diff --cached`, and commit focused changes with English messages. Keep the `main` branch for PR merges and follow-ups through new PRs.

## Verify the change

- Start with `git diff --check` and `npm run check`. Choose related tests from [the CI workflow](../../../.github/workflows/ci.yml) and the contributor guide. Include regression coverage for changed behavior. Exercise legacy clients and existing profiles when changing a shared API, schema or protocol, and record any intentional breaking change and migration steps.
- Refresh Electron's local simulator dependency with `npm --prefix electron ci` before running Electron or UI tests against simulator edits. Select the relevant UI, Swift, or Android tests when those entry points change. For docs, release metadata, or packaging, run `npm run check:release`. For changes to the published simulator package, also run `npm run test:pack`.
- Update affected English and Simplified Chinese guide pairs and add user-visible changes to `CHANGELOG.md`. Check the diff and commits for credentials, personal data, private captures, and generated outputs. Use the [real-device acceptance manual](../../../docs/real-device-acceptance.md) for hardware claims and record unrun cases as `NOT RUN` or `BLOCKED` with the reason.

## Open and merge a pull request

- When the requested workflow includes publishing the change, verify the destination and use the authorized account to push the topic branch. Open a PR targeting canonical `main`. Use a draft while implementation or required verification is pending. Include scope, acceptance criteria, the linked issue when applicable, exact checks and results, and any compatibility or platform limits. If GitHub access is unavailable, leave the local branch and the PR description ready for submission.
- Review the full PR diff and the status for its current revision. Address review feedback and conflicts, update the branch from `main` when required, and rerun affected checks after changes. Mark the PR ready once its scope and verification are complete. Observe required status checks, review requirements, and branch protection as configured on GitHub.
- Merge through the PR once the maintainer has authorized it, required checks and approvals are satisfied, and review blockers are resolved. Use a permitted merge method, with squash as the default for a focused PR when available. Verify the PR shows as merged and the merge commit is on canonical `main`. Clean up the merged topic branch after checking for subsequent work on it. For a revert or hotfix, use a new branch and PR from current `main`.

## Release

Use [RELEASING.md](../../../RELEASING.md) to prepare synchronized versions and release notes in a PR. After merge, use a clean checkout of the intended commit on canonical `main`, validate the matching tag before pushing it, then inspect the release workflow and draft assets. Treat merging, pushing a release tag, and publishing a release or registry package as distinct maintainer actions.
