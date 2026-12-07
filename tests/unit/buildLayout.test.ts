import * as assert from 'assert';
import path from 'path';
import { chooseExecutable, coberturaReportPaths, cppunitReportPaths, ownOrUnclaimed, testBuildLayout, type TestBuildLayout, testBuildName, testExecutableName } from '../../src/buildLayout';
import type { LoadedProject } from '../../src/ceedlingProjectConfig';
import type { CeedlingFileNode } from '../../src/testModel';
import { capabilitiesOf } from '../../src/ceedlingVersions';

suite('testBuildLayout', () => {
    test('each release builds its tests in the layout it introduced, or the one before', () => {
        assert.deepStrictEqual(['1.1.10', '1.2.0', '1.2.1', '1.2.2', '1.2.3'].map((v) => testBuildLayout(capabilitiesOf(v))), ['flat', 'testRoot', 'testRoot', 'projectPath', 'ownRoot']);
    });
});

// Ceedling names a test's build for its file's directory within the longest test path holding it:
// PathMirror.relative_subdir in 1.2.0 and 1.2.1, over :paths: :test: stripped of decorators and globs.
suite('testBuildName', () => {
    const named = (id: string, layout: TestBuildLayout, testPaths: string[] = ['+:test/**']) =>
        testBuildName(id, layout, { testPaths, projectDir: '/ws', platform: 'linux' });
    const nested = (id: string, paths: string[]) => named(id, 'testRoot', paths);
    const fromRoot = (id: string) => named(id, 'projectPath');

    test('before Ceedling 1.2.0, a test builds under its bare name', () => {
        assert.strictEqual(named('test/unit/test_calc.c', 'flat'), 'test_calc');
    });

    test("from 1.2.0, a test builds under its directory within its test path, or its bare name at that path's root", () => {
        assert.strictEqual(nested('test/unit/test_calc.c', ['+:test/**']), 'unit/test_calc');
        assert.strictEqual(nested('test/test_calc.c', ['+:test/**']), 'test_calc');
        assert.strictEqual(nested('test/a/b/test_calc.cpp', ['test/**']), 'a/b/test_calc');
    });

    test('the longest test path holding the file decides, so the same files may build in either layout', () => {
        assert.strictEqual(nested('test/unit/test_calc.c', ['+:test/**', '+:test/unit/**']), 'test_calc');
        const files = ['test/unit/test_calc.c', 'extra/unit/test_calc.c'];
        assert.deepStrictEqual(files.map((f) => nested(f, ['+:test/unit/**', '+:extra/**'])), ['test_calc', 'unit/test_calc']);
        assert.deepStrictEqual(files.map((f) => nested(f, ['+:test/**', '+:extra/unit/**'])), ['unit/test_calc', 'test_calc']);
    });

    test('a test path is cut back to the directory before its first glob, and a subtractive one counts as well', () => {
        assert.strictEqual(nested('test/x/unit/test_calc.c', ['test/*/unit']), 'x/unit/test_calc');
        assert.strictEqual(nested('test/unit/test_calc.c', ['test/unit/']), 'test_calc');
        assert.strictEqual(nested('test/unit/test_calc.c', ['  +: test  ']), 'unit/test_calc');
        assert.strictEqual(nested('test/support/x/test_calc.c', ['+:test/**', '-:test/support']), 'x/test_calc');
        assert.strictEqual(nested('test/unit/x/test_calc.c', ['test/unit/']), 'x/test_calc');
        assert.strictEqual(nested('test/unit/test_calc.c', ['test/u*']), 'unit/test_calc');
    });

    // Only a leading `+:` or `-:` decorates a path. Elsewhere it is part of a folder's name.
    test("a test path's `+:` or `-:` past its start stays in its root", () => {
        assert.strictEqual(nested('test/a-:b/unit/test_calc.c', ['test/a-:b']), 'unit/test_calc');
    });

    test('a file keeps only its last extension in its name, as it does in the newer layouts', () => {
        assert.strictEqual(nested('test/unit/test.calc.c', ['+:test/**']), 'unit/test.calc');
        assert.strictEqual(named('test/unit/test.calc.c', 'flat'), 'test.calc');
    });

    test('a file under no usable test path builds under its bare name', () => {
        assert.strictEqual(nested('other/unit/test_calc.c', ['+:test/**']), 'test_calc');
        assert.strictEqual(nested('test/unit/test_calc.c', ['**/unit']), 'test_calc');
        assert.strictEqual(nested('test_calc.c', ['+:test/**']), 'test_calc');
    });

    // A glob in a test path's first segment leaves it no root, even beside a folder named like the
    // glob, or a file whose path is absolute.
    test('a test path led by a glob places no file, wherever the file lies', () => {
        assert.strictEqual(nested('/unit/test_calc.c', ['**/unit']), 'test_calc');
        assert.strictEqual(nested('**/unit/x/test_calc.c', ['**/unit']), 'test_calc');
        assert.strictEqual(nested('te/x/test_calc.c', ['te*']), 'test_calc');
    });

    // Ceedling cuts `/*` to the root directory `/`, which then holds nothing, as `//` starts no path.
    test('absolute test paths place absolute test files, and the filesystem root holds none', () => {
        assert.strictEqual(nested('/abs/test/unit/test_calc.c', ['+:/abs/test/**']), 'unit/test_calc');
        assert.strictEqual(nested('/unit/test_calc.c', ['/*']), 'test_calc');
    });

    test('backslashes in paths and ids read as separators, as Ceedling standardizes them', () => {
        assert.strictEqual(nested('test\\unit\\test_calc.c', ['+:test\\**']), 'unit/test_calc');
    });

    // From 1.2.2, Ceedling's BuildSubpath.encode names a test by its path from the project root.
    test('from 1.2.2, a test builds under its path from the project root, whatever its test path', () => {
        assert.strictEqual(fromRoot('test/unit/test_calc.c'), 'test/unit/test_calc');
        assert.strictEqual(fromRoot('test/test_calc.c'), 'test/test_calc');
        assert.strictEqual(fromRoot('test_calc.c'), 'test_calc');
        assert.strictEqual(named('test/unit/test_calc.c', 'projectPath', ['+:test/unit/**']), 'test/unit/test_calc');
    });

    test('from 1.2.2, a path is normalized, and only its last extension goes', () => {
        assert.strictEqual(fromRoot('./test/./unit//test_calc.c'), 'test/unit/test_calc');
        assert.strictEqual(fromRoot('test/../other/test_x.c'), 'other/test_x');
        assert.strictEqual(fromRoot('test/unit/test.calc.c'), 'test/unit/test.calc');
        assert.strictEqual(fromRoot('test/Unit/Test_Calc.C'), 'test/Unit/Test_Calc');
        assert.strictEqual(fromRoot('test/unit/test_calc.cpp'), 'test/unit/test_calc');
        assert.strictEqual(fromRoot('/ws/test/test_x.c'), 'test/test_x');
    });

    // Ceedling reads a backslash as a separator everywhere, and Ruby's File.extname leaves a dotfile whole.
    test('from 1.2.2, backslashes separate on any platform, and a dotfile keeps its name', () => {
        assert.strictEqual(fromRoot('test\\..\\x\\test_x.c'), 'x/test_x');
        assert.strictEqual(fromRoot('test/.c'), 'test/.c');
    });

    test('from 1.2.2, a path outside the project climbs with _up_', () => {
        assert.strictEqual(fromRoot('../tests/unit/test_x.c'), '_up_/tests/unit/test_x');
        assert.strictEqual(fromRoot('/elsewhere/test_x.c'), '_up_/elsewhere/test_x');
    });

    // A folder already named like a marker gains a leading `_`, in any case, so names stay apart.
    test('from 1.2.2, a folder named like a marker gains a leading underscore', () => {
        assert.strictEqual(fromRoot('test/_up_/test_x.c'), 'test/__up_/test_x');
        assert.strictEqual(fromRoot('test/__Abs_/test_x.c'), 'test/___Abs_/test_x');
        assert.strictEqual(fromRoot('_unc_/_ceedling_/test_x.c'), '__unc_/__ceedling_/test_x');
        assert.strictEqual(fromRoot('test/up_/_up/test_x.c'), 'test/up_/_up/test_x');
    });

    test('from 1.2.2 on Windows, another drive goes under _abs_ and a share under _unc_', () => {
        const windows = (id: string) => testBuildName(id, 'projectPath', { testPaths: [], projectDir: 'C:\\ws', platform: 'win32' });
        assert.strictEqual(windows('test\\unit\\test_calc.c'), 'test/unit/test_calc');
        assert.strictEqual(windows('c:\\ws\\test\\test_x.c'), 'test/test_x');
        assert.strictEqual(windows('D:\\sdk\\test_x.c'), '_abs_/D/sdk/test_x');
        assert.strictEqual(windows('d:/sdk/_up_/test_x.c'), '_abs_/D/sdk/__up_/test_x');
        assert.strictEqual(windows('\\\\server\\share\\t\\test_x.c'), '_unc_/server/share/t/test_x');
        assert.strictEqual(windows('..\\tests\\test_x.c'), '_up_/tests/test_x');
        assert.strictEqual(windows('C:\\other\\test_x.c'), '_up_/other/test_x');
        assert.strictEqual(testBuildName('C:\\WS\\test\\test_x.c', 'projectPath', { testPaths: [], projectDir: 'c:\\ws', platform: 'win32' }), 'test/test_x');
        assert.strictEqual(windows('\\\\_up_\\share\\test_x.c'), '_unc_/__up_/share/test_x');
    });

    // 1.2.2 escapes only its own markers. Folders named like 1.2.3's stay as they are.
    test('in 1.2.2, a folder named like a later marker keeps its name', () => {
        assert.strictEqual(fromRoot('test/_t_/test_x.c'), 'test/_t_/test_x');
        assert.strictEqual(fromRoot('test/_lib_DEADBEEF/test_x.c'), 'test/_lib_DEADBEEF/test_x');
    });

    // From 1.2.3, Ceedling's TestBuildLayout closes each test's name with `_t_` in every
    // directory of the test's own, e.g. build/test/out/test/unit/test_calc/_t_/.
    const ownRoot = (id: string) => named(id, 'ownRoot');

    test("from 1.2.3, a test builds in its own directory, its path from the project root closed by `_t_`", () => {
        assert.strictEqual(ownRoot('test/unit/test_calc.c'), 'test/unit/test_calc/_t_');
        assert.strictEqual(ownRoot('test_calc.c'), 'test_calc/_t_');
        assert.strictEqual(ownRoot('../tests/test_x.c'), '_up_/tests/test_x/_t_');
        assert.strictEqual(named('test/unit/test_calc.cpp', 'ownRoot', ['+:test/unit/**']), 'test/unit/test_calc/_t_');
    });

    // As Ceedling 1.2.3 built them: a folder named like `_t_`, in any case, or like a shortened
    // root's marker, `_<name>_<8 hex digits>`, gains a leading `_`, as 1.2.2's markers still do.
    test('from 1.2.3, a folder named like `_t_` or a root marker gains a leading underscore too', () => {
        assert.strictEqual(ownRoot('test/_t_/test_odd.c'), 'test/__t_/test_odd/_t_');
        assert.strictEqual(ownRoot('test/_T_/test_x.c'), 'test/__T_/test_x/_t_');
        assert.strictEqual(ownRoot('test/__t_/test_x.c'), 'test/___t_/test_x/_t_');
        assert.strictEqual(ownRoot('test/_t_.c'), 'test/__t_/_t_');
        assert.strictEqual(ownRoot('test/_lib_DEADBEEF/test_x.c'), 'test/__lib_DEADBEEF/test_x/_t_');
        assert.strictEqual(ownRoot('test/__1234abcd/test_x.c'), 'test/___1234abcd/test_x/_t_');
        assert.strictEqual(ownRoot('test/_up_/test_x.c'), 'test/__up_/test_x/_t_');
    });

    test('from 1.2.3, a folder only resembling a marker keeps its name', () => {
        assert.strictEqual(ownRoot('test/_lib_1234abc/test_x.c'), 'test/_lib_1234abc/test_x/_t_');
        assert.strictEqual(ownRoot('test/x_lib_1234abcd/test_x.c'), 'test/x_lib_1234abcd/test_x/_t_');
        assert.strictEqual(ownRoot('test/_lib_1234abcde/test_x.c'), 'test/_lib_1234abcde/test_x/_t_');
        assert.strictEqual(ownRoot('test/_lib_1234abcg/test_x.c'), 'test/_lib_1234abcg/test_x/_t_');
        assert.strictEqual(ownRoot('test/_t/test_x.c'), 'test/_t/test_x/_t_');
        assert.strictEqual(ownRoot('test/t_/test_x.c'), 'test/t_/test_x/_t_');
    });

    test('from 1.2.3 on Windows, another drive and a share escape their folders likewise', () => {
        const windows = (id: string) => testBuildName(id, 'ownRoot', { testPaths: [], projectDir: 'C:\\ws', platform: 'win32' });
        assert.strictEqual(windows('test\\unit\\test_calc.c'), 'test/unit/test_calc/_t_');
        assert.strictEqual(windows('D:\\sdk\\_t_\\test_x.c'), '_abs_/D/sdk/__t_/test_x/_t_');
        assert.strictEqual(windows('\\\\server\\_x_0123ABCD\\test_x.c'), '_unc_/server/__x_0123ABCD/test_x/_t_');
    });
});

