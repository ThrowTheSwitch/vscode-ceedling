// Where Ceedling builds each test, by release: the layout of its build directories and the names
// it gives them, as Ceedling itself computes them. It has no `vscode` dependency.
import type { LoadedProject } from './ceedlingProjectConfig';
import type { CeedlingCapabilities } from './ceedlingVersions';
import { contextArtifacts, contextOutput, type CoveragePlugin, TEST_CONTEXTS } from './coveragePlugins';
import { type PlatformPaths, pathsFor } from './platformPaths';
import type { CeedlingFileNode } from './testModel';

// Beneath the build root, each test's executable and the rest of its build.
export const TEST_OUTPUT = contextOutput('test');

// A path within the project's build root, `:project` ↳ `:build_root`, relative to its directory.
export function buildPath(project: Pick<LoadedProject, 'absPath' | 'state'>, paths: PlatformPaths, ...segments: string[]): string {
    return paths.resolve(project.absPath, project.state.buildRoot, ...segments);
}

// Where a run leaves its CppUnit report, under its build context's artifacts: artifacts/test for a
// test run, and each coverage plugin's own, e.g. artifacts/bullseye, for its coverage run.
export function cppunitReportPaths(project: Pick<LoadedProject, 'absPath' | 'state'>, paths: PlatformPaths): string[] {
    return TEST_CONTEXTS.map((context) => buildPath(project, paths, contextArtifacts(context), project.state.reportFilename));
}

// Where the project's Cobertura report through `plugin` may appear, most preferred first.
export function coberturaReportPaths(project: Pick<LoadedProject, 'absPath' | 'state'>, plugin: CoveragePlugin, paths: PlatformPaths): string[] {
    return (project.state.coverage[plugin]?.coberturaReports ?? []).map((report) => buildPath(project, paths, report));
}

// Where a test's build may sit, its release's own place first.
export type Candidates = readonly [string, ...string[]];

// Where Ceedling builds a test file of the project, in `layout`, its release's own by default.
export function projectBuildName(project: LoadedProject, fileId: string, platform: NodeJS.Platform, layout = testBuildLayout(project.capabilities)): string {
    return testBuildName(fileId, layout, { testPaths: project.state.testPaths, projectDir: project.absPath, platform });
}

// Where a test file's executable sits under the test output directory, in `layout`.
export function executablePlace(project: LoadedProject, fileId: string, platform: NodeJS.Platform, layout?: TestBuildLayout): string {
    return `${projectBuildName(project, fileId, platform, layout)}/${testExecutableName(fileId, project.state.executableExtension)}`;
}

// `place(file)` in the release's own layout, then, unless the release is `known`, in each other
// layout where no other test file of the project builds. Places compare by `key`, which folds case
// on Windows. A place that is a directory, as a counter's is, also holds every place beneath it,
// e.g. 1.2.2's `test/test_calc` holds 1.2.3's `test/test_calc/test_more/_t_`, so it is claimed too.
export function ownOrUnclaimed(
    file: CeedlingFileNode, files: readonly CeedlingFileNode[], place: (f: CeedlingFileNode, layout?: TestBuildLayout) => string, known: boolean,
    places: { directories: boolean, key: (place: string) => string } = { directories: false, key: (p) => p },
): Candidates {
    const own = place(file);
    if (known) {
        return [own];
    }
    const claimed = otherPlaces(file, files, place).map(places.key);
    const holdsClaimed = (p: string) => claimed.some((c) => c === places.key(p) || (places.directories && c.startsWith(`${places.key(p)}/`)));
    return [own, ...new Set(TEST_BUILD_LAYOUTS.map((layout) => place(file, layout)).filter((p) => p !== own && !holdsClaimed(p)))];
}

// Every other test file's place in every layout.
export function otherPlaces(file: CeedlingFileNode, files: readonly CeedlingFileNode[], place: (f: CeedlingFileNode, layout?: TestBuildLayout) => string): string[] {
    return files.filter((f) => f.id !== file.id).flatMap((f) => TEST_BUILD_LAYOUTS.map((layout) => place(f, layout)));
}

// Which candidate holds the executable, from each one's modification time before and after a
// build: the candidate the build wrote, else the newest that exists, else the release's own. A
// delta build may write nothing, leaving an up-to-date executable as it was, and an older layout's
// copy predates it. `found` is false when no candidate exists.
export function chooseExecutable(before: ReadonlyArray<number | undefined>, after: ReadonlyArray<number | undefined>): { chosen: number, found: boolean } {
    const written = after.findIndex((time, i) => time !== undefined && time !== before[i]);
    const newest = after.reduce<number>((best, time, i) => time !== undefined && (best < 0 || time > (after[best] ?? 0)) ? i : best, -1);
    return { chosen: written >= 0 ? written : Math.max(newest, 0), found: newest >= 0 };
}

// Where a release builds each test: under its base name, under its directory within its test
// path from 1.2.0, under its path from the project root from 1.2.2, and in a directory of its own
// below that path from 1.2.3. Newest first.
export const TEST_BUILD_LAYOUTS = ['ownRoot', 'projectPath', 'testRoot', 'flat'] as const;
export type TestBuildLayout = typeof TEST_BUILD_LAYOUTS[number];

export function testBuildLayout(capabilities: CeedlingCapabilities): TestBuildLayout {
    return capabilities.ownTestRoots ? 'ownRoot'
        : capabilities.projectPathTestNames ? 'projectPath'
            : capabilities.nestedTestBuilds ? 'testRoot' : 'flat';
}

