# Test

Open this repository in VSCode. Run `Run Extension`.

From the CLI: `npm ci`, then `npm run compile`, `npm run lint`, `npx prettier --check .`, and `npm test` (on headless Linux use `xvfb-run -a npm test`). CI runs the same checks plus actionlint on the workflows.

# Publish

Releases are automated: pushing a tag like `v0.0.8` runs the `Release` workflow, which runs the checks, builds the `.vsix`, creates a GitHub release with the vsix attached, and publishes to the VS Code Marketplace.

Publishing uses [Marketplace Trusted Publishing](https://aka.ms/vsm/trustedpublishing) (OIDC): the workflow runs `vsce publish --oidc`, which exchanges a short-lived GitHub Actions OIDC token for a Marketplace credential, so no long-lived PAT is stored in the repo. One-time setup, done once by a publisher owner:

1. Go to https://marketplace.visualstudio.com/manage/publishers/skiplabs and open the **Trusted Publishing** tab
2. **Create** a policy: name `Release workflow`, repository owner `SkipLabs`, repository `vscode-skip`, workflow `release.yml`, environment left empty
3. The first successful publish activates the policy permanently

The workflow prefers `--oidc` and only falls back to the `VSCE_PAT` repository secret if the OIDC exchange fails. Azure DevOps global PATs are retired on 2026-12-01, so delete the `VSCE_PAT` secret once the policy is active. Optional hardening: add `environment: release` to the `release` job (with required reviewers for manual runs) and set the policy's environment field to `release`.

Open VSX: the same release also publishes to [Open VSX](https://open-vsx.org). `ovsx` (>= 1.4) uses OIDC trusted publishing automatically when the job can request an OIDC token (it can), falling back to the `OVSX_PAT` secret. One-time setup: sign in at open-vsx.org, open the `skiplabs` namespace settings, and add a trusted publisher for repository `SkipLabs/vscode-skip` + workflow `release.yml`.

To cut a release:

1. Bump `version` in `package.json` and add a `CHANGELOG.md` entry
2. Commit and push to `main`
3. `git tag v0.0.8 && git push origin v0.0.8`

Only `v*` tag pushes publish; a manual `workflow_dispatch` run executes the checks and packaging but does not create a release or publish.

Manual fallback: run `npx vsce package` and upload the vsix at https://marketplace.visualstudio.com/manage/publishers/skiplabs