suite('testExecutableName', () => {
    test("is the test file's base name with the executable's extension, as Ceedling forms it", () => {
        assert.strictEqual(testExecutableName('test/unit/test_calc.c', '.out'), 'test_calc.out');
        assert.strictEqual(testExecutableName('test\\unit\\test_calc.c', '.exe'), 'test_calc.exe');
        assert.strictEqual(testExecutableName('test/test.calc.c', '.out'), 'test.calc.out');
        assert.strictEqual(testExecutableName('test/unit/test_calc.cpp', '.elf'), 'test_calc.elf');
    });

    // Ceedling names it with Rake's String#ext, which adds a missing leading dot.
    test('an extension without its dot gains one, and an empty one leaves the bare name', () => {
        assert.strictEqual(testExecutableName('test/test_calc.c', 'elf'), 'test_calc.elf');
        assert.strictEqual(testExecutableName('test/test_calc.c', ''), 'test_calc');
    });

    // Only the build directory escapes a marker. Ruby's File.extname leaves a dotfile whole.
    test('keeps a marker-named file\'s name, and a dotfile\'s', () => {
        assert.strictEqual(testExecutableName('test/_up_.c', '.out'), '_up_.out');
        assert.strictEqual(testExecutableName('test/.c', '.out'), '.c.out');
    });
});

