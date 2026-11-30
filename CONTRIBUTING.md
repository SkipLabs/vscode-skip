# Test

Open this repository in VSCode. Run `Run Extension`.

# Publish

Releases are automated: pushing a tag like `v0.0.8` runs the `Release` workflow, which runs the checks, builds the `.vsix`, creates a GitHub release with the vsix attached, and publishes to the VS Code Marketplace when the `VSCE_PAT` repository secret is set (create a Personal Access Token at https://marketplace.visualstudio.com/manage/publishers/skiplabs).

To cut a release:

1. Bump `version` in `package.json` and add a `CHANGELOG.md` entry
2. Commit and push to `main`
3. `git tag v0.0.8 && git push origin v0.0.8`

Manual fallback: run `npx vsce package` and upload the vsix at https://marketplace.visualstudio.com/manage/publishers/skiplabs
