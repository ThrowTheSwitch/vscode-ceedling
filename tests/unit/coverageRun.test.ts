import * as assert from 'assert';
import type { LoadedProject } from '../../src/ceedlingProjectConfig';
import { Limiter } from '../../src/concurrency';
import { clearTestCounters } from '../../src/coverageRun';
import type { EngineFileSystem, EngineIo } from '../../src/engineFileSystem';
import type { Log } from '../../src/log';
import { pathsFor } from '../../src/platformPaths';

// A test's place names the directories its counters sit beneath, below the plugin's build output.
suite('clearTestCounters', () => {
    const project = { absPath: 'C:\\ws', state: { buildRoot: 'build' } } as unknown as LoadedProject;
    const ioOver = (files: string[], deleted: string[]): EngineIo => ({
        fs: { listFiles: () => Promise.resolve(files), unlink: (file: string) => { deleted.push(file); return Promise.resolve(); } } as unknown as EngineFileSystem,
        reads: new Limiter(4),
        paths: pathsFor('win32'),
        platform: 'win32',
        log: {} as Log,
    });

    test("on Windows, clears the counters beneath a test's place whatever their case, and none shallower", async () => {
        const own = 'C:\\ws\\build\\gcov\\out\\Test\\Test_Calc\\src\\calc.gcda';
        const shallower = 'C:\\ws\\build\\gcov\\out\\test\\calc.gcda';
        const other = 'C:\\ws\\build\\gcov\\out\\test\\test_other\\src\\calc.gcda';
        const deleted: string[] = [];
        await clearTestCounters(ioOver([own, shallower, other], deleted), project, 'gcov', ['test/test_calc'], []);
        assert.deepStrictEqual(deleted, [own]);
    });

    // In 1.2.2 a test's name is its path, so `test/test_calc/test_more`'s directory lies in `test/test_calc`'s.
    test("leaves alone the counters beneath another test's place that lies within the test's own", async () => {
        const own = 'C:\\ws\\build\\gcov\\out\\test\\test_calc\\src\\calc.gcda';
        const nested = 'C:\\ws\\build\\gcov\\out\\test\\test_calc\\Test_More\\src\\calc.gcda';
        const deleted: string[] = [];
        await clearTestCounters(ioOver([own, nested], deleted), project, 'gcov', ['test/test_calc'], ['test/test_calc/test_more', 'test_more']);
        assert.deepStrictEqual(deleted, [own]);
    });
});
