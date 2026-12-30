# Debugging

Debugging a test builds its test file, runs it, then starts your debugger on the test executable Ceedling built. The extension supplies the executable’s path to a `launch.json` configuration you provide. This page covers how that works, what a session covers, and how crashing tests are caught without a debugger. [Debug a Test][howto] has ready-to-use configurations for Linux, macOS, and Windows.

## The launch configuration

Each project debugs with the `launch.json` configuration that its `ceedlingExplorer.projects` entry names in [`debugLaunchConfig`][projects]. The setting holds the configuration’s *name*, its `"name"` field. A project that names none, like a folder without any `ceedlingExplorer.projects` entry, debugs with a configuration named `ceedling`.

The configuration’s `program` names the test executable with `${command:ceedlingExplorer.debugTestExecutable}`. The extension replaces this token with the executable’s path, relative to the project’s test output directory. That directory is `test/out/` under the project’s `:project` ↳ `:build_root`, so `build/test/out/` in a project `ceedling new` made. So `program` starts with the project’s own path to it.

This example uses Microsoft’s C/C++ extension, `ms-vscode.cpptools`, with gdb.

```json
{
    "name": "ceedling",
    "type": "cppdbg",
    "request": "launch",
    "program": "${workspaceFolder}/build/test/out/${command:ceedlingExplorer.debugTestExecutable}",
    "args": [],
    "stopAtEntry": false,
    "cwd": "${workspaceFolder}",
    "environment": [],
    "externalConsole": false,
    "MIMode": "gdb",
    "setupCommands": [
        {
            "description": "Enable pretty-printing for gdb",
            "text": "-enable-pretty-printing",
            "ignoreFailures": true
        }
    ]
}
```

On Windows, add `"miDebuggerPath"` with the path to MinGW’s or MSYS2’s `gdb.exe`, e.g. `"C:/msys64/ucrt64/bin/gdb.exe"`.

A project in a subdirectory of the workspace folder includes that directory, e.g. `${workspaceFolder}/firmware/build/test/out/`.

Test files in subdirectories need nothing more. The token includes each test file’s own directories, wherever its Ceedling version builds it. One configuration therefore debugs every test file in the project, at any depth, and keeps working across Ceedling upgrades.

The token also ends in the executable’s own extension. That is the project’s `:extension` ↳ `:executable` setting, which defaults to `.exe` on Windows and `.out` elsewhere. A project building `.elf` executables, for example, needs nothing more either.

!!! note "Ceedling’s build layout changes between versions"

    Where Ceedling builds a test’s executable beneath `test/out/` depends on its version. This is how each version places `test/drivers/test_uart.c`, in a project whose test path is `+:test/**`.

    | Ceedling | Executable beneath `test/out/` |
    |---|---|
    | Before 1.2.0 | `test_uart/test_uart.out` |
    | 1.2.0 and 1.2.1 | `drivers/test_uart/test_uart.out` |
    | 1.2.2 | `test/drivers/test_uart/test_uart.out` |
    | 1.2.3 and later | `test/drivers/test_uart/_t_/test_uart.out` |

    Before 1.2.0, every test built in one directory named for its file, so two test files with the same name in different directories collided. Since 1.2.0, a test’s build mirrors its directories, from its test path in 1.2.0 and 1.2.1 and from the project root since 1.2.2. Since 1.2.3, a `_t_` directory closes each test’s path, so no test’s build lies inside another’s.

    The extension knows each layout, and the token gives the path in the layout of the Ceedling that runs the project. A configuration therefore never spells out a test’s directories, so a `program` path written by hand for one test file breaks for others, and breaks again after an upgrade. After any change of Ceedling release, clobber the project, as [Upgrade Ceedling][upgrade] describes, so no other release’s build lingers.

## Starting a debug session

Debugging must start from a test’s debug button, in the _Testing_ view or the editor’s gutter. The extension replaces the token only then. Starting the same configuration with F5, or from the _Run and Debug_ view, leaves the token unresolved. A clear error then says to start from a test’s debug button, instead of a confusing “path does not exist” failure.

A debug session takes three steps.

1. The extension builds and runs the test file, as a plain run does. The _Testing_ view shows that run’s real results.
2. It finds the executable that build just wrote, and replaces the token with its path.
3. It starts the configuration. The session ends when the debugger stops, or when you cancel the run.

A failed build starts no debugger. The _Testing_ view and the _Test Results_ panel show the build’s errors.

The extension tells you of each problem it can see before the debugger starts, rather than leaving the debugger to fail on it.

- **A missing executable.** When the build left no executable where the extension expected one, a warning names that path. Compare it with the executable Ceedling built beneath `test/out/`. [Troubleshooting][troubleshooting-debug] says what to report.
- **A path that holds no file.** When the configuration’s path to the executable, e.g. its `program`, starts from `${workspaceFolder}` and names no file, a warning names it beside the executable the build left. A `program` whose `build/` misses the project’s `:project` ↳ `:build_root` is the usual cause.
- **A configuration without the token.** A configuration that never uses `${command:ceedlingExplorer.debugTestExecutable}` debugs whatever its own settings name, which may not be the executable just built. A warning says so, once a session for each configuration.
- **A debugger that won’t start.** An error names the configuration, and points back to a missing executable’s warning.
- **Any other failure.** An error gives its message, and the _Ceedling Explorer_ log has the details.

## What a session covers

Debugging always covers a whole test file. Ceedling compiles and runs each test file as one executable, so debugging one test function, or one parameterized case, still debugs its entire file. Set breakpoints in the test you care about, and expect the file’s other tests to run too.

Debugging several files at once, such as a [test folder][test-folders], debugs only the first, with a notification saying so.

## Crashing tests

Finding a crashing test needs no debugger. Ceedling’s own [`:use_backtrace`][use-backtrace-docs] project setting reports a crash as a failed test, at the test case that crashed. The extension shows that failure like any other, with no extra configuration.

The setting offers three choices.

- **`:simple`**, the default, reruns each test case of the crashed file on its own, to find which one crashed. It needs no gdb. It also works with a simulator-based test fixture, not just native builds.
- **`:none`** reruns nothing, and reports every test in the crashed file as failed.
- **`:gdb`** also finds the exact crashing line. On Ceedling 1.1.0 and later, it writes a gdb log file per test case, and the extension turns the failure message’s reference to that log into a clickable link. `:gdb` needs gdb installed, and supports only the native build platform. Stay on `:simple` for a cross-compiled or simulator-based test fixture.

```yaml
:project:
  :use_backtrace: :gdb
```

[howto]: ../howto/debug-a-test.md
[projects]: configuration.md#ceedlingexplorerprojects
[test-folders]: running-tests.md#test-folders
[troubleshooting-debug]: ../troubleshooting.md#debugging-doesnt-start
[upgrade]: ../howto/upgrade-ceedling.md
[use-backtrace-docs]: https://docs.throwtheswitch.org/Ceedling/latest/configuration/reference/project/#use_backtrace

<br/><br/>
