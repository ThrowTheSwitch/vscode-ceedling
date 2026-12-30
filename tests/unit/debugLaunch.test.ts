import * as assert from 'assert';
import path from 'path';
import { debugError, debugNotices, debugStartFailure, debugTarget, programPaths, resolveLaunchConfig, usesExecutableToken } from '../../src/debugLaunch';
import { type RunPlanEntry } from '../../src/runPlan';
import { type CeedlingFileNode } from '../../src/testModel';

function file(projectKey: string, id: string): CeedlingFileNode {
    return { id, label: id, absPath: `/ws/${id}`, projectKey, functions: [{ id: `${id}::test_a`, label: 'a', line: 0, cases: [] }, { id: `${id}::test_b`, label: 'b', line: 1, cases: [] }] };
}

const fileA = file('p', 'test/test_a.c');
const fileB = file('p', 'test/test_b.c');
const otherA = file('q', 'test/test_a.c');

suite('debugTarget', () => {
    test('nothing to debug in an empty plan', () => {
        assert.strictEqual(debugTarget([]), undefined);
    });

    test('a file entry debugs that file alone', () => {
        assert.deepStrictEqual(debugTarget([{ kind: 'file', projectKey: 'p', file: fileA }]), { file: fileA, severalFiles: false });
    });

    test('several functions of one file are still one file', () => {
        const plan: RunPlanEntry[] = [
            { kind: 'function', projectKey: 'p', file: fileA, fn: fileA.functions[0] },
            { kind: 'function', projectKey: 'p', file: fileA, fn: fileA.functions[1] },
        ];
        assert.deepStrictEqual(debugTarget(plan), { file: fileA, severalFiles: false });
    });

    // Ceedling builds one executable per test file, so only one file can be debugged at a time.
    test('a plan naming several files debugs the first and says there were several', () => {
        assert.deepStrictEqual(debugTarget([{ kind: 'project', projectKey: 'p', files: [fileA, fileB] }]), { file: fileA, severalFiles: true });
    });

    // A folder of the test file hierarchy plans each of its files.
    test('several file entries of one project debug the first and say there were several', () => {
        const plan: RunPlanEntry[] = [{ kind: 'file', projectKey: 'p', file: fileA }, { kind: 'file', projectKey: 'p', file: fileB }];
        assert.deepStrictEqual(debugTarget(plan), { file: fileA, severalFiles: true });
    });

    test('files with the same path in different projects are different files', () => {
        const plan: RunPlanEntry[] = [{ kind: 'file', projectKey: 'p', file: fileA }, { kind: 'file', projectKey: 'q', file: otherA }];
        assert.deepStrictEqual(debugTarget(plan), { file: fileA, severalFiles: true });
    });
});

suite('resolveLaunchConfig', () => {
    const TOKEN = '${command:ceedlingExplorer.debugTestExecutable}';
    const gdb = { name: 'gdb', type: 'cppdbg', program: `\${workspaceFolder}/build/test/out/${TOKEN}`, args: [TOKEN, '--flag'], env: { EXE: TOKEN }, stopAtEntry: false, port: 3333, miDebuggerPath: null };
    const configurations: Array<Record<string, unknown> & { name: string }> = [{ name: 'other', type: 'cppdbg', program: 'x' }, gdb];

    test('a name not in launch.json resolves to nothing', () => {
        assert.strictEqual(resolveLaunchConfig(configurations, 'missing', 'x/x.out'), undefined);
    });

    test("every occurrence of the token becomes the executable's path, everything else untouched", () => {
        assert.deepStrictEqual(resolveLaunchConfig(configurations, 'gdb', 'test_calc/test_calc.out'), {
            name: 'gdb', type: 'cppdbg',
            program: '${workspaceFolder}/build/test/out/test_calc/test_calc.out',
            args: ['test_calc/test_calc.out', '--flag'],
            env: { EXE: 'test_calc/test_calc.out' },
            stopAtEntry: false, port: 3333, miDebuggerPath: null,
        });
    });

    test('the configuration from launch.json is left unchanged', () => {
        resolveLaunchConfig(configurations, 'gdb', 'test_calc/test_calc.out');
        assert.strictEqual(gdb.args[0], TOKEN);
    });

    test('a string naming the token twice has both replaced', () => {
        assert.deepStrictEqual(resolveLaunchConfig([{ name: 'twice', args: [`${TOKEN} ${TOKEN}`] }], 'twice', 'x/x.out')?.args, ['x/x.out x/x.out']);
    });

    test('a path with backslashes, quotes, or replacement patterns arrives intact', () => {
        const subpath = 'unit\\test "odd" $& $1/test.exe';
        assert.deepStrictEqual(resolveLaunchConfig(configurations, 'gdb', subpath)?.args, [subpath, '--flag']);
    });
});

// A debugger refused to start. A missing executable, already warned of, is the likeliest cause (#45).
suite('debugStartFailure', () => {
    test('with the executable missing, points back to the warning that named it', () => {
        assert.strictEqual(debugStartFailure('dbg', true),
            "The debugger could not be started with 'dbg', likely because the test executable is missing, as the warning before this one says.");
    });

    test('with the executable in place, points to the launch configuration', () => {
        assert.strictEqual(debugStartFailure('dbg', false), "The debugger could not be started with 'dbg'. Check that configuration in launch.json.");
    });
});

