import * as assert from 'assert';
import { debugError, debugStartFailure, debugTarget, missingExecutableWarning, resolveLaunchConfig, tokenUnusedWarning, usesExecutableToken } from '../../src/debugLaunch';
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

    test('a path with backslashes, quotes, or replacement patterns arrives intact', () => {
        const subpath = 'unit\\test "odd" $& $1/test.exe';
        assert.deepStrictEqual(resolveLaunchConfig(configurations, 'gdb', subpath)?.args, [subpath, '--flag']);
    });
});

// A launch configuration whose program names a missing file is the likeliest failure (#45).
suite('debugStartFailure', () => {
    test('names the executable the build left missing, where the extension expected it', () => {
        assert.strictEqual(debugStartFailure('dbg', '/ws/build/test/out/test/test_calc/_t_/test_calc.out'),
            "The debugger could not be started with 'dbg'. No test executable exists at /ws/build/test/out/test/test_calc/_t_/test_calc.out, where the extension expected the build to leave it.");
    });

    test('with the executable in place, points to the launch configuration', () => {
        assert.strictEqual(debugStartFailure('dbg', undefined), "The debugger could not be started with 'dbg'. Check that configuration in launch.json.");
    });
});

// Each debugging problem is told when it's known, before the debugger shows its own symptom.
suite('debugging notices', () => {
    const TOKEN = '${command:ceedlingExplorer.debugTestExecutable}';

    test('a missing executable is named before the debugger starts', () => {
        assert.strictEqual(missingExecutableWarning('/ws/build/test/out/test/test_calc/_t_/test_calc.out'),
            'The build left no test executable at /ws/build/test/out/test/test_calc/_t_/test_calc.out, where the extension expected it. The debugger will likely fail to start.');
    });

    test("a configuration uses the token anywhere in it, at any depth", () => {
        const configurations = [
            { name: 'program', program: `\${workspaceFolder}/build/test/out/${TOKEN}` },
            { name: 'nested', setupCommands: [{ text: `file ${TOKEN}` }] },
            { name: 'none', program: '${workspaceFolder}/build/test/out/test_calc.out', args: ['x'], port: 3333, extra: null },
        ];
        assert.deepStrictEqual(['program', 'nested', 'none', 'missing'].map((name) => usesExecutableToken(configurations, name)), [true, true, false, false]);
    });

    test('a configuration without the token is named, with what it debugs instead', () => {
        assert.strictEqual(tokenUnusedWarning('ceedling'),
            "Launch configuration 'ceedling' doesn't use ${command:ceedlingExplorer.debugTestExecutable}, so it debugs whatever its program names, not the test executable the build just produced.");
    });

    test("an unexpected error is shown with its message, and the log named", () => {
        assert.strictEqual(debugError('test/test_calc.c', new Error('boom')), "Debugging test/test_calc.c failed: boom. The Ceedling Explorer log has the details.");
        assert.strictEqual(debugError('test/test_calc.c', 'plain'), "Debugging test/test_calc.c failed: plain. The Ceedling Explorer log has the details.");
    });
});
