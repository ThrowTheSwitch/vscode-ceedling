# Architecture

This document explains how the extension works, for contributors and coding agents changing its code. Each section opens with the concepts and moves on to the exact functions, data, and invariants that implement them. [Development.md](Development.md) covers the daily workflow, local debugging, the manual testing plan, and the sidecar.

---

## 1. Overview

The extension connects Ceedling’s command line to VS Code’s native Testing API. Ceedling does the real work. It resolves the project’s configuration, lists its test files, builds and runs the tests, and writes XML reports. The extension finds the tests in source, starts the right Ceedling commands, and maps the reports back onto the tests it found. It reads nothing from `project.yml` itself.

```mermaid
flowchart LR
    subgraph VSC["VS Code"]
        TV[Testing view]
        ED[Editors and gutter icons]
        PP[Problems panel]
        CV[Coverage views]
        DB[Debugger]
    end
    subgraph AD["Adapters"]
        M[main.ts]
        TC[testController.ts]
        PM[problemMatcher.ts]
        LG[logger.ts]
    end
    subgraph CORE["Pure core"]
        EN[ceedlingEngine.ts]
        MOD[parsing, planning,<br/>reporting, concurrency]
    end
    subgraph CEED["Ceedling"]
        CLI[ceedling CLI]
        RPT[CppUnit and<br/>Cobertura reports]
    end
    TV & ED & CV & DB <--> TC
    PP <--> PM
    M --> TC
    TC --> EN
    TC --> PM
    EN -. DiagnosticsSink .-> PM
    EN -. Log .-> LG
    EN --> MOD
    EN -- runs --> CLI
    CLI -- writes --> RPT
    EN -- reads --> RPT
```

### Two layers

The code has two layers. Most modules have no `vscode` dependency and are unit-tested in plain Node. A thin layer of VS Code adapters wires them to the editor. A decision an adapter makes belongs in a pure module, where a unit test can reach it.

No core module imports `vscode`, even for types, nor any adapter module. The core reaches VS Code and the adapters only through interfaces it defines, such as `Log`, `DiagnosticsSink`, `SettingsSource`, `RunReporter`, and `Cancellation`. ESLint enforces the boundary with `@typescript-eslint/no-restricted-imports` on every module but the four adapters.

| Module | Layer | Responsibility |
|---|---|---|
| `src/main.ts` | VS Code | Activation, commands, one controller per workspace folder |
| `src/testController.ts` | VS Code | TestItems, run, debug, and coverage profiles, watchers, and the `TestRun` sink |
| `src/problemMatcher.ts` | VS Code | Publishes diagnostics to the Problems panel’s `DiagnosticCollection` |
| `src/logger.ts` | VS Code | The “Ceedling Explorer” log output channel |
| `src/ceedlingEngine.ts` | Pure | Orchestration and per-folder state: discover, run, debug build, coverage, clean, clobber, and the locks |
| `src/ceedlingProjectConfig.ts` | Pure | Settings → projects, with load errors; resolved configuration → `ProjectState`; the `LoadedProject` type |
| `src/coveragePlugins.ts` | Pure | The coverage plugins, gcov and Bullseye, and all that differs between them: each one’s `CoverageState`, build context, counter reset, and advice |
| `src/ceedlingVersions.ts` | Pure | The feature tables, what a version report says, the version check, and `releaseKnown()` |
| `src/buildLayout.ts` | Pure | Where each release builds a test: build names, executables, build-root paths, and candidate places |
| `src/ceedlingCommandLine.ts` | Pure | The `--project`/`--mixin` flags, and the tasks that run a test file |
| `src/coverageRun.ts` | Pure | Run modes, and a coverage request's file work: resetting and clearing counters, and reading its Cobertura report |
| `src/buildReporting.ts` | Pure | A build's results, or why it gave none, reported to the Testing view |
| `src/testFileNodes.ts` | Pure | A project's test files as tree nodes, with their ids and pretty labels |
| `src/testFileHierarchy.ts` | Pure | Test files grouped by folder, for `ceedlingExplorer.testFileHierarchy` |
| `src/engineFileSystem.ts` | Pure | The filesystem the engine works through, and the read, list, and delete helpers that share the engine's one read limit |
| `src/ceedlingProcess.ts` | Pure | Running Ceedling, with per-run cancellation |
| `src/unityTestDiscovery.ts` | Pure | Test functions and cases in source, named as Unity names them |
| `src/testResults.ts` | Pure | The CppUnit report, mapped onto discovered ids |
| `src/coberturaReport.ts` | Pure | Cobertura coverage reports, each file’s candidate paths, and merging a request’s reports by the counters they count |
| `src/parsedXml.ts` | Pure | Field access into untyped parsed data, XML as `xml2js` parses it and YAML as `js-yaml` loads it |
| `src/runPlan.ts` | Pure | A run request → the fewest Ceedling invocations |
| `src/testModel.ts` | Pure | The test tree types, the `RunReporter` interface, and the controller’s label |
| `src/testReporting.ts` | Pure | A `RunReporter` that resolves ids to items and builds plain messages for a `RunSink` |
| `src/debugLaunch.ts` | Pure | The file a debug request debugs, and its launch configuration |
| `src/watchPolicy.ts` | Pure | What settings changes, file events, and edits make the controller do |
| `src/diagnosticsStore.ts` | Pure | The `DiagnosticsSink` the engine publishes through, and each run scope’s diagnostics, shown by file without duplicates |
| `src/singleFlight.ts` | Pure | Coalesces overlapping discovery requests into one rerun |
| `src/concurrency.ts` | Pure | Grouped concurrent mapping, locks by key, a limit shared by every caller, and a record of work under way |
| `src/ceedlingOutputParsing.ts` | Pure | Ceedling’s console output and exceptions, report names, and pretty labels |
| `src/problemMatching.ts` | Pure | Compiler-output patterns and their matches, with paths by the engine's platform |
| `src/settings.ts` | Pure | Every setting's key, type, and default, read through `setting()` |
| `src/platformPaths.ts` | Pure | Path rules and comparison by platform rather than the host's, and a path's form by way of a symlink |
| `src/log.ts` | Pure | The `Log` interface the core logs through |

### Two Ceedling constraints

Two Ceedling constraints shape everything else. Ceedling always compiles a whole test file, and its `--test-case` filter narrows a run to one function, never to one parameterized case. Every Ceedling call for a project carries `--project` with its project file, `project.yml` or `ceedling.yml`, then any alternate project file and configured mixins, and last the bundled mixin [`assets/mixins/report-tests-log-factory.yml`](../assets/mixins/report-tests-log-factory.yml). That mixin enables the CppUnit report the extension reads.

