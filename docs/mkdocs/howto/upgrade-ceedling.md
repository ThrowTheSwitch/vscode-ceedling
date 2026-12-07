# Upgrade Ceedling

This guide moves a project to another Ceedling release, newer or older, and brings the extension along. The extension follows each Ceedling version’s features by itself, so the change takes a refresh and one clobber. At the end, the _Testing_ view runs the new Ceedling, with no build output left from the old one.

## What you need

- The Ceedling release to move to, 1.0.0 or later. Ceedling 1.0.0 through 1.2.3 are supported.

## Steps

1. **Install the release.** Install its gem, e.g. with `gem install ceedling`, or `gem install ceedling -v 1.2.2` for a particular one. For a project that vendors its Ceedling in `vendor/ceedling`, also run `ceedling upgrade .` in the project’s directory, which copies the installed Ceedling into it.
2. **Refresh the _Testing_ view** with its refresh button, after installing a gem. The extension checks the version again. A changed `vendor/ceedling` refreshes by itself.
3. **Clobber the project** with the _Testing_ view’s Clobber button. See below.
4. **Run the tests**, to build them with the new Ceedling.

## Clobber after every change of release

Clobber a project after any upgrade or downgrade of its Ceedling. This is standard practice for every Ceedling project, with or without this extension. Releases may build differently or in different places, and another release’s build output stays until a clobber removes it. A later build or report can then read that output, e.g. gcov’s coverage reports, which read every counter on disk.

When the new release’s first build warns that it found an earlier build layout, the extension also offers to clobber the project. Choosing _Clobber_ waits for the runs under way to finish. Not every change of release warns, so clobber whether or not the offer appears.

## Launch configurations

Launch configurations need no change. The debug token’s path follows each Ceedling version’s own build layout, under the same `build/test/out/` directory. See [Debugging][debugging].

## When something breaks

The [Breaking Changes][breaking] describe the changes that need action when upgrading, and the [Known Issues][known-issues] list the open problems by Ceedling version. [Troubleshooting][troubleshooting] matches each notification to its fix.

[debugging]: ../manual/debugging.md#the-launch-configuration
[breaking]: https://github.com/ThrowTheSwitch/vscode-ceedling/blob/master/docs/BreakingChanges.md
[known-issues]: https://github.com/ThrowTheSwitch/vscode-ceedling/blob/master/docs/KnownIssues.md
[troubleshooting]: ../troubleshooting.md

<br/><br/>
