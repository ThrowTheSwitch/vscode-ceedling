[![Docs](https://img.shields.io/badge/Docs-white?logo=materialformkdocs&link=https%3A%2F%2Fdocs.throwtheswitch.org%2Fvscode-ceedling%2F)][docs]

# 🌱 Ceedling for Visual Studio Code

This Visual Studio Code [extension][marketplace] runs your [Ceedling] test suite from VS Code’s built-in _Testing_ view. Ceedling is a handy-dandy build system for C projects.

📖 **Full documentation lives at [docs.throwtheswitch.org/vscode-ceedling][docs].** It includes step-by-step guides, explains every setting, and provides troubleshooting guidance.

![Screenshot](img/screenshot.png)

[Ceedling]: https://github.com/ThrowTheSwitch/Ceedling
[marketplace]: https://marketplace.visualstudio.com/items?itemName=throw-the-switch.vscode-ceedling
[docs]: https://docs.throwtheswitch.org/vscode-ceedling/

## Supporting this work

Ceedling and its complementary [ThrowTheSwitch] pieces and parts are and always will be freely available and open source.

🙏🏻 **[Please consider supporting Ceedling and this extension as a Github Sponsor][tts-sponsor]**

💼 **_[Ceedling Suite][ceedling-suite]_** is a growing collection of paid products and services built around Ceedling to help you do even more.
* **_[Ceedling Assist][ceedling-assist]_** for support contracts and training.
* **_[Ceedling Certified][ceedling-certified]_** includes tools and documentation for your code testing qualification efforts.

[ThrowTheSwitch]: https://github.com/ThrowTheSwitch
[ceedling-suite]: https://www.thingamabyte.com/ceedling
[ceedling-assist]: https://www.thingamabyte.com/ceedlingassist
[ceedling-certified]: https://www.thingamabyte.com/ceedlingcertified
[tts-sponsor]: https://github.com/sponsors/ThrowTheSwitch

# Features

The extension brings your Ceedling tests into VS Code’s own testing tools.

* Lists every test file, test function, and parameterized test case in the _Testing_ view, with each one’s state.
* Supports several Ceedling projects per workspace and Ceedling mixins.
* Reports code coverage through VS Code’s built-in coverage UI using Ceedling’s [Gcov][gcov-plugin] or [Bullseye][bullseye-plugin] plugin.
* Adds run and debug icons beside each test in the editor’s gutter.
* Shows a failed test’s message at its failing line, in the _Testing_ view and in the editor.
* Runs a single test function without running the rest of its file.
* Keeps the test list current as you edit, add, or remove tests.
* Reports compiler and linker problems in the editor and the _Problems_ panel, when configured.

<table style="font-size: 14px;">
  <thead>
    <tr><th colspan="2" align="left"><strong>⭐️ New in 2.1.x</strong></th></tr>
  </thead>
  <tbody>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/code-coverage/">Code coverage</a></td>
      <td>Display line, branch, and function coverage from Ceedling’s Gcov or Bullseye plugins in VS Code’s own coverage UI.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/running-tests/#test-folders">Test folders</a></td>
      <td>Optionally display test files nested by directory in VS Code’s <em>Testing</em> view. Run a folder to run every test within it.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/running-tests/#project-labels">Multi-root project labels</a></td>
      <td>Each project is labelled with its workspace folder or Ceedling project name in the <em>Testing</em> view.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/#mixins">Ceedling mixins</a></td>
      <td>From your <em>settings.json</em> modify a Ceedling project’s configuration using a YAML mixin.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/parametrized-tests/">Parameterized tests</a></td>
      <td>Each case from Unity’s <code>TEST_CASE()</code>, <code>TEST_RANGE()</code>, and now <code>TEST_MATRIX()</code> is listed with its own result.</td>
    </tr>
  </tbody>
</table>

[gcov-plugin]: https://docs.throwtheswitch.org/Ceedling/latest/plugins/gcov/
[bullseye-plugin]: https://docs.throwtheswitch.org/Ceedling/latest/plugins/bullseye/

# Requirements

* VS Code 1.88.0 or later.
* Ceedling versions 1.0.0 through 1.2.4 are supported. 

[Getting Started][getting-started] lists what code coverage and debugging need too.

# Quick start

Most projects need no configuration at all.

1. Install the extension.
2. Open the folder or workspace containing your Ceedling project.
3. If your project file isn’t at the folder’s root, name the project in [`ceedlingExplorer.projects`][projects].
4. If Ceedling runs only in a particular shell, as is common on Windows, set [`ceedlingExplorer.shellPath`][shell-path].
5. Open the _Testing_ view, and run tests from it or from the gutter icons.

[Start Testing in Your Project][first-run] walks through these steps. The other [How-To guides][howto] go further, from code coverage and debugging to projects laid out your own way.

[getting-started]: https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/getting-started/
[projects]: https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/#ceedlingexplorerprojects
[shell-path]: https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/#ceedlingexplorershellpath
[howto]: https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/
[first-run]: https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/first-run/

# Documentation

## Searchable site
The [searchable documentation site][docs] covers using the extension, troubleshooting, and more.

<table style="font-size: 14px;">
  <thead>
    <tr><th align="left">Page</th><th align="left">Topics</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/howto/">How-To</a></td>
      <td>Step-by-step guides for common needs, each ending with a complete example.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/">User Manual</a></td>
      <td>How each feature works from running tests to code coverage, debugging, and problem matching.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/manual/configuration/">Configuration</a></td>
      <td>Every setting, with its default, plus mixins and commands.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/troubleshooting/">Troubleshooting</a></td>
      <td>Common symptoms and messages with their causes and fixes.</td>
    </tr>
    <tr>
      <td><a href="https://docs.throwtheswitch.org/vscode-ceedling/latest/reference/">Reference</a></td>
      <td>Every setting and command at a glance, each linking to its full entry.</td>
    </tr>
  </tbody>
</table>

## Project history

* [Changelog](CHANGELOG.md) — a terse, itemized record of what changed in each release.
* [Release Notes](docs/ReleaseNotes.md) — the narrative version, with the highlights worth reading before upgrading.
* [Known Issues](docs/KnownIssues.md) — currently open issues, by version.
* [Breaking Changes](docs/BreakingChanges.md) — what to expect when upgrading across a compatibility boundary.

[troubleshooting]: https://docs.throwtheswitch.org/vscode-ceedling/latest/troubleshooting/

## Troubleshooting

Check [Troubleshooting][troubleshooting] and the [Known Issues](docs/KnownIssues.md) first if you think you’ve found a bug. If it isn’t there, please [file a bug report](https://github.com/throwtheswitch/vscode-ceedling/issues).

# Contributing

Contributions are welcome. See [docs/Development.md](docs/Development.md) for the development workflow, local debugging, the development sidecar, and the documentation site. See [docs/Architecture.md](docs/Architecture.md) for the code’s architecture.

# Acknowledgments

This VS Code extension is a fork of the original _Ceedling Test Explorer_ extension [[Github][ceedling-test-explorer-github], [Marketplace][ceedling-test-explorer-marketplace]] authored by [Kin Numaru](https://github.com/numaru). It was taken over by the [ThrowTheSwitch](https://throwtheswitch.org) community, the authors and maintainers of Ceedling itself, with Kin’s blessing.

Ceedling 1.0.0 compatibility was added to the original extension by merging a [PR][1.0.0-pr] authored by [@simeon-s1](https://github.com/simeon-s1).

Thank you to Kin, @simeon-s1, and all those who contributed to the original repository.

[Acknowledgments.md](docs/Acknowledgments.md) also credits the contributions made to this extension since it became the replacement for the now deprecated _Ceedling Test Explorer_.

[ceedling-test-explorer-github]: https://github.com/numaru/vscode-ceedling-test-adapter.git
[ceedling-test-explorer-marketplace]: https://marketplace.visualstudio.com/items?itemName=numaru.vscode-ceedling-test-adapter
[1.0.0-pr]: https://github.com/numaru/vscode-ceedling-test-adapter/pull/139