suite('chooseExecutable', () => {
    test('the candidate the build wrote wins, even over a newer one it left alone', () => {
        assert.deepStrictEqual(chooseExecutable([1, 5], [2, 5]), { chosen: 0, found: true });
        assert.deepStrictEqual(chooseExecutable([undefined, 5], [undefined, 6]), { chosen: 1, found: true });
    });

    // A clean build may delete the release's own executable and link it elsewhere.
    test('a candidate the build deleted was not written', () => {
        assert.deepStrictEqual(chooseExecutable([5, 7], [undefined, 7]), { chosen: 1, found: true });
    });

    // A delta build may relink nothing.
    test('with nothing written, the newest that exists wins, else the release\'s own', () => {
        assert.deepStrictEqual(chooseExecutable([3, 7], [3, 7]), { chosen: 1, found: true });
        assert.deepStrictEqual(chooseExecutable([7, 3], [7, 3]), { chosen: 0, found: true });
        assert.deepStrictEqual(chooseExecutable([3, 7, 5], [3, 7, 5]), { chosen: 1, found: true });
        assert.deepStrictEqual(chooseExecutable([undefined, undefined], [undefined, undefined]), { chosen: 0, found: false });
    });

    // An archive or a reproducible build may date a file at the epoch, 0.
    test('of equally new candidates the earlier wins, and a file dated 0 still exists', () => {
        assert.deepStrictEqual(chooseExecutable([5, 5], [5, 5]), { chosen: 0, found: true });
        assert.deepStrictEqual(chooseExecutable([0], [0]), { chosen: 0, found: true });
    });
});