## 2. The VS Code APIs it builds on

The extension is a native Testing API client, plus a handful of workspace, debug, diagnostics, and window APIs. Every `vscode` call lives in the four adapter modules. Its minimum, VS Code 1.88.0, is the release that finalized the test coverage API.

### Activation and lifetime

VS Code activates the extension once startup finishes, or sooner in a workspace containing `project.yml` or `ceedling.yml` (`activationEvents`). `activate()` in `main.ts` creates one `CeedlingTestController` per workspace folder, keyed by folder URI. `workspace.onDidChangeWorkspaceFolders` adds and disposes them. VS Code disposes `context.subscriptions` in order. The controllers, stopping their Ceedling processes, go before the logger, which goes last. A disposed `Logger` logs nothing, since a closed channel throws. `context.extensionMode` selects two variants. `Development` adds Ceedling debug verbosity to runs, and `Test` makes `activate()` return `CeedlingExplorerApi` for the integration tests.

### The Testing API

A `CeedlingTestController` owns at most one `vscode.TestController`, created by `tests.createTestController()` once discovery finds a project. A folder without one adds nothing to the Testing view. A failed discovery keeps the TestController, emptied, until the next discovery. `controllerLabel()` labels it after every discovery, from three sources that are each called a name.

- **The `name` setting**, `ceedlingExplorer.projects[].name`, held as `CeedlingProject.name`. It also keys the project. Blank is unset.
- **The Ceedling project name**, `:project` ↳ `:name` from `dumpconfig`, held as `ProjectState.name`. Blank is unset.
- **The workspace folder name**, `vscode.WorkspaceFolder.name`.

`discover()` gives each `CeedlingProjectNode` the first of the `name` setting and the Ceedling project name as its `name`, and that or its key as its `label`. The TestController shows its only project’s `name`, when it has one. Otherwise it shows the workspace folder name followed by `/`. The Ceedling project name and the workspace folder name only label. Project keys scope ids, so a new Ceedling project name moves no test, though a new `name` setting does.

- **The tree.** `createTestItem()` builds a project item (with several projects), folder items (with `ceedlingExplorer.testFileHierarchy`), file items, function items, and case items. Function and case items carry a `range`, which places their gutter icons. A folder item's directory `uri` lets _Go to Test_ reveal it. `items.replace()` and `children.replace()` swap whole levels. A `WeakMap<TestItem, PlanTarget[]>` maps each item back to what it runs, which for a folder is each of its files.
- **Handlers.** `resolveHandler` for the root, and `refreshHandler` for the refresh button, both start discovery.
- **Run profiles.** `createRunProfile()` makes _Run_ (`TestRunProfileKind.Run`) and _Debug_ (`TestRunProfileKind.Debug`), both defaults. It also makes a _Coverage_ profile (`TestRunProfileKind.Coverage`) for each coverage plugin some project enables. `syncCoverageProfiles()` creates, relabels, or disposes them after each discovery. `coverageProfileLabel()` names a lone profile _Coverage_, and each of two by its plugin, e.g. _Coverage (Bullseye)_.
- **Runs.** `createTestRun()` starts a `TestRun`. `handleRun()` marks every planned item `enqueued()`. The controller’s reporter, which the engine reports through, calls `started()`, `passed()`, `failed()`, `skipped()`, and `errored()`. `handleRun()` calls `end()` once every entry has run. `appendOutput()` takes Ceedling’s transcript, with `\r\n` line ends, as the Test Results terminal needs.
- **Messages.** A `TestMessage` carries a failure’s `location`. A crash’s gdb log becomes a link in a `MarkdownString` message.

### The test coverage API

A coverage run hands VS Code one `FileCoverage` per source file, through `TestRun.addCoverage()`. `FileCoverage.fromDetails()` builds each from its details: a `StatementCoverage` per line, with a `BranchCoverage` per branch outcome, and a `DeclarationCoverage` per function. Each Coverage profile’s `loadDetailedCoverage` returns those details when the editor shows inline coverage. VS Code asks with the same `FileCoverage` object it was given, so a `WeakMap` keyed by that object keeps each run’s details its own. Cobertura numbers lines from 1, and VS Code’s `Position` from 0.

### The debug API

Debugging builds a test file, then starts a `launch.json` configuration on its executable. `handleDebug()` reads the configurations through `workspace.getConfiguration('launch')`, splices in the executable path, and calls `debug.startDebugging()`. A unique `__ceedlingDebugRequest` value in the configuration identifies its session in `debug.onDidStartDebugSession` and `debug.onDidTerminateDebugSession`. Cancelling the run calls `debug.stopDebugging()`. The command `ceedlingExplorer.debugTestExecutable` is registered but never contributed. It throws a clear error when a user starts that launch configuration with F5, where VS Code would otherwise resolve `${command:…}` itself.

### Workspace, diagnostics, and window

The remaining APIs keep the tree current and report what happened.

| API | Used for | Where |
|---|---|---|
| `workspace.getConfiguration('ceedlingExplorer', folderUri)` | Settings, scoped to the folder | `testController.ts`, read by the engine as a `SettingsSource` through `setting()` |
| `workspace.onDidChangeConfiguration`, `affectsConfiguration()` | Settings that rediscover or clear diagnostics | `onConfigurationChanged()` |
| `workspace.createFileSystemWatcher(RelativePattern)` | Configuration files and each project directory’s `**/*.c` | `updateWatchers()` |
| `workspace.onDidChangeTextDocument`, `onDidCloseTextDocument` | Reparsing unsaved edits, and dropping them on close | `scheduleReparse()`, `reparse()` |
| `languages.createDiagnosticCollection('Ceedling')` | Compiler problems in the Problems panel | `problemMatcher.ts` |
| `window.createOutputChannel(…, { log: true })` | The “Ceedling Explorer” log, at VS Code’s log level | `logger.ts` |
| `window.showWarningMessage`, `showErrorMessage`, `showInformationMessage` | Notifications, e.g. a coverage problem once a session, a debug request naming several files, or a Clobber offer after a layout upgrade | `logger.ts`, `testController.ts` |
| `window.withProgress` | Cancellable Clean and Clobber | `runTask()` |
| `commands.registerCommand` | `clean`, `clobber`, and the debug guard | `main.ts` |

`package.json` contributes the settings, the two commands, and their `view/title` buttons in the Testing view (`when: view == workbench.view.testing`).

## 3. Discovery

