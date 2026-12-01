import * as assert from 'assert';
import { pathsFor } from '../../src/platformPaths';
import { filesInFolder, groupByFolder, pathInProject, type TestFolder } from '../../src/testFileHierarchy';
import type { CeedlingFileNode } from '../../src/testModel';

const posix = pathsFor('linux');
const win32 = pathsFor('win32');

// A test file as Ceedling lists it, resolved against the project as discovery resolves it.
function node(id: string, projectAbsPath = '/ws', paths = posix): CeedlingFileNode {
    return { id, label: id, absPath: paths.resolve(projectAbsPath, id), projectKey: 'p', functions: [] };
}

// Depth-first, one line per folder id and per file id, to compare a whole tree at a glance.
function flatten(folder: TestFolder): string[] {
    return [...folder.files.map((file) => file.id), ...folder.folders.flatMap((child) => [child.id, ...flatten(child)])];
}

const grouped = (ids: readonly string[]) => groupByFolder(ids.map((id) => node(id)), '/ws', posix);

const files = [
    'tests/unit/test_common.c',
    'tests/unit/math/arithmetic/test_abs_blackbox.c',
    'tests/unit/math/signal_processing/test_pi_blackbox.c',
    'tests/unit/math/arithmetic/test_abs_whitebox.c',
];

suite('groupByFolder', () => {
    test('nests each file under one folder per name in its path', () => {
        assert.deepStrictEqual(flatten(grouped(files)), [
            'tests/',
            'tests/unit/',
            'tests/unit/test_common.c',
            'tests/unit/math/',
            'tests/unit/math/arithmetic/',
            'tests/unit/math/arithmetic/test_abs_blackbox.c',
            'tests/unit/math/arithmetic/test_abs_whitebox.c',
            'tests/unit/math/signal_processing/',
            'tests/unit/math/signal_processing/test_pi_blackbox.c',
        ]);
    });

    // A trailing '/' marks a label naming a directory.
    test('labels a folder with its own name and a trailing slash', () => {
        const root = grouped(['test/LEDs/test_BlinkTask.c']);
        assert.strictEqual(root.folders[0].label, 'test/');
        assert.strictEqual(root.folders[0].folders[0].label, 'LEDs/');
    });

    test('keeps a file without a folder at the root', () => {
        const root = grouped(['test_root.c']);
        assert.deepStrictEqual(flatten(root), ['test_root.c']);
        assert.deepStrictEqual(root.folders, []);
    });

    // Ceedling lists a file as its :paths ↳ :test entry names it.
    test('nests a file listed by an absolute path or through .. by where it is in the project', () => {
        assert.deepStrictEqual(flatten(grouped(['/ws/test/LEDs/test_a.c', './test//sub/../test_b.c'])),
            ['test/', './test//sub/../test_b.c', 'test/LEDs/', '/ws/test/LEDs/test_a.c']);
    });

    test('keeps a file outside the project at the root', () => {
        const outside = ['../shared/test/test_x.c', '/abs/test/test_y.c', '/ws-other/test/test_z.c'];
        assert.deepStrictEqual(flatten(grouped(outside)), outside);
    });

    test('nests a folder whose name only starts with dots', () => {
        assert.deepStrictEqual(flatten(grouped(['..data/test_a.c'])), ['..data/', '..data/test_a.c']);
    });

    test('on Windows, files listed with either separator, or a path in another case, share a folder', () => {
        const ids = ['test/test_a.c', 'test\\test_b.c', 'C:\\WS\\test\\test_c.c'];
        assert.deepStrictEqual(flatten(groupByFolder(ids.map((id) => node(id, 'C:\\ws', win32)), 'C:\\ws', win32)), ['test/', ...ids]);
    });

    test('on Windows, a file on another drive is outside the project', () => {
        const root = groupByFolder([node('D:\\test\\test_a.c', 'C:\\ws', win32)], 'C:\\ws', win32);
        assert.deepStrictEqual(flatten(root), ['D:\\test\\test_a.c']);
    });
});

suite('filesInFolder', () => {
    test("lists a folder's own files, then each subfolder's, in tree order", () => {
        const unit = grouped(files).folders[0].folders[0];
        assert.deepStrictEqual(filesInFolder(unit).map((file) => file.id), [
            'tests/unit/test_common.c',
            'tests/unit/math/arithmetic/test_abs_blackbox.c',
            'tests/unit/math/arithmetic/test_abs_whitebox.c',
            'tests/unit/math/signal_processing/test_pi_blackbox.c',
        ]);
    });
});

suite('pathInProject', () => {
    test("is a file's '/'-separated path within the project", () => {
        assert.strictEqual(pathInProject('C:\\ws\\test\\test_a.c', 'C:\\ws', win32), 'test/test_a.c');
    });

    test('is undefined for a file outside the project', () => {
        assert.strictEqual(pathInProject('/shared/test_a.c', '/ws', posix), undefined);
    });
});