suite('ownOrUnclaimed', () => {
    const file = (id: string) => ({ id }) as CeedlingFileNode;
    const place = (f: CeedlingFileNode, layout = 'testRoot') => `${layout}:${f.id.replace(/^.*\//, '')}`;

    test('a known release looks in its own place alone', () => {
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [], place, true), ['testRoot:a.c']);
    });

    test("otherwise every layout's place counts, own first, but none another file claims", () => {
        const namesake = (f: CeedlingFileNode, layout = 'testRoot') => layout === 'flat' ? 'flat:shared' : place(f, layout);
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c')], place, false), ['testRoot:a.c', 'ownRoot:a.c', 'projectPath:a.c', 'flat:a.c']);
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/b.c')], namesake, false), ['testRoot:a.c', 'ownRoot:a.c', 'projectPath:a.c']);
    });

    // Counters are cleared beneath a place, so a directory place holding another file's holds that
    // file's too. An executable's place is a file, which holds nothing.
    test("a directory place holding another file's place counts as claimed, but the file's own never does", () => {
        const path = (f: CeedlingFileNode, layout = 'testRoot') => layout === 'projectPath' ? f.id.replace(/\.c$/, '') : `${layout}:${f.id}`;
        const counters = { directories: true, key: (p: string) => p };
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/a/b.c')], path, false, counters), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'flat:test/a.c']);
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/ab.c')], path, false, counters), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'test/a', 'flat:test/a.c']);
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/a/b.c')], path, false), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'test/a', 'flat:test/a.c']);
        const ownHolds = (f: CeedlingFileNode, layout = 'projectPath') => layout === 'projectPath' ? f.id.replace(/\.c$/, '') : `${layout}:${f.id}`;
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/a/b.c')], ownHolds, false, counters)[0], 'test/a');
    });

    // Windows folds case, so a place differing only in case is the same place.
    test('places compare by their key, e.g. folded on Windows', () => {
        const path = (f: CeedlingFileNode, layout = 'testRoot') => layout === 'projectPath' ? f.id.replace(/\.c$/, '') : `${layout}:${f.id}`;
        const folded = { directories: true, key: (p: string) => p.toLowerCase() };
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/A/b.c')], path, false, folded), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'flat:test/a.c']);
        const shouting = (f: CeedlingFileNode, layout = 'testRoot') => layout === 'projectPath' ? (f.id === 'test/b.c' ? 'TEST/A' : 'test/a') : `${layout}:${f.id}`;
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/b.c')], shouting, false, { directories: false, key: folded.key }), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'flat:test/a.c']);
        assert.deepStrictEqual(ownOrUnclaimed(file('test/a.c'), [file('test/a.c'), file('test/b.c')], shouting, false), ['testRoot:test/a.c', 'ownRoot:test/a.c', 'test/a', 'flat:test/a.c']);
    });
});