Discovery turns settings and Ceedling’s answers into the test tree. `CeedlingTestController.refresh()` calls `CeedlingEngine.discover()` through a `SingleFlight`. `discover()` builds the tree in five steps.

```mermaid
sequenceDiagram
    participant TC as testController
    participant EN as CeedlingEngine
    participant C as ceedling
    TC->>EN: discover()
    EN->>EN: projectsFromSettings()
    par each project directory
        EN->>C: version
        EN->>C: dumpconfig (under the project's locks unless the gate allows)
    end
    par each project directory
        EN->>C: files:test (under the project's locks unless the gate allows)
    end
    EN->>EN: read sources (16 at a time), discoverTests()
    EN-->>TC: CeedlingProjectNode[]
    TC->>TC: rebuildTree(), syncCoverageProfiles(), updateWatchers()
```

1. `projectsFromSettings()` turns `ceedlingExplorer.projects` and `ceedlingExplorer.mixins` into `CeedlingProject`s: key, absolute path, project file, launch configuration name, and mixins. A malformed setting, e.g. a `path` that isn't a string, is a load error naming it. A path ending in `.yml` or `.yaml`, in either letter case, names a project file, as `isYamlFile()` decides for mixins too. Projects whose project file exists become the engine’s `candidates`.
2. For each candidate, `checkVersion()` in `ceedlingVersions.ts` runs `ceedling version` in the project directory and requires 1.0.0 or later. `capabilitiesOf()` turns the version into the features this extension may use. See [Ceedling versions](#ceedling-versions). `ceedling version` honors a Ceedling vendored in the directory’s `vendor/ceedling`, or named by `WHICH_CEEDLING`. It then reports the launcher and the application separately. Before 1.2.2 it never loads the project file, so it can’t check a Ceedling that `:project` ↳ `:which_ceedling` selects. `ProjectState.whichCeedling` records that choice for `releaseKnown()`. From 1.2.2 it reads the default project file and takes `--project` and `--mixin`. Every project then checks again with its own arguments, as its other commands run. Older launchers reject both options. The check returns a `VersionCheck`. One that Ceedling stops with an exception, e.g. for a missing mixin, is a `configuration` problem. That becomes the project’s load error, quoting the exception. An `unusable` Ceedling stops discovery.
3. `resolveConfig()` runs `ceedling dumpconfig` with the project’s flags and parses the YAML. Ceedling 1.2.0 writes it to stdout (`--stdout`). Earlier versions write it to a uniquely named temporary file, which is then removed. `projectState()` reads the `ProjectState` from it: `buildRoot`, `reportFilename`, `testPrefix`, `testFilePrefix`, `executableExtension`, `useParamTests`, `reportPluginEnabled`, `coverage`, `testPaths`, `whichCeedling`, and `environment`, the `:environment` Ceedling sets for its tools. `configurationFingerprint()` digests the files and settings the state came from, kept as `LoadedProject.configuration`. The next discovery trusts the state only while that digest is unchanged.
4. Once every project has loaded, `listTestFiles()` runs `ceedling files:test` and parses its bullets with `parseFileListBullets()`. A failed listing fails discovery, naming each project whose listing failed, and quoting Ceedling’s exception when it gave one.
5. `testFileNodes()` in `testFileNodes.ts` reads each file and calls `discoverTests(source, { testPrefix, useParamTests })`. It finds tests in source exactly as Ceedling’s test runner generator does, so every reported result lands on a discovered item. A function’s id is `file::name`, and a case’s is `file::name(args)`, exactly the names in Ceedling’s report.

Steps 2 through 4 run concurrently across project directories, one project at a time within a directory. Their outcomes apply in settings order, so errors read the same however the work interleaves. Sources are read concurrently and parsed in listed order.

The engine replaces its `projects` map only after every project loads. A failed discovery throws `CeedlingLoadError` and leaves the last good map in place for runs. The controller then turns the tree into TestItems, grouping each project's files with `groupByFolder()` when `ceedlingExplorer.testFileHierarchy` is on. It keeps the `PlanTarget`s each item runs, and item lookups per project, since ids are unique only within one project.

### Staying current

The controller keeps the tree current without polling. Its refreshes go through the `SingleFlight`, so startup, watchers, and settings changes arriving together cause one discovery plus at most one rerun.

- **Configuration files.** `CeedlingEngine.configurationFiles()` lists every file whose change can change a project’s configuration or Ceedling, existing or not. These are both default project files, any alternate project file, file-path mixins, and a vendored Ceedling’s `vendor/ceedling/lib/version.rb`. A watcher on each triggers discovery, so creating a project file in an empty folder starts one.
- **Test sources.** A watcher on each project directory’s `**/*.c` reparses a changed test file alone, through `rediscoverFile()`, with no Ceedling call. A created file that `mayBeTestFile()` accepts, or a deleted test file, triggers discovery, since only `ceedling files:test` knows the full list. `sourceEventEffect()` makes that choice.
- **Unsaved edits.** An open test file is reparsed from its buffer once typing pauses for 400 ms, through a `Debouncer` keyed by file.
- **Settings.** `settingsChangeEffects()` decides. A change to a setting that shapes discovery triggers discovery. `DISCOVERY_SETTINGS` in `settings.ts` lists them, `ansiEscapeSequencesRemoved` among them, since discovery parses Ceedling's output too. Turning problem matching off clears its diagnostics. Others apply on the next run.

## 4. Runs

A run turns the request into a plan, then reports each plan entry’s results.

```mermaid
sequenceDiagram
    participant TC as testController
    participant EN as CeedlingEngine
    participant C as ceedling
    TC->>TC: buildRunPlan(), enqueued()
    loop each plan entry, in the order Ceedling lists files
        TC->>EN: runFile / runFunction / runProjectAll
        EN->>EN: started(), take the project's locks
        EN->>EN: delete stale reports
        EN->>C: test:FILE, with --test-case and --force-test-rerun
        C-->>EN: transcript, cppunit_tests_report.xml
        EN->>EN: diagnostics, read the report
        EN-->>TC: passed / failed / skipped / errored
    end
    TC->>TC: end()
```

- **Planning.** `buildRunPlan(projects, include, exclude)` returns `RunPlanEntry`s of three kinds. A `project` entry runs `test:all`. A `file` entry runs `test:<file>`. A `function` entry adds `--test-case=<name>`. Excluded items narrow the plan to function granularity at most. The reporter drops their results.
- **Running.** `runTests()` marks every id started, then takes its project’s locks. `buildAndRun()` deletes stale reports in each build context’s artifacts, `artifacts/test`, `artifacts/gcov`, and `artifacts/bullseye`, runs Ceedling, appends the transcript to the run’s output, notes a layout upgrade (see [Test build directories](#test-build-directories)), updates diagnostics through `matchProblems()`, and reads the newest report.
- **Reporting.** `testResults(report, leafIds)` yields `passed`, `skipped`, `failed`, and `unreported` results. An `unreported` id gets an error naming the likely cause: discovery and Ceedling disagree about its name. `reportResults()` and `reportOf()` in `buildReporting.ts` serve runs and debug builds alike. A cancelled build’s tests are skipped. With no report at all, every id errors. The Testing view shows a message’s first line, so the most severe compiler diagnostic leads the message, then Ceedling’s `EXCEPTION` block from `extractCeedlingException()`, then the transcript. The controller’s reporter, from `createRunReporter()`, maps each id to its TestItem. It drops results for excluded items and, with a warning, for unknown ids, and turns a crash’s gdb log path into a link.
- **Edge cases.** A `--test-case` run whose report also names another function, from Ceedling’s substring filter, reruns the whole file. A cancelled run kills only its own process tree, through `CeedlingRunner`, and marks its tests skipped.

Diagnostics are keyed by run scope: the project key for a project run, and `fileDiagnosticsId()` for a file or function run, which joins the key and the file id with a NUL character, so no project's ids begin with another's. A project run replaces its own entry and drops its files’ entries. A file run replaces its own entry and drops the project entry’s diagnostics located in that file, comparing paths as the platform does. A build that outlives a rediscovery dropping its project or file publishes none, since from Ceedling 1.2.1 that rediscovery needn’t wait for it.

### Test build directories

Ceedling builds each test file in directories named for it, under `test/out`, each coverage plugin’s `gcov/out` or `bullseye/out`, and the rest of the build root. Debugging needs the executable there, and a gcov coverage collision needs the counters. Each release lays them out in one of four ways, which `testBuildLayout(capabilities)` names. `testBuildName(testId, layout, project)` in `buildLayout.ts` then computes the name exactly as Ceedling does.

- **`flat`, before 1.2.0.** The name is the test file’s base name, e.g. `test_foo` for `test/unit/test_foo.c`.
- **`testRoot`, 1.2.0 and 1.2.1.** The file’s directory within its test path comes first, e.g. `unit/test_foo`. Ceedling’s `TestBuildSetup` derives it through `PathMirror.relative_subdir` over `:paths` ↳ `:test`, which `ProjectState.testPaths` holds as configured.
  - **Roots.** Each test path loses a leading `+:` or `-:` and the whitespace around it. A test path with a glob (`*`, `?`, `{`, `}`) is cut back to the directory before its first glob, so `+:test/**` gives `test`. One led by a glob gives nothing. Subtractive paths count as roots too, as in Ceedling.
  - **Choice.** The longest root that equals the file’s directory, or contains it, decides. A file under no root, or directly in one, builds under its base name. Paths compare as written, with backslashes read as `/`.
- **`projectPath`, 1.2.2.** The name is the file’s path from the project root without its extension, e.g. `test/unit/test_foo`, as Ceedling’s `BuildSubpath.encode` spells it. The path is normalized, and each `..` becomes `_up_`. On Windows, a path on another drive goes under `_abs_/<DRIVE>`, and one on a share under `_unc_`. A segment named like a marker, `_up_`, `_abs_`, `_unc_` or `_ceedling_` in any case, gains a leading `_`.
- **`ownRoot`, from 1.2.3.** The name is that path closed by `_t_`, e.g. `test/unit/test_foo/_t_`, as Ceedling’s `TestBuildLayout.root` gives it. A test’s name is a path, so in 1.2.2 one test’s directory, e.g. `test/test_c`, can hold another’s, `test/test_c/test_x`. No name holds `_t_`, so in 1.2.3 none does.
  - **Escapes.** A 1.2.3 test build escapes two more kinds of segment with a leading `_`. One is named like `_t_`, led by any number of `_`, in any case. The other is named like a shortened root’s marker, `_<name>_<8 hex digits>`. Neither escape applies to the drive, nor to the `_up_` that stands for `..`. Both segment patterns live in `OWN_ROOT_ESCAPES`.
  - **Test names stay whole.** 1.2.3 shortens a build file below a long configured root to its marker, but a test’s name never shortens, since `form_test_name` encodes it with no roots table.

Ceedling 1.2.0 and 1.2.1 can’t build some same-named layouts ([Ceedling#1364](https://github.com/ThrowTheSwitch/Ceedling/issues/1364)). To find a test’s own source, they search every test file for the test’s build name. When that name ends another test file’s path, the search finds both and stops with `EXCEPTION: Ambiguous file reference`, whatever path the task named.
- With the single test path `+:test/**`, `test/test_calc.c` builds as `test_calc`, which ends `test/unit/test_calc.c`. The first file can’t be built. The second can.
- With `+:test/unit/**` and `+:extra/**`, `test/unit/test_calc.c` builds as `test_calc` and `extra/unit/test_calc.c` as `unit/test_calc`. Each name ends both paths, so neither file can be built.

`test:all` fails in both. `testBuildName()` still names every directory correctly. Ceedling 1.2.2 fixes this by naming each build for its test’s whole path from the project root.

A release that moves the layout leaves the earlier layout’s output in place until `clobber`. The first build of Ceedling 1.2.2 or 1.2.3 after an earlier release, 1.2.0 or later, sets its dependency cache aside, and warns on stdout once for each cache. Ceedling 1.2.4 keeps 1.2.3’s layout, but warns after any such release, since each may have built files it doesn’t. Earlier releases keep no cache, so an upgrade from them goes unannounced.
- **Recognizing it.** `buildAndRun()` checks each build’s output with `detectUpgrade()`, which wants the warning’s key words on one line, in any case. It tells a moved layout (`layout`) from an earlier release alone (`release`), and only the former’s notice mentions the layout and what its counters do to coverage. A cancelled build counts, since Ceedling warns as the build starts and rewrites its cache even when stopped. A reworded or decorated warning still counts. The `upgrade` validation suite fails if live Ceedling’s warning stops being recognized.
- **Offering a clobber.** The engine calls `EngineDeps.onUpgrade` once per project a session, with a notice. The controller’s `offerClobber()` shows it with a Clobber action. The notice shows mid-run, so the action waits for every run and debug session under way, as `ActivityTracker` records them, then runs `clobberProject()` for that project alone. A clobber between a run’s builds would rebuild the rest from scratch. One for a project a rediscovery dropped fails, running nothing.
- **Coverage.** gcov’s reports read every counter on disk. `prepareCoverage()`’s reset clears the old layout’s with the rest, so they count only with `coverageResetsCounters` off. The notice says which applies, for a project with a plugin whose reset deletes counters. Bullseye’s coverage file counts only what runs, and the old layout’s executables never run again.

### Debugging

`handleDebug()` debugs one test file. `compileForDebug()` runs the file exactly as a run does and reports its real results. It then returns a `DebugExecutable`, whose `subpath` is the executable’s path relative to Ceedling’s test output directory. That path is `<build name>/<name><executableExtension>`, from `executablePlace()`. `testExecutableName()` takes the name from the test file's own, as Ceedling names the executable, so a marker-named file keeps its name, which only its build directory escapes. `executableExtension` is the first of `:extension` ↳ `:executable`, which `dumpconfig` writes as a list from 1.2.0, as Ceedling’s `FilenameExtension#primary` takes it. See [Test build directories](#test-build-directories).

A release known exactly says where its executable goes. Otherwise the project may run any release. A launcher before 1.2.2 reports its own release for another installation ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)), and never reads a `:which_ceedling` that selects one it wouldn’t find unaided. `releaseKnown()` decides, as it does for discovery’s locks. It trusts a 1.2.2 launcher’s exact report, since that launcher reads the project’s configuration.
- `executableCandidates()` lists where the executable may sit. For a known release, that is its own layout alone. Otherwise every layout counts, its own first, except a place that is another test file’s own. `ownOrUnclaimed()` decides, for counter places too, comparing places with Windows’ case folded. A counter reset clears beneath each place, except beneath another test’s own place within it, as 1.2.2’s `test/test_calc/test_more` lies within `test/test_calc`.
- `compileForDebug()` notes each candidate’s modification time before the build.
- `chooseExecutable()` then takes the candidate the build wrote. A delta build may write none, leaving an up-to-date executable as it was, so it next takes the newest that exists, then the release’s own. `executableSubpath()` logs a warning when it takes another layout’s, or finds none. With none, the `DebugExecutable` also carries the whole path it expected, `missing`, which `debugStartFailure()` names if the debugger won’t start.

`resolveLaunchConfig()` in `debugLaunch.ts` splices that path into every `${command:ceedlingExplorer.debugTestExecutable}` in a copy of the named launch configuration.

### Coverage

A coverage run is an ordinary run with a `RunMode` of `coverage`, through one of Ceedling’s coverage plugins, gcov or Bullseye. The controller creates a fresh mode per request with `coverageMode(plugin)`, for the profile that started it. Its `CoverageRun` remembers which counter stores the request has already reset.

Everything that differs between the plugins lives in one table, `COVERAGE_PLUGIN` in `coveragePlugins.ts`. A plugin’s name, the `CoveragePlugin` type, is also its `:plugins` entry, its task prefix, and its build context, which builds under `<build>/<plugin>/out` and reports under `<build>/artifacts/<plugin>`. Each entry holds the plugin’s label, its `state()` reader, its `reset`, its advice for each missing-coverage message, and its documentation page.

| | gcov | Bullseye |
|---|---|---|
| Cobertura report | gcovr’s, else ReportGenerator’s, from `:gcov:` ↳ `:utilities:` and `:reports:` | `coverage.xml`, with `:bullseye:` ↳ `:xml_report: :cobertura` |
| Counter store | `.gcda` and `.gcov` files under `<build>/gcov/out`, by test | `test.cov`, in the project directory |
| `reset.kind` | `delete` | `covclear` |
| Hits | Counted | Run or not, at most 1 |

- **Configuration.** `coverageStates()` reads the resolved configuration into one `CoverageState` per plugin, undefined for a plugin the project doesn’t enable. `ProjectState.coverage` keys every plugin, so a new plugin breaks each exhaustive construction at compile time. A state says whether reports wait for the plugin’s `report:` task, and where its Cobertura reports may appear, relative to the build root. gcov’s lists gcovr’s report first. ReportGenerator writes `ReportGenerator/Cobertura.xml`, or `ReportGenerator/Cobertura/Cobertura.xml` with several report types. Bullseye’s `:native` report is its own XML, so it lists none. `coverageProblem()` explains a project that writes no Cobertura report.
- **Building.** `commandArgs()` uses `coverageCommandArgs` only for a project enabling the run’s plugin. Another project runs `testCommandArgs`, and `coverageConfigurationProblem()` says why it has no coverage. `taskArgs()` in `ceedlingCommandLine.ts` puts the plugin in place of `${PLUGIN}`. Before Ceedling 1.2.1 it passes the bare file name, since a coverage task prepends the test file prefix to a name lacking it. From 1.2.1 it passes the path. It appends `report:<plugin>` when reports wait for that task. Its warning, which the engine logs, also names a configured task of another plugin’s, whose report the run never reads.
- **Resetting.** Under the project’s locks, `prepareCoverage()` deletes stale Cobertura reports before every build. Once per counter store per request, unless `coverageResetsCounters` is off, it then resets the store as the plugin’s `reset` says.
  - **delete**, gcov: it deletes the counter files beneath the plugin’s build output.
  - **covclear**, Bullseye: `test.cov` holds the instrumentation a build compiled in, as well as the measurements, and a delta build that compiles nothing would measure into nothing once the file is gone. `prepareCoverage()` instead runs `COVCLEAR`, `covclear -q --file test.cov`, which zeroes the measurements in place. It skips a coverage file no build has made yet.
- **Running covclear.** The engine’s `coverageTool()` runs it through `execute()`, in the project directory and the configured shell, with `ProjectState.environment` over Ceedling’s own environment, as Ceedling runs Bullseye’s tools. That environment holds the plugin’s `COVLM` for a floating license, and any `:environment` ↳ `:path`. `withEnvironment()` in `ceedlingProcess.ts` merges it, folding names’ case on Windows. It takes no cancellation, since a killed Bullseye tool holds a floating license for 10 minutes. It never starts for a request already cancelled, and the build that follows stops for one cancelled meanwhile. `COVCLEAR.timeoutMs`, two minutes, bounds one waiting on an unreachable license manager. It passes `test.cov` by name, run in the project directory, so no project path reaches the shell. A failure logs `covclear`’s output, and becomes a `notice` outcome. The run goes on, accumulating.
- **Collisions.** A `--test-case` collision clears only its test’s own gcov counters before the whole-file fallback. The fallback’s own build clears them, under the same locks, so no other build of the file can add counts between the clear and the build. With `coverageResetsCounters` off they stay. The engine picks the places through `ownOrUnclaimed()` and `projectBuildName()`: the test’s build directory in `gcov/out`, so same-named test files elsewhere keep theirs, and for a release not known exactly each layout’s place, as debugging looks in each, except one that is another test file’s own. `clearTestCounters()` in `coverageRun.ts` deletes the counters beneath them. Bullseye records whether each probe ran, not how often, so its fallback clears nothing.
- **Paths.** Cobertura names files relative to one of its `<source>` roots, or absolutely. `reportedFiles()` gives each file a candidate per source, resolved against the project directory, where Ceedling runs the tools. The engine keeps the first candidate that exists. Bullseye’s one source is the project directory, absolute. A tool runs in a working directory whose symlinks are resolved, as Ruby’s is on macOS for a project beneath `/var` or `/tmp`. So a path beneath that resolved directory gets a candidate ahead of it, by way of the project’s own path, from `viaLink()` in `platformPaths.ts`. Coverage then lands on the files the editor shows, sources above the project included.
- **Showing.** Each build that produced test results reports a `CoverageOutcome` through `RunReporter.coverage()`. A failed build reports one only for a configuration that can’t give coverage. A failed `covclear` reports its `notice` before the build, whatever the build’s outcome. A report carries `counters`, the path of the store it counts. `mergeCoverage()` keeps the last report per store, since each counts what earlier builds of the request left there, and adds up reports over separate stores. Bullseye’s reports count the whole coverage file, so two projects in one directory, with build roots apart, supersede each other’s. A `missing` or `notice` outcome becomes a notification and a line in the run’s output.

## 5. Concurrency

The extension overlaps work wherever Ceedling allows it, and serializes it wherever Ceedling shares state. Every Ceedling start costs a Ruby startup, so overlapping discovery across projects saves real time. But two Ceedling commands sharing a build root can corrupt each other’s builds and read each other’s reports.

### What runs at once

Each kind of work has its own bound. Each workspace folder has its own `CeedlingEngine`, so its locks and its read limit apply within that folder only.

| Work | Overlaps with | Bounded by |
|---|---|---|
| Discovery requests | Each other | `SingleFlight`: one discovery plus at most one rerun |
| Project loads and listings within a discovery | Other project directories | `mapGrouped()`: concurrent across directories, in order within one |
| Source reads | Every other read in the engine | `Limiter`: 16 open reads at once |
| Builds, cleans, and discovery when it takes the locks | Commands for projects apart in both directory and build root | `KeyedLock`: one command per key at a time |
| Plan entries of one run request | Nothing | The controller awaits each in turn, so results arrive in the order Ceedling lists files |
| Separate run requests | Each other | The engine’s locks |
| Discovery’s `dumpconfig` and `files:test` | Runs, debug builds, clean, and clobber, from Ceedling 1.2.1 where the gate allows | `mapGrouped()` alone where the gate allows. Otherwise also the engine’s locks |
| Reparses of unsaved edits | Each other | `Debouncer`: the latest edit per file, after 400 ms |

```mermaid
flowchart TB
    subgraph PA["Project a (dir /ws/a, build /ws/a/build)"]
        A1["run test:x"] --> LA{{"directory:/ws/a<br/>build:/ws/a/build"}}
    end
    subgraph PB["Project b (dir /ws/b, build /ws/shared)"]
        B1["debug build of b"] --> LB{{"directory:/ws/b<br/>build:/ws/shared"}}
    end
    subgraph PC["Project c (dir /ws/c, build /ws/shared)"]
        C1["run test:y"] --> LC{{"directory:/ws/c<br/>build:/ws/shared"}}
    end
    LA -.-|"run at once"| LB
    LB ==>|"one at a time on build:/ws/shared"| LC
```

### Locks

Runs, debug builds, clean, and clobber run inside `CeedlingEngine.exclusively(project, work)`. So does clearing a test’s coverage counters, which deletes files in the build root. Discovery’s `dumpconfig` and `files:test` do too, unless `discovering()` finds them read-only. Each holds two keys of the engine’s `KeyedLock`.

- `directory:<pathKey(project directory)>` serializes work in one directory, where several projects may share files.
- `build:<pathKey(resolved build root)>` serializes work in one build root, which projects in different directories share when a common mixin sets `:project` ↳ `:build_root`. It is known once `dumpconfig` has resolved the project. A rediscovery’s `dumpconfig` that takes the locks takes the build root the last discovery found, which any build still running uses. Its `files:test` takes the one just resolved.

The build root is where Ceedling’s shared state lives. Before Ceedling 1.2.1, every command that loads a project rewrites the vendored Unity and CMock sources under `build/vendor/` in place, so a second command can leave a build compiling a half-written header. In every version, builds in one build root share its CppUnit report, its Cobertura reports, and gcov’s coverage counters. Bullseye’s coverage file sits in the project directory, which the directory key covers. `ceedling version` takes no lock. From 1.2.1, discovery’s commands take no lock either where the gate holds, since they write nothing. See [Discovery without the locks from 1.2.1](#discovery-without-the-locks-from-121).

A project no discovery has loaded yet holds only its directory key, since its build root is what its `dumpconfig` is about to resolve. Before Ceedling 1.2.1, that first `dumpconfig` can rewrite a shared build root’s vendored sources under another project’s build. This happens only for a project added while a sibling sharing its build root runs. Taking every known build root instead would make every discovery wait behind every run.

### Invariants

The concurrency design rests on these invariants. A change that breaks one needs a new argument for safety.

1. **Every Ceedling command runs inside `exclusively()` except `version` and, where the gate holds, discovery’s.** Callers of `buildAndRun()` hold the project’s locks. `resolveConfig()` and `listTestFiles()` run through `discovering()`. It skips the locks only for a project whose release has `readOnlyDiscovery` and is known, as `releaseKnown()` decides. See [What the gate guards](#discovery-without-the-locks-from-121).
2. **Locks are taken in sorted key order.** `KeyedLock.runAll()` dedupes and sorts its keys, then takes them one at a time, so two callers never each hold a key the other waits for. Within one key, work runs in arrival order.
3. **A build reads its own reports before it releases its locks.** `buildAndRun()` deletes stale CppUnit and Cobertura reports first, and reads the new ones under the same locks, so no other build’s report can pass as this one’s.
4. **Each plan entry uses the project as it was when that entry began.** `discover()` replaces the engine’s `projects` map only after every project loads. An entry already holding its `LoadedProject` keeps its arguments, directory, and build root through a concurrent discovery, failed or not. So does a function run’s whole-file fallback. A later entry of the same request looks its project up afresh.
5. **Cancellation stops only its own work.** `CeedlingRunner` kills only the cancelled command’s process tree. Its tests end skipped, and the locks it held release in `finally`.
6. **Coverage counters reset once per counter store per request.** A store is gcov’s counter directory or Bullseye’s coverage file. `CoverageRun.resets` records each reset, keyed by the store’s path. Two coverage requests at once over one store share its counters, so each may show some of the other’s coverage. The site’s [Code Coverage](mkdocs/manual/code-coverage/index.md#how-coverage-runs-work) page documents this.

### Ceedling versions

Every version gate reads one of two tables in `ceedlingVersions.ts`. Each names the first Ceedling release with each feature the engine uses only where it exists. `APPLICATION_FEATURES` belong to the installation that runs the project. `LAUNCHER_FEATURES` belong to the `ceedling` command, which may hand the project off to another installation. Code asks about features, never versions.

- **Reading a version.** `checkVersion()` runs `ceedling version` and parses it with `parseCeedlingVersions()`. A project running another installation, e.g. one in `vendor/ceedling`, reports two: the launcher that `ceedlingExplorer.ceedlingCommand` starts, and the application it runs. `applicationRelease()` reduces the application’s to its release through `ceedlingRelease()`. A build suffix such as `1.2.0-13a540f`, or `1.2.1.dev`, counts as its release, though semver ranks it below. `isSupportedRelease()` compares the release with `MINIMUM_CEEDLING_VERSION`, 1.0.0. The loaded project keeps it as `LoadedProject.release`.
- **An exact release.** Before 1.2.2, a launcher reports its own release as another installation’s, with that installation’s commit ([Ceedling#1365](https://github.com/ThrowTheSwitch/Ceedling/issues/1365)). So `applicationRelease()` counts the application’s release as exact only from a 1.2.2 launcher, or when both report the same build, commit and all. Otherwise the launcher’s release stands in, `LoadedProject.exactRelease` is false, and the engine logs a warning. `reportsApplicationVersion` is a launcher feature, read through `launcherCapabilitiesOf()`.
- **Gating.** `capabilitiesOf(release)` turns the application’s release into one boolean per application feature, kept as `LoadedProject.capabilities`. `launcherCapabilitiesOf()` does the same for the launcher’s. The engine branches on those booleans alone. Their types differ, so code can’t ask an application for a launcher feature.
- **Messages.** Text that names a version takes it from the table, through `firstRelease()`, or from the project’s own release. The coverage warning for same-named test files in `taskArgs()` uses both.
- **Adding a gate.** A new feature needs an entry in its table, with a comment saying what it changes, and a row in the table below. The `capabilitiesOf` unit tests spell out every application feature’s value per release, so a new application entry fails them until they say what each release has. Another test checks that each feature switches on exactly at its first release. `tests/unit/docs.test.ts` checks that the table below lists every feature at its first release.
- **Validation.** The validation suites gate on the same table, through `capabilities()` and `requires()` in `tests/validation/harness.ts`. A wrong entry then fails a suite whose checks depend on the feature itself, such as `stress`, `gated`, or `layout`. `latency` and `mixed` follow the table, and the probes judge nothing. The fake Ceedling in `tests/fixtures/fake-ceedling/` keeps its own version rules, since it models Ceedling, not the extension.

| Feature | From | Of | Effect |
|---|---|---|---|
| `dumpconfigStdout` | 1.2.0 | Application | `dumpconfig --stdout`, with no temporary file |
| `forceTestRerun` | 1.2.0 | Application | Every build adds `--force-test-rerun` |
| `pathQualifiedTestTasks` | 1.2.0 | Application | `test:` tasks take the file’s project-relative path |
| `pathQualifiedCoverageTasks` | 1.2.1 | Application | `gcov:` and `bullseye:` tasks take the path too |
| `ceedlingYml` | 1.2.0 | Application | `ceedling.yml` is a default project file. A launcher handing off finds it, but the installation it hands to looks again. Its two load errors need an exact release |
| `nestedTestBuilds` | 1.2.0 | Application | Same-named test files build apart. See `testBuildLayout()` |
| `projectPathTestNames` | 1.2.2 | Application | A test’s build directories sit under its path from the project root |
| `ownTestRoots` | 1.2.3 | Application | Each test builds in directories of its own, its path from the project root closed by `_t_` |
| `bracedTestArguments` | 1.2.4 | Application | A `TEST_CASE()`’s arguments may hold braces and `;`, as Unity’s runner generator then reads them. See `discoverTests()` |
| `readOnlyDiscovery` | 1.2.1 | Application | `dumpconfig` and `files:test` run without the project’s locks |
| `reportsApplicationVersion` | 1.2.2 | Launcher | A launcher’s report of another installation’s release is exact |
| `versionReadsProject` | 1.2.2 | Launcher | `ceedling version` reads the project file and takes `--project` and `--mixin` |

Ceedling 1.2.1 resolves three problems this extension works around ([#1360](https://github.com/ThrowTheSwitch/Ceedling/issues/1360), [#1361](https://github.com/ThrowTheSwitch/Ceedling/issues/1361), [#1362](https://github.com/ThrowTheSwitch/Ceedling/issues/1362)). Not every workaround can go.

- **`--force-test-rerun` stays.** Before 1.2.1, delta builds ignore a changed `--test-case` filter and report another run’s cached results. 1.2.1 resolves that, but in every version a delta build also ignores deleted coverage counters. A coverage run after a reset would then write a valid report with every hit at 0. Plain runs on 1.2.1 could drop the flag, at the cost of _Run_ reporting cached results for an unchanged test. The flag stays for both.
- **Path-qualified coverage tasks are gated.** Before 1.2.1, `gcov:` and `bullseye:` tasks take a bare name. Ceedling 1.2.0 stops with an ambiguous file reference error on a same-named test file, and earlier versions may run the other one. `taskArgs()` returns a warning for that case, which the engine logs.
- **Discovery drops the locks, and builds keep them.** See the next section.

### Discovery without the locks from 1.2.1

From Ceedling 1.2.1, discovery’s `dumpconfig` and `files:test` can run without the project’s locks, so a rediscovery usually needn’t wait for a run. `discovering()` runs them directly when the gate below holds, and through `exclusively()` otherwise. On 1.2.1, a rediscovery during a build of about 5 seconds, a 4-second test included, takes about 1.0 second, its own cost, instead of about 5 seconds with the locks. The `latency` validation suite measures that difference and checks both sides of the gate (see [Development.md](Development.md#5-validation-against-real-ceedling)).

**Why it is safe from 1.2.1.** From 1.2.1, discovery writes nothing a build reads. Ceedling 1.2.1 brings `build/vendor/` up to date only for test and release builds, writes only changed files, and replaces each whole by renaming a temporary copy. Nothing discovery reads under `build/` changes its output.
- **No writes.** `probe:syscalls` traces every filesystem call both commands make under a build root populated by a full test and coverage build. On 1.2.1 neither writes anything outside `/dev`, `/proc`, and `/tmp`. They list `build/vendor/unity/src` and `build/vendor/cmock/src`, and check that other directories exist. On 1.2.0 the same commands open the 8 vendored sources for writing and truncate them. Ceedling writes a log file only with `--log` or `--logfile`, which discovery never passes.
- **Directories only.** Before the first build, discovery creates the build root’s skeleton, 20 empty directories. Builds create the same ones, and both tolerate a directory that already exists.
- **One harmless file in 1.2.3.** Every Ceedling 1.2.3 command, discovery’s too, writes `build/build_roots.yml` when a configured root is long enough to shorten in build paths, or deletes it when none is ([Ceedling#1473](https://github.com/ThrowTheSwitch/Ceedling/issues/1473)). No build reads the file back. It only traces each shortened root’s marker for people. Projects sharing a build root may each write their own content, and the last writer wins, which changes nothing a build does. `probe:syscalls` shows that write, through its project’s long include root. In 1.2.4 only a build writes the file.
- **Clean and clobber.** Discovery needs no lock against them either. Ceedling lists what they delete up front, then deletes each entry on its own, ignoring failures. A discovery during either can only recreate empty directories, which the next command would create anyway, and in 1.2.3 `build/build_roots.yml`. `probe:overlap` shows that a `clobber` of 20,000 padded files, overlapped by discovery, leaves nothing outside `build/vendor/` and forces a full rebuild. `stress` overlaps discovery with both.

**What the gate guards.** Discovery skips the locks only when the project’s own Ceedling is known to write nothing.
- **Per project.** Each project’s own Ceedling decides, since its commands are the ones that write. A 1.2.0 project sharing a build root with a 1.2.1 project still waits for the 1.2.1 project’s builds.
- **An exact release.** The version check must show that Ceedling’s release exactly. Before 1.2.2, a project vendoring another build therefore always waits.
- **The configuration.** From 1.2.2 the version check reads the project’s configuration, mixins included, so an exact report covers whatever it selects. Before 1.2.2 the check can’t see a `:which_ceedling` in the project file or a mixin. `versionSeesSelection()` accepts a configuration that selects what the check sees anyway, `gem` or the project’s own `vendor/ceedling`, as `ceedling new --local` writes. Any other selection waits.
- **A known configuration before 1.2.2.** With an older launcher, a rediscovery’s `dumpconfig` gates on the configuration the last discovery resolved, so it holds only while `LoadedProject.configuration` still matches. An edit to the project file or a mixin file, or to the project’s mixins setting, may have just selected another Ceedling. That `dumpconfig` takes the locks, as does a project’s first. A mixin given by name counts only by its name.
- **Validation.** `latency` on 1.2.0 and `mixed` for each installation before 1.2.1 check that discovery takes the locks, by when its `dumpconfig` starts. Both fail without the gate. `stress --shared-build-root` on 1.2.0 can catch a run compiling a half-written `unity.h` without the gate, but rarely does, since the overlap seldom corrupts a build. `latency --vendored` checks that a copy of the installed build in `vendor/ceedling`, found without `:which_ceedling`, gates as the installed one does.

**The risk.** The capability holds for every release from 1.2.1, but a later Ceedling could start writing during discovery again. [Development.md](Development.md#on-a-new-ceedling-release) lists the checks to rerun on each new release.

## 6. Test seams

The pure core is tested through injected collaborators, and the adapters through a real VS Code running a fake Ceedling.

`CeedlingEngine` takes its collaborators through its constructor’s `deps`. Unit tests replace each one.

- `settings` returns a `SettingsSource`, normally `vscode.workspace.getConfiguration`.
- `diagnostics` is a `DiagnosticsSink`, normally the controller's `ProblemMatcher`.
- `matchProblems` finds problems in a run's output, `matchProblems()` by default.
- `runner` is a `CeedlingRunner`, itself built on an injectable `exec`, `kill`, and environment.
- `fileSystem` implements `EngineFileSystem`.
- `platform` and `tmpdir` default to the host’s.
- `onUpgrade` receives each clobber offer.

The engine's constructor also takes the folder's path, a `Log`, and whether it runs in development mode. [`tests/support/fakes.ts`](../tests/support/fakes.ts) holds the cancellation token, recording `Log`, and settings source the unit and validation tests share. The unit tests' diagnostics sink is a real `DiagnosticsStore`.

[`tests/unit/ceedlingEngine.test.ts`](../tests/unit/ceedlingEngine.test.ts) drives the engine against `FakeCeedling`, a simulated Ceedling with an in-memory filesystem. Golden fixtures captured from real Ceedling releases pin discovery and report parsing. See [`tests/fixtures/README.md`](../tests/fixtures/README.md).

The integration tests run the built extension in a real VS Code, on two workspace folders. One has no Ceedling project. The other is a temporary copy of [`tests/fixtures/workspace-fake-ceedling`](../tests/fixtures/workspace-fake-ceedling), whose `ceedlingExplorer.ceedlingCommand` runs a fake Ceedling: a Node script that answers each command from the project’s scenario file. The tests then cover the wiring that unit tests can’t:
- the tree built from discovery;
- results and failure locations in the Testing view;
- compiler errors in the Problems panel;
- cancellation;
- watchers and unsaved edits;
- the Coverage profiles, one per plugin, and file coverage and its details reaching VS Code;
- `covclear`, found through a project’s `:environment` ↳ `:path`, as [`fake-ceedling/bin/`](../tests/fixtures/fake-ceedling/bin) supplies it.

On Windows they also run the engine with Windows paths. VS Code’s API can’t read another extension’s TestItems or run results, so `activate()` returns a small handle for the tests, `CeedlingExplorerApi`. See [`tests/integration/main.ts`](../tests/integration/main.ts).

The validation suites in [`tests/validation/`](../tests/validation/) run the compiled engine against real Ceedling releases in Docker, with only the settings, the diagnostics sink, and the log stubbed. The real `runner` and `fileSystem` run real Ceedling. They check what a simulation can’t: the locks under real build times and random cancellation, each version’s command lines, and real coverage reports. The `bullseye` suite installs a licensed Bullseye into its container for each run. They run by hand, not in CI. See [Development.md](Development.md#5-validation-against-real-ceedling).
