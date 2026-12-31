# Ceedling for Visual Studio Code Changelog

This document is the terse, itemized record of what changed in each release. Its format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). [docs/ReleaseNotes.md](docs/ReleaseNotes.md), [docs/KnownIssues.md](docs/KnownIssues.md), and [docs/BreakingChanges.md](docs/BreakingChanges.md) complete the set.

📄 **The source of this Changelog, correctly formatted, is [CHANGELOG.md on GitHub](https://github.com/ThrowTheSwitch/vscode-ceedling/blob/master/CHANGELOG.md).** Visual Studio Marketplace may not render its formatting properly.

---

# [2.1.2] — 2026-12-31

## ⚠️ Changed

Marketplace listing README revisions.

---

# [2.1.1] — 2026-12-30

## ⚠️ Changed

Marketplace listing README revisions.

---

# [2.1.0] — 2026-12-30

📖 The extension’s documentation has outgrown its README and the Marketplace listing. It now has its own searchable online docs, [docs.throwtheswitch.org/vscode-ceedling](https://docs.throwtheswitch.org/vscode-ceedling/latest/). Start there to install, configure, and use the extension.

## ⚠️ Changed

* Requires VS Code 1.88.0 or later, up from 1.74.0. VS Code 1.88.0 finalized the test coverage API that _Run with Coverage_ uses. See [BreakingChanges.md](docs/BreakingChanges.md).
* Project configuration is now resolved with Ceedling’s own `ceedling dumpconfig`, instead of the extension parsing and merging `project.yml` and any mixins itself. The extension now sees exactly the configuration a real build sees, plugin defaults included.
* `:unity` ↳ `:test_prefix` is no longer read, nor the Unity compilation defines once sniffed to select it. Neither was ever a real Ceedling option. `:test_runner` ↳ `:test_prefix` remains the way to change the test function prefix.
* A workspace folder without a Ceedling project no longer adds an empty _Ceedling_ entry to the _Testing_ view.
* Each workspace folder’s entry in the _Testing_ view shows the workspace folder name followed by `/`, e.g. `firmware/`, in place of _Ceedling_ ([#48](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/48)). A folder holding a single project shows that project’s label instead, when the project has a `name` setting or a Ceedling project name. See [Project labels](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/running-tests/#project-labels).
* Discovery checks the Ceedling version in each project’s own directory, so a Ceedling vendored in a project’s `vendor/ceedling` or selected by `WHICH_CEEDLING` is respected. It no longer runs `ceedling summary`.
* Discovery is faster in workspaces with several project directories or many test files. Projects in different directories load at the same time, and test files are read in parallel. Reading files no longer blocks VS Code’s extension host.
* Ceedling commands in different project directories may now run at the same time, e.g. a run in one project while another rediscovers. Commands within one project directory, or in projects sharing a build directory, still run one at a time.
* The user documentation moved from the README to its own site, [docs.throwtheswitch.org/vscode-ceedling](https://docs.throwtheswitch.org/vscode-ceedling/latest/), which can be updated between releases. Step-by-step How-To guides cover debugging on each platform, code coverage, compiler errors, several projects, and more. The User Manual covers every feature and setting, and a Reference page lists every setting at a glance. Troubleshooting matches common messages to their fixes. The README keeps an overview and a quick start.

## 🌟 Added

* Code coverage in VS Code’s own coverage views, contributed by [@jake-kim-sndk](https://github.com/jake-kim-sndk) ([PR #13](https://github.com/ThrowTheSwitch/vscode-ceedling/pull/13)). _Run with Coverage_ in the _Testing_ view runs tests through Ceedling’s gcov or Bullseye plugin, then shows each source file’s line, branch, and function coverage. It reads the Cobertura report from gcovr, ReportGenerator, or Bullseye. See [Code Coverage](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/code-coverage/).
* Code coverage through [Bullseye Coverage](https://www.bullseye.com/), a commercial tool, with Ceedling 1.2.0’s Bullseye plugin and its `:xml_report: :cobertura`. Each coverage run first resets the project’s Bullseye coverage file with `covclear`, so it shows only what it executed. A workspace folder whose projects enable both gcov and Bullseye offers a Coverage profile for each. See [Bullseye](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/code-coverage/bullseye/).
* New `ceedlingExplorer.coverageCommandArgs` and `ceedlingExplorer.coverageResetsCounters` settings, for a project’s own coverage task and for accumulating coverage across runs. Its default, `["${PLUGIN}:${TEST_ID}"]`, runs the coverage run’s plugin, `gcov:` or `bullseye:`.
* A project’s Ceedling project name, `:project` ↳ `:name` in its Ceedling configuration, labels it in the _Testing_ view. Ceedling 1.1.0 and later print it in a banner. The `name` setting in `ceedlingExplorer.projects` takes precedence. See [Project labels](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/running-tests/#project-labels).
* New `ceedlingExplorer.testFileHierarchy` setting, contributed by [@mtnmbr](https://github.com/mtnmbr) ([PR #46](https://github.com/ThrowTheSwitch/vscode-ceedling/pull/46)). It nests each test file in the _Testing_ view under one node per folder of its path, e.g. `test/` › `LEDs/` › `BlinkTask`. Running a folder runs each of its test files. It is off by default. See [Test folders](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/running-tests/#test-folders).
* Support for Ceedling 1.2.0:
  * A project directory may use `ceedling.yml` instead of `project.yml`. A directory holding both is reported as an error, as Ceedling itself reports it. Before 1.2.0, Ceedling looks only for `project.yml`, so a lone `ceedling.yml` is an error unless `ceedlingExplorer.projects[].path` names it.
  * Same-named test files in different directories (e.g. `test/unit/test_foo.c` and `test/integration/test_foo.c`) each run, report, and debug correctly.
  * Project configuration is read through `ceedling dumpconfig --stdout`, without a temporary file.
  * Every run reruns its tests. Ceedling 1.2.0’s delta builds otherwise reuse cached results that ignore which single test a run selected.
* Support for Ceedling 1.2.1:
  * Its `gcov:` tasks take a test file’s path, so coverage runs of same-named test files in different directories each run the right file.
  * The _Testing_ view updates during a long run, e.g. after adding a test file, rather than after the run finishes. A project vendoring its Ceedling with `ceedling new --local` updates too.
* Support for Ceedling 1.2.2:
  * Debugging and coverage find each test’s build in Ceedling 1.2.2’s layout, which places it under the test’s path from the project root. Debugging also finds the executable of a test file named like one of Ceedling’s path markers, e.g. `_up_.c`.
  * Debugging finds the executable wherever the build wrote it, even when an installed Ceedling before 1.2.2 misreports the version of the Ceedling a project runs.
  * With Ceedling 1.2.2 installed, a project running its own Ceedling of a different version uses that version’s features ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)). That Ceedling may be vendored in `vendor/ceedling`, or selected by `WHICH_CEEDLING` or by `:project` ↳ `:which_ceedling` in `project.yml` or a mixin.
  * With Ceedling 1.2.2 installed, the _Testing_ view updates during a long run even right after an edit to `project.yml` or a mixin file, for a project running Ceedling 1.2.1 or later.
* Support for Ceedling 1.2.3. Debugging and coverage find each test’s build in its layout, which places it in a `_t_` directory of its own beneath the test’s path from the project root ([#45](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/45)).
* Support for Ceedling 1.2.4:
  * A parameterized test’s arguments may hold braces, e.g. `TEST_CASE((Point){1, 2}, 3)`. Each such case appears in the _Testing_ view with its own result.
  * _Run with Coverage_ through gcovr covers sources above the project’s directory without a `:report_root` setting.
* When Ceedling’s first build after an upgrade warns that an earlier release built the project, the extension offers to clobber the project. Clobber after every change of Ceedling release regardless, as for any Ceedling project. See [Upgrade Ceedling](https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/upgrade-ceedling/).
* A project that fails to load shows Ceedling’s own `EXCEPTION` message, e.g. why the installed Ceedling can’t run the project’s own.
* The `report_tests_log_factory` plugin’s `cppunit` report, which this extension reads results from, is now enabled automatically by a bundled [mixin](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/#mixins). Enabling it in `project.yml` is no longer required.
* `ceedlingExplorer.projects[].path` may name a `.yaml` project file, as a mixin may. Either extension may be in any letter case.
* New `ceedlingExplorer.mixins` and `ceedlingExplorer.projects[].mixins` settings apply Ceedling mixins, for toolchain targets, CI overrides, or other configuration, without editing `project.yml`. See [Mixins](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/#mixins).
* The _Testing_ view updates as you edit a test file, before you save. Adding or removing a test file, editing `project.yml` or a mixin file, or changing the Ceedling in a project’s `vendor/ceedling` rediscovers the project without a manual refresh.
* Unity’s `TEST_MATRIX()` parameterized tests and exclusive `TEST_RANGE(<start, end, step>)` ranges now appear in the _Testing_ view as individual test cases.
* New `ceedlingExplorer.ceedlingCommand` setting for running Ceedling through another command, e.g. `bundle exec ceedling`.
* A one-time warning when `project.yml` or a configured mixin sets a non-default CppUnit report filename, naming the project and the filename.
* A warning in the _Ceedling Explorer_ log for a `TEST_RANGE()` with no `[start, end, step]` or `<start, end, step>` range, or a `TEST_MATRIX()` with no `[ … ]` list. Ceedling can’t build such a test.

## 💪 Fixed

* A test declared with whitespace before its parameter list, such as `void test_example (void)`, no longer stays skipped after it passes. Test discovery names each test, and each padded `TEST_CASE( … )`, exactly as Ceedling’s test runner does ([#14](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/14)).
* Test discovery now follows Ceedling’s own test runner rules. Tests inside comments no longer appear in the _Testing_ view. Floating-point `TEST_RANGE()` cases carry the names Ceedling reports. Parameterized cases appear only when `:unity` ↳ `:use_param_tests` is enabled.
* A test whose result never arrives now shows an error saying so, instead of silently ending as skipped. The error names the likely cause: the extension and Ceedling disagree about the test’s name.
* Debugging a test now reports the file’s real results, instead of marking it passed when the debug session ends. A debug build no longer races a concurrent run for the shared test report.
* Cancelling a run now marks its tests skipped instead of errored, and stops only that run’s Ceedling process. Cancelling no longer crashes the extension on Linux systems without `ps`, such as minimal containers.
* _Clean_ and _Clobber_ now wait for a run in progress, instead of deleting its build.
* A failed build no longer reports results from an older run’s leftover test report.
* When Ceedling stops before running any tests, e.g. with an ambiguous file reference, each test’s error in the _Testing_ view now leads with Ceedling’s own `EXCEPTION` message, instead of a bare `stdout:` label.
* Saving `project.yml` while tests run no longer makes the rest of that run lose its project configuration.
* A failure Ceedling reports without a source location, or a very large test output, no longer aborts the whole run.
* A missing header now appears in the _Problems_ panel at its `#include` line. GCC reports it as a “fatal error”, which problem matching misread as a different file and line.
* Compiler problems in the _Problems_ panel no longer go stale when whole-project and single-file runs alternate.
* A compiler warning GCC places at line 0, such as a redefined command-line macro (`<command-line>:0:0`), no longer drops the other problems that run found from the _Problems_ panel.
* Running one function whose test cases have `::` in their arguments, such as `TEST_CASE("a::b")`, no longer reruns the whole file with a warning about an unrelated test.
* Two projects in one folder with the same test file path no longer mix up their results.
* Tests excluded from a run, such as hidden tests, are no longer reported.
* Ceedling 1.0.0’s encoding crash on non-ASCII source is now prevented on every platform, including macOS. The extension no longer overrides your locale to do so.
* When Ceedling can’t run at all, the error now says so and points to `ceedlingExplorer.shellPath`, instead of reporting an unsupported “version 0.0.0”.
* When Ceedling can’t list a project’s test files, an error now names the project and the settings to check, instead of the project silently showing no tests.
* Changing `ceedlingExplorer.mixins`, `ceedlingExplorer.shellPath`, `ceedlingExplorer.ceedlingCommand`, or `ceedlingExplorer.ansiEscapeSequencesRemoved` now rediscovers tests. Changing problem-matching settings no longer clears the _Problems_ panel unless problem matching is turned off.
* Pretty file labels now apply to test files at a project’s root and on Windows-style paths, and treat `:test_file_prefix` as literal text, as Ceedling does, so a prefix with characters such as `+` or `(` still shortens labels.
* Routine errors no longer pull the _Ceedling Explorer_ log into view and take focus.
* Closing or reloading the window now stops every Ceedling process still running, in every workspace folder. Before, shutdown could stop partway and leave a run going.
* A malformed `ceedlingExplorer.projects` entry, e.g. a `path` that isn’t text, now shows an error naming the setting, instead of an internal error.
* An unexpected discovery failure now shows its message in the notification, without a stack trace. The log keeps the stack.
* A `ceedlingExplorer.projects` entry without a `debugLaunchConfig` debugs with the launch configuration named `ceedling`, as a folder without entries does. It used to look for one named `undefined`, and VS Code’s settings editor flagged the entry.
* A crashed test’s gdb log, from Ceedling 1.1.0 and later with `:use_backtrace:` ⇒ `:gdb`, appears as a link in its failure message. The run’s output that follows the message used to hide it.
* Debugging a test in a project that sets its own executable extension, e.g. `:extension` ↳ `:executable: .elf`, now finds the executable with Ceedling 1.2.0 and later ([#45](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/45)). The extension used to look for a `.exe` or `.out` file instead.
* Debugging now tells you of each problem the extension can see before the debugger starts. A warning names a test executable missing where the extension expected it, a launch configuration path to the executable that names no file, e.g. a `program` whose `build/` misses the project’s build root, and a launch configuration that never uses `${command:ceedlingExplorer.debugTestExecutable}`. An unexpected failure shows an error instead of only a log entry. A debugger that can’t start no longer points to `ceedlingExplorer.projects`.
* A project whose test files have another source extension in `:extension` ↳ `:source`, e.g. `.cpp`, now refreshes the _Testing_ view when one is added or removed, and reparses one changed outside the editor. Its pretty label drops that extension too.

## 👋 Removed

* The `ceedlingExplorer.testCaseMacroAliases` and `ceedlingExplorer.testRangeMacroAliases` settings. Ceedling recognizes only the literal `TEST_CASE`, `TEST_RANGE`, and `TEST_MATRIX` markers, so an alias could never produce cases Ceedling runs. See [BreakingChanges.md](docs/BreakingChanges.md).

---

# [2.0.1] — 2026-08-31

## ⚠️ Changed

Documentation improvements.

---

# [2.0.0] — 2026-08-31

## ⚠️ Changed

* Migrated from the third-party [Test Explorer UI](https://marketplace.visualstudio.com/items?itemName=hbenl.vscode-test-explorer) extension and `vscode-test-adapter-api` to Visual Studio Code’s native Testing API. The Testing view, gutter run/debug icons, and inline failure messages are now provided natively by VS Code — the `hbenl.vscode-test-explorer` extension is no longer a dependency and may be uninstalled if you do not use it elsewhere.

* Debugging a test no longer relies on the `ceedlingExplorer.debugTestExecutable` command being resolved by VS Code at an unpredictable time; the extension now resolves and substitutes the test executable path directly before starting the debug session. Existing `launch.json` configurations that use `${command:ceedlingExplorer.debugTestExecutable}` in their `program` property continue to work unchanged. This also fixes the “wrong executable path”/“No debug test executable found” class of bugs ([#2](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/2)). Individual-test debugging is still not supported — Ceedling always builds and runs a whole test file’s executable.

* Activation now waits for VS Code’s own startup to finish, instead of blocking it. `activationEvents` was `["*"]`, which `vsce` and VS Code both flag as a performance risk. Still activates for every window, same as before.

## 🌟 Added

* Running a single test function no longer runs and reports every test in its file. Ceedling’s own `--test-case` filter is now used for a function-level run, narrowing what runs and gets reported (Ceedling still recompiles the whole file either way). A parameterized function’s cases still run together, since Unity’s test case filtering can isolate one tet function, not one paremeterized test case within it. Falls back to a full-file run, with a logged warning, on the rare case where the filter’s substring matching also catches an unrelated test.

* A crashed test’s failure message now links directly to its gdb log file when one exists (Ceedling 1.1.0 and later, with `:use_backtrace:` ⇒ `:gdb`). Clicking it opens the log. See [Crashing tests](https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/debugging/#crashing-tests) for background on this existing Ceedling feature and its platform tradeoffs.

## 💪 Fixed

* Multi-root workspaces no longer log a noisy error and fail the whole folder’s test discovery when one folder simply isn't a Ceedling project ([#4](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/4)).

* Ceedling 1.1.0 projects no longer show zero tests in the _Testing_ view. Test discovery only recognized an older test-file listing format ([#10](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/10)).

* Fixed a crash (`a.join is not a function`) when parsing a Unity parameterized `TEST_CASE()`/`TEST_RANGE()` test containing only a single range clause ([#3](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/3)).

* Ceedling is now invoked with a forced UTF-8 locale (`LANG`/`LC_ALL=C.UTF-8`), fixing a Ruby encoding crash Ceedling 1.0.0 hit parsing non-ASCII source (even in comments) under a non-UTF-8 host locale; Ceedling 1.1.0 already handles this correctly on its own. When Ceedling still fails to produce its XML test report for any other reason, the captured `$stdout`/`$stderr` is always shown in the _Test Results_ output instead of a bare "file not found" ([#7](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/7)).

* Projects using `:test_runner` ↳ `:test_prefix` alongside Unity’s default test prefix are now recognized correctly, contributed by [@Edoardo-en](https://github.com/Edoardo-en) ([PR #1](https://github.com/ThrowTheSwitch/vscode-ceedling/pull/1)).

* Added Clean/Clobber toolbar buttons to the _Testing_ view, contributed by [@JannisRln](https://github.com/JannisRln) ([PR #8](https://github.com/ThrowTheSwitch/vscode-ceedling/pull/8)).

* Compiler/linker problems reported via `ceedlingExplorer.problemMatching` now show as inline editor squiggles, not just entries in the Problems panel. The path passed to VS Code was relative rather than absolute, so it never matched the actually open document.

* A build failure that leaves no XML test report no longer shows as a bare `stdout:` label in the editor view with no text. The _Testing_ view’s own message for the erroring test now leads with the compiler’s actual diagnostic when `ceedlingExplorer.problemMatching` is enabled and links to its exact line.

* The `gcc` problem-matching preset now recognizes a real linker "undefined reference" error. It went unmatched on a newer `ld` toolchain, which adds a section/offset the preset's pattern did not expect.

* A Problems-panel entry found while running a single test function in isolation no longer lingers after the error is fixed and the whole file is run instead. It was stored under the function's own id, separately from the file's, and nothing ever cleared it.

* Starting a debug session from F5 or the Run and Debug panel, instead of a test's own debug icon in the Testing view, now shows a clear error explaining what to do instead of a confusing "path does not exist" failure ([#5](https://github.com/ThrowTheSwitch/vscode-ceedling/issues/5)).

---

# [1.0.0] — 2025-09-14

## 💪 Fixed

N/A

## 🌟 Added

N/A

## ⚠️ Changed

The 1.0.0 release of this VS Code extension is a fork of the orphaned _Ceedling Test Explorer_ extension [[Github][ceedling-test-explorer-github], [Marketplace][ceedling-test-explorer-marketplace]] originally authored by [Kin Numaru](https://github.com/numaru).

Ceedling 1.0.0 compatibility has been added to the original extension project by merging a [PR][1.0.0-pr] authored by [@simeon-s1](https://github.com/simeon-s1).

[ceedling-test-explorer-github]: https://github.com/numaru/vscode-ceedling-test-adapter.git
[ceedling-test-explorer-marketplace]: https://marketplace.visualstudio.com/items?itemName=numaru.vscode-ceedling-test-adapter
[1.0.0-pr]: https://github.com/numaru/vscode-ceedling-test-adapter/pull/139

## 👋 Removed

With taking over the extension and merging Ceedling 1.0.0 compatibility, support for versions preceding Ceedling 1.0.0 has been removed.