// Each build context reports under its own artifacts directory, beneath the project's build root.
suite('report paths', () => {
    const project = (coverage: LoadedProject['state']['coverage']) =>
        ({ absPath: '/ws/fw', state: { buildRoot: 'out', reportFilename: 'results.xml', coverage } }) as unknown as LoadedProject;

    test("a run's CppUnit report is a test run's, then each coverage plugin's", () => {
        assert.deepStrictEqual(cppunitReportPaths(project({ gcov: undefined, bullseye: undefined }), path.posix),
            ['/ws/fw/out/artifacts/test/results.xml', '/ws/fw/out/artifacts/gcov/results.xml', '/ws/fw/out/artifacts/bullseye/results.xml']);
    });

    test("a plugin's Cobertura reports resolve beneath the build root, and a plugin the project lacks has none", () => {
        const gcov = { reportTask: false, coberturaReports: ['artifacts/gcov/gcovr/a.xml', 'artifacts/gcov/b.xml'] };
        assert.deepStrictEqual(coberturaReportPaths(project({ gcov, bullseye: undefined }), 'gcov', path.posix), ['/ws/fw/out/artifacts/gcov/gcovr/a.xml', '/ws/fw/out/artifacts/gcov/b.xml']);
        assert.deepStrictEqual(coberturaReportPaths(project({ gcov, bullseye: undefined }), 'bullseye', path.posix), []);
    });
});
