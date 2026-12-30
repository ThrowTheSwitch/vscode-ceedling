# Running Tests

Tests run from VS Code’s _Testing_ view or from the editor, and their results appear in both. This page covers what each kind of run does in Ceedling, how results are shown, how projects and tests are labeled, how tests are grouped into folders, and the cleanup commands. Debugging has a page of its own, [Debugging][debugging].

## Where to run tests

Every test in the _Testing_ view has run and debug buttons, and so does every test file. They appear when you point at its row.

![A test's run and debug buttons in the Testing view](../assets/images/testRunDebugButtons.png){ width="276" }

The editor’s gutter has an icon beside each test function and parameterized case. Choose it to run the test. Right-click it for the other choices, which include debugging and, while a project enables a coverage plugin, running with coverage.

![The menu of a test's icon in the editor's gutter](../assets/images/gutterMenu.png){ width="450" }

The view groups tests by where they come from. Each workspace folder holding a Ceedling project adds an entry. A folder holding one project lists that project’s test files directly beneath its entry. A folder holding several lists each project beneath its entry, with the project’s test files beneath that. [Project labels][project-labels] explains how entries and projects are labeled.

## Project labels

The _Testing_ view labels each workspace folder’s entry, and each project beneath it, mostly from one of three names. Each comes from a different place, so this manual keeps them apart with these terms.

- **The `name` setting** is the `name` field of the project’s entry in the VS Code setting [`ceedlingExplorer.projects`][projects]. A blank value counts as none.
- **The Ceedling project name** is `:project` ↳ `:name` in the project’s own Ceedling configuration, e.g. its `project.yml`. Ceedling 1.1.0 and later print it in a banner as each build starts. A blank value counts as none.
- **The workspace folder name** is the name VS Code shows for the workspace folder, e.g. in the Explorer.

A project’s label is the first of these that the project has.

1. Its `name` setting.
2. Its Ceedling project name.
3. Its `path` in `ceedlingExplorer.projects`. A `path` naming a YAML file other than `project.yml` or `ceedling.yml` gives that file’s name, without its extension.

A workspace folder’s entry has one of two labels.

- When the folder holds exactly one project, and that project has a `name` setting or a Ceedling project name, the entry shows the project’s label.
- Otherwise, the entry shows the workspace folder name followed by `/`, e.g. `firmware/`. The trailing `/` marks a label that names a directory.

VS Code shows these entries only when the _Testing_ view holds more than one. With a single workspace folder, the view usually lists the folder’s projects or test files directly, without an entry above them.

A project gets its own node beneath the folder’s entry only when the folder holds several projects. A folder’s only project needs none, since the entry stands for it.

For example, a workspace folder named `firmware` holding one `project.yml` with `:project` ↳ `:name` set to `Q-36` shows an entry labeled `Q-36`. Without that `:name`, the entry is `firmware/`.

This multi-root workspace shows each kind of label.

- `firmware/` holds one project with neither name, so its entry shows the workspace folder name.
- `Q-36` is the Ceedling project name of the one project in its folder.
- `monorepo/` holds three projects, so its entry shows the workspace folder name, and each project has a node beneath it. _Application_ and _Bootloader_ come from their `name` settings, and _Codec_ from its Ceedling project name.

![Workspace folder entries and project labels in the Testing view](../assets/images/projectLabels.png){ width="390" }

## How a run calls Ceedling

Each run calls one of Ceedling’s `test:` tasks, with the arguments [`ceedlingExplorer.testCommandArgs`][test-args] gives. A run of a test file runs that file’s task, and a run of a whole project runs `test:all`. Coverage runs use their plugin’s tasks instead, `gcov:` or `bullseye:`, as [Code Coverage][coverage-runs] explains.

A run covering several projects runs them one after another. Separate runs of projects in different directories may overlap. Commands within one project directory, or in projects sharing a build directory, never overlap, since Ceedling’s builds there would collide.

## A single test

Running a single test function runs only that function, through Ceedling’s `--test-case` filter. Ceedling still compiles the function’s whole test file.

Ceedling’s filter matches by substring, so a filter for `test_Add` also matches `test_AddOverflow`. When the filter matches another test in the file, the extension runs the whole file instead, and reports every test in it. The extension’s log says when that happens.

## Parameterized test cases

Each case of a parameterized test appears beneath its function in the _Testing_ view, as Ceedling runs it. Unity’s `TEST_CASE()`, `TEST_RANGE()`, and `TEST_MATRIX()` all produce cases.

Parameterized tests need one project setting. Unity’s markers take effect only with `:unity` ↳ `:use_param_tests` set to `true`. The _Testing_ view lists each case separately only then.

```yaml
:unity:
  :use_param_tests: true
```

Ceedling 1.0.0 also needs test-file preprocessing off, since its preprocessing loses the markers. Set `:project` ↳ `:use_test_preprocessor` to `:none`, its default, or to `:mocks`. Ceedling 1.1.0 and later handle parameterized tests either way.

From Ceedling 1.2.4, a case’s arguments may hold braces, as a compound literal does, e.g. `TEST_CASE((Point){1, 2}, 3)`. The type must come from a header the test file includes, since the generated test runner uses it too. Before 1.2.4, such a test file doesn’t build.

Running one case runs all the cases of its function, since Ceedling selects tests by function. Every case reports its own result.

## Results

A run reports each test’s outcome in the _Testing_ view once Ceedling finishes the command that ran it. A failed test shows its message at its failing line, in the _Testing_ view and inline in the editor.

A build that fails marks each of its tests errored, with the build’s error. The _Test Results_ panel holds Ceedling’s full output for each run, with every compiler and linker error. [Problem matching][problem-matching] can also report those errors in the editor and the _Problems_ panel.

A test that crashes is reported as a failure too, through Ceedling’s `:use_backtrace` setting. [Debugging][crashes] explains its choices.

## Test labels

The _Testing_ view shortens test and file labels by default, so long names stay readable. Two settings control it, [`ceedlingExplorer.prettyTestLabel`][pretty-test] and [`ceedlingExplorer.prettyTestFileLabel`][pretty-file].

A test’s label drops its prefix. For example, `test_BlinkTaskShouldToggleLed` becomes `BlinkTaskShouldToggleLed`.

| Off | On |
|---|---|
| ![Test labels in full](../assets/images/prettyTestLabelInactive.png){ width="320" } | ![Test labels without their prefix](../assets/images/prettyTestLabelActive.png){ width="320" } |

A test file’s label drops its path, prefix, and extension. For example, `test/LEDs/test_BlinkTask.c` becomes `BlinkTask`.

| Off | On |
|---|---|
| ![Test file labels in full](../assets/images/prettyTestFileLabelInactive.png){ width="280" } | ![Test file labels shortened](../assets/images/prettyTestFileLabelActive.png){ width="280" } |

The prefixes come from the project’s own configuration, `:test_runner` ↳ `:test_prefix` and `:project` ↳ `:test_file_prefix`.

## Test folders

[`ceedlingExplorer.testFileHierarchy`][hierarchy] nests each test file under one node per folder of its path, which keeps a project with many test folders readable. It is off by default, so the _Testing_ view displays a project’s test files in a “flat” listing side by side.

With it on, `test/LEDs/test_BlinkTask.c` shows as `test/` › `LEDs/` › `BlinkTask`. A folder’s label ends in `/`. A nested file’s label drops its path, since its folders show it. A `:paths` ↳ `:test` entry may name test files outside the project. Those stay beside the top-level folders, labeled as without the setting.

Here `test/` holds two folders, `LEDs/` and `drivers/`, beside the top level test files in the parent directory.

![Test files nested by folder in the Testing view](../assets/images/testFolders.png){ width="390" }

Running a folder runs each test file beneath it, one file at a time, in the order Ceedling lists them. Debugging a folder debugs only the first test file Ceedling lists, with a notification saying so.

## Clean and Clobber

The _Testing_ view’s toolbar has Clean and Clobber buttons. They run `ceedling clean` and `ceedling clobber` in every Ceedling project in the workspace. Each project’s command waits for any Ceedling build under way in that project to finish. [Configuration][commands] lists their command IDs, for keyboard shortcuts.

## After changing Ceedling releases

Clobber each project with the toolbar button after any upgrade or downgrade of its Ceedling, as for any Ceedling project. Another release’s build output stays until a clobber, and a later build or report can read it. When the new release’s first build warns that an earlier release built the project, the extension also offers to clobber it. Accepting it clobbers once the runs under way finish. [Upgrade Ceedling][upgrade] covers the whole change.

[debugging]: debugging.md
[projects]: configuration.md#ceedlingexplorerprojects
[upgrade]: ../howto/upgrade-ceedling.md
[project-labels]: #project-labels
[test-args]: configuration.md#ceedlingexplorertestcommandargs
[coverage-runs]: code-coverage/index.md#how-coverage-runs-work
[problem-matching]: problem-matching.md
[crashes]: debugging.md#crashing-tests
[pretty-test]: configuration.md#ceedlingexplorerprettytestlabel
[pretty-file]: configuration.md#ceedlingexplorerprettytestfilelabel
[hierarchy]: configuration.md#ceedlingexplorertestfilehierarchy
[commands]: configuration.md#commands

<br/><br/>
