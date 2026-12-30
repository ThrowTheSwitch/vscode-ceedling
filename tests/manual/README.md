# Manual Test Projects

These small, real Ceedling projects are for exercising the extension by hand. [docs/Development.md](../../docs/Development.md#6-manual-testing-plan) explains how to open them in the Extension Development Host and walks through the manual testing plan. The documentation site’s screenshots come from them too, as [Documentation screenshots](#documentation-screenshots) describes.

There are two workspaces, side by side. Open one at a time, never this folder, so each shows only its own projects.

| Workspace | Open it with | Exercises |
|---|---|---|
| [`single-root/`](single-root/) | _File_ ↳ _Open Folder…_, on `single-root/` | Nearly everything: test outcomes, the test hierarchy, debugging, problem matching, and coverage |
| [`multi-root/`](multi-root/) | _File_ ↳ _Open Workspace from File…_, on `multi-root/multi-root.code-workspace` | Workspace folder entries and project labels |

## `single-root/`

One project tests a few tiny modules. The calculator’s three test files cover test outcomes. The test files in folders cover the test hierarchy and coverage.

- `src/Calculator.c` holds the module the three `test/test_calculator*.c` files test.
- `test/test_calculator.c` has passing, failing, and ignored tests. `test_add_should_HandleSpaceBeforeParen` declares itself with a space before its parameter list, which the extension must still name as Ceedling does.
- `test/test_calculator_parametrized.c` has `TEST_CASE` and `TEST_MATRIX` tests, plus a commented-out test that must not appear in the Testing view.
- `test/test_calculator_crash.c` crashes deliberately, to exercise Ceedling’s `:use_backtrace` handling.
- `test/LEDs/` and `test/drivers/` hold test files in folders, which `ceedlingExplorer.testFileHierarchy` nests in the Testing view. They test `src/BlinkTask.c`, `src/Brightness.c`, and `src/Uart.c`, and all pass.
- `src/Brightness.c` is tested with deliberate gaps, so a coverage run shows covered lines, a line that never runs, a partly taken branch, and a function no test calls. Keep the gaps when editing its tests.
- `.vscode/launch.json` holds the `ceedling` debug configuration. `.vscode/settings.json` turns on gcc problem matching and pretty labels.
- `mixins/` holds coverage configurations for the coverage checks: gcovr, ReportGenerator, the gcov plugin without a Cobertura report, and Bullseye. None applies until `ceedlingExplorer.mixins` names it.

### Settings the tests rely on

`project.yml` holds every setting the tests need, apart from the coverage mixins.

- **Parameterized tests** need `:unity` ↳ `:use_param_tests` ⇒ `true`. Ceedling 1.0.0 also needs `:project` ↳ `:use_test_preprocessor` ⇒ `:none`, the default, since its test-file preprocessing removes the `TEST_CASE`, `TEST_RANGE`, and `TEST_MATRIX` markers. Ceedling 1.1.0 and later read them with or without preprocessing.
- **The crash test** relies on `:project` ↳ `:use_backtrace` ⇒ `:simple`. It sits in its own file, apart from `test_calculator.c`’s ignored test. A Ceedling bug, fixed in 1.1.7 and 1.2.0, could report an ignored test as crashed when it shared a file with a real crash.
- **Coverage** needs Ceedling’s gcov plugin, `gcov`, and gcovr or ReportGenerator, or its Bullseye plugin, with a licensed Bullseye and Ceedling 1.2.0 or later. A mixin in `mixins/` enables a plugin and its report. Without one, the Testing view offers no _Run with Coverage_, which the checklist relies on.
- **Test reporting** needs nothing. `project.yml` deliberately leaves `report_tests_log_factory` disabled, to show that the extension’s bundled mixin enables it.

The validation suites rely on this project too. [`stress`](../validation/stress.ts) lists the expected outcome of every test here by function name, and the functions `src/` defines. Update both when adding a test or a source.

## `multi-root/`

Three workspace folders of small Ceedling projects show each kind of label. Every test passes.

- `firmware/` holds a project without a name, so its entry is `firmware/`.
- `gateway/` holds a project with `:project` ↳ `:name` set to `Q-36`, so its entry is `Q-36`.
- `monorepo/` holds three projects. Its `.vscode/settings.json` names _Application_ and _Bootloader_, and _Codec_ takes its label from its own `:project` ↳ `:name`.

## Documentation screenshots

These screenshots on the [documentation site](../../docs/mkdocs/) come from these projects. Each lives in `docs/mkdocs/assets/images/`. All but `projectLabels.png` use `single-root/`, and their paths are relative to it. Keep to a dark theme and a high-resolution display, as the site’s other images do, and crop to the part of the window the table names.

| Image | Setup | Shows |
|---|---|---|
| `coverage.png` | Add `"ceedlingExplorer.mixins": ["mixins/coverage-gcovr.yml"]` to `.vscode/settings.json`. Run all tests with coverage, then open `src/Brightness.c`. Turn on inline coverage with _Test: Toggle Inline Coverage_. | The _Test Coverage_ panel, beside `Brightness_ToDutyCycle()` and `Brightness_StepToward()` |
| `projectLabels.png` | Open `multi-root/multi-root.code-workspace` with _File_ ↳ _Open Workspace from File…_, and expand `monorepo/`. | The _Testing_ view |
| `testFolders.png` | Add `"ceedlingExplorer.testFileHierarchy": true` to `.vscode/settings.json`. Expand `test/`, `LEDs/`, `BlinkTask`, and `drivers/`. | The _Testing_ view |
| `gutterMenu.png` | Add the coverage mixin, as for `coverage.png`. Right-click the gutter icon of a test in `test/test_calculator.c`. | The test and its menu |
| `parameterizedCases.png` | Run `test/test_calculator_parametrized.c`, and expand its functions. | The _Testing_ view, beside both functions in the editor |
