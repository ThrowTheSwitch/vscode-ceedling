# Development

This document is for contributors changing the extension’s own code. It starts with the daily workflow and a pointer to the architecture, which [Architecture.md](Architecture.md) covers in full. Then it covers running and debugging locally, the VS Code tools this work relies on, validation against real Ceedling releases, the manual testing plan, the Docker sidecar, the documentation site, and releases.

---

## 1. Development Workflow

Edit source on the host. Use the sidecar for everything else.

The loop is: edit, build, F5, iterate, test, commit.

Source edits happen directly on the host. They happen in your real VS Code window. Docker never touches that window.

The sidecar handles install, build, test, and package. It runs in Docker. See [Section 7](#7-the-sidecar). Releases publish only through GitHub Actions, as [Section 9](#9-releases) explains.

First time: run `just install`. Then press F5.

Ongoing: run `just watch` in one terminal. Press F5 to try a change. Run `just test` before committing.

### Linting and coverage

Two reports point at what to fix next: lint findings and unit-test coverage gaps. Both are report-only for now. Neither fails a build, locally or in CI.

**Linting** uses ESLint with typescript-eslint’s type-checked rules. [`eslint.config.mjs`](../eslint.config.mjs) adds rules for this codebase’s real risks. Those are unhandled promises in the extension host, needless type escapes and assertions, and synchronous `fs` calls in `src/`, which block the extension host’s thread. Another keeps the core free of `vscode` and the adapter modules, even for types. Tests may use `any` and unsafe casts for their test doubles.

- Run `just lint`, or `npm run lint` in `just shell`. It lists each finding with its file, line, and rule.
- A justified exception is marked where it occurs, with its reason: `// eslint-disable-next-line <rule> -- <reason>`.

**Coverage** uses c8, which reads Node’s built-in V8 coverage during the unit tests and maps it back to the TypeScript through source maps. [`.c8rc.json`](../.c8rc.json) configures it.

- Run `just coverage`, or `npm run test:coverage`. It prints a table per `src/*.ts` file: statement, branch, function, and line coverage, plus the uncovered line numbers.
- `coverage/index.html` shows each file with its uncovered lines highlighted. `coverage/lcov.info` and `coverage/coverage-summary.json` serve other tools.
- Only unit tests are measured. The VS Code adapters, `testController.ts`, `problemMatcher.ts`, `main.ts`, and `logger.ts`, show 0%. Their decisions live in tested pure modules, and what remains is wiring to the editor.

The unit tests compile into `out-test/`, apart from the extension bundle in `out/`. `test.tsconfig.json` extends `tsconfig.json`, turning off only `noUncheckedIndexedAccess`, since tests index what they have just asserted exists. The test build compiles every file in `src/`, so a file no test touches still appears in the coverage table.

**In CI**, the Linux job runs both after the tests.
- Lint findings appear as annotations on the pull request’s changed lines. `setup-node`’s ESLint problem matcher turns ESLint’s output into annotations.
- The coverage table appears in the job’s summary.
- The full HTML report downloads as the `coverage-report` artifact.

### Mutation testing

Mutation testing checks that the unit tests check what they run. Coverage shows only that a test ran a line. [StrykerJS](https://stryker-mutator.io/) instead changes the source one small way at a time, e.g. `<` to `<=` or a string to `""`, and runs the tests against each change, a mutant. A test that fails kills the mutant. A mutant no test kills survives, and marks code the tests run without checking its result. It runs locally only, in the sidecar, and never in CI, since a full run takes far longer than the tests.

[`stryker.config.mjs`](../stryker.config.mjs) configures it, with a comment on each setting.
- **The test run.** Stryker mutates `src/`, compiles every mutant at once with `tsc -p test.tsconfig.json`, and runs the unit tests with Mocha, as `npm run test:unit` does. Each test run switches on one mutant, and runs only the tests that reach it. A mutant in code that runs as a module loads reaches every test.
- **The type check.** The TypeScript checker discards a mutant that wouldn’t compile, so a survivor is never a type error the compiler would catch.
- **Incremental runs.** Stryker keeps each run’s results in `reports/stryker-incremental.json`, and reruns only mutants whose code or tests changed since. It can reuse a stale result for a static mutant, one in code that runs as a module loads, so confirm such a survivor with `--force` on its file. `reports/` and Stryker’s `.stryker-tmp/` sandboxes are gitignored.

Run it on the files a change touches. A few files take minutes, and all of `src/` far longer.

```sh
just mutate                                   # all of src/
just mutate src/buildLayout.ts                # one file
just mutate src/ceedlingEngine.ts:358-380     # lines 358 to 380 of a file
just mutate src/parsedXml.ts --force          # rerun every mutant, ignoring the incremental results
```

`just mutate` passes each argument starting with `--` to `stryker run`, and joins the others into its `--mutate` list. A flag’s value therefore joins it with `=`, e.g. `--concurrency=4`, since a separate word would read as a file. It prints each surviving mutant with the tests that ran it, then a score per file. `reports/mutation/mutation.html` shows each file with its mutants in place.

A change’s new and changed code should leave no survivor. Kill each with a test, or, for a mutant no test could tell apart, an equivalent mutant, mark it where it occurs. The comment disables the named mutators on the next line only, so a line with one equivalent mutant and others worth killing is split first. Prefer removing the code that makes a mutant equivalent, such as a redundant check, to marking it.

```ts
// Stryker disable next-line <mutator>: <reason>
```

## 2. Architecture

The extension connects Ceedling’s command line to VS Code’s native Testing API. A thin layer of VS Code adapters (`main.ts`, `testController.ts`, `problemMatcher.ts`, `logger.ts`) wires a pure, unit-tested core to the editor. Ceedling resolves the configuration, builds and runs the tests, and writes the reports the core reads.

[Architecture.md](Architecture.md) explains it in full:
- the modules and their layers;
- the VS Code APIs the extension builds on;
- discovery, runs, debugging, and coverage;
- the concurrency model, its locks and invariants, and the Ceedling version gates;
- the test seams.

## 3. Running the Extension Locally

F5 launches a second VS Code window. This extension runs inside that window.

The launch config is named "Ceedling". It lives in `.vscode/launch.json`. It is an `extensionHost` launch.

A build must exist first. `just build` or `just watch` produces `out/src/main.js`.

To pick up a new build, reload the second window. Use Developer: Reload Window. No need to restart the debug session.

Breakpoints work directly in `src/*.ts`. The second window runs the built JS. Source maps map it back to your TypeScript.

The fast loop: keep `just watch` running, edit, Reload Window. The slow loop: a fresh F5 each time.

### Troubleshooting

Behavior looks stale: rebuild, then Reload Window.

Nothing loads: same fix.

For runtime errors and logs, check the Output channel. It is named "Ceedling Explorer". Find it in the second window. See [Viewing Extension Logs](#viewing-extension-logs) for how to control its detail.

F5 runs in development mode. Development mode adds `--verbosity debug` to test runs and debug compiles. It logs their raw stdout and stderr to that channel. A packaged install never does this.

## 4. VS Code Tools for This Work

A small, fixed set of VS Code tools covers nearly all of this repo’s dev and debug needs. The VS Code APIs the extension itself uses are in [Architecture.md](Architecture.md#2-the-vs-code-apis-it-builds-on).

### Extension Development Host

The second window F5 opens. This extension runs under test inside it.

### Breakpoints and the Debug Console

Set breakpoints in `src/*.ts`. They hit in the Development Host.

### Viewing Extension Logs

The "Ceedling Explorer" Output channel holds this extension’s own runtime log.

Open it from the Output panel, in the second window.

The Output panel has its own level filter. It controls what you see for the channel you're viewing.

For a choice that persists, use the Command Palette instead. Run "Developer: Set Log Level...". Pick "Ceedling Explorer". Pick a level: Trace, Debug, Info, Warning, Error, or Off.

Trace shows the most detail. It includes every raw Ceedling invocation this extension makes.

Development mode adds detail of its own, on top of this. See [Section 3](#troubleshooting).

### Reload Window

Command Palette command. The fastest way to pick up a rebuild.

### Toggle Developer Tools

Command Palette command. For rendering-level issues. Rarely needed here.

### Show Running Extensions

Command Palette command. Shows activation time and CPU per extension.

This extension activates in every window, once startup finishes, or sooner in a workspace containing `project.yml` or `ceedling.yml`. Use this command to check that cost.

### The Testing View

This is the extension’s own UI under test. Open it, inside the Development Host, to see your changes. [Section 6](#6-manual-testing-plan) exercises it against a real Ceedling project.

### The Problems Panel

Shows this repo’s own TypeScript build errors. The extension has a separate problem-matching feature for Ceedling’s users. Do not confuse the two.

## 5. Validation Against Real Ceedling

The unit and integration tests run against a simulated Ceedling. The validation suites run the engine against real Ceedling releases instead, to catch what a simulation can’t: races at real build speeds, each version’s own behavior, and real gcovr, ReportGenerator, and Bullseye output. They aren’t part of `just test` or CI. Before a release, run `just validate-matrix`. Also run them on each new Ceedling release, and after changing the engine’s locking, its Ceedling command lines, or its coverage handling.

```sh
just validate 1.2.1                   # every suite, on Ceedling 1.2.1
just validate 1.2.0 gated             # one suite
just validate 1.1.10 stress 120 6 7   # 120 seconds, 6 operations at once, seed 7
just validate 1.2.1 probe:syscalls    # one probe
just validate /abs/ceedling-1.2.4.gem # every suite, on a local Ceedling gem
just validate-matrix 45               # every suite and probe, on each version in MATRIX
just validate-bullseye 1.2.2 ~/Downloads/BullseyeCoverage-9.27.1   # the bullseye suite, with BULLSEYE_LICENSE_KEY set
```

A suite prints what it ran and every violation it found. It exits 0 only when every check held.

`all`, the default, runs every suite in a fixed order. `stress` runs first, then again with one build root. `coverage`, `gated`, and `layout` follow. `latency` runs next, then again with a vendored Ceedling. `mixed`, `upgrade`, `projectfiles`, and `cases` run last. `bullseye` is never in `all`, since it needs a Bullseye license. Trailing numbers go to `stress` and `coverage` only. `just validate 1.2.1 all 45` gives each of their overlap phases 45 seconds, and takes about six minutes. The default of 60 seconds takes about a minute more.

### How they run

- `just validate` compiles the tests into `out-test/` in the sidecar, then runs [`tests/validation/run.sh`](../tests/validation/run.sh) on the host. Run it from the host, not in `just shell`, since it needs Docker. `just install` must have run, to fill the `node_modules` volume.
- Compiling replaces `out-test/`, as `just test` and `just coverage` do, so run one `just validate` at a time. To run several versions at once, compile once with `just _run "npm run -s build:tests"`. Then call `tests/validation/run.sh <version> <suite>` for each.
- `run.sh` builds an image from [`sidecar/validate.Dockerfile`](../sidecar/validate.Dockerfile). For a version, it is `vscode-ceedling-validate:<version>`: `throwtheswitch/madsciencelab-plugins:<version>` plus the sidecar’s Node and `strace`. Any tag of that image works as a version.
- Every image also holds each published release’s installation under `/opt/ceedling/<version>`, for `mixed` and `upgrade` to select. The first build therefore pulls every release’s image. The Dockerfile names each release. See [On a new Ceedling release](#on-a-new-ceedling-release).
- A Ceedling `.gem` file’s path works in place of a version. Use it for a release not yet published. `run.sh` installs the gem over `CEEDLING_BASE`, which defaults to 1.2.3, and tags the image `<gem version>-<hash>`. The hash is the gem’s content hash, so a rebuilt gem never reuses an older image. Give the path absolute, since `just` runs from the repo root.
- `CEEDLING_GEM=<path>` adds a gem’s installation to `/opt/ceedling` in any version’s image, tagged `<version>-with-<hash>`. `mixed` and `upgrade` then run each older launcher against the newer application. A gem given as the version can’t also be given this way.
- `run.sh` always passes the Docker build a `gem` context, empty when there is no gem. Without one, BuildKit can reuse a gem build’s cached copy, and a plain image then holds that gem.
- `just validate-matrix [seconds]` runs [`tests/validation/matrix.sh`](../tests/validation/matrix.sh) on each version in `MATRIX`. The default is 1.0.0, 1.1.10, 1.2.0, 1.2.1, 1.2.2, and 1.2.3. A `CEEDLING_GEM` gem joins as one more version. Each version runs every entry of `all`, which `run.sh <version> list` prints, then `stress` with seeds 2 and 3. From 1.2.0 it also runs each probe. Versions and runs go one at a time.
- The matrix prints each version’s failed suites and exits 1 if any suite failed. The probes judge nothing, so their output is only in the logs. Each run’s log lands in `out-validate/<timestamp>/<name>/<run>.log`, where a gem’s name is its file’s. `out-validate/` is ignored by git, and `just clean` keeps it.
- Each suite runs in a fresh container, with the repo and the `node_modules` volume mounted read-only. It copies its projects from fixtures into the container’s own `/ws` and builds them there, so nothing is left on the host.
- A suite drives the compiled `CeedlingEngine` directly, with VS Code’s side stubbed: settings, the log, and the diagnostics sink. Every Ceedling command it issues is real.

### Bullseye

The `bullseye` suite needs Bullseye Coverage, which is commercial and can’t live in an image. Each run therefore installs it into its own container from your installer, and nothing of it outlives the container.
- `just validate-bullseye <version> <installer>` compiles the tests, then runs `run.sh <version> bullseye`. `<installer>` is an unpacked Bullseye Coverage installer for Linux x64, the directory holding its `install` script.
- `BULLSEYE_LICENSE_KEY` must hold the license key, in the shell running `just`. `run.sh` passes it to the container, which installs Bullseye under `/tmp/bullseye` with `install --key`, then unsets it before the suite starts. The installer’s output, which names the license, stays in the container.
- The suite skips Ceedling before 1.2.0, whose plugin is disabled, and stops when `covclear` isn’t on the `PATH`.
- [`tests/fixtures/capture/capture-bullseye.sh`](../tests/fixtures/capture/capture-bullseye.sh) installs Bullseye the same way, to capture fixtures. See [the fixtures README](../tests/fixtures/README.md#bullseye-reports).

### The suites

| Suite | Checks | Versions |
|---|---|---|
| `stress` | Random runs of files, functions, and projects, debug builds, discoveries, reparses, cleans, and clobbers overlap across four projects, two of them sharing a directory. A fifth are cancelled at a random moment. Each completed run must report each of its own tests once, with the outcome [`tests/manual/single-root/`](../tests/manual/single-root/) expects. Each discovery must list every project’s test files. No Ceedling process or temporary file may be left. `--shared-build-root` gives all four projects one build root. Takes seconds (60), operations at once (6), and a seed (1). Before Ceedling 1.1.0, a build with more than one thread, as `tests/manual/single-root/` sets, now and then links a test without its own source ([Ceedling PR #1126](https://github.com/ThrowTheSwitch/Ceedling/pull/1126)). The extension reports that failure as it should, so a run’s results from the test linker’s `undefined reference` to one of the project’s own functions are forgiven, and the run counted. Any other problem in the run still fails. | All |
| `coverage` | Exact outcomes one run at a time: gcovr preferred over ReportGenerator, counters reset or kept, a function run, a source above the project, which gcovr covers from 1.2.4, ReportGenerator alone. Then coverage runs overlapping plain runs, discovery, reparses, and clean. Takes seconds (60), operations at once (5), and a seed (1). | All. 1.0.0’s image has no ReportGenerator, so its checks skip. |
| `gated` | The engine’s per-version command lines, on same-named test files: coverage tasks named by path from 1.2.1, or by bare name with a warning on 1.2.0. Also `:report_task:`, a changed `--test-case` filter, plain runs, and a debug build’s executable, checked against what Ceedling built. | 1.2.0 and later |
| `layout` | Exact test build directories in a project with two test roots. Each debug build must return the one executable Ceedling just built, every older copy deleted first. A coverage request whose filter falls back to a whole-file rerun must give the hits of a request that ran the whole file at once. | 1.2.0 and later. Coverage from 1.2.1, since 1.2.0’s `gcov:` tasks can’t name either file. |
| `bullseye` | Exact outcomes one run at a time, against a licensed Bullseye: a first build with nothing to reset, `covclear` resets before each later request, measurements kept when resets are off, a source above the project, a function run’s whole-file fallback, a project run, `:report_task:`, a `:native` report’s configuration problem, and two projects in one directory sharing one reset. Run through `just validate-bullseye`, never `all`. | 1.2.0 and later |
| `latency` | Runs a rediscovery during a full build that a slow test keeps running about 4 seconds. From 1.2.1, the rediscovery’s `dumpconfig` must start before the build ends. Before 1.2.1, its `dumpconfig` must not start before the build ends, since it waits for the build’s locks, as [Architecture.md](Architecture.md#discovery-without-the-locks-from-121) explains. The build’s results must be unchanged. `--vendored` first copies the image’s own Ceedling into the project’s `vendor/ceedling`, without `:which_ceedling`. `ceedling version` must then report a launcher and an application, and the copy must gate as the installed Ceedling does. | All |
| `mixed` | Each installation under `/opt/ceedling`, selected each way Ceedling allows: `:which_ceedling` in the project file or in a mixin, `WHICH_CEEDLING`, and a copy in `vendor/ceedling`. Ceedling alone first shows whether the image’s launcher can run it, and must name the installation it launches. Where it can’t, Ceedling’s own exception must reach the user. Where it can, a run’s results must match the image’s own Ceedling’s, and a rediscovery during it must list every test file. A debug build of a nested test must return the executable Ceedling just built. Before 1.2.1 the rediscovery must take the locks. From 1.2.1 the suite only prints whether it skipped them. | All |
| `upgrade` | A project built by each older installation, through `WHICH_CEEDLING`, then by the image’s own Ceedling, as after an upgrade, with coverage counters reset and kept. A debug build of a nested test must return the executable just built, never one an older layout left. Where Ceedling warns of a moved layout, or from 1.2.4 of any earlier release, the engine must offer one clobber, and elsewhere none, so a reworded warning fails here. With counters reset, coverage must equal a clobbered build’s. With them kept, where the layout moved, it must differ, since reports count the old layout’s counters too. Installations the launcher can’t run are skipped. | All. On 1.0.0 nothing is older. It matters most on 1.2.2, which moves each test’s build output. |
| `cases` | Every test case the extension discovers against the names in Ceedling’s own report, for the fixture files that follow Unity’s harder naming rules, as a project and file by file. A release whose Unity names a case another way fails here. | All. `test_param_literals.c`’s cases hold braces, so it joins from 1.2.4. |
| `projectfiles` | Which project file loads, against Ceedling alone in the same directory: `project.yml` alone, `ceedling.yml` alone, both, and `ceedling.yml` named in a project path. Each loads or is refused as Ceedling does, with each refusal’s text checked on both sides. Each file sets its own `:project` ↳ `:name`, so the label from a real `dumpconfig` shows which file loaded, and a project that loads runs its test. Where the image’s launcher can run an installation from before 1.2.0, `ceedling.yml` alone, handed off to it through `WHICH_CEEDLING`, must be refused, since that installation looks again itself. Elsewhere the hand-off is skipped. | All. Of the published images, only launchers from 1.2.2 run such an installation. |

A seed replays the same sequence of operations, though not their timing, so a failure may need several runs to recur.

### The probes

The probes run Ceedling alone, without the engine, to show the Ceedling behavior the engine’s design rests on. They report what they find without judging it. Each heading in the output states what to expect. They target 1.2.0 and later, since discovery’s writes are traced through `dumpconfig --stdout`.

- `probe:fixes` shows three things. Ceedling 1.2.1’s delta builds rerun a changed `--test-case` filter ([Ceedling#1360](https://github.com/ThrowTheSwitch/Ceedling/issues/1360)). A coverage run after a counter reset still needs `--force-test-rerun`. And discovery’s commands write under `build/` before 1.2.1 ([Ceedling#1361](https://github.com/ThrowTheSwitch/Ceedling/issues/1361)).
- `probe:syscalls` traces every filesystem call `dumpconfig --stdout` and `files:test` make under a populated build root, and every write they make outside `/dev`, `/proc`, and `/tmp`. It runs as root, which `strace` needs. Its project has a long include root, which Ceedling 1.2.3 and later shorten in build paths, so a release that records shortened roots from discovery shows that write.
- `probe:overlap` loops discovery’s commands against six clean builds in the same directory, and counts the builds that fail. Then it loops them during a `clobber` of a build root padded to 20,000 files. It reports the files `clobber` leaves and how many the next build recompiles.

### On a new Ceedling release

Each new Ceedling release needs these checks before the extension supports it, since discovery skips the engine’s locks on every release from 1.2.1.
1. Run `just validate <version>`, then `just validate <version> probe:syscalls` and `just validate <version> probe:overlap`. Until its image is published, run `CEEDLING_GEM=<path> just validate-matrix` instead, with the release’s gem, e.g. from `gem fetch ceedling -v <version>`. It runs every check on the gem, and every older launcher against it.
2. `probe:syscalls` must show no writes under `build/`, nor any outside `/dev`, `/proc`, and `/tmp`. Ceedling 1.2.3’s write of `build/build_roots.yml` is the one known exception, which 1.2.4 fixes ([Ceedling#1473](https://github.com/ThrowTheSwitch/Ceedling/issues/1473)). See [Architecture.md](Architecture.md#discovery-without-the-locks-from-121). `probe:overlap` must show `clobber` leaving no files outside `build/vendor/`, and the next build recompiling every file.
   With a Bullseye installer and license at hand, also run `just validate-bullseye <version> <installer>`. A release changing the Bullseye plugin needs its fixtures recaptured too, with `capture-bullseye.sh`.
3. To confirm the validation still catches a broken gate, temporarily make `discovering()` in `ceedlingEngine.ts` always skip the locks. Then `just validate 1.2.0 latency` must fail, as must `just validate <newest> mixed`. `stress --shared-build-root` may still pass, since the overlap rarely corrupts a build.
4. Record the release’s new features. Add each to `APPLICATION_FEATURES` or `LAUNCHER_FEATURES` in `ceedlingVersions.ts`, and to the table in [Architecture.md](Architecture.md#ceedling-versions), which `tests/unit/docs.test.ts` checks against them. Update the supported range in the README and in the site’s [Getting Started](mkdocs/manual/getting-started.md) page, and capture `tests/fixtures/ceedling-<version>/` transcripts.
5. Once its image is published, add it to `sidecar/validate.Dockerfile`. That takes a `FROM` stage for its image and a `COPY` from that image’s Ruby gem directory. Add its version to `MATRIX`’s default in `matrix.sh` and to the versions this section names. Consider making it the `CEEDLING_BASE` default in `run.sh`.

Two launcher features rest on Ceedling 1.2.2’s `ceedling version`. A 1.2.2 launcher reports another installation’s own release, which earlier launchers get wrong ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)). It also reads the project’s configuration, through `--project` and `--mixin`. `mixed` exercises both on every launcher, selecting each installation every way Ceedling allows. A wrong report shows as wrong results or a wrong debug executable.

### Changing them

- The suites live in [`tests/validation/`](../tests/validation/), as TypeScript compiled with the tests. They typecheck against the engine and lint with the other tests.
- [`harness.ts`](../tests/validation/harness.ts) holds what the suites share:
  - the engine and its stubs, built on the fakes in [`tests/support/fakes.ts`](../tests/support/fakes.ts) that the unit tests share;
  - `stage()`, which copies a fixture into `/ws`;
  - `capabilities()` and `requires()`, which gate a suite on the engine’s own version table, never on a version literal;
  - recording reporters;
  - `churn()` for random overlap;
  - `removeExecutables()`, `builtExecutable()`, and `executables()`, which find the executable a debug build actually wrote;
  - `rediscoverDuringBuild()`, which times a rediscovery during a full build;
  - `ceedlingAlone()`, which runs Ceedling directly with the engine’s environment;
  - the leftover check;
  - `main()`, which prints the verdict and sets the exit code.
- Fixtures live in [`tests/validation/workspaces/`](../tests/validation/workspaces/). `stress` copies [`tests/manual/single-root/`](../tests/manual/single-root/) instead.
- A new suite is a `.ts` file in `tests/validation/`. Add it to `all` in `run.sh`, which accepts only the suites `all` names. `matrix.sh` then runs it too.

## 6. Manual Testing Plan

This checklist confirms the extension’s behavior in a real VS Code, where unit and integration tests can’t reach. Run it before a release, against the final code on the integration branch, on Ceedling 1.0.0, 1.1.10, 1.2.0, and the newest 1.2 release. Run `just validate-matrix` first.

Every step runs against [`tests/manual/single-root/`](../tests/manual/single-root/), a real Ceedling project this repo ships, unless it names the multi-root workspace beside it. In the Development Host: File, Open Folder, pick `tests/manual/single-root/`.
- It is a separate workspace from this repo’s root. This repo’s `.vscode/launch.json` launches the Development Host itself, one level up. `tests/manual/single-root/`’s own `.vscode/launch.json` is the one the extension debugs tests with, inside that second window.
- Its `.vscode/settings.json` enables problem matching. [tests/manual/README.md](../tests/manual/README.md) lists the `project.yml` settings its parameterized and crash tests need.
- The Testing view follows edits on its own. Its refresh icon forces a full rediscovery, and its toolbar holds the Clean and Clobber buttons.

### Testing Checklist
- [ ] **Discovery.** The Testing view lists all six test files, confirming discovery works.
- [ ] **Run all.** In `test_calculator.c`, two tests pass, one fails, and one is ignored. Each shows the correct message. `test_add_should_HandleSpaceBeforeParen` shows as passed, not skipped. Every test in `test/LEDs/` and `test/drivers/` passes.
- [ ] **Run one.** A single test runs in isolation, from its gutter icon. The Ceedling Explorer log (Trace level) shows `--test-case=` in the invocation. Ceedling still recompiles the whole file, since the filter narrows what runs and is reported, not what builds. A parameterized function’s cases always run together, since the filter selects functions, not cases.
- [ ] **Debug.** A breakpoint in `src/Calculator.c` is hit, from a test’s debug icon. The file’s real results show in the Testing view, including the deliberate failure. Starting a Run while the debug build is under way waits for it, then runs.
- [ ] **Cancel.** Cancel a run of `test_calculator.c` while it builds. Its tests show as skipped, not errored.
- [ ] **Ceedling 1.2.0.** On 1.2.0, rename `project.yml` to `ceedling.yml` and refresh. Discovery and runs still work. Add `test/alpha/test_dup.c` and `test/beta/test_dup.c`, each with one test. Both run and debug correctly. Run one test alone, then its whole file with nothing changed. Every test in the file reports a result. Revert after.
- [ ] **Rediscovery during a run.** Start a run of all tests, then save `project.yml` while it runs. The run completes with correct results.
- [ ] **New test file during a run (1.2.1 and later).** On the newest release, add a test file while a run of all tests is under way. The Testing view shows it before the run finishes. Delete it after.
- [ ] **Vendored Ceedling.** Run `ceedling new --local` in a scratch folder and open it. Discovery succeeds with no warning in the Ceedling Explorer log, and on 1.2.1 or later a test file added during a run appears before the run finishes.
- [ ] **Clean.** The Testing view’s Clean button clears `build/`.
- [ ] **Clobber.** The Clobber button does a harder reset. It also succeeds.
- [ ] **Problem matching.** A deliberate syntax error in `test_calculator.c` surfaces in the Problems panel. It squiggles at the error line. The Testing view’s own message for the erroring test shows the same compiler message, not a bare `stdout:` label. Revert the edit after.
- [ ] **Settings change.** Toggle `ceedlingExplorer.prettyTestLabel` to `false` in `tests/manual/single-root/.vscode/settings.json`. Labels lengthen at once, with no refresh or window reload. Revert after.
- [ ] **Test file hierarchy.** Set `"ceedlingExplorer.testFileHierarchy": true` in `tests/manual/single-root/.vscode/settings.json`. The Testing view shows `test/` › `LEDs/` › `BlinkTask`, and `drivers/` beside `LEDs/`. Running `test/` runs each of its test files. Debugging `test/` debugs its first file, with a notification saying so. _Go to Test_ on `LEDs/` reveals the folder in the Explorer. Remove the setting, and the files return to a flat list.
- [ ] **Live editing.** Add a test function to `test_calculator.c` without saving. It appears in the Testing view within a second. Close the file without saving. It disappears.
- [ ] **New test file.** Create `test/test_extra.c` with one test. It appears without a manual refresh. Delete it. It disappears.
- [ ] **Non-Ceedling folder.** Open `tests/manual/multi-root/multi-root.code-workspace`, and add a folder with no project file to it. No extra entry appears in the Testing view. Remove the folder after.
- [ ] **Project labels.** Open `tests/manual/multi-root/multi-root.code-workspace`, since VS Code shows folder entries only when there are several. The entries are `firmware/`, `Q-36`, and `monorepo/`, with _Application_, _Bootloader_, and _Codec_ beneath `monorepo/`. `Q-36` is the Ceedling project name, from `:project` ↳ `:name` in `gateway/project.yml`. Change that `:name` to `Q-37`, then save. The entry becomes `Q-37` without a refresh. Then set a `name` setting by adding `"ceedlingExplorer.projects": [{ "path": ".", "name": "Gateway" }]` to `gateway/.vscode/settings.json`. The entry becomes `Gateway`, since the `name` setting takes precedence. Remove the `:name` line and the setting, and the entry is `gateway/`. Restore `project.yml` after.
- [ ] **Parameterized test.** All cases in `test_calculator_parametrized.c` pass, on Ceedling 1.0.0, 1.1.10, and 1.2.0. `test_add_MatrixCases` shows four cases. `test_add_CommentedOut` is not listed.
- [ ] **Crash handling.** `test_should_crash` in `test_calculator_crash.c` dereferences a null pointer. It shows as a failed test, at the exact crashing line, on every Ceedling version, not as a timeout or a silently stopped run. `project.yml`’s `:use_backtrace:` ⇒ `:simple` setting catches the crash.
- [ ] **Crash log link.** With Ceedling 1.1.0 or later running on a platform that supports `gdb`, set `:use_backtrace:` ⇒ `:gdb` in `project.yml` and re-run `test_should_crash`. Its failure message ends with a clickable link to the gdb log file. Revert the setting after.
- [ ] **Diagnostics don’t go stale.** Introduce a syntax error, run just `test_add_should_ReturnSum` alone from its gutter icon. Confirm the error appears in the Problems panel. Fix the error, then run the whole file (not that same test again). Confirm the Problems panel entry is gone.
- [ ] **No manual plugin setup.** `tests/manual/single-root/project.yml` deliberately leaves `report_tests_log_factory` disabled. Discovery and results still work, because the bundled mixin enables it. Every pass through this checklist confirms it.
- [ ] **Configured mixin.** Add `"ceedlingExplorer.mixins": ["gcc"]`, or another [built-in toolchain target](https://throwtheswitch.github.io/Ceedling/1.1.0/configuration/mixins/#built-in-toolchain-mixins), to `tests/manual/single-root/.vscode/settings.json`. The tree rediscovers on its own. Run all, and the run still succeeds. The Ceedling Explorer log (Trace level) shows the extra `--mixin` flag, before the extension’s own bundled mixin. Revert the setting after.
- [ ] **Missing header.** On Ceedling 1.0.0, add `#include "missing.h"` to `test_calculator.c` and run it. The Problems panel shows the error at that `#include` line, in `test_calculator.c`. Revert after.
- [ ] **Coverage with gcovr.** Without a coverage mixin, the Testing view offers no Run with Coverage. Add `"ceedlingExplorer.mixins": ["mixins/coverage-gcovr.yml"]` to `tests/manual/single-root/.vscode/settings.json`, and Run with Coverage appears. Run `test_calculator.c` with coverage. Its results match a plain run. The Test Coverage panel lists `src/Calculator.c` at 100%. Run `test/LEDs/test_Brightness.c` with coverage. Inline coverage of `src/Brightness.c` marks its executed and unexecuted lines, and the branch for a negative percent as only partly taken. Keep the setting for the next checks.
- [ ] **Coverage of one run.** Run with coverage a single test of `test_calculator.c`, then the whole file. Each run’s hit counts reflect only that run. Set `"ceedlingExplorer.coverageResetsCounters": false`, and repeat the file run twice. The hit counts grow. Revert the setting after.
- [ ] **Coverage with ReportGenerator.** With ReportGenerator installed, use `mixins/coverage-reportgenerator.yml` in place of the gcovr mixin. Coverage shows as with gcovr, including function rows in the Test Coverage panel.
- [ ] **Coverage of same-named test files.** Add `test/alpha/test_dup.c` and `test/beta/test_dup.c`, each with one test calling a different function of `src/Calculator.c`. On 1.2.1, Run with Coverage each file. Each passes and shows only its own function as executed. On 1.2.0, the same run errors with Ceedling’s ambiguous file reference error, and the Ceedling Explorer log warns about the ambiguous name. Revert after.
- [ ] **Coverage with Bullseye.** With a licensed Bullseye on the `PATH` and Ceedling 1.2.0 or later, use `mixins/coverage-bullseye.yml` in place of the gcovr mixin. Coverage shows as with gcovr, each executed line with one hit, and functions named with their signatures. Run the file twice. The Ceedling Explorer log (Trace level) shows `covclear` before the second run’s build, and its coverage matches the first. Add the gcovr mixin beside it, and the Testing view offers _Coverage (gcov)_ and _Coverage (Bullseye)_, each running its own plugin’s tasks. Revert after.
- [ ] **No Cobertura report.** Use `mixins/coverage-no-cobertura.yml` in place of the gcovr mixin. Run with Coverage still runs the tests. A notification says to add `Cobertura` to `:gcov:` ↳ `:reports:`. Remove the mixin setting after, and Run with Coverage disappears.

## 7. The Sidecar

The sidecar is Docker for everything except F5. It never touches the debug loop.

### Why it exists

Development inside a devcontainer can conflict with the debugger. A devcontainer has no display server. It has no built-in support for the second GUI window a debug launch needs.

The sidecar removes Docker from that loop entirely. F5 and VS Code always run on the host.

### What’s in the image

The image is `vscode-ceedling-sidecar`. It builds from `sidecar/Dockerfile`. It contains:

- Node 22
- Xvfb, plus the Electron libraries the integration tests need
- `just` itself

Nothing in the repo is baked into the image. Source is bind-mounted at run time. The image only needs rebuilding when `sidecar/Dockerfile` itself changes.

### How to use it

All interaction goes through the Justfile. Never call `docker` directly.

There are two modes.

**One-shot from the host.** Commands like `just build` or `just test` work the same way: start a fresh container, run one command, remove the container.

**Interactive.** `just shell` opens a live session in the same image. The same recipe names work directly inside it. `just` detects it is already in the container.

`node_modules` and the downloaded test-VS Code binary persist in named Docker volumes. They do not live in the container. They do not live in the host’s own `node_modules`.

### Most needed recipes

| Recipe | Does |
|---|---|
| `just install` | First-time setup |
| `just build` | One-shot build |
| `just watch` | Continuous rebuild on save |
| `just test` | Runs the unit suite, then the integration suite, headless via Xvfb |
| `just lint` | Reports lint findings |
| `just coverage` | Runs the unit suite with coverage, writing `coverage/index.html` |
| `just mutate [files] [--flags]` | Mutation-tests the unit suite over `src/` or the files named, writing `reports/mutation/mutation.html`. See [Mutation testing](#mutation-testing) |
| `just validate <version> [suite]` | Runs the validation suites against a real Ceedling release, from the host. See [Section 5](#5-validation-against-real-ceedling) |
| `just validate-matrix [seconds]` | Runs every validation suite and probe on each version in `MATRIX`, from the host. See [Section 5](#5-validation-against-real-ceedling) |
| `just validate-bullseye <version> <installer>` | Runs the `bullseye` suite against a real Ceedling release, installing Bullseye for the run. Requires `BULLSEYE_LICENSE_KEY`. See [Bullseye](#bullseye) |
| `just package` | Produces a `.vsix`. Releases publish only through GitHub Actions. See [Section 9](#9-releases) |
| `just shell` | Opens an interactive container session |
| `just clean` | Removes build output, the test build, coverage reports, and the built documentation site |

The documentation site’s `docs-*` recipes run on the host instead. See [Section 8](#8-the-documentation-site).

## 8. The Documentation Site

The extension’s user documentation is a versioned website, published apart from the extension. A docs fix then reaches users without an extension release, which a README can’t do. The site follows the pattern of [Ceedling’s own](https://docs.throwtheswitch.org/Ceedling/).

### How it’s organized

The site lives at <https://docs.throwtheswitch.org/vscode-ceedling/>. [MkDocs](https://www.mkdocs.org/) builds it with the [Material](https://squidfunk.github.io/mkdocs-material/) theme, in Material’s standard colors. [mike](https://github.com/jimporter/mike) versions it, one version per minor release of the extension, named `x.y.0`. Each patch release, `x.y.z`, redeploys its minor release’s version, so that version always holds the newest documentation across its patch releases. The `latest` alias names the newest minor release, and the site’s root opens it. Every other version shows a banner linking to `latest`. A coming minor release’s version, published by its prereleases, has a banner that says so.

GitHub Pages serves the repository’s `gh-pages` branch, which only mike writes. The organization’s [`throwtheswitch.github.io`](https://github.com/ThrowTheSwitch/throwtheswitch.github.io) repository owns the `docs.throwtheswitch.org` domain, so this repository’s site appears under it at `/vscode-ceedling/`. This repository needs no CNAME file. The repository’s Pages settings must serve the `gh-pages` branch, which an administrator sets once.

- [`mkdocs.yml`](../mkdocs.yml) holds the site’s configuration: its navigation, link validation, theme features, and Markdown extensions.
- `docs/mkdocs/` holds the pages, with their images under `assets/images/`. The README keeps its own copy of the main screenshot in `img/`, so the Marketplace listing of every release finds it there. [tests/manual/README.md](../tests/manual/README.md#documentation-screenshots) says how to take the screenshots that come from the manual test projects.
- [`docs/overrides/main.html`](overrides/main.html) fills Material’s banners: the outdated-version one, and one for prerelease documentation.
- [`mkdocs.prerelease.yml`](../mkdocs.prerelease.yml) inherits `mkdocs.yml` and swaps the outdated-version banner for the prerelease one.
- [`docs/requirements.txt`](requirements.txt) pins MkDocs, Material, and mike, at the versions Ceedling’s site last deployed with. Their own dependencies aren’t pinned, as Ceedling’s aren’t.

The release-facing documents stay in the repository: the [Changelog](../CHANGELOG.md), [ReleaseNotes.md](ReleaseNotes.md), [KnownIssues.md](KnownIssues.md), and [BreakingChanges.md](BreakingChanges.md). So do this document and [Architecture.md](Architecture.md). Pages link to each on `master`, so they always show its current text. None of the site’s files ship in the `.vsix`, which [`.vscodeignore`](../.vscodeignore) ensures.

### Writing pages

Pages follow the same prose rules as the rest of the documentation. Each page opens with an overview of what it covers. Each section and each paragraph opens with a thesis sentence. Links are reference-style, collected at the bottom of the page, and every page ends with `<br/><br/>`, as Ceedling’s do.

- A card grid is a `<div class="grid cards" markdown>` list. Each card starts with a `:material-<icon>:` shortcode and a bold link, then a `---` line and its summary.
- Content tabs, `=== "Linux"`, hold variants such as one per OS or coverage tool. Choosing a tab chooses the same label in every tab set, on every page.
- Admonitions are Material’s standard types, e.g. `!!! tip` and `!!! warning`.
- `mkdocs build --strict` fails on any warning. `mkdocs.yml` makes every link and navigation problem one, such as a broken link or `#anchor`, a missing image, or a page left out of `nav`. CI’s `docs` job builds the site the same way, on every pull request and every push to `master` or `next_version`.
- [`tests/unit/docs.test.ts`](../tests/unit/docs.test.ts) checks what the build can’t. The Configuration page must give every setting in `package.json` with its default, every project field, and every command. Each setting’s entry there must link to the manual section that explains it. The Reference page must list exactly the settings, project and problem-matching fields, pattern properties, and commands `package.json` contributes, each linking to its entry, and alphabetize every list. Every `ceedlingExplorer.*` name a page or the README uses must exist. Every link into the site from the README, the Changelog, `docs/`, `src/`, or `package.json` must name a page and heading it has.
- [`tests/unit/docsExamples.test.ts`](../tests/unit/docsExamples.test.ts) checks every block in the How-To guides that readers paste as they stand, all but `sh` and `c`. A fence it can’t read fails it. A marker on the line before each block names its kind and name, e.g. `<!-- example: settings layout-monorepo -->`. A `settings` or `workspace` example may set only contributed settings, with values their `package.json` schemas allow. A `launch` example must name the test executable with the extension’s token. A `mixin` must be Ceedling YAML. A `patterns` example must find, in captured or documented compiler output, the problems its entry in the test expects. The example that adds GCC’s notes must restate the `gcc` preset exactly.

### Recipes

The documentation recipes run on the host, not in the sidecar, which they refuse. They use a Python virtual environment, `.docsenv/`, which git ignores. It needs Python 3.9 or later. Run by hand, the deploy recipes push with your own Git credentials, which the sidecar lacks.

| Recipe | Does |
|---|---|
| `just docs-install` | Creates `.docsenv/` and installs `docs/requirements.txt` into it |
| `just docs-build` | Builds the site into `site/`, with `--strict` |
| `just docs-build-prerelease` | Builds the site as a prerelease publishes it, with the prerelease banner |
| `just docs-serve` | Serves the working tree’s site at <http://127.0.0.1:8000>, rebuilding as pages change |
| `just docs-preview` | Serves the deployed versions from the local `gh-pages` branch, with the version selector |
| `just docs-deploy-latest <version>` | Deploys a release’s documentation as its minor release’s `x.y.0`, moves `latest` to it, and makes the site’s root open `latest` |
| `just docs-deploy <version>` | Deploys a release’s documentation as its minor release’s `x.y.0`, without moving `latest` |
| `just docs-deploy-prerelease <version>` | Deploys an unreleased minor release’s documentation as its `x.y.0`, with the prerelease banner and without moving `latest` |

A private `_docs` helper runs each command in `.docsenv/`, and stops when `just docs-install` hasn’t made it yet. Before a deploy, a private `_docs-deployable` helper checks three things:
- the version is a release’s `x.y.z`, which the deploy turns into its minor release’s `x.y.0`;
- the working tree has no changes, since mike would publish them under the commit `HEAD` names;
- `origin` is fetched, since mike fast-forwards the local `gh-pages` from `origin/gh-pages` but never fetches it.

Each deploy then builds the site with `--strict`, because mike’s own build isn’t strict. Finally, mike commits the build to the local `gh-pages` and pushes it. `docs-deploy-latest` also runs `mike set-default`, which pushes nothing once `latest` is already the default.

### Deploying

Release and prerelease tags deploy the documentation, as Ceedling’s do. [`docs_deployment.sh`](../.github/workflows/docs_deployment.sh) decides where each tag’s documentation goes, and [`_deploy-docs.yml`](../.github/workflows/_deploy-docs.yml) runs the matching recipe.

| Tag | Deploys to | Becomes `latest` |
|---|---|---|
| A release, e.g. `v2.1.3` | Its minor release’s version, `2.1.0` | Unless a newer minor release is out |
| An `x.y.0` prerelease of an unreleased minor release, e.g. `v2.2.0-pre.1` | `2.2.0`, with the prerelease banner | No |
| Any other prerelease, e.g. `v2.1.1-pre.1` | Nothing, so a released minor release keeps its documentation | No |

A release’s documentation deploys once the Marketplace lists the release. A prerelease’s deploys once its GitHub prerelease is out, without waiting for the rehearsal’s approval. If a deploy fails, re-run its job, or run the recipe by hand from the tagged commit.

A minor release’s documentation can be revised without a new release.

1. Branch from the minor release’s `docs-x.y.0` tag if it has one, otherwise from the release tag of its newest patch release, `v<version>`.
2. Edit the pages, and check them with `just docs-serve`.
3. Commit the edits.
4. Run `just docs-deploy <version>`, or `just docs-deploy-latest <version>` if it is the newest minor release. Either version of a minor release, e.g. `2.1.0` or `2.1.3`, deploys as `2.1.0`.
5. Point an annotated `docs-x.y.0` tag at the deployed commit, and push the tag. Each minor release’s tag records the source of its deployed documentation. A later patch release’s deploy moves the source on, so move the tag then too.

Changes to the documentation on `next_version` reach the site with the next minor release’s first prerelease. Changes on `master` reach it with the next patch release.

## 9. Releases

GitHub Actions builds and publishes every release from a pushed tag, as Ceedling’s workflows do. The tag names the version, and the workflows publish nothing without one. Between releases, `package.json` holds the next release’s version with a `-dev` suffix, e.g. `2.2.0-dev`, and the workflow stamps the tag’s version over it. A release tag, e.g. `v2.1.0`, publishes to GitHub and to the VS Code Marketplace. A prerelease tag, e.g. `v2.1.0-pre.1`, publishes to GitHub only, with the `.vsix` attached for testers to install by hand. The Marketplace never receives a prerelease, since it refuses any version with a suffix.

### Branches

Two long-lived branches carry all work, as in Ceedling. The kind of release a change belongs to decides which one it starts from.

| Branch | Holds | Tagged with |
|---|---|---|
| `master` | The latest release, and its patch releases | Releases, e.g. `v2.1.0` and `v2.1.1` |
| `next_version` | The next minor or major release | Its prereleases, e.g. `v2.2.0-pre.1` |

- **A patch release** (`2.1.0` → `2.1.1`) fixes the latest release. Branch from `master`, and open the pull request against `master`. Once the release is out, merge `master` into `next_version`, so the next release has the fix too. Keep `next_version`’s own version in `package.json` and `package-lock.json`.
- **A minor or major release** (`2.1.1` → `2.2.0` or `3.0.0`) adds features or breaks compatibility. Branch from `next_version`, and open the pull request against `next_version`. When the release is ready, merge `next_version` into `master` by pull request.

Delete a topic branch once its pull request merges. The workflows don’t check which branch a tag is on, so check it before pushing the tag.

### Making a release

Every release starts from the commit on `master` that is to ship. CI must be green on it.

1. Rename the Changelog’s `# [Unreleased]` section to `# [x.y.z] — <date>`, and commit. The release fails without this section, since it ties the tag to the release prepared for it.
2. Tag the commit `vx.y.z`, and push the tag. [`release.yml`](../.github/workflows/release.yml) starts.
3. Approve the Marketplace job when GitHub asks. The `marketplace` environment requires a maintainer’s approval.
4. Check that the documentation deployed, which follows the Marketplace job. See [Deploying](#deploying).
5. After a patch release, merge `master` into `next_version`. After a minor or major release, do the same, then set the next release’s version there with `npm version <next>-dev --no-git-tag-version` in `just shell`, e.g. `2.2.0-dev`. Commit `package.json` and `package-lock.json`.

### Making a prerelease

A prerelease puts a build in testers’ hands before its release. Tag a commit on `next_version` `vx.y.z-pre.N`, e.g. `v2.2.0-pre.1`, and push the tag. [`prerelease.yml`](../.github/workflows/prerelease.yml) also accepts `-beta.N` and `-alpha.N`. Iterate with `-pre.2` and so on. An `x.y.0` prerelease also deploys its documentation, with a banner. See [Deploying](#deploying). The Marketplace job still asks for approval, but only rehearses its credential exchange. A broken publishing setup then shows before a release depends on it.

The prerelease’s notes are its version’s Changelog section, if the release is already prepared. Otherwise they are the `[Unreleased]` section. Without either, GitHub generates them.

Testers install the attached `.vsix` with _Extensions: Install from VSIX…_. Two behaviors follow from installing by hand:
- VS Code pins the prerelease, so it never updates on its own.
- The Marketplace’s `x.y.z` shows as an update over `x.y.z-pre.N`, since semantic versioning orders a prerelease before its release. A Marketplace patch of an older minor release, e.g. 2.0.2, doesn’t.

### The workflows

[`_publish-extension.yml`](../.github/workflows/_publish-extension.yml) does the work for both kinds of tag. `release.yml` and `prerelease.yml` only call it, with `prerelease` set to `false` or `true`. It runs three jobs.

1. **`build-and-release`** writes the release notes first, so a release missing its Changelog section fails before the build or any publishing. It then installs the package, runs the tests, stamps the version, and packages `vscode-ceedling-<version>.vsix`. It publishes the GitHub release or prerelease with the `.vsix` attached, and uploads the `.vsix` as an artifact.
2. **`publish-marketplace`** runs in the `marketplace` environment, after approval. For a release, it publishes the artifact’s exact `.vsix`. Then it waits up to 20 minutes for the Marketplace’s public listing to show the version, since `vsce` can report success for an upload the Marketplace never kept ([vscode-vsce#1354](https://github.com/microsoft/vscode-vsce/issues/1354)). For a prerelease, it only rehearses the credential exchange.
3. **`deploy-release-docs`** or **`deploy-prerelease-docs`** deploys the documentation site through [`_deploy-docs.yml`](../.github/workflows/_deploy-docs.yml). The first follows the Marketplace job, and the second follows `build-and-release`.

Scripts beside the workflows do the steps that need logic. [`tests/unit/releaseScripts.test.ts`](../tests/unit/releaseScripts.test.ts) runs each one through `bash`, except on Windows.

| Script | Does |
|---|---|
| `release_notes.sh <tag> <changelog> <output>` | Chooses and writes the release notes. Exits 2 for a release without its section, and 1 for a prerelease without either section |
| `extract_changelog.sh <version> <changelog> <output>` | Writes one `# [version]` section, without its heading. Lifted from Ceedling unchanged |
| `stamp_extension_version.sh <tag> <package.json>` | Stamps the tag’s version into `package.json` and `package-lock.json` with `npm version`, then verifies both |
| `docs_deployment.sh <tag>` | Decides whether a tag deploys the documentation, to which version, and with which recipe. Adapted from Ceedling’s |
| `rehearse_marketplace_exchange.sh <publisher>` | Makes the credential exchange, then discards the credential |

### Marketplace credentials

The Marketplace trusts this repository’s workflow directly, so no token is stored anywhere. The Marketplace calls this _Trusted Publishing_. The Marketplace job asks GitHub for an OIDC token, a signed statement of which repository, workflow, and environment it runs in. The _credential exchange_ trades that token at the Marketplace for a credential that lasts 15 minutes. `vsce publish --oidc` makes the exchange before it uploads.

A Trusted Publishing policy on the `throw-the-switch` publisher allows the exchange. A publisher owner manages it on the publisher’s page at <https://marketplace.visualstudio.com/manage/publishers/throw-the-switch>, the only place it can be changed. Its fields are:
- **Repository owner:** `ThrowTheSwitch`
- **Repository:** `vscode-ceedling`
- **Workflow:** `_publish-extension.yml`. The policy matches the reusable workflow that runs the job, not `release.yml` or `prerelease.yml`, which call it.
- **Environment:** `marketplace`. A job outside it is refused.

Renaming the workflow file or the environment therefore breaks publishing until the policy changes to match.

The `marketplace` environment, under the repository’s _Settings › Environments_, gates the exchange on GitHub’s side. The gate is who can run the job, and what code runs inside it.
- **Required reviewers:** Project maintainers may approve, including the maintainer who pushed the tag. One maintainer can then release alone, and the other can release in their absence.
- **No administrator bypass:** every publish waits for a reviewer’s approval, even one an administrator starts.
- **Deployment rule:** only `v*` tags may deploy. No branch or pull request reaches the credential.
- **No install scripts:** the Marketplace job installs its packages with `npm ci --ignore-scripts`. A compromised dependency then can’t use the job’s OIDC token to publish. A step checks that `vsce` still runs, on every prerelease.

Every other workflow gets a read-only token by default, which the repository’s _Settings › Actions › General_ sets. `ci.yml` declares the same, and each release workflow declares only what it needs.

This project keeps no local publishing route.

---

## See also

- [Architecture.md](Architecture.md) — how the extension works, for contributors and coding agents.
- [README.md](../README.md) — the extension’s landing page, which points users to the documentation site.
- [`docs/mkdocs/`](mkdocs/) — the documentation site’s pages. See [Section 8](#8-the-documentation-site).
- [CHANGELOG.md](../CHANGELOG.md), [ReleaseNotes.md](ReleaseNotes.md), [KnownIssues.md](KnownIssues.md), [BreakingChanges.md](BreakingChanges.md) — release-facing docs.
- [tests/manual/README.md](../tests/manual/README.md) — the manual test projects themselves.
- [sidecar/README.md](../sidecar/README.md) — the sidecar’s own fuller explanation.
- [.github/workflows/](../.github/workflows/) — CI, and the release workflows. See [Section 9](#9-releases).
