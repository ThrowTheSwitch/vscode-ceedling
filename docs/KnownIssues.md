# Ceedling for Visual Studio Code Known Issues

This document lists the problems currently known, grouped by the Ceedling versions they affect. The [Changelog](../CHANGELOG.md), [ReleaseNotes.md](ReleaseNotes.md), and [BreakingChanges.md](BreakingChanges.md) complete the set.

---

## All versions

1. Debugging a single parameterized test case is not supported. Ceedling builds and runs a whole test file as one executable, so debugging always covers the containing file, never one `TEST_CASE`, `TEST_RANGE`, or `TEST_MATRIX` case.
2. Projects sharing a directory, e.g. two project files, share Bullseye’s coverage file, `test.cov`, in it. Each one’s Bullseye coverage then includes the other’s runs. Giving each project its own directory avoids it.
3. With Bullseye’s `:report_task: TRUE`, the first coverage report after a clean also covers test files, mocks, and the Unity, CMock, and CException frameworks. Ceedling leaves them out only after that report is written. Later reports leave them out ([Ceedling#1385](https://github.com/ThrowTheSwitch/Ceedling/issues/1385)).
4. A hand-written test runner is not supported. The extension finds tests by matching `:test_runner` ↳ `:test_prefix` against function names in source, as Ceedling’s generated runner does. A project that writes its own runner with Unity’s `UNITY_SKIP_DEFAULT_RUNNER` and `RUN_TEST`, calling functions outside that convention, can’t have those results matched to tests. No setting changes this.

---

## Changing Ceedling releases

1. The extension offers to clobber a project only when Ceedling’s first build after an upgrade warns that an earlier one built the project. Before 1.2.4, Ceedling warns only where its build layout moved. Ceedling never gives this warning after a downgrade, nor before 1.2.0, nor in a build whose verbosity hides Ceedling’s warnings. Clobber by hand after any upgrade or downgrade, as for any Ceedling project, with the _Testing_ view’s Clobber button.

## Ceedling versions before 1.2.4

1. A parameterized test whose arguments contain braces, e.g. `TEST_CASE((Point){1, 2})`, stops its test file from building. The _Testing_ view shows its function without cases. Ceedling’s test runner generator before 1.2.4 ends the marker at the brace. Build the value inside the test function from plain arguments instead. Ceedling 1.2.4 fixes this.
2. A coverage run through gcovr leaves out sources above the project’s directory, e.g. in `../src`, unless `:gcov` ↳ `:gcovr` ↳ `:report_root` names a directory holding them. With gcovr 8.9 or later, the coverage build fails instead. See [Sources above the project](https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/code-coverage/#sources-above-the-project). Ceedling 1.2.4 chooses such a directory by default ([Ceedling#1476](https://github.com/ThrowTheSwitch/Ceedling/issues/1476)).

## Ceedling 1.2.0 and 1.2.1

1. Ceedling can’t build a test file whose path within the test file collection ends another same-named test file’s path. Every run of that file, and of the whole project, stops with Ceedling’s `Ambiguous file reference` error, which leads each test’s error message. For example, with the test path collection `+:test/**`, `test/test_calc.c` can’t be built beside `test/unit/test_calc.c`, though `test/unit/test_calc.c` will build. Renaming one of the files avoids it. Ceedling 1.2.2 fixes this ([Ceedling#1364](https://github.com/ThrowTheSwitch/Ceedling/issues/1364)).

## Ceedling versions before 1.2.2

1. A project running its own Ceedling of another build than the installed one, vendored in `vendor/ceedling` or selected by `WHICH_CEEDLING`, is treated as the installed Ceedling’s version. Ceedling before 1.2.2 reports that version for it ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)). The extension then uses the installed version’s command-line features, logs a warning, and the _Testing_ view waits for the project’s runs to finish before updating. A copy of the installed build, as `ceedling new --local` makes, is unaffected. Ceedling 1.0.0 reports no build commit, so such a copy still gets the warning there.
2. A project whose `:project` ↳ `:which_ceedling`, in `project.yml` or a mixin, selects a Ceedling other than the installed gem or its own `vendor/ceedling` is treated as the installed Ceedling’s version. Ceedling before 1.2.2 reports its version without reading the project’s configuration. The extension then uses the installed version’s command-line features, and the _Testing_ view waits for the project’s runs to finish before updating. Installing Ceedling 1.2.2 fixes this.
3. After an edit to `project.yml` or a mixin file, the _Testing_ view can’t update during a long run in the same project, or in one sharing its directory or build directory. The rediscovery waits for the run to finish, since Ceedling before 1.2.2 can’t show whether the edit selected another Ceedling. A newly added project waits the same way. Ceedling 1.2.2 fixes this.
4. With Ceedling 1.2.1 installed, a project running Ceedling 1.2.0 from another installation can’t load. Every Ceedling command in it but `ceedling version` stops with an `undefined method` exception, which the extension’s error quotes ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)). Other pairs of releases before 1.2.2 can fail the same way. Install the release the project runs, or have the project run the installed one. Installing Ceedling 1.2.2 fixes this.

## Ceedling versions before 1.2.1

1. A coverage run can’t tell apart same-named test files in different directories, e.g. `test/unit/test_foo.c` and `test/integration/test_foo.c`. Ceedling’s `gcov:` and `bullseye:` tasks before 1.2.1 take a test file’s name without its directory. Ceedling 1.2.0 then stops with an ambiguous file reference error, and earlier versions may run the other file. The extension warns in its log when a coverage run is ambiguous this way. Plain runs tell the files apart from Ceedling 1.2.0. Ceedling 1.2.1 fixes this ([Ceedling#1362](https://github.com/ThrowTheSwitch/Ceedling/issues/1362)).
2. The _Testing_ view can’t update during a long run in the same project, or in one sharing its directory or build directory. A rediscovery, e.g. after adding a test file, waits for the run to finish, since discovery before Ceedling 1.2.1 rewrites files the run uses. Ceedling 1.2.1 fixes this ([Ceedling#1361](https://github.com/ThrowTheSwitch/Ceedling/issues/1361)).

## Ceedling versions before 1.2.0

1. A parameterized test whose arguments contain `<` or `&` (e.g. `TEST_CASE(1 < 2)`) makes every test in its file show an error. Ceedling before 1.2.0 writes these characters unescaped into its XML test report, and the extension cannot read the malformed report. Ceedling 1.2.0 fixes this.

## Ceedling versions before 1.1.0

1. With `:project` ↳ `:compile_threads` or `:test_threads` above 1, e.g. `:auto`, a build now and then fails to link a test with an `undefined reference` to a function from one of the project’s own source files, though nothing changed. Every test in that build then shows the linker’s error. Ceedling before 1.1.0 can build its list of source files incompletely while building several tests at once, so a test links without a source it uses. Running the tests again usually succeeds. Setting both to 1 in `project.yml` avoids it, since a mixin can’t override them before 1.1.0. Ceedling 1.1.0 fixes this ([Ceedling PR #1126](https://github.com/ThrowTheSwitch/Ceedling/pull/1126)).
