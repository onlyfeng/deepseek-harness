# Agent Note: Fork-hosted CI replacement

Status: implemented

English | [中文](2026-08-26-fork-hosted-ci-replacement.zh.md)

## Problem

[CI](../../../../.github/workflows/ci.yml) binds its static, coverage, and consumer jobs to the private runner label `dsh-ubuntu-24-04-16core`. [CI Windows](../../../../.github/workflows/ci-windows.yml) binds every job to `dsh-windows-2025-16core` / `dsh-win-ci`. This fork cannot allocate those pools, so those jobs queue indefinitely and `all checks passed` / `windows checks passed` never settle. Branch protection that requires those aggregates therefore never completes.

Disabling the upstream `CI`, `CI Windows`, and `CI master` workflows also stops their hosted jobs, including the Node compatibility matrix in `ci.yml` and the Wine Windows checks in `ci-master.yml`. [CI Python](../../../../.github/workflows/ci-python.yml) runs on hosted runners and stays enabled.

Editing `ci.yml` or `ci-windows.yml` to retarget those private-runner jobs onto hosted runners would restore a signal, but every upstream sync of those frequently changing files would conflict.

## Decision

[`.github/workflows/fork-ci.yml`](../../../../.github/workflows/fork-ci.yml) is the required pull-request and `dev/compat` push gate on `onlyfeng/deepseek-harness`. The file does not exist upstream, so merging `master` does not conflict with it. Operators disable the upstream `CI`, `CI Windows`, and `CI master` workflows on this fork; all three bind jobs to private runner labels this fork cannot allocate. [`CI Python`](../../../../.github/workflows/ci-python.yml) and [`Build PR preview`](../../../../.github/workflows/build-preview-cloudflare.yml) run on hostable runners upstream (`ubuntu-latest`, with a Linux-failover switch defaulting to it) and stay enabled; `Build PR preview`'s required build step already runs the same official `pnpm run build` this workflow's `artifacts` job runs, and its Cloudflare upload step is `continue-on-error`, so a missing Cloudflare secret does not fail the check. The workflow files themselves stay unmodified.

`fork checks passed` depends on every job this workflow can run on standard hosted runners:

- `static` runs `pnpm run check:ci:static` with complete history and `DSH_ARCHIVE_BASE_REF` (the pull-request base SHA, or `github.event.before` on a `dev/compat` push), then `build:lib:host`, then `typecheck:contracts-ready` and `lint:contracts-ready`. The static aggregate owns runtime-closure, workspace constraints, package invariants, Cordis config, documentation, catalogs, module-graph, and `knip`; typecheck and lint stay in this job because the static aggregate does not own them. Client tsc resolves generated Typert remotes under package `remote` subpaths, so the Host contract build must precede it — the same `typertContractsGate()` ordering the upstream consumer lane uses.
- `snapshots` prepares bubblewrap with `scripts/prepare-ci-bubblewrap.sh`, installs Playwright Chromium with `--with-deps` (lib-mode `test:snapshot` includes `apps/web/tests/**/*.snapshot.ts`), then runs the same official `pnpm run build` plus `DSH_EXAMPLE_MODE=lib` `vitest.snapshot.config.ts` graph as `snapshotGate()`, with `--testNamePattern` taken from `DSH_SNAPSHOT_NAME_PATTERN` (`^(?!.*pwsh-tool-turn)`) so both hosted pwsh headless runs are omitted. The snapshots step invokes that config through `pnpm exec vitest run`; `pnpm run test:snapshot -- --testNamePattern` inserts a second `--`, and vitest treats everything after that `--` as file filters, so the name pattern never applies. The pattern is an environment value so a YAML `run` string cannot expand `!`. Lib-mode Web snapshots request `workspace-write` and refuse to run unconfined; ACP and headless sessions without a usable sandbox backend inject a `danger-full-access` runtime-context snapshot that fixtures recorded with a sandbox do not contain. Hosted Ubuntu images ship `pwsh`, so both `pwshOnly` scenarios would otherwise execute: the persistent PTY returns shell-init scrollback instead of command output, and one-shot `pwsh-tool-turn` emits `permission/preset` pin events that the committed fixture does not contain. The committed fixtures are not rewritten to those hosted results. The job sets `DSH_SNAPSHOT_MAX_CONCURRENCY=1` so the DeepSeek SSE keep-alive comment test is not starved by parallel snapshot files. Fixture guards still cover `snapshots/session/persistent-pwsh-tool-turn/` and `snapshots/session/pwsh-tool-turn/`. Local `pnpm run test:snapshot` still executes both scenarios. The skip lives in [`fork-ci.yml`](../../../../.github/workflows/fork-ci.yml) only: `snapshot.yml` rejects unknown fields, and editing `session-snapshot` would conflict on every sync.
- `artifacts` prepares bubblewrap and runs `pnpm run check:ci:artifacts` for the official build, publint, package invariants, NodeNext types and built-bin smokes. It runs duplication and `doc-typecheck:contracts-ready` with `DSH_DOC_TYPECHECK_USE_BUILD_OUTPUT=1` for the type check. The Web snapshot job installs Chromium and WebKit and runs `DSH_SNAPSHOT=replay TZ=Asia/Shanghai pnpm run test:web:ci` with two workers. The time zone matches the recorded `clientTimeZone`. Lib-mode Web snapshots require a sandbox for `workspace-write`. The runner isolates HMR from the parallel pool while it rewrites client artifacts.
- `node-compat` mirrors the upstream matrix. Node 24.22.3 runs the source checks and the built CLI smoke. Node 26 runs the source checks.
- `python-sdk` runs the keyless Python 3.10 SDK suite.
- `python-runtime` calls the shared [single-executable builder](../../../../.github/workflows/build-exe-for-python-sdk.yml) for `node24-linux-x64` with `ci: true` and maps `secrets.DEEPSEEK_API_KEY_EXTERNAL`, matching the [required Python runtime job](../../archived/testing/2026-08-12-required-python-runtime-pull-request-ci.md). Reusable workflows receive named secrets only when the caller passes them. Pull-request events skip the installed-wheel live-API preflight because this GitHub fork sets `head.repo.fork`; a `dev/compat` push runs that preflight and fails if the secret is empty.
- `windows` runs `scripts/wine-windows-gates.sh` on `ubuntu-latest`, matching the blocking Wine lane in [the portable pull-request CI record](../../archived/process/2026-07-23-portable-required-pull-request-ci.md).