// The name Ceedling gives a test's build directories, under each context's output, e.g. test/out.
// - flat, before 1.2.0: the test file's base name.
// - testRoot, 1.2.0 and 1.2.1: the file's directory within the longest test path holding it comes first,
//   as Ceedling's PathMirror.relative_subdir places it. `unit/test_foo` for `test/unit/test_foo.c`
//   under `+:test/**`. Ceedling compares paths as written, with `/`.
// - projectPath, 1.2.2: the file's path from the project root, as projectPathBuildName() spells it.
// - ownRoot, from 1.2.3: that path, spelled as 1.2.3 does, closed by `_t_`, as Ceedling's
//   TestBuildLayout.root gives it. `test/unit/test_foo/_t_` for `test/unit/test_foo.c`. Another
//   test's directories can share the path's directories, but never `_t_`.
export function testBuildName(testId: string, layout: TestBuildLayout, project: { testPaths: readonly string[], projectDir: string, platform: NodeJS.Platform }): string {
    if (layout === 'ownRoot') {
        return `${projectPathBuildName(testId, project.projectDir, project.platform, OWN_ROOT_ESCAPES)}/_t_`;
    }
    if (layout === 'projectPath') {
        return projectPathBuildName(testId, project.projectDir, project.platform, PROJECT_PATH_ESCAPES);
    }
    const id = testId.replace(/\\/g, '/');
    const name = id.replace(/.*\//, '').replace(/\.[^.]*$/, '');
    // A file in no directory has the empty one, which no test path's root names.
    const directory = id.slice(0, Math.max(id.lastIndexOf('/'), 0));
    const roots = project.testPaths.map((testPath) => testPathRoot(testPath.replace(/\\/g, '/'))).filter((root) => root !== '');
    const [root] = roots.filter((r) => directory === r || directory.startsWith(`${r}/`)).sort((a, b) => b.length - a.length);
    return layout === 'testRoot' && root !== undefined && directory !== root ? `${directory.slice(root.length + 1)}/${name}` : name;
}

// The file name of a test's executable, in its build directory: the test file's base name with
// `extension` in place of its own, as Ceedling's form_test_executable_filepath gives it through
// Rake's String#ext, which adds an extension's missing dot. Ruby's File.extname leaves a dotfile's
// name whole. A marker-named file keeps its name, which only its build directory escapes.
export function testExecutableName(testId: string, extension: string): string {
    const dotted = extension === '' || extension.startsWith('.') ? extension : `.${extension}`;
    return `${testId.replace(/\\/g, '/').replace(/.*\//, '').replace(/(?<=.)\.[^.]*$/, '')}${dotted}`;
}

// The segments Ceedling would read as one of its markers, in any case, perhaps already escaped,
// and so escapes. 1.2.2 has `_up_`, `_abs_`, `_unc_`, and `_ceedling_`. A 1.2.3 test build adds a
// shortened root's `_<name>_<8 hex digits>`, and `_t_`, which closes a test's name.
const PROJECT_PATH_ESCAPES = [/^_+(?:up|abs|unc|ceedling)_$/i];
const OWN_ROOT_ESCAPES = [...PROJECT_PATH_ESCAPES, /^_+[^/]*_[0-9a-f]{8}$/i, /^_+t_$/i];

// A test's path from the project root, without its extension, as Ceedling's BuildSubpath.encode
// spells it. The path is normalized, and each `..` becomes `_up_`. A path on another Windows drive
// goes under `_abs_/<DRIVE>`, and one on a share under `_unc_`. A segment named like a marker in
// `escapes` gains a leading `_`, so no real folder reads as one.
function projectPathBuildName(testId: string, projectDir: string, platform: NodeJS.Platform, escapes: readonly RegExp[]): string {
    const paths = pathsFor(platform);
    // Ruby's File.extname leaves a dotfile's name whole.
    const withoutExtension = testId.replace(/\\/g, '/').replace(/(?<=[^/])\.[^./]*$/, '');
    const relative = paths.relative(projectDir, paths.resolve(projectDir, withoutExtension));
    // A normalized path holds no `.`, but an absolute one, or a share's, leads with empty segments.
    const segments = (text: string) => text.split(/[\\/]/).filter((segment) => segment !== '');
    const escape = (segment: string) => escapes.some((marker) => marker.test(segment)) ? `_${segment}` : segment;
    if (relative.startsWith('\\\\')) {
        return ['_unc_', ...segments(relative).map(escape)].join('/');
    }
    if (paths.isAbsolute(relative)) {
        // A resolved Windows path leads with its drive, such as `d:`, whose letter names it.
        // Stryker disable next-line StringLiteral: unreachable, as a share returned above, and any other absolute path leads with its drive
        const [drive = '', ...rest] = segments(relative);
        return ['_abs_', drive.charAt(0).toUpperCase(), ...rest.map(escape)].join('/');
    }
    return segments(relative).map((segment) => segment === '..' ? '_up_' : escape(segment)).join('/');
}

// A test path without its `+:` or `-:` decorator, cut back to the directory before its first glob,
// as Ceedling's FilePathUtils.no_decorators does. Empty when a glob leads it. Ceedling cuts `/*`
// back to the filesystem root, `/`, which holds no test file's directory, so it is empty too.
function testPathRoot(testPath: string): string {
    const bare = testPath.trim().replace(/^[+-]:/, '').trim();
    const glob = bare.search(/[*?{}]/);
    if (glob < 0) {
        return bare.replace(/\/$/, '');
    }
    return bare.slice(0, Math.max(bare.lastIndexOf('/', glob - 1), 0));
}
