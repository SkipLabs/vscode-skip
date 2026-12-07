# Change Log

## Unreleased

- Automated releases: pushing a `v*` tag builds the vsix, creates a GitHub release, and publishes to the VS Code Marketplace via OIDC trusted publishing (`vsce publish --oidc`, no PAT stored), falling back to the `VSCE_PAT` secret if the OIDC exchange fails

## 0.0.7

- Go to Definition across project files, with result/file limits and `target`/`tests` exclusion
- Document Symbols for modules, classes, traits, functions, constants, and types
- Formatting via `skfmt` using UTF-8 to preserve special characters
- Grammar: more keywords (`continue`, `Char`, `extension`, ...), pattern matching no longer treated as a class definition, definitions in comments ignored
- Grammar: avoid variable-length lookbehind so the grammar loads in TextMate engines that require fixed-length lookbehinds
- Fix: escape the searched word before building the definition regex
- Add ESLint config, extension tests, a lockfile in sync with `package.json`, and CI

## 0.0.5

- Basic provider for Go to Definition
- Basic provider for Document symbols

## 0.0.2

- Formatting using `skfmt`.

## 0.0.1

- Syntax highlighting.