The workflow does not run `check:ci:coverage` or `pnpm run test`. Those suites include `packages/terminal` and `packages/shell` integration tests that require a tuned PTY / PowerShell runner and fail on GitHub-hosted images, and the repository Vitest `projects` configuration cannot exclude them from the CLI without editing the upstream Vitest config. `windows-native` stays omitted because it still requires the private Windows runner.

Each job is guarded with `github.repository == 'onlyfeng/deepseek-harness'` so a fork of this fork does not inherit the gate under the wrong repository. The aggregate uses `if: always()` so a failed or skipped dependency fails the required check instead of counting as a skip-pass.

## Alternatives considered

**Retarget `ci.yml` / `ci-windows.yml` private-runner jobs onto hosted runners.** This restores the upstream workflows as the gate, but both files change frequently upstream and every sync would conflict on the `runs-on` expressions.

**Disable `Build PR preview` alongside `CI` and `CI Windows`.** Its required build step already runs on a hostable Linux-failover switch and needs no private label; disabling it would drop the Cloudflare preview and snapshot-diff page without avoiding any queued runner.

**Keep only build, typecheck, and lint in the replacement.** That leaves Cordis-config, package-invariant, documentation, catalog, and module-graph failures able to merge, and it treats typecheck plus lint as equivalent to `check:ci:static`, which they are not.

**Invoke `pnpm run test:snapshot` after a Host-only `build:lib:host`.** Unset `DSH_EXAMPLE_MODE` selects source mode, and `vitest.snapshot.config.ts` then omits assembled Web snapshots. Broken package exports, Client bundles, or Web output can pass.

**Run `typecheck:contracts-ready` without `build:lib:host`.** Client tsc resolves generated Typert remotes such as `@deepseek-ai/dsh-commands/remote`. Those files exist only after the Host contract build; the static aggregate does not emit them.

**Run `check:ci:snapshot` without preparing bubblewrap.** Lib-mode Web snapshots refuse `workspace-write` when no sandbox backend is usable. ACP and headless sessions then inject a `danger-full-access` runtime-context snapshot that fixtures recorded with bubblewrap do not contain.

**Run `check:ci:consumers` as the replacement for the private consumer job.** That aggregate repeats `snapshotGate()` and `check:node-compat`, which this workflow already owns as separate jobs.

