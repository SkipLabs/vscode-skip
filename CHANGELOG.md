# Change Log

## Unreleased

- New language features: document highlights, find-all-references (Shift+F12), workspace-wide symbol search (Ctrl+T), and project-wide rename (F2)
- Go-to-definition, references, and rename now run off a cached per-file symbol index (comments/strings masked out): repeat lookups are instant and comment/string false positives are gone; search defaults to 2000 files (`skip.maxFilesToSearch`) with a wallclock budget on cold index passes (`skip.searchTimeBudgetMs`, default 2000)
- Hover a symbol to preview its declaration (kind + source line)
- Grammar: call sites highlighted (`entity.name.function.call`); folding markers now cover `class`/`trait`/`fun` blocks in addition to modules
- CI runs `npm audit --omit=dev`; a daily stale bot marks old issues/PRs (60 days) and closes them after 7 more
- Snippets for module, module alias, class, trait, function, memoized function, and main
- Formatting robustness: kill `skfmt` after 30s if it hangs
- Definition and workspace-symbol scans read files directly instead of opening editors
- Marketplace listing: extension icon, README badges, and a Marketplace install link
- Repo hygiene: PR and issue templates, grouped Dependabot updates with PR limits, and an "Extension Tests" launch config
- Release workflow also publishes to Open VSX via OIDC trusted publishing when configured (falls back to `OVSX_PAT`)

## 0.0.8

- Automated releases: pushing a `v*` tag builds the vsix, creates a GitHub release, and publishes to the VS Code Marketplace via OIDC trusted publishing (`vsce publish --oidc`, no PAT stored), falling back to the `VSCE_PAT` secret if the OIDC exchange fails; `workflow_dispatch` runs the checks and packaging only (no publish), and CI lints the workflows with actionlint
- Release workflow uses `softprops/action-gh-release` v3 and CI runs on Node 24 with actions/checkout and actions/setup-node v7
- Dev toolchain upgrades: ESLint 10 (flat config) with typescript-eslint 8.75, `@types/node` 26, `@vscode/test-cli` 0.0.16; `@types/vscode` 1.150 with `engines.vscode` raised to `^1.150.0`
- Grammar: hardened to match `SkipLexer.sk` (numeric literals, template-string escapes, doc comments, annotations, `!`/`.!` operators) and new keywords: `never` type, contextual `open` modifier, `#forEachConcreteChild` macro; `memoized` is highlighted as a function modifier again
- Language configuration: indentation rules, doc-comment onEnter rules, and module folding markers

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