suite('usesExecutableToken', () => {
    const TOKEN = '${command:ceedlingExplorer.debugTestExecutable}';

    test('a configuration uses the token anywhere in it, at any depth', () => {
        const configurations = [
            { name: 'program', program: `\${workspaceFolder}/build/test/out/${TOKEN}` },
            { name: 'nested', setupCommands: [{ text: `file ${TOKEN}` }] },
            { name: 'none', program: '${workspaceFolder}/build/test/out/test_calc.out', args: ['x'], port: 3333, extra: null },
        ];
        assert.deepStrictEqual(['program', 'nested', 'none', 'missing'].map((name) => usesExecutableToken(configurations, name)), [true, true, false, false]);
    });
});

// The paths a configuration gives the debugger through the token, where the extension can tell them
// whole, to compare with the executable the build left.
suite('programPaths', () => {
    const TOKEN = '${command:ceedlingExplorer.debugTestExecutable}';
    const paths = (config: Record<string, unknown>) => programPaths([{ name: 'other', program: `/elsewhere/${TOKEN}` }, { name: 'c', ...config }], 'c', 'test/test_calc/_t_/test_calc.out', '/ws', path.posix);

    test('a token in a path from the workspace folder resolves whole, at any depth', () => {
        assert.deepStrictEqual(paths({ program: `\${workspaceFolder}/build/test/out/${TOKEN}`, setup: [{ exe: `\${workspaceRoot}/fw/out/test/out/${TOKEN}` }] }),
            ['/ws/build/test/out/test/test_calc/_t_/test_calc.out', '/ws/fw/out/test/out/test/test_calc/_t_/test_calc.out']);
        assert.deepStrictEqual(paths({ program: `/abs/build/test/out/${TOKEN}` }), ['/abs/build/test/out/test/test_calc/_t_/test_calc.out']);
    });

    // Another variable, a relative path, or text around a path leaves nothing the extension can check.
    test('a value the extension can\'t resolve whole is left out, as is one without the token', () => {
        assert.deepStrictEqual(paths({
            a: `\${config:root}/test/out/${TOKEN}`, b: `\${workspaceFolder:fw}/build/test/out/${TOKEN}`, c: `build/test/out/${TOKEN}`,
            d: `--exe=\${workspaceFolder}/${TOKEN}`, e: '${workspaceFolder}/build/test/out/test_calc.out', f: 7,
        }), []);
    });

    test('on Windows, a path from the workspace folder resolves with either separator', () => {
        assert.deepStrictEqual(programPaths([{ name: 'c', program: `\${workspaceFolder}\\build\\test\\out\\${TOKEN}` }], 'c', 'test\\x\\_t_\\x.exe', 'C:\\ws', path.win32),
            ['C:\\ws\\build\\test\\out\\test\\x\\_t_\\x.exe']);
    });
});

// Each debugging problem is told when it's known, before the debugger shows only its symptom.
suite('debugNotices', () => {
    const base = { configName: 'ceedling', absPath: '/ws/out/test/out/test/test_calc/_t_/test_calc.out', missing: false, usesToken: true, warnedTokenUnused: false, absentPrograms: [] as string[] };

    test('with the executable built and named by the configuration, nothing to tell', () => {
        assert.deepStrictEqual(debugNotices(base), []);
    });

    test('a missing executable is named, with what it means for a configuration using the token', () => {
        assert.deepStrictEqual(debugNotices({ ...base, missing: true }), [
            'The build left no test executable at /ws/out/test/out/test/test_calc/_t_/test_calc.out, where the extension expected it. The debugger will likely fail to start.',
        ]);
    });

    // A configuration not using the token debugs its own program, so the miss can't stop it.
    test('a configuration without the token is told once a session, beside a missing executable', () => {
        const unused = "Launch configuration 'ceedling' doesn't use ${command:ceedlingExplorer.debugTestExecutable}, so it may not debug the test executable the build just produced.";
        assert.deepStrictEqual(debugNotices({ ...base, usesToken: false }), [unused]);
        assert.deepStrictEqual(debugNotices({ ...base, usesToken: false, warnedTokenUnused: true }), []);
        assert.deepStrictEqual(debugNotices({ ...base, usesToken: false, missing: true }), [
            'The build left no test executable at /ws/out/test/out/test/test_calc/_t_/test_calc.out, where the extension expected it.', unused,
        ]);
    });

    // With no executable to compare a path with, the missing executable alone is told.
    test("a missing executable is told alone, without the configuration's absent paths", () => {
        assert.deepStrictEqual(debugNotices({ ...base, missing: true, absentPrograms: ['/ws/build/x.out'] }), [
            'The build left no test executable at /ws/out/test/out/test/test_calc/_t_/test_calc.out, where the extension expected it. The debugger will likely fail to start.',
        ]);
    });

    // A hand-written prefix that misses the project's build root is the commonest path problem.
    test('a path the configuration gives that holds no file is named beside the executable the build left', () => {
        assert.deepStrictEqual(debugNotices({ ...base, absentPrograms: ['/ws/build/test/out/test/test_calc/_t_/test_calc.out'] }), [
            "Launch configuration 'ceedling' names /ws/build/test/out/test/test_calc/_t_/test_calc.out, which doesn't exist. The build left the test executable at /ws/out/test/out/test/test_calc/_t_/test_calc.out.",
        ]);
    });
});

suite('debugError', () => {
    test('an unexpected error is shown with its message, and the log named', () => {
        assert.strictEqual(debugError('test/test_calc.c', new Error('boom')), 'Debugging test/test_calc.c failed: boom. The Ceedling Explorer log has the details.');
        assert.strictEqual(debugError('test/test_calc.c', 'plain.'), 'Debugging test/test_calc.c failed: plain. The Ceedling Explorer log has the details.');
        assert.strictEqual(debugError('test/test_calc.c', new Error('no file x.out.')), 'Debugging test/test_calc.c failed: no file x.out. The Ceedling Explorer log has the details.');
    });
});