**Omit Playwright Web snapshots.** The `snapshots` job needs Chromium for recorded sessions. The `artifacts` job also needs WebKit for cross-browser tests. Omitting these jobs leaves UI, HMR, settings, approval and conversation regressions outside `fork checks passed`.

**Run `test:web:ci` after installing Chromium but without preparing bubblewrap.** Lib-mode Web snapshots request `workspace-write` and refuse to run unconfined, so hosted Playwright fails with a sandbox-backend error instead of asserting the recorded UI.

**Keep the steer-all mid golden on the pre-composer frame (textarea + Stop generating).** `captureStableAria` polls until two consecutive frames match. On a quiet hosted runner the question composer arrives inside that poll, so the committed pre-composer tree is not a stable milestone. The mid snapshot waits for `[data-question-key]` first, matching the single-steer scenario.

**Add a skip field to `snapshot.yml` or `session-snapshot`, or refresh the pwsh goldens from hosted replay.** The YAML parser rejects unknown fields, and `session-snapshot` is an upstream package that would conflict on every sync. The live hosted persistent result is shell-init scrollback, not `PWSH_OK`; recording that output would pin a broken PTY. One-shot `pwsh-tool-turn` emits `permission/preset` pin events that the committed fixture does not contain; rewriting that golden on the fork would conflict on every master merge. Changing prompt settlement is product terminal behavior; the same hosted PTY class is why coverage and the terminal/shell unit suites stay omitted. Both hosted `pwshOnly` scenarios are omitted through `DSH_SNAPSHOT_NAME_PATTERN` in [`fork-ci.yml`](../../../../.github/workflows/fork-ci.yml) via `pnpm exec vitest run --config vitest.snapshot.config.ts --testNamePattern`. `pnpm run test:snapshot -- --testNamePattern` inserts `--` before the flag, and vitest then treats the flag as a file filter so both pwsh scenarios still run. Fixture guards still cover the committed files. Local `pnpm run test:snapshot` still executes both scenarios.

**Rewrite persisted Web replay goldens to UTC, or pin Playwright `timezoneId` on `newEnglishPage`.** Hosted `ubuntu-latest` is UTC; those goldens pin `clientTimeZone` `Asia/Shanghai`. Rewriting the session files on the fork re-conflicts on every master merge. Pinning `timezoneId` edits an upstream helper. Setting `TZ=Asia/Shanghai` on the fork `test:web:ci` step is enough: Chromium `Intl.DateTimeFormat` follows `TZ`.

**Omit `DEEPSEEK_API_KEY_EXTERNAL` from the reusable `python-runtime` call, or switch that call to `release: true`.** Reusable workflows do not inherit caller secrets. `ci: true` is required for the builder's plan job; `release: true` is the Python release builder. Pull-request events already skip the live-API preflight on this GitHub fork (`head.repo.fork`); a `dev/compat` push runs it and fails if the mapped secret is empty.

**Force the built-boot test to run before HMR.** `hmr-live.e2e.ts` restores the original client artifacts and checks the build digest during cleanup. The built-boot test can run in the parallel pool after the serial project finishes.

**Rely on upstream `CI Python` instead of the fork's own `python-sdk` / `python-runtime` jobs.** `ci-python.yml` already runs the same suites on hostable runners and stays enabled upstream; duplicating them here is redundant but keeps `fork checks passed` self-contained as one required aggregate instead of two.

**Run `check:ci:coverage` on hosted runners and isolate the flaky suites with Vitest CLI `--exclude`.** The repository uses Vitest `projects`, so CLI `--exclude` does not apply across projects. Excluding those suites requires editing the upstream Vitest config, which reintroduces a sync conflict.

## Consequences

Pull requests and `dev/compat` pushes on this fork wait for `fork checks passed` instead of the upstream `all checks passed` / `windows checks passed` aggregates; `CI Python`'s own `python checks passed` keeps running independently. The replacement covers every hosted-eligible upstream job plus the static, snapshot, artifact, and Playwright web-snapshot aggregates that private runners previously owned. Exhaustive unit coverage, native Windows, and both hosted pwsh headless scenarios remain local or upstream-private-runner evidence; a regression confined to those suites can still merge here. Operators who need a green `dev/compat` push must store a non-empty `DEEPSEEK_API_KEY_EXTERNAL`; pull-request `python-runtime` already skips that live-API preflight on this fork.
