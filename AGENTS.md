# Agent conventions

## Workflow

- Work on a typed branch (`feat/...`, `fix/...`, `chore/...`, etc.) and land changes through a pull request; direct pushes to `main` are blocked.
- Treat every task as authorizing commits unless the user opts out. Commit each complete logical unit as soon as its applicable checks pass; never leave completed work uncommitted.
- Pause for genuine forks: design tradeoffs, scope cuts, and UX or performance changes. Present the viable options and a recommendation; proceed without asking when a choice is mechanical and has one sensible answer.
- Treat every unforeseen bug, race, wrong assumption, or unhandled case as a fork. Raise it before designing or writing a fix, even when the fix seems mechanical.
- A known race, corruption risk, or correctness bug requires a real fix. If no feasible fix exists, state that directly instead of presenting the bug as an option.
- Optimize for a readable final design, not the smallest diff. Make and commit a behavior-preserving preparatory refactor first when it clarifies the behavior change; avoid speculative abstractions and redundant work.
- Do not consider work complete until Validation and the two-axis Code Review (see below) have both passed; pushing or opening a PR without the review is a violation.

## Validation

Before each commit, compare its complete diff with the filters in `.github/workflows/ci.yml` and run every matching local check:

| Filter | Working directory | Command |
| --- | --- | --- |
| `rust` | repository root | `cargo clippy --tests -- -D warnings` |
| `rust` | repository root | `cargo test` |
| `fmt` | repository root | `cargo fmt --check` |
| `tests` | repository root | `pnpm test` |
| `lint` | repository root | `pnpm run lint` |
| `prettier` | repository root | `pnpm run format:check` |
| `svelte-check` | repository root | `pnpm run check` |
| `e2e` | repository root | `pnpm run test:e2e` |

CI also fails when a function scores above 30 on [CRAP](https://github.com/minikin/cargo-crap), i.e. is complex and barely tested: Rust functions a pull request changes, and every function in the frontend's JavaScript and TypeScript files. Functions inside `.svelte` files are not scored. Fix a violation by adding tests or by splitting the function; there is no allowlist. To check locally:

```bash
# Rust (needs cargo-llvm-cov 0.9.4 and cargo-crap 0.13.0)
cargo llvm-cov --workspace --locked --lcov --output-path target/lcov.info
cargo crap --workspace --lcov target/lcov.info --base origin/main --fail-changed

# Frontend
pnpm run test --coverage && pnpm run crap
```

- Install the Playwright browser once with `pnpm exec playwright install chromium` if needed.
- After changing a workflow, run `actionlint` in addition to its matching checks.
- After changing `.github/renovate.json5`, validate the config with `npx --yes -p renovate@latest renovate-config-validator .github/renovate.json5`.
- After changing `release-please-config.json` or `.release-please-manifest.json`, keep them prettier-clean and valid JSON: `pnpm exec prettier --check release-please-config.json .release-please-manifest.json` (both files are covered by `pnpm run format:check`; neither is in `.prettierignore`).
- Every commit must compile, pass its tests, and be format- and lint-clean. Do not create WIP commits that depend on a later commit to become green.

## GitHub Actions

- Pass `${{ }}` expressions to `run:` blocks through `env:` and reference shell variables in the script; never embed expressions directly in the script.
- Pin actions to commit SHAs with a `# vN` comment, for example `@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7`.
- When a release workflow adds or changes a tool installed by actions such as `baptiste0928/cargo-install` or `anchore/scan-action/download-grype`, update `.github/workflows/cache-tools-reusable.yml` to cache the tool or database.

## Linux Packaging

- Test AUR packaging from the repository root with `~/.local/bin/test-aur-local --variant=both`; use `source` or `bin` for one package. `--no-build` is only for generator/lint smoke tests, `--no-install` skips binary installation, and `--no-cleanup` or `--keep-dir=<path>` retains artifacts.
- Tauri packages `CHANGELOG.md` as `/usr/share/doc/zux/changelog.gz` for deb and `/usr/share/doc/zux/changelog` for rpm. Keep `bundle.linux.deb.changelog` and `bundle.linux.rpm.files` in `src-tauri/tauri.conf.json` pointed at that upstream Markdown, not a Debian-format changelog.
- `docs/zux.1` ships as `/usr/share/man/man1/zux.1` through Tauri and `packaging/aur/generate-zux.sh`. Keep it and README's `Command line options` synchronized with every `clap::Parser` `Cli` flag in `src-tauri/src/lib.rs`, including Linux-only NVIDIA/dmabuf flags.
- `CHANGELOG.md` and the `vMAJOR.MINOR.PATCH` tags are managed by release-please (`release-please-config.json` + `.release-please-manifest.json`); never edit the changelog or push version tags manually. Merge the `release-please` Release PR to tag and open a draft release; the release workflow uploads all assets into the draft and publishes it automatically once every build job is green, which fires downstream `release: [released]` packaging workflows. Never publish a draft by hand. Version bumps land in the Release PR for `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `Cargo.lock` (release-please bumps the first three via `extra-files`; a `sync-cargo-lock` job relocks the fourth); release jobs check out the release SHA directly without re-setting versions.

## Rust

- Use 4-space indentation and Rust edition 2024.
- Fallible Tauri commands return `Result<_, String>`; internal functions return `Result<_, Box<dyn std::error::Error>>`.
- Log through `log`; use `log::debug!` for debug messages.
- Structs derive `Clone, Serialize, Debug, PartialEq`; enums derive `Clone, Serialize, Debug`.
- Tagged enums use `#[serde(tag = "type", content = "data")]` and `#[serde(rename = "kebab-case")]` on variants.
- CLI types derive `clap::Parser`; use snake_case fields. Preserve existing short aliases (`-I`, `-d`, `-e`, `-n`, `-v`); prefer long-form-only for new flags.

## JavaScript / TypeScript / Svelte

- Use no semicolons, single quotes, 2-space indentation, and trailing commas in multiline constructs.
- Name components in PascalCase (`NodeDetail.svelte`), utilities in kebab-case (`store.ts`), functions and variables in camelCase, and types in PascalCase.
- Group imports as Svelte, third-party, then local. Use `import type { ... }` for type-only imports.
- Use Svelte 5 runes such as `$state()` and `$effect()`, `onclick` rather than `on:click`, and SvelteKit `+page.svelte` / `+layout.js` conventions.
- Build graph stores with `writable`, `derived`, and `get` from `svelte/store`; use `Map` and `Set` rather than plain objects for graph data.
- Pin devDependencies exactly (`"3.0.10"`) and runtime dependencies with a caret (`"^2"`).
- Prefix frontend logs with `[zux]`. Use `console.debug` for startup diagnostics, `console.warn` for caught non-fatal errors, and `console.error` for failures; do not commit `console.log` calls.
- Text inputs (`<input type="text|search|email|url">`, `<textarea>`) must include `autocapitalize="none" autocomplete="off" autocorrect="off" spellcheck="false"` unless capitalization is explicitly desired (e.g., name fields).

## Commits

- Use conventional commit subjects (`feat:`, `fix:`, `chore:`, etc.) and `vMAJOR.MINOR.PATCH` tags.
- Keep commits meaningful, self-contained, and as small as practical. Include a behavior's tests with that behavior.
- Explain why in the commit message rather than paraphrasing the diff. Wrap body lines at 72 characters; subjects should normally stay within 80.
- Add both trailers to every regular commit and every `amend!` replacement with `--trailer`; plain `fixup!` messages are discarded and need no trailers. Never use `--author` or `--committer` for attribution:

  ```text
  Co-authored-by: <tool> <noreply address>
  Assisted-by: <tool> (<model-name>)
  ```

  Name the agent tool that made the commit and the model it ran. When your tool prescribes its own co-author line, use exactly that line (e.g. `Co-authored-by: opencode <noreply@opencode.ai>`).

### Refining Existing Commits

- Refine work already represented by a commit with `git commit --fixup=<sha>`, including when the target is `HEAD`. Ask the user when a refinement does not map cleanly to one target.
- If the refinement makes the target message inaccurate, use `git commit --fixup=amend:<sha>`. The replacement message must begin with its own subject and repeat both attribution trailers; prefer the prefilled editor over constructing it manually.
- Keep each `fixup!` or `amend!` commit self-contained. Never amend, reorder, autosquash, or otherwise fold fixups into their targets; the user decides when to do that.

## Code Comments

- Explain non-obvious reasons for the code's current shape. Put development history and comparisons with removed alternatives in the commit message instead.
- A comment should make sense to someone seeing the current file for the first time. If it would not be written from scratch, remove it.
- Match neighboring routine call sites: an ordinary helper call does not need a comment when equivalent calls are uncommented.

## Code Review

This is a mandatory gate. Do not push, do not open a PR, and do not
declare a task complete until the two-axis review has run and its
findings are fixed.

- **When:** after Validation passes on the final commit(s), before
  `git push` and before `gh pr create`. Re-run after every fixup that
  touches `src/`, `src-tauri/`, or docs.
- **How:** load the `code-review` skill (skill tool `name: "code-review"`).
  Pin the fixed point to `main` (use `origin/main` if `main` is stale)
  and pass `git diff main...HEAD` (three-dot, merge-base) plus
  `git log main..HEAD --oneline`. The skill spawns two parallel
  sub-agents — **Standards** (this file plus the Fowler smell baseline
  defined in the skill) and **Spec** (originating issue/spec/request;
  reports "no spec available" if none exists) — then aggregates.
- **Report:** paste both axes verbatim under `## Standards` / `## Spec`,
  do not merge or rerank them. End with a one-line summary: total
  findings per axis and the worst issue within each axis. Fix defects
  before pushing.
- After adding changes to an open pull request, update its description
  so the summary and issue references cover the cumulative branch.
- Keep pull request descriptions to summary and issue references; omit
  testing recaps, CI and Validation already cover those.
