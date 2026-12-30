import * as assert from 'assert';
import type * as child_process from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CeedlingEngine, type DebugExecutable, fileDiagnosticsId, type UpgradeNotice } from '../../src/ceedlingEngine';
import { coverageMode } from '../../src/coverageRun';
import { type EngineFileSystem, nodeFileSystem } from '../../src/engineFileSystem';
import { CeedlingRunner } from '../../src/ceedlingProcess';
import { CeedlingLoadError } from '../../src/ceedlingProjectConfig';
import { DiagnosticsStore } from '../../src/diagnosticsStore';
import type { Log } from '../../src/log';
import { type MatchedProblem, sameProblem } from '../../src/problemMatching';
import { allIds, type CeedlingFileNode, type CeedlingProjectNode, leafIds, type RunReporter } from '../../src/testModel';
import { cancellation as token, recordingLog, settingsFrom } from '../support/fakes';

// Drives CeedlingEngine against a simulated Ceedling: an in-memory filesystem, and an exec double
// that answers each Ceedling command the way the real one does. See FakeCeedling below. Tests
// exercise the engine through its public API only.

const fixturesRoot = path.resolve(__dirname, '..', '..', '..', 'tests', 'fixtures');
const BUNDLED_MIXIN = '/ext/assets/mixins/report-tests-log-factory.yml';
const WS = '/ws';

type Reply = { stdout?: string, stderr?: string, error?: boolean, writes?: Record<string, string> };
type Handler = (command: string, cwd: string) => Reply | Promise<Reply> | undefined;

// A Ceedling project at /ws by default. `version`, `dumpconfig`, and `files:test` answer from
// the fields below. Tests add handlers, checked first, for test runs and failures.
class FakeCeedling {
    files = new Map<string, string>();
    mtimes = new Map<string, number>();
    directories = new Set<string>([WS]);
    commands: Array<{ command: string, cwd: string, shell?: string, env?: NodeJS.ProcessEnv, timeout?: number }> = [];
    handlers: Handler[] = [];
    version = '1.2.0';
    resolvedConfig = `:plugins:\n  :enabled:\n    - report_tests_log_factory\n:unity:\n  :use_param_tests: true\n`;
    testFiles = ['test/test_calc.c'];
    killed: number[] = [];
    reads: string[] = [];
    readsInFlight = 0;
    maxReadsInFlight = 0;
    // Paths that refuse to be deleted, as a file held open on Windows does.
    undeletable = new Set<string>();
    // While set, every file read waits for it, so a test can observe reads in flight.
    readGate: Promise<void> | undefined;
    // Called as each file is deleted, so a test can act at that moment.
    unlinked: ((file: string) => void) | undefined;
    // Each path with its symlinks resolved, where that differs from the path itself.
    realpaths = new Map<string, string>();
    private clock = 1;

    constructor() {
        this.write(`${WS}/project.yml`, ':project: {}\n');
        this.write(`${WS}/test/test_calc.c`,
            'void test_add(void) {}\nvoid test_sub(void) {}\nTEST_CASE(1)\nTEST_CASE(2)\nvoid test_p(int x) {}\n');
    }

    write(file: string, content: string): void {
        this.files.set(file, content);
        this.mtimes.set(file, this.clock++);
    }

    get fileSystem(): EngineFileSystem {
        return {
            exists: async (p) => this.files.has(p),
            isDirectory: async (p) => this.directories.has(p),
            readFile: async (p) => {
                this.reads.push(p);
                this.readsInFlight++;
                this.maxReadsInFlight = Math.max(this.maxReadsInFlight, this.readsInFlight);
                await this.readGate;
                this.readsInFlight--;
                const content = this.files.get(p);
                if (content === undefined) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
                return content;
            },
            listFiles: async (dir) => [...this.files.keys()].filter((f) => f.startsWith(`${dir}/`) || f.startsWith(`${dir}\\`)).sort(),
            unlink: async (p) => {
                if (this.undeletable.has(p)) throw Object.assign(new Error(`EPERM: ${p}`), { code: 'EPERM' });
                if (!this.files.delete(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
                this.unlinked?.(p);
            },
            mtimeMs: async (p) => this.mtimes.get(p),
            realpath: async (p) => this.realpaths.get(p) ?? (this.files.has(p) || this.directories.has(p) ? p : undefined),
        };
    }

    get runner(): CeedlingRunner {
        let pid = 1000;
        const exec = ((command: string, options: child_process.ExecOptions, callback: any) => {
            const cwd = String(options.cwd);
            this.commands.push({ command, cwd, shell: options.shell, env: options.env, timeout: options.timeout });
            void Promise.resolve(this.reply(command, cwd)).then((reply) => {
                for (const [file, content] of Object.entries(reply.writes ?? {})) this.write(file, content);
                callback(reply.error ? new Error(`exit 1: ${command}`) : null, reply.stdout ?? '', reply.stderr ?? '');
            });
            return { pid: pid++ } as child_process.ChildProcess;
        }) as unknown as typeof child_process.exec;
        return new CeedlingRunner({ exec, kill: (p) => this.killed.push(p), env: {} });
    }

    private reply(command: string, cwd: string): Reply | Promise<Reply> {
        for (const handler of this.handlers) {
            const reply = handler(command, cwd);
            if (reply) return reply;
        }
        if (/^ceedling version/.test(command)) return { stdout: `Welcome to Ceedling!\n  Ceedling => ${this.version}\n` };
        if (/^ceedling dumpconfig --stdout/.test(command)) return { stdout: this.resolvedConfig };
        const dump = /^ceedling dumpconfig (\S+)/.exec(command);
        if (dump) return { writes: { [dump[1]]: this.resolvedConfig } };
        if (/^ceedling files:test/.test(command)) return { stdout: `Test files:\n${this.testFiles.map((f) => ` - ${f}`).join('\n')}\n` };
        return {};
    }

    // The CppUnit report a run would write to the project's artifacts, under its build context:
    // test/ for a test run, a coverage plugin's own for a coverage run.
    reportWrite(xml: string, buildRoot = 'build', context = 'test'): Record<string, string> {
        return { [`${WS}/${buildRoot}/artifacts/${context}/cppunit_tests_report.xml`]: xml };
    }

    commandsMatching(pattern: RegExp): string[] {
        return this.commands.map((c) => c.command).filter((c) => pattern.test(c));
    }
}

function cppunit(parts: { passed?: string[], failed?: Array<{ name: string, message: string, line?: number }>, ignored?: string[] }): string {
    const tests = (names: string[] = []) => names.map((n) => `<Test><Name>${n}</Name></Test>`).join('');
    const failed = (parts.failed ?? []).map((f) =>
        `<Test><Name>${f.name}</Name>${f.line !== undefined ? `<Location><Line>${f.line}</Line></Location>` : ''}<Message>${f.message}</Message></Test>`).join('');
    return `<?xml version="1.0"?><TestRun><FailedTests>${failed}</FailedTests><SuccessfulTests>${tests(parts.passed)}</SuccessfulTests>` +
        `<IgnoredTests>${tests(parts.ignored)}</IgnoredTests></TestRun>`;
}

type LogCall = { level: string, message: string };

function fakeLogger(calls: LogCall[] = []): Log {
    return recordingLog((level, message) => { calls.push({ level, message }); });
}

// Keeps each run's problems by id in the store ProblemMatcher publishes from. Every run finds
// `matches` in its output.
class FakeProblemMatcher extends DiagnosticsStore<MatchedProblem> {
    matches: MatchedProblem[] = [];
    constructor() { super(sameProblem); }
}

function diagnostic(file: string, line: number, severity: 'error' | 'warning', message: string): MatchedProblem {
    return { file, message, severity, startLine: line, startColumn: 0, endLine: line, endColumn: 999 };
}

type ReporterCall = [string, ...unknown[]];

// The executable's path a debug build returns, under Ceedling's test output directory.
async function debugged(build: Promise<DebugExecutable | undefined>): Promise<string | undefined> {
    return (await build)?.subpath;
}

function recordingReporter(): RunReporter & { calls: ReporterCall[], of(kind: string): ReporterCall[] } {
    const calls: ReporterCall[] = [];
    return {
        calls,
        of: (kind) => calls.filter((c) => c[0] === kind),
        started: (id) => calls.push(['started', id]),
        passed: (id) => calls.push(['passed', id]),
        failed: (id, message, line) => calls.push(['failed', id, message, line]),
        skipped: (id) => calls.push(['skipped', id]),
        errored: (id, message, location) => calls.push(['errored', id, message, location]),
        appendOutput: () => { },
        coverage: (outcome) => calls.push(['coverage', outcome]),
    };
}

function makeEngine(world: FakeCeedling, options: { settings?: Record<string, unknown>, logs?: LogCall[], problems?: FakeProblemMatcher, developmentMode?: boolean, folder?: string, platform?: NodeJS.Platform, upgrades?: UpgradeNotice[] } = {}) {
    const settings = options.settings ?? {};
    const folder = options.folder ?? WS;
    const problems = options.problems ?? new FakeProblemMatcher();
    return new CeedlingEngine(
        folder,
        fakeLogger(options.logs),
        options.developmentMode ?? false,
        {
            settings: () => settingsFrom(settings),
            diagnostics: problems,
            matchProblems: () => problems.matches,
            bundledMixinPath: BUNDLED_MIXIN,
            runner: world.runner,
            fileSystem: world.fileSystem,
            platform: options.platform ?? 'linux',
            tmpdir: '/tmp',
            onUpgrade: (upgrade) => options.upgrades?.push(upgrade),
        },
    );
}

async function discovered(world: FakeCeedling, options: Parameters<typeof makeEngine>[1] = {}): Promise<{ engine: CeedlingEngine, projects: CeedlingProjectNode[], file: CeedlingFileNode }> {
    const engine = makeEngine(world, options);
    const projects = await engine.discover();
    return { engine, projects, file: projects[0]?.files[0] };
}

function twoProjects(world: FakeCeedling, a: string, b: string) {
    for (const dir of new Set([a, b].map((p) => p.replace(/\/[^/]*\.yml$/, '')))) {
        world.directories.add(`${WS}/${dir}`);
        world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
    }
    for (const file of [a, b].filter((p) => p.endsWith('.yml'))) world.write(`${WS}/${file}`, ':project: {}\n');
    return { projects: [{ path: a, debugLaunchConfig: 'dbg' }, { path: b, debugLaunchConfig: 'dbg' }] };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
// Long enough for work the locks don't hold back to start Ceedling.
const settled = () => settle().then(settle).then(settle).then(settle);
// Whether a promise has settled, readable without awaiting it.
function finished(promise: Promise<unknown>): { done: boolean } {
    const state = { done: false };
    void promise.finally(() => { state.done = true; });
    return state;
}
// Holds each matching Ceedling command until released, then gives its reply.
function held(world: FakeCeedling, command: RegExp, reply: Reply = {}) {
    const releases: Array<() => void> = [];
    world.handlers.push((line) => command.test(line) ? new Promise<Reply>((resolve) => { releases.push(() => resolve(reply)); }) : undefined);
    return {
        release: () => releases.splice(0).forEach((release) => release()),
        releaseFirst: () => releases.shift()?.(),
    };
}

const PROJECT_ARGS = `--project project.yml --mixin ${BUNDLED_MIXIN}`;

// `ceedling version` in a project directory that runs another installation, e.g. one vendored in
// vendor/ceedling: the launcher on the PATH and the application it hands off to.
function runsAnotherCeedling(world: FakeCeedling, stdout: string): void {
    world.handlers.push((command) => /^ceedling version/.test(command) ? { stdout } : undefined);
}
const versionFixture = (name: string) => fs.readFileSync(path.resolve(fixturesRoot, 'ceedling-1.2.1', name), 'utf8');
const launching = (launcher: string, application: string) =>
    `Welcome to Ceedling!\n\n  Ceedling Launcher => ${launcher}\n  ----------------------\n  /gems/ceedling-${launcher}/\n  \n` +
    `  Ceedling App => ${application}\n  ----------------------\n  ${WS}/vendor/ceedling/\n`;

suite('CeedlingEngine.discover', () => {
    test('a folder without a project file is no project, and Ceedling never runs', async () => {
        const world = new FakeCeedling();
        world.files.delete(`${WS}/project.yml`);
        assert.deepStrictEqual(await makeEngine(world).discover(), []);
        assert.deepStrictEqual(world.commands, []);
    });

    test('checks the version in the project directory, then resolves its config and lists its tests', async () => {
        const world = new FakeCeedling();
        const { projects, file } = await discovered(world);
        assert.deepStrictEqual(world.commands.map((c) => c.cwd), [WS, WS, WS]);
        assert.strictEqual(world.commands[0].command, 'ceedling version');
        assert.strictEqual(world.commands[1].command, `ceedling dumpconfig --stdout ${PROJECT_ARGS}`);
        assert.strictEqual(world.commands[2].command, `ceedling files:test ${PROJECT_ARGS}`);
        assert.deepStrictEqual(projects.map((p) => p.projectKey), ['default']);
        assert.deepStrictEqual(leafIds(file.functions), [
            'test/test_calc.c::test_add', 'test/test_calc.c::test_sub', 'test/test_calc.c::test_p(1)', 'test/test_calc.c::test_p(2)',
        ]);
    });

    test('never runs `ceedling summary`', async () => {
        const world = new FakeCeedling();
        await discovered(world);
        assert.deepStrictEqual(world.commandsMatching(/summary/), []);
    });

    test('an unsupported Ceedling version is a load error naming it', async () => {
        const world = new FakeCeedling();
        world.version = '0.31.1';
        await assert.rejects(makeEngine(world).discover(), (e: unknown) => e instanceof CeedlingLoadError && /0\.31\.1/.test(e.message));
    });

    // A newer launcher reports the application's own release, so the application's decides.
    test('an unsupported Ceedling behind a supported launcher is a load error naming the application', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2-0a1b2c3', '0.31.1'));
        await assert.rejects(makeEngine(world).discover(), (e: unknown) => e instanceof CeedlingLoadError && /version 0\.31\.1 is not supported/.test(e.message));
    });

    // Real builds report e.g. "1.2.0-13a540f". Semver would otherwise rank that below 1.2.0.
    test('a version with a build suffix is supported', async () => {
        const world = new FakeCeedling();
        world.version = '1.0.0-5bbbc8f';
        assert.strictEqual((await makeEngine(world).discover()).length, 1);
    });

    test('a Ceedling that will not run is a load error about running it, not about its version', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling version/.test(command) ? { error: true, stderr: 'ceedling: command not found' } : undefined);
        await assert.rejects(makeEngine(world).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && /ceedling version/.test(e.message) && /shellPath/.test(e.message) && !/0\.0\.0/.test(e.message));
    });

    test('a failed dumpconfig is a load error naming the project and the settings to check', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /dumpconfig/.test(command) ? { error: true, stderr: 'bad mixin' } : undefined);
        await assert.rejects(makeEngine(world).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && /default/.test(e.message) && /shellPath/.test(e.message) && /mixins/.test(e.message));
    });

    // The controller patches its own tree, and the engine its own, so neither sees the other's edits.
    test("discovery hands out copies of its trees", async () => {
        const world = new FakeCeedling();
        const { engine, projects } = await discovered(world);
        projects[0].files.length = 0;
        world.write(`${WS}/test/test_calc.c`, 'void test_saved(void) {}\n');
        assert.ok(await engine.rediscoverFile('default', 'test/test_calc.c'), 'the engine still has the file');
        assert.deepStrictEqual(projects[0].files, []);
    });

    test('a resolved config without the report plugin is a load error', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = ':plugins:\n  :enabled: []\n';
        await assert.rejects(makeEngine(world).discover(), (e: unknown) => e instanceof CeedlingLoadError && /report_tests_log_factory/.test(e.message));
    });

    test('a non-default report filename warns once, across discoveries', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig += ':report_tests_log_factory:\n  :cppunit:\n    :filename: custom.xml\n';
        const logs: LogCall[] = [];
        const engine = makeEngine(world, { logs });
        await engine.discover();
        await engine.discover();
        const warnings = logs.filter((l) => l.level === 'showWarning');
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0].message, /custom\.xml/);
    });

    test('parameterized cases follow the resolved :use_param_tests:', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = ':plugins:\n  :enabled:\n    - report_tests_log_factory\n';
        const { file } = await discovered(world);
        assert.deepStrictEqual(file.functions.map((f) => f.cases.length), [0, 0, 0]);
    });

    test('pretty labels are on by default and can be turned off', async () => {
        const pretty = (await discovered(new FakeCeedling())).file;
        assert.strictEqual(pretty.label, 'calc');
        assert.strictEqual(pretty.functions[0].label, 'add');
        const plain = (await discovered(new FakeCeedling(), { settings: { prettyTestLabel: false, prettyTestFileLabel: false } })).file;
        assert.strictEqual(plain.label, 'test/test_calc.c');
        assert.strictEqual(plain.functions[0].label, 'test_add');
    });

    test('a test file nested under its folders drops its path from its label', async () => {
        const nested = (await discovered(new FakeCeedling(), { settings: { prettyTestFileLabel: false, testFileHierarchy: true } })).file;
        assert.strictEqual(nested.label, 'test_calc.c');
        const pretty = (await discovered(new FakeCeedling(), { settings: { testFileHierarchy: true } })).file;
        assert.strictEqual(pretty.label, 'calc');
    });

    test('a nested test file keeps its short label when an edit reparses it', async () => {
        const { engine } = await discovered(new FakeCeedling(), { settings: { prettyTestFileLabel: false, testFileHierarchy: true } });
        assert.strictEqual((await engine.rediscoverFile('default', 'test/test_calc.c', 'void test_only(void) {}\n'))?.label, 'test_calc.c');
    });

    // The hierarchy has no folder for a file outside the project, so its label keeps its path.
    test('a test file outside the project keeps its path in the hierarchy', async () => {
        const world = new FakeCeedling();
        world.testFiles = ['../shared/test/test_shared.c'];
        world.write('/shared/test/test_shared.c', 'void test_one(void) {}\n');
        const { file } = await discovered(world, { settings: { prettyTestFileLabel: false, testFileHierarchy: true } });
        assert.strictEqual(file.label, '../shared/test/test_shared.c');
    });

    // A name changes only the label. The key still scopes the ids.
    test("a project is labeled by its settings name, else Ceedling's :project ↳ :name, else its key", async () => {
        const unnamed = await discovered(new FakeCeedling());
        assert.deepStrictEqual(unnamed.projects.map((p) => [p.projectKey, p.label, p.name]), [['default', 'default', undefined]]);
        const world = new FakeCeedling();
        world.resolvedConfig += ':project:\n  :name: Q-36 Space Modulator\n';
        const named = await discovered(world);
        assert.deepStrictEqual(named.projects.map((p) => [p.projectKey, p.label, p.name]), [['default', 'Q-36 Space Modulator', 'Q-36 Space Modulator']]);
        assert.strictEqual(named.file.id, 'test/test_calc.c');
        const both = await discovered(world, { settings: { projects: [{ path: '.', name: 'Firmware' }] } });
        assert.deepStrictEqual(both.projects.map((p) => [p.projectKey, p.label, p.name]), [['Firmware', 'Firmware', 'Firmware']]);
    });

    test('a test file listed by an absolute path inside the project drops its path in the hierarchy', async () => {
        const world = new FakeCeedling();
        world.testFiles = [`${WS}/test/test_calc.c`];
        const { file } = await discovered(world, { settings: { prettyTestFileLabel: false, testFileHierarchy: true } });
        assert.strictEqual(file.label, 'test_calc.c');
    });

    test("each project's configured mixins are passed lowest to highest, before the bundled mixin", async () => {
        const world = new FakeCeedling();
        await discovered(world, { settings: { projects: [{ path: '.', debugLaunchConfig: 'dbg', mixins: ['gcc', 'cov.yml'] }] } });
        assert.match(world.commands[2].command, new RegExp(`--project project.yml --mixin gcc --mixin cov.yml --mixin ${BUNDLED_MIXIN}$`));
    });

    test('an unreadable test file is skipped with a warning', async () => {
        const world = new FakeCeedling();
        world.testFiles = ['test/test_calc.c', 'test/test_missing.c'];
        const logs: LogCall[] = [];
        const { projects } = await discovered(world, { logs });
        assert.deepStrictEqual(projects[0].files.map((f) => f.id), ['test/test_calc.c']);
        assert.ok(logs.some((l) => l.level === 'warn' && /test_missing/.test(l.message)));
    });

    test('a project with a copy of the same Ceedling in vendor/ceedling loads', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, versionFixture('version-vendored-stdout.txt'));
        const logs: LogCall[] = [];
        const { file } = await discovered(world, { logs });
        assert.strictEqual(file.id, 'test/test_calc.c');
        assert.deepStrictEqual(logs.filter((l) => l.level === 'warn'), []);
    });

    // A 1.1.10 application writes its configuration only to a file, whatever the launcher.
    test("from Ceedling 1.2.2, a project with another Ceedling in vendor/ceedling runs at that Ceedling's release", async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2-0a1b2c3', '1.1.10-85ec551'));
        const logs: LogCall[] = [];
        await discovered(world, { logs });
        assert.deepStrictEqual(world.commandsMatching(/^ceedling dumpconfig --stdout/), []);
        assert.strictEqual(world.commandsMatching(/^ceedling dumpconfig \S+\.yml/).length, 1);
        assert.deepStrictEqual(logs.filter((l) => l.level === 'warn'), []);
    });

    // From 1.2.2 `ceedling version` reads the project file and takes mixins, so a selection made in
    // an alternate project file or a mixin shows. Older launchers reject both options.
    test("from Ceedling 1.2.2, the version check is given a project's mixins, and reports what they select", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        world.handlers.push((command) => /^ceedling version --project/.test(command) ? { stdout: launching('1.2.2', '1.1.10-85ec551') } : undefined);
        await discovered(world, { settings: { projects: [{ path: '.', debugLaunchConfig: 'dbg', mixins: ['mixins/which.yml'] }] } });
        assert.deepStrictEqual(world.commandsMatching(/^ceedling version/), ['ceedling version', `ceedling version --project project.yml --mixin mixins/which.yml --mixin ${BUNDLED_MIXIN}`]);
        assert.strictEqual(world.commandsMatching(/^ceedling dumpconfig \S+\.yml/).length, 1, "1.1.10's dumpconfig writes a file");
    });

    test('before Ceedling 1.2.2, the version check is never given project arguments', async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        await discovered(world, { settings: { projects: [{ path: '.', debugLaunchConfig: 'dbg', mixins: ['mixins/which.yml'] }] } });
        assert.deepStrictEqual(world.commandsMatching(/^ceedling version/), ['ceedling version']);
    });

    // A bare check reads whichever default project file Ceedling prefers, or CEEDLING_PROJECT_FILE.
    test("from Ceedling 1.2.2, every project checks its version again with its own project file", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        await discovered(world);
        assert.deepStrictEqual(world.commandsMatching(/^ceedling version/), ['ceedling version', `ceedling version ${PROJECT_ARGS}`]);
    });

    // The launcher, not the application it hands off to, decides which options `version` takes.
    test('a launcher before 1.2.2 running a newer application is never given project arguments', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.1-47d2c5e', '1.2.2-0a1b2c3'));
        await discovered(world, { settings: { projects: [{ path: '.', debugLaunchConfig: 'dbg', mixins: ['mixins/which.yml'] }] } });
        assert.deepStrictEqual(world.commandsMatching(/^ceedling version/), ['ceedling version']);
    });

    // A launcher handing off finds the project file, but the installation it hands to looks again
    // in its own process, so that installation's release decides. The projectfiles validation
    // suite shows it for WHICH_CEEDLING.
    test('a 1.2.2 launcher handing off to 1.1.10 still finds no lone ceedling.yml', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2', '1.1.10'));
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        await assert.rejects(makeEngine(world).discover(), (e: unknown) => e instanceof CeedlingLoadError && /Only ceedling\.yml exists/.test(e.message));
    });

    test('a 1.2.2 launcher handing off to 1.1.10 loads project.yml beside ceedling.yml', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2', '1.1.10'));
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        assert.strictEqual((await discovered(world)).projects.length, 1);
    });

    // A launcher before 1.2.2 reports its own release for another build, so the release is a
    // guess. The project then loads through --project, as before either check existed.
    test('with a guessed release, a lone ceedling.yml loads', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.1.10-85ec551', '1.1.10-13a540f'));
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        assert.strictEqual((await discovered(world)).projects.length, 1);
    });

    test('with a guessed release, project.yml beside ceedling.yml loads', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.1-47d2c5e', '1.2.1-13a540f'));
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        assert.strictEqual((await discovered(world)).projects.length, 1);
    });

    // From 1.2.2 `ceedling version` loads the configuration, so a missing mixin or a bad
    // :which_ceedling: path stops it. That is the project's problem, not a missing Ceedling.
    test("from Ceedling 1.2.2, a version check stopped by a project's configuration is that project's load error alone", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        world.handlers.push((command, cwd) => /^ceedling version --project/.test(command) && cwd.endsWith('/a')
            ? { error: true, stderr: 'EXCEPTION: Configured Ceedling launch path /opt/nowhere/ does not exist\n' } : undefined);
        const settings = { projects: [{ path: 'a', debugLaunchConfig: 'dbg' }, { path: 'b', debugLaunchConfig: 'dbg' }] };
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
        }
        world.handlers.push((command, cwd) => /^ceedling dumpconfig/.test(command) && cwd.endsWith('/b') ? { error: true, stderr: 'EXCEPTION: bad b\n' } : undefined);
        await assert.rejects(makeEngine(world, { settings }).discover(), (e: unknown) => e instanceof CeedlingLoadError &&
            /project 'a'/.test(e.message) && e.message.includes('EXCEPTION: Configured Ceedling launch path /opt/nowhere/ does not exist') &&
            !/installed/.test(e.message) && e.message.includes('EXCEPTION: bad b'));
    });

    // Before 1.2.2 a launcher reports another installation as its own release, with that
    // installation's commit (Ceedling#1365), so the application's release is unknown.
    test("before Ceedling 1.2.2, a project with another build in vendor/ceedling runs at the launcher's release, with a warning", async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, versionFixture('version-vendored-1.2.0-stdout.txt'));
        const logs: LogCall[] = [];
        await discovered(world, { logs });
        assert.strictEqual(world.commandsMatching(/^ceedling dumpconfig --stdout/).length, 1);
        const warnings = logs.filter((l) => l.level === 'warn').map((l) => l.message);
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0], /'default' runs Ceedling 1\.2\.1-13a540f.*can't tell its release.*1\.2\.1.*Ceedling 1\.2\.2/s);
    });

    test('dumpconfig output that is not YAML is a load error, with the parse error logged', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = ':plugins: [unclosed\n';
        const logs: LogCall[] = [];
        await assert.rejects(makeEngine(world, { logs }).discover(), (e: unknown) => e instanceof CeedlingLoadError && /dumpconfig/.test(e.message));
        assert.ok(logs.some((l) => l.level === 'error' && /could not parse dumpconfig output/.test(l.message)));
    });

    test('a failed test listing is a load error naming the project and the settings to check, with the failure logged', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling files:test/.test(command) ? { error: true, stderr: 'boom' } : undefined);
        const logs: LogCall[] = [];
        await assert.rejects(makeEngine(world, { logs }).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && /'default'/.test(e.message) && /files:test/.test(e.message) && /shellPath/.test(e.message));
        assert.ok(logs.some((l) => l.level === 'error' && /files:test/.test(l.message)));
    });

    test('a failed test listing keeps the last good projects for runs and watchers', async () => {
        const world = new FakeCeedling();
        const { engine } = await discovered(world);
        world.handlers.push((command) => /^ceedling files:test/.test(command) ? { error: true } : undefined);
        await assert.rejects(engine.discover(), CeedlingLoadError);
        assert.deepStrictEqual(engine.testFileAt(`${WS}/test/test_calc.c`), { projectKey: 'default', fileId: 'test/test_calc.c' });
    });

    test('every project whose listing failed is named, in settings order', async () => {
        const world = new FakeCeedling();
        for (const dir of ['a', 'b', 'c']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
        }
        world.handlers.push((command, cwd) => /^ceedling files:test/.test(command) && cwd !== `${WS}/b` ? { error: true } : undefined);
        const settings = { projects: ['a', 'b', 'c'].map((dir) => ({ path: dir, debugLaunchConfig: 'dbg' })) };
        await assert.rejects(makeEngine(world, { settings }).discover(), (e: unknown) => e instanceof CeedlingLoadError &&
            /'a'[\s\S]*'c'/.test(e.message) && !/'b'/.test(e.message));
    });

    test("a test file's discovery warnings are logged, naming the file", async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/test/test_calc.c`, 'TEST_RANGE([0, 2, 0])\nvoid test_z(int x) {}\n');
        const logs: LogCall[] = [];
        await discovered(world, { logs });
        assert.ok(logs.some((l) => l.level === 'warn' && /test\/test_calc\.c/.test(l.message) && /zero step/.test(l.message)));
    });

    // Ceedling's :test_file_prefix is a literal string, unlike :test_runner ↳ :test_prefix.
    test('a test file prefix with pattern characters labels files as written', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig += ':project:\n  :test_file_prefix: "test_("\n';
        world.testFiles = ['test/test_(calc.c'];
        world.write(`${WS}/test/test_(calc.c`, 'void test_add(void) {}\n');
        const logs: LogCall[] = [];
        const { file } = await discovered(world, { logs });
        assert.strictEqual(file.label, 'calc');
        assert.strictEqual(file.functions[0].label, 'add');
        assert.ok(!logs.some((l) => /Pretty labels are unavailable/.test(l.message)));
    });

    // Ceedling reads :test_runner ↳ :test_prefix as a pattern, so a broken one finds no tests.
    test('a test function prefix that is not a valid pattern skips each file, with warnings', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig += ':test_runner:\n  :test_prefix: "test("\n';
        const logs: LogCall[] = [];
        const { file } = await discovered(world, { logs });
        assert.strictEqual(file, undefined);
        assert.ok(logs.some((l) => l.level === 'warn' && /Pretty labels are unavailable/.test(l.message)));
        assert.ok(logs.some((l) => l.level === 'warn' && /skipping '\/ws\/test\/test_calc\.c'/.test(l.message)));
    });

    test('the project file is watched even when discovery fails', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = ':plugins:\n  :enabled: []\n';
        const engine = makeEngine(world);
        await assert.rejects(engine.discover());
        assert.ok((await engine.configurationFiles()).includes(`${WS}/project.yml`));
    });

    // A failed rediscovery must not leave runs without their --project/--mixin flags and cwd.
    test('a failed rediscovery keeps the last good projects for runs', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.version = '0.1.0';
        await assert.rejects(engine.discover());
        await engine.runFile('default', file, recordingReporter(), token());
        const run = world.commands[world.commands.length - 1];
        assert.strictEqual(run.command, `ceedling test:test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`);
        assert.strictEqual(run.cwd, WS);
    });
});

// Ceedling 1.2.0 added `dumpconfig --stdout`, path-qualified `test:` tasks, delta builds, and
// ceedling.yml. The suites above simulate 1.2.0. This one pins the behavior before it.
suite('CeedlingEngine with Ceedling before 1.2.0', () => {
    test('dumpconfig writes a temporary file, which is removed', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10-85ec551';
        await discovered(world);
        assert.match(world.commands[1].command, new RegExp(`^ceedling dumpconfig /tmp/\\S+\\.yml ${PROJECT_ARGS}$`));
        assert.ok(![...world.files.keys()].some((f) => f.startsWith('/tmp/')));
    });

    // Ceedling's own exception says what went wrong, e.g. that it can't run a selected installation.
    test("a failed dumpconfig's load error quotes Ceedling's exception", async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling dumpconfig/.test(command)
            ? { error: true, stderr: "🧨 EXCEPTION: undefined method `cp_r_with_retry' for an instance of FileWrapper\n" } : undefined);
        await assert.rejects(makeEngine(world).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && e.message.includes("EXCEPTION: undefined method `cp_r_with_retry' for an instance of FileWrapper"));
    });

    test("a failed test listing's load error quotes Ceedling's exception", async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling files:test/.test(command) ? { error: true, stdout: "EXCEPTION: Failed to construct 'rake_wrapper'\n" } : undefined);
        await assert.rejects(makeEngine(world).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && e.message.includes("EXCEPTION: Failed to construct 'rake_wrapper'"));
    });

    test("a failed dumpconfig leaves no temporary file, even one Ceedling wrote", async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.handlers.push((command) => {
            const dump = /^ceedling dumpconfig (\S+)/.exec(command);
            return dump ? { error: true, writes: { [dump[1]]: 'partial' } } : undefined;
        });
        await assert.rejects(makeEngine(world).discover(), CeedlingLoadError);
        assert.deepStrictEqual([...world.files.keys()].filter((f) => f.includes('ceedling-dumpconfig')), []);
    });

    test('a failed dumpconfig is a load error, logged', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.handlers.push((command) => /^ceedling dumpconfig/.test(command) ? { error: true } : undefined);
        const logs: LogCall[] = [];
        await assert.rejects(makeEngine(world, { logs }).discover(), CeedlingLoadError);
        assert.ok(logs.some((l) => l.level === 'error' && /'ceedling dumpconfig' failed/.test(l.message)));
    });

    test('a dumpconfig that writes no file is a load error, logged', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.handlers.push((command) => /^ceedling dumpconfig/.test(command) ? {} : undefined);
        const logs: LogCall[] = [];
        await assert.rejects(makeEngine(world, { logs }).discover(), CeedlingLoadError);
        assert.ok(logs.some((l) => l.level === 'error' && /could not read dumpconfig output/.test(l.message)));
    });

    test("a temporary file that can't be removed doesn't fail discovery", async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.handlers.push((command) => {
            const dump = /^ceedling dumpconfig (\S+)/.exec(command);
            if (dump) world.undeletable.add(dump[1]);
            return undefined;
        });
        assert.strictEqual((await makeEngine(world).discover()).length, 1);
    });

    test("test tasks name the file alone and don't force a rerun", async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        const { engine, file } = await discovered(world);
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token());
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [`ceedling test:test_calc.c --test-case=test_add ${PROJECT_ARGS}`]);
    });

    test('a folder with both project files uses project.yml without complaint', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        const { projects } = await discovered(world);
        assert.strictEqual(projects.length, 1);
        assert.match(world.commands[2].command, /--project project\.yml/);
    });

    // Ceedling before 1.2.0 looks only for project.yml, so it wouldn't find this project itself.
    test('a folder holding only ceedling.yml is a load error naming the fixes', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        await assert.rejects(makeEngine(world).discover(), (e: unknown) => e instanceof CeedlingLoadError
            && /Only ceedling\.yml exists/.test(e.message) && /Ceedling 1\.2\.0 or later/.test(e.message)
            && /project\.yml/.test(e.message) && /ceedlingExplorer\.projects\[\]\.path/.test(e.message));
    });

    // The path already names ci.yml, so naming ceedling.yml there instead would drop it.
    test('a lone ceedling.yml beside a configured yml is a load error that leaves the path alone', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        world.write(`${WS}/ci.yml`, ':project: {}\n');
        await assert.rejects(makeEngine(world, { settings: { projects: [{ path: 'ci.yml' }] } }).discover(), (e: unknown) => e instanceof CeedlingLoadError
            && /Only ceedling\.yml exists/.test(e.message) && /Rename it project\.yml or use Ceedling 1\.2\.0 or later/.test(e.message));
    });

    // Ceedling of any version loads the project file --project names.
    test('a ceedling.yml named in a project path loads', async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        const { projects } = await discovered(world, { settings: { projects: [{ path: 'ceedling.yml' }] } });
        assert.strictEqual(projects.length, 1);
        assert.match(world.commands[2].command, /--project ceedling\.yml/);
    });
});

suite('CeedlingEngine with Ceedling 1.2.0', () => {
    test('dumpconfig output is read from stdout, past any leading log lines', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /dumpconfig --stdout/.test(command) ? { stdout: `WARNING: something\n---\n${world.resolvedConfig}` } : undefined);
        assert.strictEqual((await makeEngine(world).discover()).length, 1);
        assert.ok(![...world.files.keys()].some((f) => f.startsWith('/tmp/')));
    });

    test('a folder holding only ceedling.yml is a project using it', async () => {
        const world = new FakeCeedling();
        world.files.delete(`${WS}/project.yml`);
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        const { engine, projects } = await discovered(world);
        assert.strictEqual(projects.length, 1);
        assert.match(world.commands[2].command, new RegExp(`--project ceedling\\.yml --mixin ${BUNDLED_MIXIN}$`));
        assert.ok((await engine.configurationFiles()).includes(`${WS}/ceedling.yml`));
    });

    // Ceedling itself refuses this ambiguity, but only when no --project names the file.
    test('a folder holding both project files is a load error naming both', async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/ceedling.yml`, ':project: {}\n');
        await assert.rejects(makeEngine(world).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && /project\.yml/.test(e.message) && /ceedling\.yml/.test(e.message));
    });

    test('an alternate project file and either base are watched', async () => {
        const world = new FakeCeedling();
        world.directories.add(`${WS}/fw`);
        world.write(`${WS}/fw/project.yml`, ':project: {}\n');
        world.write(`${WS}/fw/ci.yml`, ':project: {}\n');
        const engine = makeEngine(world, { settings: { projects: [{ path: 'fw/ci.yml', debugLaunchConfig: 'dbg' }] } });
        assert.deepStrictEqual((await engine.configurationFiles()).sort(), [`${WS}/fw/ceedling.yml`, `${WS}/fw/ci.yml`, `${WS}/fw/project.yml`, `${WS}/fw/vendor/ceedling/lib/version.rb`]);
    });

    // 1.2.0 nests each executable under its test file's directory, relative to the test path.
    test("a nested test file's executable is found under its directory", async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:paths:\n  :test:\n    - "+:test/**"\n${world.resolvedConfig}`;
        world.testFiles = ['test/unit/test_calc.c'];
        world.write(`${WS}/test/unit/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? {
            writes: {
                ...world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add'] })),
                [`${WS}/build/test/out/unit/test_calc/test_calc.out`]: 'ELF',
            },
        } : undefined);
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, recordingReporter(), token())), 'unit/test_calc/test_calc.out');
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [`ceedling test:test/unit/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
    });

    // The longest test path holding a file decides its build directory, not which build is newest.
    test("a test file's executable follows its own test path, even beside a newer same-named one", async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:paths:\n  :test:\n    - "+:test/unit/**"\n    - "+:extra/**"\n${world.resolvedConfig}`;
        world.testFiles = ['test/unit/test_calc.c', 'extra/unit/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? {
            writes: {
                ...world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add'] })),
                [`${WS}/build/test/out/test_calc/test_calc.out`]: 'ELF',
                [`${WS}/build/test/out/unit/test_calc/test_calc.out`]: 'ELF, written last',
            },
        } : undefined);
        const file = projects[0].files.find((f) => f.id === 'test/unit/test_calc.c')!;
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, recordingReporter(), token())), 'test_calc/test_calc.out');
    });

    test("before Ceedling 1.2.0, a nested test file's executable builds under its bare name", async () => {
        const world = new FakeCeedling();
        world.version = '1.1.10';
        world.resolvedConfig = `:paths:\n  :test:\n    - "+:test/**"\n${world.resolvedConfig}`;
        world.testFiles = ['test/unit/test_calc.c'];
        world.write(`${WS}/test/unit/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { writes: world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add'] })) } : undefined);
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, recordingReporter(), token())), 'test_calc/test_calc.out');
    });

    // A debug build of test/unit/test_calc.c under `+:test/**`, writing the executables `built`.
    // `misreported` runs it behind a launcher before 1.2.2 that reports 1.2.1 for another build, so
    // its release isn't exact. `namesake` adds test/test_calc.c, which builds as test_calc in 1.2.1.
    type DebugBuildOptions = { logs?: LogCall[], misreported?: boolean, namesake?: boolean, selects?: string };
    async function debugBuild(world: FakeCeedling, built: string[], options: DebugBuildOptions = {}): Promise<string | undefined> {
        return (await debugBuildResult(world, built, options))?.subpath;
    }
    async function debugBuildResult(world: FakeCeedling, built: string[], options: DebugBuildOptions = {}): Promise<DebugExecutable | undefined> {
        if (options.misreported) runsAnotherCeedling(world, launching('1.2.1-47d2c5e', '1.2.1-13a540f'));
        const selecting = options.selects === undefined ? '' : `:project:\n  :which_ceedling: ${options.selects}\n`;
        world.resolvedConfig = `${selecting}:paths:\n  :test:\n    - "+:test/**"\n${world.resolvedConfig}`;
        world.testFiles = options.namesake ? ['test/test_calc.c', 'test/unit/test_calc.c'] : ['test/unit/test_calc.c'];
        world.write(`${WS}/test/unit/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { logs: options.logs });
        world.handlers.push((command) => /^ceedling test:/.test(command) ? {
            writes: {
                ...world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add'] })),
                ...Object.fromEntries(built.map((executable) => [`${WS}/build/test/out/${executable}`, 'ELF'])),
            },
        } : undefined);
        return engine.compileForDebug('default', projects[0].files.find((f) => f.id === 'test/unit/test_calc.c')!, recordingReporter(), token());
    }
    const OWN_121 = 'unit/test_calc/test_calc.out', OWN_122 = 'test/unit/test_calc/test_calc.out', OWN_123 = 'test/unit/test_calc/_t_/test_calc.out';

    // 1.2.2 names a test by its path from the project root, test root and all.
    test("from Ceedling 1.2.2, a test file's executable is found under its path from the project root", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        assert.strictEqual(await debugBuild(world, [OWN_122]), OWN_122);
    });

    // 1.2.3 builds each test in a directory of its own, its name closed by `_t_`.
    test("from Ceedling 1.2.3, a test file's executable is found in its own directory", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.3';
        assert.strictEqual(await debugBuild(world, [OWN_123]), OWN_123);
    });

    // As reported in #45: dumpconfig lists the extension, and 1.2.3 adds `_t_`.
    test("from Ceedling 1.2.3, a test file's executable takes the project's own extension", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.3';
        world.resolvedConfig = `:extension:\n  :executable:\n  - ".elf"\n${world.resolvedConfig}`;
        assert.strictEqual(await debugBuild(world, ['test/unit/test_calc/_t_/test_calc.elf']), 'test/unit/test_calc/_t_/test_calc.elf');
    });

    test('with a misreported release, an executable the build wrote in 1.2.3\'s layout is found there', async () => {
        const world = new FakeCeedling();
        assert.strictEqual(await debugBuild(world, [OWN_123], { misreported: true }), OWN_123);
    });

    // Ceedling escapes a marker-named segment in the build directory alone. The executable takes
    // the test file's own name, as its form_test_executable_filepath gives it.
    test("from Ceedling 1.2.2, a marker-named test file's executable keeps the file's own name", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        world.testFiles = ['test/_up_.c'];
        world.write(`${WS}/test/_up_.c`, 'void test_add(void) {}\n');
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/_up_.c::test_add'] })), [`${WS}/build/test/out/test/__up_/_up_.out`]: 'ELF' } }
            : undefined);
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, recordingReporter(), token())), 'test/__up_/_up_.out');
    });

    // A release known exactly says where its build goes, and another layout's path may be another test's.
    test('a release known exactly finds its executable in its own layout alone', async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const logs: LogCall[] = [];
        assert.strictEqual(await debugBuild(world, [OWN_122], { logs }), OWN_121);
        assert.ok(logs.some((l) => l.level === 'warn' && /no built executable/.test(l.message)));
    });

    // A launcher before 1.2.2 reports its own release for another build (Ceedling#1365), so that
    // build may be a 1.2.2 laying its executable out from the project root.
    test("with a misreported release, an executable the build wrote in another layout is found there, with a note in the log", async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/build/test/out/${OWN_121}`, 'ELF, an older build');
        const logs: LogCall[] = [];
        assert.strictEqual(await debugBuild(world, [OWN_122], { logs, misreported: true }), OWN_122);
        assert.ok(logs.some((l) => l.level === 'warn' && l.message.includes(OWN_122)), 'the other layout is logged');
    });

    // Before 1.2.2 `ceedling version` never reads :which_ceedling:, so it reports the launcher's own release.
    test('a release the version check reported for another selected installation counts as misreported', async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        assert.strictEqual(await debugBuild(world, [OWN_122], { selects: 'tools/ceedling' }), OWN_122);
    });

    // From 1.2.2 the version check reads :which_ceedling:, so it reports the installation selected.
    test('from Ceedling 1.2.2, a release the version check reported for a selected installation is known', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2', '1.2.1-47d2c5e'));
        assert.strictEqual(await debugBuild(world, [OWN_122], { selects: 'tools/ceedling' }), OWN_121);
    });

    test('with a misreported release, an executable the build rewrote in its own layout is found there, with no note', async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/build/test/out/${OWN_122}`, 'ELF, an older build');
        world.write(`${WS}/build/test/out/${OWN_121}`, 'ELF');
        const logs: LogCall[] = [];
        assert.strictEqual(await debugBuild(world, [OWN_121], { logs, misreported: true }), OWN_121);
        assert.deepStrictEqual(logs.filter((l) => l.level === 'warn' && l.message.startsWith('executableSubpath')), []);
    });

    // A delta build leaves an up-to-date executable as it was, so none is new. The newest is the
    // build's, and an older layout's copy predates it.
    test('with a misreported release and no executable written, the newest that exists is found', async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/build/test/out/${OWN_121}`, 'ELF, an older layout');
        world.write(`${WS}/build/test/out/${OWN_122}`, 'ELF');
        assert.strictEqual(await debugBuild(world, [], { misreported: true }), OWN_122);
    });

    // In 1.2.1's flat layout, test/unit/test_calc.c would build as test_calc, test/test_calc.c's own name.
    test("with a misreported release, a same-named test's executable is never found instead", async () => {
        const world = new FakeCeedling();
        world.write(`${WS}/test/test_calc.c`, 'void test_add(void) {}\n');
        assert.strictEqual(await debugBuild(world, ['test_calc/test_calc.out'], { misreported: true, namesake: true }), OWN_121);
    });

    test("with no executable anywhere, the path is the release's own, the miss is logged, and its whole path returned", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        const logs: LogCall[] = [];
        assert.deepStrictEqual(await debugBuildResult(world, [], { logs }), { subpath: OWN_122, absPath: `${WS}/build/test/out/${OWN_122}`, missing: true });
        assert.ok(logs.some((l) => l.level === 'warn' && /no built executable/.test(l.message)));
    });

    test('with the executable built, nothing is missing', async () => {
        const world = new FakeCeedling();
        world.version = '1.2.3';
        assert.deepStrictEqual(await debugBuildResult(world, [OWN_123]), { subpath: OWN_123, absPath: `${WS}/build/test/out/${OWN_123}`, missing: false });
    });
});

suite('CeedlingEngine runs', () => {
    test('a file run reports each result, failures with their line and the run transcript', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? {
            stdout: 'TRANSCRIPT',
            writes: world.reportWrite(cppunit({
                passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_p(1)', 'test/test_calc.c::test_p(2)'],
                failed: [{ name: 'test/test_calc.c::test_sub', message: 'Expected 1 Was 2', line: 5 }],
            })),
        } : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        assert.deepStrictEqual(reporter.of('started').map((c) => c[1]), [
            'test/test_calc.c', 'test/test_calc.c::test_add', 'test/test_calc.c::test_sub', 'test/test_calc.c::test_p',
            'test/test_calc.c::test_p(1)', 'test/test_calc.c::test_p(2)',
        ]);
        assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), ['test/test_calc.c::test_add', 'test/test_calc.c::test_p(1)', 'test/test_calc.c::test_p(2)']);
        const [failed] = reporter.of('failed');
        assert.strictEqual(failed[1], 'test/test_calc.c::test_sub');
        assert.match(String(failed[2]), /^Expected 1 Was 2\n\nstdout:\nTRANSCRIPT/);
        assert.strictEqual(failed[3], 4);
    });

    test('a test Ceedling did not report is errored, not left to end as skipped', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_p(1)', 'test/test_calc.c::test_p(2)'] })) }
            : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        const errored = reporter.of('errored');
        assert.deepStrictEqual(errored.map((c) => c[1]), ['test/test_calc.c::test_sub']);
        assert.match(String(errored[0][2]), /reported no result/);
    });

    test('an ignored test is skipped', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'], ignored: ['test/test_calc.c::test_sub'] })) }
            : undefined);
        const reporter = recordingReporter();
        await engine.runFunction('default', file, file.functions[1], reporter, token());
        assert.deepStrictEqual(reporter.of('skipped').map((c) => c[1]), ['test/test_calc.c::test_sub']);
    });

    test('results matching no discovered test are logged', async () => {
        const world = new FakeCeedling();
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { logs });
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_gone'] })) }
            : undefined);
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token());
        assert.ok(logs.some((l) => l.level === 'warn' && /test_gone/.test(l.message)));
    });

    test('a failure without a location still reports, without a line', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: world.reportWrite(cppunit({ failed: [{ name: 'test/test_calc.c::test_add', message: 'crashed' }] })) }
            : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        assert.strictEqual(reporter.of('failed')[0][3], undefined);
    });

    test('with no report, every id errors with the most severe diagnostic leading', async () => {
        const world = new FakeCeedling();
        const problems = new FakeProblemMatcher();
        problems.matches = [diagnostic('/ws/a.h', 2, 'warning', 'a warning'), diagnostic('/ws/test/test_calc.c', 7, 'error', 'the error')];
        const { engine, file } = await discovered(world, { problems });
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true, stderr: 'build failed' } : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        const errored = reporter.of('errored');
        assert.strictEqual(errored.length, 6);
        assert.match(String(errored[0][2]), /^the error\n\nstderr:\nbuild failed/);
        assert.deepStrictEqual(errored[0][3], { file: '/ws/test/test_calc.c', line: 7 });
    });

    // The Testing view shows a message's first line. Without this, that line reads "stdout:".
    const STOPPED = 'Building...\n🧨 EXCEPTION: Ambiguous file reference \'test_calc.c\' found.\n🌱 Ceedling could not complete operations because of errors\n';

    test("with no report and no diagnostic, Ceedling's exception leads every id's message", async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true, stdout: 'OUT', stderr: STOPPED } : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        const errored = reporter.of('errored');
        assert.strictEqual(errored.length, 6);
        assert.ok(errored.every((call) => String(call[2]).startsWith("EXCEPTION: Ambiguous file reference 'test_calc.c' found.\n\nstdout:\nOUT\nstderr:\nBuilding...")));
        assert.strictEqual(errored[0][3], undefined);
    });

    test("with no report, the most severe diagnostic leads, then Ceedling's exception, then the transcript", async () => {
        const world = new FakeCeedling();
        const problems = new FakeProblemMatcher();
        problems.matches = [diagnostic('/ws/test/test_calc.c', 7, 'error', 'the error')];
        const { engine, file } = await discovered(world, { problems });
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true, stderr: STOPPED } : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        assert.match(String(reporter.of('errored')[0][2]), /^the error\n\nEXCEPTION: Ambiguous file reference 'test_calc.c' found\.\n\nstderr:\nBuilding/);
    });

    test("a debug build that stops leads its errors with Ceedling's exception", async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true, stderr: STOPPED } : undefined);
        const reporter = recordingReporter();
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, reporter, token())), undefined);
        assert.match(String(reporter.of('errored')[0][2]), /^EXCEPTION: Ambiguous file reference/);
    });

    // A report left over from an earlier run, in either artifacts directory, must not be read as this run's.
    test('stale test and gcov reports are deleted before a run', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const stale = cppunit({ passed: ['test/test_calc.c::test_add'] });
        world.write(`${WS}/build/artifacts/test/cppunit_tests_report.xml`, stale);
        world.write(`${WS}/build/artifacts/gcov/cppunit_tests_report.xml`, stale);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true } : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token());
        assert.deepStrictEqual(reporter.of('passed'), []);
        assert.strictEqual(reporter.of('errored').length, 6);
    });

    test("a stale report that can't be deleted is warned about, and the run goes on", async () => {
        const world = new FakeCeedling();
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { logs });
        const stale = `${WS}/build/artifacts/test/cppunit_tests_report.xml`;
        world.write(stale, cppunit({}));
        world.undeletable.add(stale);
        await engine.runFile('default', file, recordingReporter(), token());
        assert.ok(logs.some((l) => l.level === 'warn' && l.message.includes(stale)));
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 1);
    });

    test('a cancelled run marks its tests skipped, not errored', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const cancel = token();
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? new Promise<Reply>((resolve) => setImmediate(() => { cancel.fire(); resolve({ error: true }); }))
            : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, cancel);
        assert.deepStrictEqual(reporter.of('errored'), []);
        assert.deepStrictEqual(reporter.of('skipped').map((c) => c[1]), leafIds(file.functions));
        assert.strictEqual(world.killed.length, 1);
    });

    test('an already-cancelled run never starts Ceedling', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const before = world.commands.length;
        const cancel = token();
        cancel.fire();
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, cancel);
        assert.strictEqual(world.commands.length, before);
        assert.strictEqual(reporter.of('skipped').length, 4);
    });

    test('a function run narrows with --test-case', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] })) } : undefined);
        const reporter = recordingReporter();
        await engine.runFunction('default', file, file.functions[0], reporter, token());
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [`ceedling test:test/test_calc.c --test-case=test_add --force-test-rerun ${PROJECT_ARGS}`]);
        assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), ['test/test_calc.c::test_add']);
    });

    // Ceedling's filter is a substring match: test_add also selects test_add_more.
    test('a function run that also catches an unrelated test falls back to the whole file', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] })) }
            : undefined);
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token());
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [
            `ceedling test:test/test_calc.c --test-case=test_add --force-test-rerun ${PROJECT_ARGS}`,
            `ceedling test:test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`,
        ]);
    });

    test('a project run uses test:all', async () => {
        const world = new FakeCeedling();
        const { engine, projects } = await discovered(world);
        await engine.runProjectAll('default', projects[0].files, recordingReporter(), token());
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [`ceedling test:all --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test('every ${TEST_ID} in a configured argument is replaced', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world, { settings: { testCommandArgs: ['test:${TEST_ID}', 'gcov:${TEST_ID}/${TEST_ID}'] } });
        await engine.runFile('default', file, recordingReporter(), token());
        assert.deepStrictEqual(world.commandsMatching(/^ceedling test:/), [`ceedling test:test/test_calc.c gcov:test/test_calc.c/test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test('development mode adds debug verbosity as two arguments', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world, { developmentMode: true });
        await engine.runFile('default', file, recordingReporter(), token());
        assert.match(world.commandsMatching(/^ceedling test:/)[0], / --verbosity debug$/);
    });

    test("development mode logs a run's stdout and stderr", async () => {
        const world = new FakeCeedling();
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { logs, developmentMode: true });
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { stdout: 'OUT', stderr: 'ERR' } : undefined);
        await engine.runFile('default', file, recordingReporter(), token());
        assert.ok(logs.some((l) => l.level === 'debug' && /^stdout:\nOUT\nstderr:\nERR$/.test(l.message)));
    });

    test('runs wait for one another', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        let release!: () => void;
        world.handlers.push((command) => /^ceedling test:/.test(command) && world.commandsMatching(/^ceedling test:/).length === 1
            ? new Promise<Reply>((resolve) => { release = () => resolve({}); })
            : undefined);
        const first = engine.runFile('default', file, recordingReporter(), token());
        const second = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 1);
        release();
        await Promise.all([first, second]);
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 2);
    });
});

suite('CeedlingEngine diagnostics', () => {
    test("a file run replaces its own entry and drops the project entry's diagnostics in that file", async () => {
        const world = new FakeCeedling();
        const problems = new FakeProblemMatcher();
        const { engine, projects, file } = await discovered(world, { problems });
        problems.matches = [diagnostic('/ws/test/test_calc.c', 3, 'error', 'old'), diagnostic('/ws/src/other.c', 1, 'error', 'other')];
        await engine.runProjectAll('default', projects[0].files, recordingReporter(), token());
        problems.matches = [];
        await engine.runFile('default', file, recordingReporter(), token());
        assert.deepStrictEqual(problems.get('default')!.map((d) => d.message), ['other']);
        assert.deepStrictEqual(problems.get(fileDiagnosticsId('default', 'test/test_calc.c')), []);
    });

    // Discovery uppercases the drive letter, while a compiler may write it either way.
    test("on Windows, a file run drops the project entry's diagnostics in that file whatever their path's case", async () => {
        const world = new FakeCeedling();
        world.write('C:\\ws\\project.yml', ':project: {}\n');
        world.write('C:\\ws\\test\\test_calc.c', 'void test_add(void) {}\n');
        const problems = new FakeProblemMatcher();
        const engine = makeEngine(world, { folder: 'c:\\ws', platform: 'win32', problems });
        const [project] = await engine.discover();
        problems.matches = [diagnostic('c:\\WS\\test\\Test_Calc.c', 3, 'error', 'old'), diagnostic('C:\\ws\\src\\other.c', 1, 'error', 'other')];
        await engine.runProjectAll('default', project.files, recordingReporter(), token());
        problems.matches = [];
        await engine.runFile('default', project.files[0], recordingReporter(), token());
        assert.deepStrictEqual(problems.get('default')!.map((d) => d.message), ['other']);
    });

    // Project names come from settings, so one may be another's followed by `::`.
    test("a project run supersedes its own files' entries, never another project's", async () => {
        const world = new FakeCeedling();
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
            world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
        }
        const problems = new FakeProblemMatcher();
        const settings = { projects: [{ path: 'a', name: 'fw', debugLaunchConfig: 'dbg' }, { path: 'b', name: 'fw::sim', debugLaunchConfig: 'dbg' }] };
        const { engine, projects } = await discovered(world, { problems, settings });
        const [fw, sim] = projects;
        problems.matches = [diagnostic('/ws/b/src/calc.c', 1, 'error', 'sim')];
        await engine.runFile(sim.projectKey, sim.files[0], recordingReporter(), token());
        problems.matches = [];
        await engine.runProjectAll(fw.projectKey, fw.files, recordingReporter(), token());
        assert.deepStrictEqual(problems.get(fileDiagnosticsId('fw::sim', 'test/test_calc.c'))?.map((d) => d.message), ['sim']);
    });

    test("a project run replaces the project entry and supersedes its files' entries", async () => {
        const world = new FakeCeedling();
        const problems = new FakeProblemMatcher();
        const { engine, projects, file } = await discovered(world, { problems });
        problems.matches = [diagnostic('/ws/test/test_calc.c', 3, 'error', 'stale')];
        await engine.runFile('default', file, recordingReporter(), token());
        problems.matches = [];
        await engine.runProjectAll('default', projects[0].files, recordingReporter(), token());
        assert.deepStrictEqual(problems.ids(), ['default']);
    });

    test('discovery drops entries for files and projects that no longer exist', async () => {
        const world = new FakeCeedling();
        const problems = new FakeProblemMatcher();
        problems.set(fileDiagnosticsId('default', 'test/test_gone.c'), []);
        problems.set('old-project', []);
        problems.set(fileDiagnosticsId('default', 'test/test_calc.c'), []);
        await discovered(world, { problems });
        assert.deepStrictEqual(problems.ids(), [fileDiagnosticsId('default', 'test/test_calc.c')]);
    });
});

suite('CeedlingEngine.compileForDebug', () => {
    test("reports the build's real results and returns the executable's path", async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? { writes: world.reportWrite(cppunit({ failed: [{ name: 'test/test_calc.c::test_add', message: 'nope', line: 1 }] })) }
            : undefined);
        const reporter = recordingReporter();
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, reporter, token())), 'test_calc/test_calc.out');
        assert.deepStrictEqual(reporter.of('failed').map((c) => c[1]), ['test/test_calc.c::test_add']);
        assert.deepStrictEqual(reporter.of('passed'), []);
    });

    test('marks the file and each of its tests started before the build', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.compileForDebug('default', file, reporter, token());
        assert.deepStrictEqual(reporter.of('started').map((c) => c[1]), allIds(file));
    });

    test('a failed build errors every id and returns no executable', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { error: true } : undefined);
        const reporter = recordingReporter();
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, reporter, token())), undefined);
        assert.strictEqual(reporter.of('errored').length, 6);
        assert.deepStrictEqual(reporter.of('failed'), []);
    });

    test('a cancelled build marks its tests skipped and returns no executable', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const cancel = token();
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? new Promise<Reply>((resolve) => setImmediate(() => { cancel.fire(); resolve({ error: true }); }))
            : undefined);
        const reporter = recordingReporter();
        assert.strictEqual(await debugged(engine.compileForDebug('default', file, reporter, cancel)), undefined);
        assert.deepStrictEqual(reporter.of('skipped').map((c) => c[1]), leafIds(file.functions));
        assert.deepStrictEqual(reporter.of('errored'), []);
    });

    test('waits for a run in progress', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        let release!: () => void;
        world.handlers.push((command) => /^ceedling test:/.test(command) && world.commandsMatching(/^ceedling test:/).length === 1
            ? new Promise<Reply>((resolve) => { release = () => resolve({}); })
            : undefined);
        const run = engine.runFile('default', file, recordingReporter(), token());
        const debug = engine.compileForDebug('default', file, recordingReporter(), token());
        await settle();
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 1);
        release();
        await Promise.all([run, debug]);
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 2);
    });
});

suite('CeedlingEngine clean and clobber', () => {
    test('clean waits for a run in progress, then runs in each project', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        const clean = engine.clean();
        await settle();
        assert.deepStrictEqual(world.commandsMatching(/^ceedling clean/), []);
        build.release();
        await run;
        assert.strictEqual(await clean, true);
        assert.deepStrictEqual(world.commandsMatching(/^ceedling clean/), [`ceedling clean ${PROJECT_ARGS}`]);
    });

    // The user asked it to stop, so stopping is no failure to report.
    test('a cancelled clean is not a failure', async () => {
        const world = new FakeCeedling();
        const { engine } = await discovered(world);
        const cancel = token();
        world.handlers.push((command) => /^ceedling clean/.test(command)
            ? new Promise<Reply>((resolve) => setImmediate(() => { cancel.fire(); resolve({ error: true }); }))
            : undefined);
        assert.strictEqual(await engine.clean(cancel), true);
        assert.strictEqual(world.killed.length, 1);
    });

    test('clobber reports a failure', async () => {
        const world = new FakeCeedling();
        const { engine } = await discovered(world);
        world.handlers.push((command) => /^ceedling clobber/.test(command) ? { error: true } : undefined);
        assert.strictEqual(await engine.clobber(), false);
    });
});

suite('CeedlingEngine after a build layout upgrade', () => {
    // The first build after upgrading to Ceedling 1.2.2 from 1.2.0 or 1.2.1 logs this once per cache.
    const upgraded = fs.readFileSync(path.resolve(fixturesRoot, 'ceedling-1.2.2', 'test-upgrade-stdout.txt'), 'utf8');
    const passing = (world: FakeCeedling) => world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] }));

    test('a build that reports the upgrade offers a clobber once per project', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { stdout: `${upgraded}\n${upgraded}`, writes: passing(world) } : undefined);
        const upgrades: UpgradeNotice[] = [];
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { upgrades, logs });
        await engine.runFile('default', file, recordingReporter(), token());
        await engine.runFile('default', file, recordingReporter(), token());
        assert.deepStrictEqual(upgrades.map((u) => u.projectKey), ['default']);
        assert.match(upgrades[0].message, /'default'.*clobber/i);
        assert.ok(logs.some((l) => l.level === 'warn' && l.message === upgrades[0].message), 'the notice is logged too');
    });

    test('Ceedling\'s warning reaches the engine on either stream, and each project is offered its own', async () => {
        const world = new FakeCeedling();
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
            world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
        }
        world.handlers.push((command, cwd) => /^ceedling test:/.test(command)
            ? { [cwd.endsWith('/a') ? 'stdout' : 'stderr']: upgraded, writes: { [`${cwd}/build/artifacts/test/cppunit_tests_report.xml`]: cppunit({ passed: ['test/test_calc.c::test_add'] }) } }
            : undefined);
        const upgrades: UpgradeNotice[] = [];
        const { engine, projects } = await discovered(world, { upgrades, settings: { projects: ['a', 'b'].map((dir) => ({ path: dir, debugLaunchConfig: 'dbg' })) } });
        for (const project of projects) {
            // eslint-disable-next-line no-await-in-loop -- one project after the other, as a run plan does
            await engine.runProjectAll(project.projectKey, project.files, recordingReporter(), token());
        }
        assert.deepStrictEqual(upgrades.map((u) => u.projectKey), projects.map((p) => p.projectKey));
    });

    // Ceedling warns as the build starts and rewrites its cache even when stopped, so a later build won't warn.
    test('a cancelled build that warned still offers a clobber', async () => {
        const world = new FakeCeedling();
        const cancel = token();
        world.handlers.push((command) => /^ceedling test:/.test(command)
            ? new Promise<Reply>((resolve) => setImmediate(() => { cancel.fire(); resolve({ stdout: upgraded, error: true }); }))
            : undefined);
        const upgrades: UpgradeNotice[] = [];
        const { engine, file } = await discovered(world, { upgrades });
        await engine.runFile('default', file, recordingReporter(), cancel);
        assert.deepStrictEqual(upgrades.map((u) => u.projectKey), ['default']);
    });

    test('a build without the warning offers nothing', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { stdout: upgraded.replace(/^.*Dependency cache.*$/m, ''), writes: passing(world) } : undefined);
        const upgrades: UpgradeNotice[] = [];
        const { engine, file } = await discovered(world, { upgrades });
        await engine.runFile('default', file, recordingReporter(), token());
        assert.deepStrictEqual(upgrades, []);
    });

    // From 1.2.4 Ceedling also warns when only its release changed. No layout moved, so the notice
    // mentions neither one nor coverage, whose counters stayed in place.
    test('a build that reports only an earlier release offers a clobber too, without naming a layout', async () => {
        const released = fs.readFileSync(path.resolve(fixturesRoot, 'ceedling-1.2.4', 'test-upgrade-stdout.txt'), 'utf8');
        const world = coverageWorld();
        world.handlers.unshift((command) => /^ceedling test:/.test(command) ? { stdout: released, writes: passing(world) } : undefined);
        const upgrades: UpgradeNotice[] = [];
        const { engine, file } = await discovered(world, { upgrades });
        await engine.runFile('default', file, recordingReporter(), token());
        await engine.runFile('default', file, recordingReporter(), token());
        assert.deepStrictEqual(upgrades.map((u) => u.projectKey), ['default']);
        assert.match(upgrades[0].message, /earlier Ceedling.*'default'.*clobber/i);
        assert.doesNotMatch(upgrades[0].message, /layout|coverage/i);
    });

    // Coverage reports read every counter on disk, the old layout's too, unless counters reset first.
    test('the notice says what the old layout does to coverage', async () => {
        const noticeFor = async (world: FakeCeedling, settings: Record<string, unknown> = {}) => {
            world.handlers.unshift((command) => /^ceedling (test|gcov|bullseye):/.test(command) ? { stdout: upgraded, writes: passing(world) } : undefined);
            const upgrades: UpgradeNotice[] = [];
            const { engine, file } = await discovered(world, { upgrades, settings });
            await engine.runFile('default', file, recordingReporter(), token());
            return upgrades[0]?.message ?? 'no notice';
        };
        assert.match(await noticeFor(new FakeCeedling()), /left in the old layout\.$/);
        assert.match(await noticeFor(coverageWorld()), /coverage stays exact/i);
        assert.match(await noticeFor(coverageWorld(), { coverageResetsCounters: false }), /coverage reports also count.*coverageResetsCounters/i);
        assert.match(await noticeFor(bullseyeWorld(undefined, bullseyeConfig({ gcov: true }))), /coverage stays exact/i);
        // Bullseye's coverage file counts what its builds run, and the old layout's never run again.
        assert.doesNotMatch(await noticeFor(bullseyeWorld(), { coverageResetsCounters: false }), /coverage/i);
    });

    // A rediscovery may drop the project while its notice shows.
    test('a clobber of a project no longer configured fails, running nothing', async () => {
        const world = new FakeCeedling();
        const logs: LogCall[] = [];
        const { engine } = await discovered(world, { logs });
        assert.strictEqual(await engine.clobberProject('gone'), false);
        assert.deepStrictEqual(world.commandsMatching(/^ceedling clobber/), []);
        assert.ok(logs.some((l) => l.level === 'warn' && /'gone'/.test(l.message)), 'the log names the project');
    });

    test('a project clobber runs in that project alone, after its build', async () => {
        const world = new FakeCeedling();
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
            world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
        }
        const { engine, projects } = await discovered(world, { settings: { projects: ['a', 'b'].map((dir) => ({ path: dir, debugLaunchConfig: 'dbg' })) } });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile(projects[1].projectKey, projects[1].files[0], recordingReporter(), token());
        const clobber = engine.clobberProject(projects[1].projectKey);
        await settle();
        assert.deepStrictEqual(world.commandsMatching(/^ceedling clobber/), []);
        build.release();
        await run;
        assert.strictEqual(await clobber, true);
        assert.deepStrictEqual(world.commands.filter((c) => /^ceedling clobber/.test(c.command)).map((c) => c.cwd), [`${WS}/b`]);
    });
});

suite('CeedlingEngine against real Ceedling output', () => {
    // Discovered ids must equal the names Ceedling reports for the same source. The reports were
    // captured from tests/fixtures/source/test_whitespace.c (issue #14), see tests/fixtures/README.md.
    for (const version of ['ceedling-1.0.0', 'ceedling-1.1.10', 'ceedling-1.2.0']) {
        test(`${version}: every test in test_whitespace.c gets its reported result`, async () => {
            const world = new FakeCeedling();
            world.testFiles = ['test/test_whitespace.c'];
            world.write(`${WS}/test/test_whitespace.c`, fs.readFileSync(path.resolve(fixturesRoot, 'source', 'test_whitespace.c'), 'utf8'));
            const report = fs.readFileSync(path.resolve(fixturesRoot, version, 'cppunit-report-whitespace.xml'), 'utf8');
            const { engine, file } = await discovered(world);
            world.handlers.push((command) => /^ceedling test:/.test(command) ? { writes: world.reportWrite(report) } : undefined);
            const reporter = recordingReporter();
            await engine.runFile('default', file, reporter, token());
            assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), leafIds(file.functions));
            assert.deepStrictEqual(reporter.of('errored'), []);
        });
    }
});

suite('CeedlingEngine for watchers and editing', () => {
    // A project file that doesn't exist yet is watched too, so creating one starts discovery.
    test("configuration files include absent default project files and each project's file-path mixins", async () => {
        const world = new FakeCeedling();
        world.directories.add(`${WS}/fw`);
        const engine = makeEngine(world, { settings: { projects: [{ path: 'fw', debugLaunchConfig: 'dbg', mixins: ['gcc', 'mixins/cov.yml'] }] } });
        assert.deepStrictEqual((await engine.configurationFiles()).sort(),
            [`${WS}/fw/ceedling.yml`, `${WS}/fw/mixins/cov.yml`, `${WS}/fw/project.yml`, `${WS}/fw/vendor/ceedling/lib/version.rb`]);
    });

    test('configuration files are empty, not an error, when settings name a missing directory', async () => {
        const engine = makeEngine(new FakeCeedling(), { settings: { projects: [{ path: 'nope', debugLaunchConfig: 'dbg' }] } });
        assert.deepStrictEqual((await engine.configurationFiles()), []);
    });

    test('a discovered test file is found by its absolute path', async () => {
        const { engine } = await discovered(new FakeCeedling());
        assert.deepStrictEqual(engine.testFileAt(`${WS}/test/test_calc.c`), { projectKey: 'default', fileId: 'test/test_calc.c' });
        assert.strictEqual(engine.testFileAt(`${WS}/src/calc.c`), undefined);
    });

    test('a new file in a project may be a test file when it has the test file prefix', async () => {
        const { engine } = await discovered(new FakeCeedling());
        assert.strictEqual(engine.mayBeTestFile(`${WS}/test/sub/test_new.c`), true);
        assert.strictEqual(engine.mayBeTestFile(`${WS}/src/calc.c`), false);
        assert.strictEqual(engine.mayBeTestFile('/elsewhere/test_x.c'), false);
        // A folder name starting with dots is still inside the project.
        assert.strictEqual(engine.mayBeTestFile(`${WS}/..data/test_x.c`), true);
    });

    // Ceedling collects test files with each of `:extension` ↳ `:source`.
    test("a new file in a project may be a test file with any of the project's source extensions", async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:extension:\n  :source:\n  - ".c"\n  - ".cpp"\n${world.resolvedConfig}`;
        const { engine } = await discovered(world);
        assert.deepStrictEqual([`${WS}/test/test_a.cpp`, `${WS}/test/test_b.c`, `${WS}/test/test_c.h`].map((f) => engine.mayBeTestFile(f)), [true, true, false]);
    });

    // Ruby's Dir.glob folds case on Windows, so Ceedling collects `Test_A.CPP` there too.
    test('on Windows, a new file may be a test file whatever the case of its prefix and extension', async () => {
        const world = new FakeCeedling();
        world.write('C:\\ws\\project.yml', ':project: {}\n');
        world.resolvedConfig = `:extension:\n  :source:\n  - ".cpp"\n${world.resolvedConfig}`;
        const engine = makeEngine(world, { folder: 'c:\\ws', platform: 'win32' });
        await engine.discover();
        assert.deepStrictEqual(['c:\\ws\\test\\Test_A.CPP', 'c:\\ws\\test\\test_b.c'].map((f) => engine.mayBeTestFile(f)), [true, false]);
    });

    // A file is judged by the project holding it, whatever another project collects.
    test('a new file may be a test file of any one of the projects', async () => {
        const world = new FakeCeedling();
        const settings = { projects: [{ path: 'a', debugLaunchConfig: 'dbg' }, { path: 'b', debugLaunchConfig: 'dbg' }] };
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
        }
        const engine = makeEngine(world, { settings });
        await engine.discover();
        assert.deepStrictEqual([`${WS}/a/test/test_x.c`, `${WS}/b/test/test_x.c`, `${WS}/c/test/test_x.c`].map((f) => engine.mayBeTestFile(f)), [true, true, false]);
    });

    test("a new file without any of the project's source extensions is no test file", async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:extension:\n  :source:\n  - ".cpp"\n${world.resolvedConfig}`;
        const { engine } = await discovered(world);
        assert.deepStrictEqual([`${WS}/test/test_a.cpp`, `${WS}/test/test_b.c`].map((f) => engine.mayBeTestFile(f)), [true, false]);
    });

    test('rediscovering one file reparses its source without running Ceedling', async () => {
        const world = new FakeCeedling();
        const { engine } = await discovered(world);
        const before = world.commands.length;
        const file = await engine.rediscoverFile('default', 'test/test_calc.c', 'void test_only(void) {}\n');
        assert.deepStrictEqual(file!.functions.map((f) => f.id), ['test/test_calc.c::test_only']);
        assert.strictEqual(file!.functions[0].label, 'only');
        assert.strictEqual(world.commands.length, before);
    });

    test('rediscovering reads the saved file when no source is given', async () => {
        const world = new FakeCeedling();
        const { engine } = await discovered(world);
        world.write(`${WS}/test/test_calc.c`, 'void test_saved(void) {}\n');
        const file = await engine.rediscoverFile('default', 'test/test_calc.c');
        assert.deepStrictEqual(file!.functions.map((f) => f.id), ['test/test_calc.c::test_saved']);
    });

    // VS Code reports `c:\…` paths, while discovery uppercases the drive letter for gcov.
    test('on Windows, a discovered test file is found whatever the case of its path', async () => {
        const world = new FakeCeedling();
        world.write('C:\\ws\\project.yml', ':project: {}\n');
        world.write('C:\\ws\\test\\test_calc.c', 'void test_add(void) {}\n');
        const engine = makeEngine(world, { folder: 'c:\\ws', platform: 'win32' });
        const [project] = await engine.discover();
        assert.strictEqual(project.files[0].absPath, 'C:\\ws\\test\\test_calc.c');
        assert.deepStrictEqual(engine.testFileAt('c:\\ws\\test\\test_calc.c'), { projectKey: 'default', fileId: 'test/test_calc.c' });
        assert.deepStrictEqual(engine.testFileAt('C:\\WS\\Test\\TEST_CALC.c'), { projectKey: 'default', fileId: 'test/test_calc.c' });
    });

    test('rediscovering an unknown file finds nothing', async () => {
        const { engine } = await discovered(new FakeCeedling());
        assert.strictEqual(await engine.rediscoverFile('default', 'test/test_unknown.c', ''), undefined);
    });

    test('the configured Ceedling command starts every invocation', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^bundle exec ceedling version/.test(command) ? { stdout: 'Ceedling => 1.2.0\n' } : undefined);
        world.handlers.push((command) => /^bundle exec ceedling dumpconfig --stdout/.test(command) ? { stdout: world.resolvedConfig } : undefined);
        world.handlers.push((command) => /^bundle exec ceedling files:test/.test(command) ? { stdout: ' - test/test_calc.c\n' } : undefined);
        await discovered(world, { settings: { ceedlingCommand: 'bundle exec ceedling' } });
        assert.ok(world.commands.length > 0);
        assert.ok(world.commands.every((c) => c.command.startsWith('bundle exec ceedling ')));
    });

    test('a blank Ceedling command means ceedling', async () => {
        const world = new FakeCeedling();
        await discovered(world, { settings: { ceedlingCommand: '  ' } });
        assert.ok(world.commands.every((c) => c.command.startsWith('ceedling ')));
    });

    // VS Code settings can hold the string "null" where the JSON null was meant.
    test('the configured shell runs every invocation, and "null" means the default shell', async () => {
        const configured = new FakeCeedling();
        await discovered(configured, { settings: { shellPath: '/bin/bash' } });
        assert.ok(configured.commands.every((c) => c.shell === '/bin/bash'));
        const literalNull = new FakeCeedling();
        await discovered(literalNull, { settings: { shellPath: 'null' } });
        assert.ok(literalNull.commands.every((c) => c.shell === undefined));
    });
});

suite('CeedlingEngine lookups and lifecycle', () => {
    test("a project's debug configuration and directory are found by its key", async () => {
        const world = new FakeCeedling();
        world.directories.add(`${WS}/fw`);
        world.write(`${WS}/fw/project.yml`, ':project: {}\n');
        const { engine } = await discovered(world, { settings: { projects: [{ path: 'fw', debugLaunchConfig: 'gdb (fw)' }] } });
        assert.strictEqual(engine.getDebugLaunchConfig('fw'), 'gdb (fw)');
        assert.strictEqual(engine.getProjectAbsPath('fw'), `${WS}/fw`);
    });

    test('an unknown project key is an error naming it', async () => {
        const { engine, file } = await discovered(new FakeCeedling());
        assert.throws(() => engine.getProjectAbsPath('nope'), /Unknown Ceedling project 'nope'/);
        await assert.rejects(engine.runFile('nope', file, recordingReporter(), token()), /Unknown Ceedling project 'nope'/);
    });

    test('rediscovering a file in an unknown project finds nothing', async () => {
        const { engine, file } = await discovered(new FakeCeedling());
        assert.strictEqual(await engine.rediscoverFile('nope', file.id, ''), undefined);
    });

    test('cancel stops every running Ceedling process', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        engine.cancel();
        assert.strictEqual(world.killed.length, 1);
        build.release();
        await run;
    });

    // The controller owns the diagnostics and disposes them itself.
    test('dispose stops running processes', async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        engine.dispose();
        assert.strictEqual(world.killed.length, 1);
        build.release();
        await run;
    });

    // Default dependencies: the real filesystem and process runner.
    test('with only its required dependencies, a folder without a project file on disk is no project', async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ceedling-engine-'));
        try {
            const engine = new CeedlingEngine(folder, fakeLogger(), false, {
                settings: () => settingsFrom({}),
                diagnostics: new FakeProblemMatcher(),
                bundledMixinPath: BUNDLED_MIXIN,
            });
            assert.deepStrictEqual(await engine.discover(), []);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });
});

suite('nodeFileSystem', () => {
    let folder: string;
    setup(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ceedling-fs-')); });
    teardown(() => { fs.rmSync(folder, { recursive: true, force: true }); });

    test('a file exists, has a modification time, reads back, and is gone once unlinked', async () => {
        const file = path.join(folder, 'project.yml');
        fs.writeFileSync(file, ':project: {}\n');
        assert.strictEqual(await nodeFileSystem.exists(file), true);
        assert.strictEqual(await nodeFileSystem.isDirectory(file), false);
        assert.strictEqual(typeof await nodeFileSystem.mtimeMs(file), 'number');
        assert.strictEqual(await nodeFileSystem.readFile(file), ':project: {}\n');
        await nodeFileSystem.unlink(file);
        assert.strictEqual(await nodeFileSystem.exists(file), false);
    });

    test('every file beneath a directory is listed, at any depth, and a missing directory lists nothing', async () => {
        fs.mkdirSync(path.join(folder, 'out', 'test_a'), { recursive: true });
        fs.writeFileSync(path.join(folder, 'out', 'top.gcda'), '');
        fs.writeFileSync(path.join(folder, 'out', 'test_a', 'a.gcda'), '');
        assert.deepStrictEqual(await nodeFileSystem.listFiles(path.join(folder, 'out')),
            [path.join(folder, 'out', 'test_a', 'a.gcda'), path.join(folder, 'out', 'top.gcda')]);
        assert.deepStrictEqual(await nodeFileSystem.listFiles(path.join(folder, 'missing')), []);
    });

    test('a directory is a directory', async () => {
        assert.strictEqual(await nodeFileSystem.isDirectory(folder), true);
    });

    test('a missing path does not exist, is no directory, and has no modification time or real path, without an error', async () => {
        const missing = path.join(folder, 'missing');
        assert.strictEqual(await nodeFileSystem.exists(missing), false);
        assert.strictEqual(await nodeFileSystem.isDirectory(missing), false);
        assert.strictEqual(await nodeFileSystem.mtimeMs(missing), undefined);
        assert.strictEqual(await nodeFileSystem.realpath(missing), undefined);
    });

    // A junction needs no privilege on Windows, and is an ordinary symlink elsewhere.
    test('a real path resolves each link along it', async () => {
        const target = path.join(folder, 'target');
        fs.mkdirSync(target);
        fs.symlinkSync(target, path.join(folder, 'link'), 'junction');
        assert.strictEqual(await nodeFileSystem.realpath(path.join(folder, 'link')), fs.realpathSync.native(target));
    });
});

// Each Ceedling start costs a Ruby startup, so discovery overlaps work it can. Two Ceedling
// processes in one project directory could collide on its build files, so that never overlaps.
suite('CeedlingEngine concurrent discovery', () => {
    // Discovery's commands so far in a project directory, the folder itself by default.
    const discoveryCommands = (world: FakeCeedling, directory = '', kind = /dumpconfig|files:test/) =>
        world.commands.filter((c) => kind.test(c.command) && c.cwd === `${WS}${directory && `/${directory}`}`).length;

    test('projects in different directories are checked at the same time', async () => {
        const world = new FakeCeedling();
        let release!: () => void;
        const held = new Promise<Reply>((resolve) => { release = () => resolve({ stdout: 'Ceedling => 1.2.0\n' }); });
        world.handlers.push((command) => /^ceedling version/.test(command) ? held : undefined);
        const discovery = makeEngine(world, { settings: twoProjects(world, 'a', 'b') }).discover();
        await settle();
        assert.deepStrictEqual(world.commands.filter((c) => /version/.test(c.command)).map((c) => c.cwd).sort(), [`${WS}/a`, `${WS}/b`]);
        release();
        assert.strictEqual((await discovery).length, 2);
    });

    test('projects sharing a directory are loaded one after the other', async () => {
        const world = new FakeCeedling();
        let release!: () => void;
        const held = new Promise<Reply>((resolve) => { release = () => resolve({ stdout: 'Ceedling => 1.2.0\n' }); });
        world.handlers.push((command) => /^ceedling version/.test(command) && world.commandsMatching(/version/).length === 1 ? held : undefined);
        const discovery = makeEngine(world, { settings: twoProjects(world, 'fw/ci.yml', 'fw/other.yml') }).discover();
        await settle();
        assert.strictEqual(world.commandsMatching(/version/).length, 1);
        release();
        assert.strictEqual((await discovery).length, 2);
    });

    test('load errors name the first failing project in settings order, however the checks finish', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command, cwd) => /^ceedling version/.test(command)
            ? (cwd.endsWith('/a')
                ? new Promise<Reply>((resolve) => setTimeout(() => resolve({ error: true }), 20))
                : { error: true })
            : undefined);
        await assert.rejects(makeEngine(world, { settings: twoProjects(world, 'a', 'b') }).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && /project 'a'/.test(e.message));
    });

    test('several failed configurations are reported together, in settings order', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command, cwd) => /dumpconfig/.test(command)
            ? (cwd.endsWith('/a')
                ? new Promise<Reply>((resolve) => setTimeout(() => resolve({ error: true }), 20))
                : { error: true })
            : undefined);
        await assert.rejects(makeEngine(world, { settings: twoProjects(world, 'a', 'b') }).discover(),
            (e: unknown) => e instanceof CeedlingLoadError && e.message.indexOf("'a'") < e.message.indexOf("'b'") && e.message.includes("'a'"));
    });

    // Before Ceedling 1.2.1, every command that loads a project rewrites the Unity copy in its build
    // directory, so a configuration check during a build in the same directory could corrupt it.
    test("before Ceedling 1.2.1, a rediscovery's configuration check waits for a build in the same directory", async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        const before = discoveryCommands(world, '', /dumpconfig/);
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(discoveryCommands(world, '', /dumpconfig/), before, 'no dumpconfig while the build runs');
        build.release();
        await Promise.all([run, rediscovery]);
        assert.strictEqual(discoveryCommands(world, '', /dumpconfig/), before + 1);
    });

    test('builds in different directories may run at once', async () => {
        const world = new FakeCeedling();
        world.testFiles = ['test/test_calc.c'];
        for (const dir of ['a', 'b']) world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const builds = held(world, /^ceedling test:/);
        const runs = projects.map((p) => engine.runFile(p.projectKey, p.files[0], recordingReporter(), token()));
        await settle();
        assert.deepStrictEqual(world.commands.filter((c) => /^ceedling test:/.test(c.command)).map((c) => c.cwd).sort(), [`${WS}/a`, `${WS}/b`]);
        builds.release();
        await Promise.all(runs);
    });

    // A build's files and its report live under its build root, not its project directory, so
    // projects sharing one, e.g. through a common mixin, would read each other's reports.
    test('builds in different directories sharing a build root run one after the other', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:project:\n  :build_root: ../build\n${world.resolvedConfig}`;
        for (const dir of ['a', 'b']) world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const builds = held(world, /^ceedling test:/);
        const runs = projects.map((p) => engine.runFile(p.projectKey, p.files[0], recordingReporter(), token()));
        await settle();
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 1, 'one build at a time in the shared build root');
        builds.releaseFirst();
        await settled();
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 2);
        builds.release();
        await Promise.all(runs);
    });

    test("before Ceedling 1.2.1, a rediscovery's configuration check waits for a build in another directory sharing its build root", async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:project:\n  :build_root: /shared/build\n${world.resolvedConfig}`;
        world.write(`${WS}/a/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('a', projects[0].files[0], recordingReporter(), token());
        await settle();
        const before = discoveryCommands(world, 'b', /dumpconfig/);
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(discoveryCommands(world, 'b', /dumpconfig/), before, "no dumpconfig in b while a's build runs");
        build.release();
        await Promise.all([run, rediscovery]);
        assert.strictEqual(discoveryCommands(world, 'b', /dumpconfig/), before + 1);
    });

    // From Ceedling 1.2.1, dumpconfig and files:test write nothing, so a rediscovery needn't wait out
    // a run.
    // The discovery commands a rediscovery runs while a build of the first project's first file
    // holds. `change` runs after the first discovery, before the build starts.
    async function discoveryDuringBuild(world: FakeCeedling, options: { settings?: Record<string, unknown>, change?: () => void } = {}): Promise<{ dumpconfig: number, filesTest: number }> {
        const { engine, projects: [project] } = await discovered(world, { settings: options.settings });
        options.change?.();
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile(project.projectKey, project.files[0], recordingReporter(), token());
        await settle();
        const count = () => ({ dumpconfig: discoveryCommands(world, '', /dumpconfig/), filesTest: discoveryCommands(world, '', /files:test/) });
        const before = count();
        const rediscovery = engine.discover();
        await settled();
        const after = count();
        build.release();
        await Promise.all([run, rediscovery]);
        return { dumpconfig: after.dumpconfig - before.dumpconfig, filesTest: after.filesTest - before.filesTest };
    }
    const BOTH = { dumpconfig: 1, filesTest: 1 }, NEITHER = { dumpconfig: 0, filesTest: 0 };

    test("on Ceedling 1.2.1, a rediscovery doesn't wait for a build in the same directory", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const { engine, file } = await discovered(world);
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        const before = discoveryCommands(world);
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(discoveryCommands(world), before + 2, 'dumpconfig and files:test during the build');
        assert.deepStrictEqual((await rediscovery)[0]?.files.map((f) => f.id), [file.id]);
        build.release();
        await run;
    });

    test("on Ceedling 1.2.1, rediscoveries wait for no build, in their own directory or another sharing their build root", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        world.resolvedConfig = `:project:\n  :build_root: /shared/build\n${world.resolvedConfig}`;
        world.write(`${WS}/a/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('a', projects[0].files[0], recordingReporter(), token());
        await settle();
        const before = { a: discoveryCommands(world, 'a'), b: discoveryCommands(world, 'b') };
        const rediscovery = engine.discover();
        await settled();
        assert.deepStrictEqual({ a: discoveryCommands(world, 'a'), b: discoveryCommands(world, 'b') }, { a: before.a + 2, b: before.b + 2 });
        build.release();
        await Promise.all([run, rediscovery]);
    });

    test("on Ceedling 1.2.1, a rediscovery doesn't wait for a clean", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const { engine } = await discovered(world);
        const clean = held(world, /^ceedling clean/);
        const cleaning = engine.clean();
        await settle();
        const before = discoveryCommands(world);
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(discoveryCommands(world), before + 2);
        clean.release();
        await Promise.all([cleaning, rediscovery]);
    });

    // The gate is the discovering project's own Ceedling, whose commands are the ones that write.
    test("a project on Ceedling 1.2.0 still waits for a 1.2.1 project's build sharing its build root", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        world.handlers.push((command, cwd) => /^ceedling version/.test(command) && cwd === `${WS}/b` ? { stdout: 'Ceedling => 1.2.0\n' } : undefined);
        world.resolvedConfig = `:project:\n  :build_root: /shared/build\n${world.resolvedConfig}`;
        world.write(`${WS}/a/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('a', projects[0].files[0], recordingReporter(), token());
        await settle();
        const before = { a: discoveryCommands(world, 'a'), b: discoveryCommands(world, 'b') };
        const rediscovery = engine.discover();
        await settled();
        assert.deepStrictEqual({ a: discoveryCommands(world, 'a'), b: discoveryCommands(world, 'b') }, { a: before.a + 1, b: before.b }, "a's dumpconfig runs, b's waits");
        build.release();
        await Promise.all([run, rediscovery]);
        assert.strictEqual(discoveryCommands(world, 'b'), before.b + 2);
    });

    // Each discovery gates on the version it just checked, not the one the last discovery found.
    for (const [from, to, waits] of [['1.2.0', '1.2.1', false], ['1.2.1', '1.2.0', true]] as const) {
        test(`a rediscovery after Ceedling changes from ${from} to ${to} ${waits ? 'waits' : "doesn't wait"} for a build`, async () => {
            const world = new FakeCeedling();
            world.version = from;
            const { engine, file } = await discovered(world);
            world.version = to;
            const build = held(world, /^ceedling test:/);
            const run = engine.runFile('default', file, recordingReporter(), token());
            await settle();
            const before = discoveryCommands(world);
            const rediscovery = engine.discover();
            await settled();
            assert.strictEqual(discoveryCommands(world), before + (waits ? 0 : 2));
            build.release();
            await Promise.all([run, rediscovery]);
        });
    }

    // Before 1.2.2, `ceedling version` never loads the project file, so it reports the launcher's
    // version, not the one a project's :which_ceedling: selects for every other command.
    test("on Ceedling 1.2.1, a project whose configuration selects another Ceedling still waits for a build", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        world.resolvedConfig = `:project:\n  :which_ceedling: tools/ceedling\n${world.resolvedConfig}`;
        assert.deepStrictEqual(await discoveryDuringBuild(world), NEITHER);
    });

    // `ceedling version` in the project directory finds vendor/ceedling itself, the installation
    // `ceedling new --local` vendors and names in :which_ceedling:. Ceedling reads `gem` in any case.
    for (const which of ['vendor/ceedling', "'./vendor/ceedling/'", `${WS}/vendor/ceedling`, "' Gem '"]) {
        test(`on Ceedling 1.2.1, a project selecting ${which} with :which_ceedling: doesn't wait for a build`, async () => {
            const world = new FakeCeedling();
            world.version = '1.2.1';
            if (which.includes('vendor')) runsAnotherCeedling(world, versionFixture('version-vendored-stdout.txt'));
            world.resolvedConfig = `:project:\n  :which_ceedling: ${which}\n${world.resolvedConfig}`;
            assert.deepStrictEqual(await discoveryDuringBuild(world), BOTH);
        });
    }

    // From 1.2.2 the version check reads the configuration this discovery's dumpconfig runs with.
    test("from Ceedling 1.2.2, a project whose configuration selects another 1.2.1 doesn't wait for a build", async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, launching('1.2.2', '1.2.1-47d2c5e'));
        world.resolvedConfig = `:project:\n  :which_ceedling: tools/ceedling\n${world.resolvedConfig}`;
        assert.deepStrictEqual(await discoveryDuringBuild(world), BOTH);
    });

    test("from Ceedling 1.2.2, a rediscovery after a change to its project file doesn't wait for a build", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        assert.deepStrictEqual(await discoveryDuringBuild(world, { change: () => world.write(`${WS}/project.yml`, ':project:\n  :build_root: build\n') }), BOTH);
    });

    // The last discovery's configuration stands for a rediscovery's dumpconfig only while the files it
    // came from are unchanged. An edit may have just selected another Ceedling, which `version` can't
    // see before 1.2.2.
    type Settings = { projects: Array<{ path: string, debugLaunchConfig: string, mixins: string[] }> };
    const changes: Array<[string, (world: FakeCeedling, settings: Settings) => void]> = [
        ['its project file', (world) => world.write(`${WS}/project.yml`, ':project:\n  :which_ceedling: tools/ceedling\n')],
        ['a mixin file', (world) => world.write(`${WS}/mixins/extra.yml`, ':project:\n  :which_ceedling: tools/ceedling\n')],
        ['its mixins setting', (_world, settings) => { settings.projects[0].mixins = ['mixins/extra.yml', 'gcc']; }],
    ];
    for (const [what, change] of changes) {
        test(`on Ceedling 1.2.1, a rediscovery after a change to ${what} waits for a build`, async () => {
            const world = new FakeCeedling();
            world.version = '1.2.1';
            world.write(`${WS}/mixins/extra.yml`, ':project: {}\n');
            const settings: Settings = { projects: [{ path: '.', debugLaunchConfig: 'dbg', mixins: ['mixins/extra.yml'] }] };
            assert.deepStrictEqual(await discoveryDuringBuild(world, { settings, change: () => change(world, settings) }), NEITHER);
        });
    }

    // Listing gates on the configuration this discovery just resolved, not the last one.
    test('on Ceedling 1.2.1, a rediscovery whose dumpconfig newly selects another Ceedling lists after the build', async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const selected = `:project:\n  :which_ceedling: tools/ceedling\n${world.resolvedConfig}`;
        assert.deepStrictEqual(await discoveryDuringBuild(world, { change: () => { world.resolvedConfig = selected; } }), { dumpconfig: 1, filesTest: 0 });
    });

    // A vendored Ceedling is one `ceedling version` sees, since it runs in the project directory.
    // The same commit shows the same build, so its release is known.
    test("on Ceedling 1.2.1, a project with a copy of the same build in vendor/ceedling doesn't wait for a build", async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, versionFixture('version-vendored-stdout.txt'));
        assert.deepStrictEqual(await discoveryDuringBuild(world), BOTH);
    });

    // The vendored Ceedling may predate 1.2.1, whose discovery rewrites the build root's sources.
    test('on Ceedling 1.2.1, a project with another build in vendor/ceedling waits for a build', async () => {
        const world = new FakeCeedling();
        runsAnotherCeedling(world, versionFixture('version-vendored-1.2.0-stdout.txt'));
        assert.deepStrictEqual(await discoveryDuringBuild(world), NEITHER);
    });

    for (const [application, waits] of [['1.2.1-13a540f', false], ['1.2.0-13a540f', true]] as const) {
        test(`from Ceedling 1.2.2, a project with Ceedling ${application} in vendor/ceedling ${waits ? 'waits' : "doesn't wait"} for a build`, async () => {
            const world = new FakeCeedling();
            runsAnotherCeedling(world, launching('1.2.2-0a1b2c3', application));
            assert.deepStrictEqual(await discoveryDuringBuild(world), waits ? NEITHER : BOTH);
        });
    }

    // Until a project's configuration shows it runs the Ceedling `version` checked, its dumpconfig
    // takes the locks.
    test("on Ceedling 1.2.1, a project's first dumpconfig waits for a build in its directory", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const [ci, other] = twoProjects(world, 'fw/ci.yml', 'fw/other.yml').projects;
        world.write(`${WS}/fw/test/test_calc.c`, 'void test_add(void) {}\n');
        const settings = { projects: [ci] };
        const { engine, projects } = await discovered(world, { settings });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile(projects[0].projectKey, projects[0].files[0], recordingReporter(), token());
        await settle();
        settings.projects = [ci, other];
        const othersDumpconfig = () => world.commandsMatching(/^ceedling dumpconfig.*other\.yml/).length;
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(othersDumpconfig(), 0, "the new project's dumpconfig waits for the build");
        build.release();
        await Promise.all([run, rediscovery]);
        assert.strictEqual(othersDumpconfig(), 1);
    });

    test("from Ceedling 1.2.2, a project's first dumpconfig doesn't wait for a build in its directory", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.2';
        const [ci, other] = twoProjects(world, 'fw/ci.yml', 'fw/other.yml').projects;
        world.write(`${WS}/fw/test/test_calc.c`, 'void test_add(void) {}\n');
        const settings = { projects: [ci] };
        const { engine, projects } = await discovered(world, { settings });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile(projects[0].projectKey, projects[0].files[0], recordingReporter(), token());
        await settle();
        settings.projects = [ci, other];
        const rediscovery = engine.discover();
        await settled();
        assert.strictEqual(world.commandsMatching(/^ceedling dumpconfig.*other\.yml/).length, 1, "the new project's dumpconfig runs during the build");
        build.release();
        await Promise.all([run, rediscovery]);
    });

    // dumpconfig and files:test each take the locks before 1.2.1. A build queued while dumpconfig
    // runs takes them next, so files:test waits for it.
    test("before Ceedling 1.2.1, a rediscovery's listing waits for a build that queued during its dumpconfig", async () => {
        const world = new FakeCeedling();
        const { engine, file } = await discovered(world);
        const dumpconfig = held(world, /^ceedling dumpconfig/, { stdout: world.resolvedConfig });
        const rediscovery = engine.discover();
        await settled();
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        const before = discoveryCommands(world, '', /files:test/);
        dumpconfig.release();
        await settled();
        assert.strictEqual(world.commandsMatching(/^ceedling test:/).length, 1, 'the build runs');
        assert.strictEqual(discoveryCommands(world, '', /files:test/), before, 'no files:test while the build runs');
        build.release();
        await Promise.all([run, rediscovery]);
        assert.strictEqual(discoveryCommands(world, '', /files:test/), before + 1);
    });

    // A rediscovery can finish while a build runs, so the build's results may land after the tree moved on.
    test("on Ceedling 1.2.1, a build that ends after a rediscovery dropped its file keeps no diagnostics for it", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        const problems = new FakeProblemMatcher();
        problems.matches = [diagnostic(`${WS}/test/test_calc.c`, 1, 'error', 'the error')];
        const { engine, file } = await discovered(world, { problems });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('default', file, recordingReporter(), token());
        await settle();
        world.testFiles = [];
        const rediscovered = finished(engine.discover());
        await settled();
        assert.ok(rediscovered.done, 'the rediscovery finishes while the build runs');
        build.release();
        await run;
        assert.deepStrictEqual(problems.ids().filter((id) => id.includes('test_calc')), []);
    });

    test("on Ceedling 1.2.1, a function run's whole-file fallback runs though a rediscovery dropped its project", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        world.write(`${WS}/a/test/test_calc.c`, 'void test_add(void) {}\nvoid test_add_more(void) {}\n');
        const settings = twoProjects(world, 'a', 'b');
        const { engine, projects } = await discovered(world, { settings });
        const filtered = held(world, /--test-case/, { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'a/build') });
        const file = projects[0].files[0];
        const run = engine.runFunction('a', file, file.functions[0], recordingReporter(), token());
        await settle();
        settings.projects = settings.projects.slice(1);
        const rediscovered = finished(engine.discover());
        await settled();
        assert.ok(rediscovered.done, 'the rediscovery finishes while the filtered run builds');
        filtered.release();
        await run;
        assert.strictEqual(world.commands.filter((c) => /^ceedling test:/.test(c.command) && c.cwd === `${WS}/a`).length, 2);
    });

    test('clean waits for a build in another directory sharing its build root', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = `:project:\n  :build_root: /shared/build\n${world.resolvedConfig}`;
        world.write(`${WS}/a/test/test_calc.c`, 'void test_add(void) {}\n');
        const { engine, projects } = await discovered(world, { settings: twoProjects(world, 'a', 'b') });
        const build = held(world, /^ceedling test:/);
        const run = engine.runFile('a', projects[0].files[0], recordingReporter(), token());
        await settle();
        const clean = engine.clean();
        await settled();
        assert.deepStrictEqual(world.commandsMatching(/^ceedling clean/), [], 'no clean while the shared build root builds');
        build.release();
        await Promise.all([run, clean]);
        assert.strictEqual(world.commandsMatching(/^ceedling clean/).length, 2);
    });

    // Many watcher events at once, e.g. from a branch checkout, must not exhaust file descriptors.
    test('reads stay within one shared limit across rediscoveries and reparses', async () => {
        const world = new FakeCeedling();
        world.testFiles = Array.from({ length: 40 }, (_, i) => `test/test_m${i}.c`);
        for (const file of world.testFiles) world.write(`${WS}/${file}`, 'void test_a(void) {}\n');
        const { engine } = await discovered(world);
        let open!: () => void;
        world.readGate = new Promise((resolve) => { open = resolve; });
        world.maxReadsInFlight = 0;
        const work = [engine.discover(), ...world.testFiles.map((file) => engine.rediscoverFile('default', file))];
        await settle();
        await settle();
        open();
        await Promise.all(work);
        assert.ok(world.maxReadsInFlight <= 16, `at most 16 reads at once, saw ${world.maxReadsInFlight}`);
        assert.ok(world.maxReadsInFlight > 1, 'reads still overlap');
    });

    test('test files are read at the same time, and keep their listed order', async () => {
        const world = new FakeCeedling();
        world.testFiles = ['test/test_calc.c', 'test/test_more.c'];
        world.write(`${WS}/test/test_more.c`, 'void test_more(void) {}\n');
        let open!: () => void;
        const discovery = makeEngine(world).discover();
        // The gate holds only source reads. Reading the configuration comes before dumpconfig.
        // eslint-disable-next-line no-await-in-loop -- polls until discovery reaches dumpconfig
        while (!world.commandsMatching(/dumpconfig/).length) await settle();
        world.readGate = new Promise((resolve) => { open = resolve; });
        // eslint-disable-next-line no-await-in-loop -- polls until discovery reaches listing
        while (!world.commandsMatching(/files:test/).length) await settle();
        await settle();
        assert.deepStrictEqual(world.reads.filter((r) => r.includes('/test/')), [`${WS}/test/test_calc.c`, `${WS}/test/test_more.c`]);
        open();
        const [project] = await discovery;
        assert.deepStrictEqual(project.files.map((f) => f.id), ['test/test_calc.c', 'test/test_more.c']);
    });
});

// A resolved configuration enabling the gcov plugin, with its defaults as Ceedling merges them.
function gcovConfig(options: { utilities?: string[], reports?: string[], reportTask?: boolean, testPaths?: string[] } = {}): string {
    const list = (items: string[]) => items.length === 0 ? ' []\n' : `\n${items.map((item) => `    - ${item}\n`).join('')}`;
    return ':plugins:\n  :enabled:\n    - report_tests_log_factory\n    - gcov\n:unity:\n  :use_param_tests: true\n' +
        `:paths:\n  :test:${list((options.testPaths ?? ['+:test/**']).map((p) => `"${p}"`))}` +
        `:gcov:\n  :report_task: ${options.reportTask === true}\n  :utilities:${list(options.utilities ?? ['gcovr'])}  :reports:${list(options.reports ?? ['Cobertura'])}`;
}

// A Cobertura report covering `files`, each line as [number, hits].
function cobertura(sources: string[], files: Array<{ filename: string, lines: Array<[number, number]> }>): string {
    const classes = files.map((f) => `<class filename="${f.filename}"><methods/><lines>${f.lines.map(([n, h]) => `<line number="${n}" hits="${h}" branch="false"/>`).join('')}</lines></class>`).join('');
    return `<?xml version="1.0"?><coverage><sources>${sources.map((source) => `<source>${source}</source>`).join('')}</sources>` +
        `<packages><package><classes>${classes}</classes></package></packages></coverage>`;
}

const GCOVR_REPORT = `${WS}/build/artifacts/gcov/gcovr/GcovCoverageCobertura.xml`;
const CALC_COVERAGE = cobertura(['.'], [{ filename: 'src/calc.c', lines: [[1, 2], [2, 0]] }]);

// A project with the gcov plugin, whose coverage tasks pass and write `writes` besides their CppUnit report.
function coverageWorld(writes: Record<string, string> = { [GCOVR_REPORT]: CALC_COVERAGE }, config = gcovConfig()): FakeCeedling {
    const world = new FakeCeedling();
    world.resolvedConfig = config;
    world.write(`${WS}/src/calc.c`, 'int add(int a, int b) { return a + b; }\n');
    world.handlers.push((command) => /^ceedling gcov:/.test(command)
        ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] }), 'build', 'gcov'), ...writes } }
        : undefined);
    return world;
}

const coverageCalls = (reporter: ReturnType<typeof recordingReporter>) => reporter.of('coverage').map((c) => c[1]);

suite('CeedlingEngine coverage', () => {
    test('coverage is available only while some project enables the gcov plugin', async () => {
        assert.deepStrictEqual((await discovered(new FakeCeedling())).engine.coveragePlugins(), []);
        assert.deepStrictEqual((await discovered(coverageWorld())).engine.coveragePlugins(), ['gcov']);
    });

    // Before 1.2.1, Ceedling's gcov: task prefixes the test file prefix to a name lacking it, so
    // `test/test_calc.c` becomes `test_test/test_calc.c` and matches nothing.
    test('a file runs through gcov: with the bare file name, results from the gcov artifacts, and its coverage', async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [`ceedling gcov:test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
        assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), ['test/test_calc.c::test_add']);
        assert.deepStrictEqual(coverageCalls(reporter), [{
            kind: 'report', path: GCOVR_REPORT, counters: `${WS}/build/gcov/out`,
            files: [{ path: `${WS}/src/calc.c`, lines: [{ line: 1, hits: 2, branches: [] }, { line: 2, hits: 0, branches: [] }], functions: [] }],
        }]);
    });

    // Ceedling 1.2.1's gcov: tasks take the same project-relative path as its test: tasks.
    test('from Ceedling 1.2.1, a coverage run names its file by path, and same-named files need no warning', async () => {
        const world = coverageWorld();
        world.version = '1.2.1';
        world.testFiles = ['test/a/test_calc.c', 'test/b/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { logs });
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [`ceedling gcov:test/a/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
        assert.ok(!logs.some((l) => l.level === 'warn' && /test\/b\/test_calc\.c/.test(l.message)));
    });

    test('a function narrows its coverage run with --test-case', async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world);
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [`ceedling gcov:test_calc.c --test-case=test_add --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test('a project runs gcov:all', async () => {
        const world = coverageWorld();
        const { engine, projects } = await discovered(world);
        await engine.runProjectAll('default', projects[0].files, recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [`ceedling gcov:all --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test('the configured coverage arguments replace the default task', async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world, { settings: { coverageCommandArgs: ['gcov:${TEST_ID}', '--verbosity=obnoxious'] } });
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [`ceedling gcov:test_calc.c --verbosity=obnoxious --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test('reports deferred to the report:gcov task are generated in the same run, once', async () => {
        const world = coverageWorld(undefined, gcovConfig({ reportTask: true }));
        const { engine, file } = await discovered(world);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        const { engine: own } = await discovered(world, { settings: { coverageCommandArgs: ['gcov:${TEST_ID}', 'report:gcov'] } });
        await own.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/), [
            `ceedling gcov:test_calc.c report:gcov --force-test-rerun ${PROJECT_ARGS}`,
            `ceedling gcov:test_calc.c report:gcov --force-test-rerun ${PROJECT_ARGS}`,
        ]);
    });

    test("counters from earlier runs are cleared once per run, before its first build", async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world);
        const counters = [`${WS}/build/gcov/out/test_calc/calc.gcda`, `${WS}/build/gcov/out/test_calc/calc.c##1.gcov`];
        const kept = [`${WS}/build/gcov/out/test_calc/calc.gcno`, `${WS}/build/gcov/out/test_calc/calc.o`];
        for (const f of [...counters, ...kept]) world.write(f, '');
        const mode = coverageMode('gcov');
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        assert.deepStrictEqual(counters.filter((f) => world.files.has(f)), []);
        assert.deepStrictEqual(kept.filter((f) => world.files.has(f)), kept);
        world.write(counters[0], '');
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        assert.ok(world.files.has(counters[0]), 'a later build in the same run keeps the counters this run produced');
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.ok(!world.files.has(counters[0]), 'a new run clears them again');
    });

    // Otherwise the fallback would count the first attempt's tests twice.
    test("a function run's whole-file fallback clears its first attempt's counters, and no other test's", async () => {
        const world = coverageWorld();
        const counter = `${WS}/build/gcov/out/test_calc/calc.gcda`;
        const otherTest = `${WS}/build/gcov/out/test_other/other.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov'), [counter]: '' } }
            : undefined);
        const { engine, file } = await discovered(world);
        const mode = coverageMode('gcov');
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        world.write(otherTest, '');
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual(world.commandsMatching(/^ceedling gcov:/).slice(1), [
            `ceedling gcov:test_calc.c --test-case=test_add --force-test-rerun ${PROJECT_ARGS}`,
            `ceedling gcov:test_calc.c --force-test-rerun ${PROJECT_ARGS}`,
        ]);
        assert.ok(!world.files.has(counter));
        assert.ok(world.files.has(otherTest));
    });

    // A coverage build of the file between the clear and the rerun would add counts the rerun reports.
    test("a function run's whole-file fallback reruns under the lock it clears its counters under", async () => {
        const world = coverageWorld();
        const counter = `${WS}/build/gcov/out/test_calc/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov'), [counter]: '' } }
            : undefined);
        const { engine, file } = await discovered(world);
        let other: Promise<void> | undefined;
        world.unlinked = (deleted) => {
            if (deleted === counter) other ??= engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        };
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), coverageMode('gcov'));
        assert.ok(other !== undefined, 'the fallback cleared the counter');
        assert.strictEqual(world.commandsMatching(/^ceedling gcov:/).length, 2, 'the other build waited for the rerun');
        await other;
    });

    // From Ceedling 1.2.0, gcov/out nests each test's counters under the test file's directory
    // within its test path, e.g. gcov/out/unit/test_calc/ for test/unit/test_calc.c.
    test("a function run's whole-file fallback keeps the counters of same-named test files elsewhere", async () => {
        const world = coverageWorld();
        world.version = '1.2.1';
        world.testFiles = ['test/test_calc.c', 'test/unit/test_calc.c', 'test/integration/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const counters = {
            root: `${WS}/build/gcov/out/test_calc/calc.gcda`,
            unit: `${WS}/build/gcov/out/unit/test_calc/calc.gcda`,
            integration: `${WS}/build/gcov/out/integration/test_calc/calc.gcda`,
            integrationNested: `${WS}/build/gcov/out/integration/test_calc/sub/a/util.gcda`,
            unitNested: `${WS}/build/gcov/out/unit/test_calc/sub/a/util.gcda`,
        };
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/integration/test_calc.c::test_add', 'test/integration/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc.c'), recordingReporter(), token(), mode);
        for (const counter of Object.values(counters)) world.write(counter, '');
        const integration = file('test/integration/test_calc.c');
        await engine.runFunction('default', integration, integration.functions[0], recordingReporter(), token(), mode);
        assert.strictEqual(world.commandsMatching(/^ceedling gcov:test\/integration\/test_calc\.c --force/).length, 1, 'the fallback ran');
        assert.deepStrictEqual(Object.entries(counters).filter(([, f]) => world.files.has(f)).map(([k]) => k), ['root', 'unit', 'unitNested']);
    });

    // From 1.2.3 a test's own directory ends in `_t_`, so a folder named like the test, holding
    // other tests, holds none of its counters.
    test("from Ceedling 1.2.3, a function run's whole-file fallback clears the test's own counters, not those of tests in a folder of its name", async () => {
        const world = coverageWorld();
        world.version = '1.2.3';
        world.testFiles = ['test/test_calc.c', 'test/test_calc/test_more.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const own = `${WS}/build/gcov/out/test/test_calc/_t_/src/calc.gcda`;
        const nested = `${WS}/build/gcov/out/test/test_calc/test_more/_t_/src/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc/test_more.c'), recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(nested, '');
        const calc = file('test/test_calc.c');
        await engine.runFunction('default', calc, calc.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, nested].map((f) => world.files.has(f)), [false, true]);
    });

    // A misreported release may be 1.2.3, so 1.2.2's place for the test, which holds 1.2.3's own
    // directories of tests in a folder of its name, isn't the test's to clear.
    test("with a misreported release, a function run's whole-file fallback leaves alone the counters of tests in a folder of its name", async () => {
        const world = coverageWorld();
        runsAnotherCeedling(world, launching('1.2.1-47d2c5e', '1.2.1-13a540f'));
        world.testFiles = ['test/test_calc.c', 'test/test_calc/test_more.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const own = `${WS}/build/gcov/out/test/test_calc/_t_/src/calc.gcda`;
        const nested = `${WS}/build/gcov/out/test/test_calc/test_more/_t_/src/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc/test_more.c'), recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(nested, '');
        const calc = file('test/test_calc.c');
        await engine.runFunction('default', calc, calc.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, nested].map((f) => world.files.has(f)), [false, true]);
    });

    // 1.2.2 names a test by its path, so a test in a folder named like another test builds within
    // that test's directory. Ceedling 1.2.3 parts them with `_t_`.
    test("from Ceedling 1.2.2, a function run's whole-file fallback leaves alone the counters of tests in a folder of its name", async () => {
        const world = coverageWorld();
        world.version = '1.2.2';
        world.testFiles = ['test/test_calc.c', 'test/test_calc/test_more.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const own = `${WS}/build/gcov/out/test/test_calc/src/calc.gcda`;
        const nested = `${WS}/build/gcov/out/test/test_calc/test_more/src/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc/test_more.c'), recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(nested, '');
        const calc = file('test/test_calc.c');
        await engine.runFunction('default', calc, calc.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, nested].map((f) => world.files.has(f)), [false, true]);
    });

    // From 1.2.2 a test's counters sit under its path from the project root, test root included.
    test("from Ceedling 1.2.2, a function run's whole-file fallback clears the counters under the test's own path", async () => {
        const world = coverageWorld();
        world.version = '1.2.2';
        world.testFiles = ['test/test_calc.c', 'test/unit/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const own = `${WS}/build/gcov/out/test/unit/test_calc/src/calc.gcda`;
        const namesake = `${WS}/build/gcov/out/test/test_calc/src/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add', 'test/unit/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc.c'), recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(namesake, '');
        const unit = file('test/unit/test_calc.c');
        await engine.runFunction('default', unit, unit.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, namesake].map((f) => world.files.has(f)), [false, true]);
    });

    // A misreported release may lay its counters out as another release does, so each layout's
    // place for them clears, except one that is another test's own.
    test("with a misreported release, a function run's whole-file fallback clears the counters each layout places, not a namesake's", async () => {
        const world = coverageWorld();
        runsAnotherCeedling(world, launching('1.2.1-47d2c5e', '1.2.1-13a540f'));
        world.testFiles = ['test/test_calc.c', 'test/unit/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const counters = {
            projectPath: `${WS}/build/gcov/out/test/unit/test_calc/src/calc.gcda`,
            testRoot: `${WS}/build/gcov/out/unit/test_calc/calc.gcda`,
            namesake: `${WS}/build/gcov/out/test_calc/calc.gcda`,
        };
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add', 'test/unit/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = (id: string) => projects[0].files.find((f) => f.id === id)!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file('test/test_calc.c'), recordingReporter(), token(), mode);
        for (const counter of Object.values(counters)) world.write(counter, '');
        const unit = file('test/unit/test_calc.c');
        await engine.runFunction('default', unit, unit.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual(Object.entries(counters).filter(([, f]) => world.files.has(f)).map(([k]) => k), ['namesake']);
    });

    test("a function run's whole-file fallback clears the counters its own test path places, not a namesake's", async () => {
        const world = coverageWorld(undefined, gcovConfig({ testPaths: ['+:test/unit/**', '+:extra/**'] }));
        world.version = '1.2.1';
        world.testFiles = ['test/unit/test_calc.c', 'extra/unit/test_calc.c'];
        for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
        const own = `${WS}/build/gcov/out/test_calc/calc.gcda`;
        const namesake = `${WS}/build/gcov/out/unit/test_calc/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add', 'test/unit/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, projects } = await discovered(world);
        const file = projects[0].files.find((f) => f.id === 'test/unit/test_calc.c')!;
        const mode = coverageMode('gcov');
        // A first build spends the request's one counter reset, which would clear the counters below.
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(namesake, '');
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, namesake].map((f) => world.files.has(f)), [false, true]);
    });

    test("before Ceedling 1.2.0, a function run's whole-file fallback clears the counters under the test's bare name", async () => {
        const world = coverageWorld();
        world.version = '1.1.10';
        world.testFiles = ['test/unit/test_calc.c'];
        world.write(`${WS}/test/unit/test_calc.c`, 'void test_add(void) {}\n');
        const counter = `${WS}/build/gcov/out/test_calc/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/unit/test_calc.c::test_add', 'test/unit/test_calc.c::test_add_more'] }), 'build', 'gcov') }
            : undefined);
        const { engine, file } = await discovered(world);
        const mode = coverageMode('gcov');
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        world.write(counter, '');
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), mode);
        assert.ok(!world.files.has(counter));
    });

    // Windows keeps the case a directory was created with, which may differ from the file's path.
    test("on Windows, a function run's whole-file fallback finds its counters whatever their directories' case", async () => {
        const world = new FakeCeedling();
        world.version = '1.2.1';
        world.resolvedConfig = gcovConfig();
        world.testFiles = ['test/unit/test_calc.c', 'test/integration/test_calc.c'];
        world.write('C:\\ws\\project.yml', ':project: {}\n');
        for (const f of world.testFiles) world.write(`C:\\ws\\${f.replace(/\//g, '\\')}`, 'void test_add(void) {}\n');
        const own = 'C:\\ws\\build\\gcov\\out\\Unit\\Test_Calc\\calc.gcda';
        const namesake = 'C:\\ws\\build\\gcov\\out\\integration\\test_calc\\calc.gcda';
        world.handlers.push((command) => /^ceedling gcov:/.test(command) ? { writes: {
            'C:\\ws\\build\\artifacts\\gcov\\cppunit_tests_report.xml': cppunit({ passed: ['test/unit/test_calc.c::test_add', 'test/unit/test_calc.c::test_add_more'] }),
        } } : undefined);
        const engine = makeEngine(world, { folder: 'C:\\ws', platform: 'win32' });
        const [project] = await engine.discover();
        const unit = project.files.find((f) => f.id === 'test/unit/test_calc.c')!;
        const mode = coverageMode('gcov');
        await engine.runFile('default', unit, recordingReporter(), token(), mode);
        world.write(own, '');
        world.write(namesake, '');
        await engine.runFunction('default', unit, unit.functions[0], recordingReporter(), token(), mode);
        assert.deepStrictEqual([own, namesake].map((f) => world.files.has(f)), [false, true]);
    });

    test("a function run's whole-file fallback keeps every counter when counters accumulate", async () => {
        const world = coverageWorld();
        const counter = `${WS}/build/gcov/out/test_calc/calc.gcda`;
        world.handlers.unshift((command) => /--test-case/.test(command)
            ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'gcov'), [counter]: '' } }
            : undefined);
        const { engine, file } = await discovered(world, { settings: { coverageResetsCounters: false } });
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), coverageMode('gcov'));
        assert.strictEqual(world.commandsMatching(/^ceedling gcov:/).length, 2, 'the fallback ran');
        assert.ok(world.files.has(counter));
    });

    test('each build directory has its counters cleared once per run', async () => {
        const world = coverageWorld();
        for (const dir of ['a', 'b']) {
            world.directories.add(`${WS}/${dir}`);
            world.write(`${WS}/${dir}/project.yml`, ':project: {}\n');
            world.write(`${WS}/${dir}/build/gcov/out/test_calc/calc.gcda`, '');
        }
        const { engine, projects } = await discovered(world, { settings: { projects: ['a', 'b'].map((dir) => ({ path: dir, debugLaunchConfig: 'dbg' })) } });
        const mode = coverageMode('gcov');
        for (const project of projects) {
            // eslint-disable-next-line no-await-in-loop -- one project after the other, as a run plan does
            await engine.runProjectAll(project.projectKey, project.files, recordingReporter(), token(), mode);
        }
        assert.deepStrictEqual(['a', 'b'].filter((dir) => world.files.has(`${WS}/${dir}/build/gcov/out/test_calc/calc.gcda`)), []);
    });

    test('counters accumulate across runs when the setting says so', async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world, { settings: { coverageResetsCounters: false } });
        world.write(`${WS}/build/gcov/out/test_calc/calc.gcda`, '');
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.ok(world.files.has(`${WS}/build/gcov/out/test_calc/calc.gcda`));
    });

    test("a build that writes no coverage report shows none, not the last run's", async () => {
        const world = coverageWorld({});
        world.write(GCOVR_REPORT, CALC_COVERAGE);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        const [outcome] = coverageCalls(reporter) as Array<{ kind: string, message: string }>;
        assert.strictEqual(outcome.kind, 'missing');
        assert.match(outcome.message, /GcovCoverageCobertura\.xml/);
    });

    test("gcovr's report is read when both utilities write one", async () => {
        const reportGenerator = `${WS}/build/artifacts/gcov/ReportGenerator/Cobertura.xml`;
        const world = coverageWorld({ [GCOVR_REPORT]: CALC_COVERAGE, [reportGenerator]: cobertura(['.'], [{ filename: 'src/calc.c', lines: [[1, 9]] }]) },
            gcovConfig({ utilities: ['gcovr', 'ReportGenerator'] }));
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.strictEqual((coverageCalls(reporter)[0] as { path: string }).path, GCOVR_REPORT);
    });

    // ReportGenerator lists each source directory it was given, and names files relative to the
    // one it ran in, so only one source yields a real file.
    test("ReportGenerator's nested report is read, each file at the candidate path that exists", async () => {
        const nested = `${WS}/build/artifacts/gcov/ReportGenerator/Cobertura/Cobertura.xml`;
        const world = coverageWorld({ [nested]: cobertura(['src', '.'], [{ filename: './src/calc.c', lines: [[1, 1]] }]) },
            gcovConfig({ utilities: ['ReportGenerator'] }));
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual(coverageCalls(reporter).map((o) => (o as { path: string, files: Array<{ path: string }> }))
            .map((o) => [o.path, o.files.map((f) => f.path)]), [[nested, [`${WS}/src/calc.c`]]]);
    });

    test("ReportGenerator's real report resolves every file, inside the project and above it", async () => {
        const report = `${WS}/build/artifacts/gcov/ReportGenerator/Cobertura.xml`;
        const world = coverageWorld({ [report]: fs.readFileSync(path.resolve(fixturesRoot, 'reportgenerator-5.5.11', 'cobertura-probe.xml'), 'utf8') },
            gcovConfig({ utilities: ['ReportGenerator'] }));
        world.write(`${WS}/src/Calculator.c`, '');
        world.write('/lib/Clamp.c', '');
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual((coverageCalls(reporter)[0] as { files: Array<{ path: string }> }).files.map((f) => f.path), ['/lib/Clamp.c', `${WS}/src/Calculator.c`]);
    });

    test('a project writing no Cobertura report runs with coverage and says what to configure', async () => {
        const world = coverageWorld({}, gcovConfig({ reports: [] }));
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.strictEqual(world.commandsMatching(/^ceedling gcov:/).length, 1);
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /:reports:/);
    });

    test('a project without the gcov plugin runs its tests as usual and says why there is no coverage', async () => {
        const world = new FakeCeedling();
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] })) } : undefined);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling (test|gcov):/), [`ceedling test:test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /gcov plugin/);
    });

    test("a build that fails explains a project's missing coverage configuration all the same", async () => {
        const world = coverageWorld({}, gcovConfig({ reports: [] }));
        world.handlers.unshift((command) => /^ceedling gcov:/.test(command) ? { error: true } : undefined);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /:reports:/);
    });

    // Its test errors already explain a failed build.
    test('a failed build in a project configured for coverage reports no coverage outcome', async () => {
        const world = coverageWorld();
        world.handlers.unshift((command) => /^ceedling gcov:/.test(command) ? { error: true } : undefined);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual(coverageCalls(reporter), []);
        assert.ok(reporter.of('errored').length > 0);
    });

    test('a report covering no source files says where gcovr looks', async () => {
        const world = coverageWorld({ [GCOVR_REPORT]: cobertura(['.'], []) });
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /:report_root:/);
    });

    test('a file whose candidates all fail to exist keeps its first', async () => {
        const world = coverageWorld({ [GCOVR_REPORT]: cobertura(['src', 'lib'], [{ filename: 'gone.c', lines: [[1, 1]] }]) });
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.deepStrictEqual((coverageCalls(reporter)[0] as { files: Array<{ path: string }> }).files.map((f) => f.path), [`${WS}/src/gone.c`]);
    });

    // Before 1.2.1, Ceedling's gcov: tasks take a bare name, so they can't tell the two files apart.
    // Ceedling 1.2.0 then refuses the name as ambiguous, and earlier versions take the first match.
    for (const [version, outcome] of [['1.2.0', /Ceedling 1\.2\.0 can't tell .* It stops with an ambiguous file reference error\. Ceedling 1\.2\.1 and later take its path\./], ['1.1.10-85ec551', /Ceedling 1\.1\.10 can't tell .* It may run the other file\. Ceedling 1\.2\.1 and later take its path\./]] as const) {
        test(`with Ceedling ${version}, a coverage run of one of two same-named test files warns what Ceedling does with its name`, async () => {
            const world = coverageWorld();
            world.version = version;
            world.testFiles = ['test/a/test_calc.c', 'test/b/test_calc.c'];
            for (const f of world.testFiles) world.write(`${WS}/${f}`, 'void test_add(void) {}\n');
            const logs: LogCall[] = [];
            const { engine, file } = await discovered(world, { logs });
            await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
            const warnings = logs.filter((l) => l.level === 'warn' && /test\/a\/test_calc\.c/.test(l.message) && /test\/b\/test_calc\.c/.test(l.message));
            assert.strictEqual(warnings.length, 1);
            assert.match(warnings[0].message, outcome);
        });
    }

    test('on Windows, counters and reports are found under the project, whatever the case of its path', async () => {
        const world = new FakeCeedling();
        world.resolvedConfig = gcovConfig();
        world.write('C:\\ws\\project.yml', ':project: {}\n');
        world.write('C:\\ws\\test\\test_calc.c', 'void test_add(void) {}\n');
        world.write('C:\\ws\\build\\gcov\\out\\test_calc\\calc.gcda', '');
        world.handlers.push((command) => /^ceedling gcov:/.test(command) ? { writes: {
            'C:\\ws\\build\\artifacts\\gcov\\cppunit_tests_report.xml': cppunit({ passed: ['test/test_calc.c::test_add'] }),
            'C:\\ws\\build\\artifacts\\gcov\\gcovr\\GcovCoverageCobertura.xml': cobertura(['.'], [{ filename: 'src\\calc.c', lines: [[1, 1]] }]),
        } } : undefined);
        const engine = makeEngine(world, { folder: 'c:\\ws', platform: 'win32' });
        const [project] = await engine.discover();
        const reporter = recordingReporter();
        await engine.runFile('default', project.files[0], reporter, token(), coverageMode('gcov'));
        assert.ok(!world.files.has('C:\\ws\\build\\gcov\\out\\test_calc\\calc.gcda'));
        assert.deepStrictEqual((coverageCalls(reporter)[0] as { files: Array<{ path: string }> }).files.map((f) => f.path), ['C:\\ws\\src\\calc.c']);
        assert.strictEqual(engine.keyOfPath('c:\\WS\\Src\\Calc.c'), engine.keyOfPath('C:\\ws\\src\\calc.c'));
    });

    test('an unreadable coverage report is reported as missing, naming it', async () => {
        const world = coverageWorld({ [GCOVR_REPORT]: '<coverage><packages>' });
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('gcov'));
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /GcovCoverageCobertura\.xml/);
    });

    test('a cancelled coverage run reports no coverage', async () => {
        const world = coverageWorld();
        const { engine, file } = await discovered(world);
        const cancel = token();
        world.handlers.unshift((command) => /^ceedling gcov:/.test(command)
            ? new Promise<Reply>((resolve) => setImmediate(() => { cancel.fire(); resolve({ error: true }); }))
            : undefined);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, cancel, coverageMode('gcov'));
        assert.deepStrictEqual(coverageCalls(reporter), []);
        assert.deepStrictEqual(reporter.of('skipped').length, leafIds(file.functions).length);
    });
});

// A resolved configuration enabling the Bullseye plugin, with its defaults as Ceedling merges them,
// and the environment it gives every Bullseye tool.
function bullseyeConfig(options: { xmlReport?: string, reportTask?: boolean, gcov?: boolean, environment?: string[] } = {}): string {
    return `:plugins:\n  :enabled:\n    - report_tests_log_factory\n    - bullseye\n${options.gcov === true ? '    - gcov\n' : ''}:unity:\n  :use_param_tests: true\n` +
        `:paths:\n  :test:\n    - "+:test/**"\n` +
        `:bullseye:\n  :report_task: ${options.reportTask === true}\n  :xml_report: ${options.xmlReport ?? ':cobertura'}\n` +
        (options.gcov === true ? ':gcov:\n  :reports:\n    - Cobertura\n' : '') +
        `:environment:\n${(options.environment ?? ['- :covfile: test.cov']).map((line) => `${line}\n`).join('')}`;
}

const BULLSEYE_REPORT = `${WS}/build/artifacts/bullseye/coverage.xml`;
const COVFILE = `${WS}/test.cov`;

// A project with the Bullseye plugin and a coverage file an earlier build instrumented, whose
// coverage tasks pass and write `writes` besides their CppUnit report, and whose covclear succeeds.
function bullseyeWorld(writes: Record<string, string> = { [BULLSEYE_REPORT]: CALC_COVERAGE }, config = bullseyeConfig()): FakeCeedling {
    const world = new FakeCeedling();
    world.resolvedConfig = config;
    world.write(`${WS}/src/calc.c`, 'int add(int a, int b) { return a + b; }\n');
    world.write(COVFILE, 'instrumented');
    world.handlers.push((command) => /^ceedling bullseye:/.test(command)
        ? { writes: { ...world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] }), 'build', 'bullseye'), ...writes } }
        : undefined);
    return world;
}

const resets = (world: FakeCeedling) => world.commands.filter((c) => /^covclear /.test(c.command));

suite('CeedlingEngine Bullseye coverage', () => {
    test('coverage is available through each plugin some project enables', async () => {
        assert.deepStrictEqual((await discovered(bullseyeWorld())).engine.coveragePlugins(), ['bullseye']);
        assert.deepStrictEqual((await discovered(bullseyeWorld(undefined, bullseyeConfig({ gcov: true })))).engine.coveragePlugins(), ['gcov', 'bullseye']);
    });

    // Ceedling 1.2.0, the plugin's first release, takes a bare name, as its gcov: tasks do.
    test("a file runs through bullseye:, with results from Bullseye's artifacts and coverage over the project's coverage file", async () => {
        const world = bullseyeWorld();
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling bullseye:/), [`ceedling bullseye:test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
        assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), ['test/test_calc.c::test_add']);
        assert.deepStrictEqual(coverageCalls(reporter), [{
            kind: 'report', path: BULLSEYE_REPORT, counters: COVFILE,
            files: [{ path: `${WS}/src/calc.c`, lines: [{ line: 1, hits: 2, branches: [] }, { line: 2, hits: 0, branches: [] }], functions: [] }],
        }]);
    });

    // Ruby's working directory has its symlinks resolved, and Bullseye names its sources from it, as on
    // macOS for a project beneath /var or /tmp. Coverage returns to the paths the editor shows.
    test("a report naming the project's directory with its symlinks resolved covers the files at the project's own paths", async () => {
        const probe = fs.readFileSync(path.resolve(fixturesRoot, 'bullseye-9.27.1', 'cobertura-probe.xml'), 'utf8').replace('<source>/tmp/probe/project/</source>', '<source>/private/ws/</source>');
        const world = bullseyeWorld({ [BULLSEYE_REPORT]: probe });
        world.realpaths.set(WS, '/private/ws');
        for (const file of [`${WS}/src/Calculator.c`, '/private/ws/src/Calculator.c', '/lib/Clamp.c', '/private/lib/Clamp.c']) world.write(file, '');
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.deepStrictEqual((coverageCalls(reporter)[0] as { files: Array<{ path: string }> }).files.map((f) => f.path).sort(), ['/lib/Clamp.c', `${WS}/src/Calculator.c`]);
    });

    test('from Ceedling 1.2.1, a Bullseye run names its file by path', async () => {
        const world = bullseyeWorld();
        world.version = '1.2.1';
        const { engine, file } = await discovered(world);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling bullseye:/), [`ceedling bullseye:test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
    });

    // covclear keeps the coverage file's instrumentation, so a delta build that compiles nothing
    // still measures. Deleting the file would leave nothing to measure into.
    test("covclear resets the coverage file once per request, in the project's directory and shell, before its first build", async () => {
        const world = bullseyeWorld();
        const { engine, file } = await discovered(world, { settings: { shellPath: '/bin/zsh' } });
        const mode = coverageMode('bullseye');
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        await engine.runFile('default', file, recordingReporter(), token(), mode);
        const run = world.commands.filter((c) => /^(covclear|ceedling bullseye:)/.test(c.command));
        assert.deepStrictEqual(run.map((c) => [c.command.replace(/ --force-test-rerun.*/, ''), c.cwd, c.shell]), [
            ['covclear -q --file test.cov', WS, '/bin/zsh'],
            ['ceedling bullseye:test_calc.c', WS, '/bin/zsh'],
            ['ceedling bullseye:test_calc.c', WS, '/bin/zsh'],
        ]);
        assert.ok(world.files.has(COVFILE));
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.strictEqual(resets(world).length, 2, 'a new request resets again');
    });

    test('a project without a coverage file yet has nothing to reset, and counters left to accumulate stay', async () => {
        const fresh = bullseyeWorld();
        fresh.files.delete(COVFILE);
        const { engine, file } = await discovered(fresh);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(resets(fresh), []);
        const kept = bullseyeWorld();
        const { engine: keeping, file: keptFile } = await discovered(kept, { settings: { coverageResetsCounters: false } });
        await keeping.runFile('default', keptFile, recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(resets(kept), []);
    });

    // Ceedling gives Bullseye's tools its :environment, e.g. a PATH holding them, and a floating
    // license's COVLM, which the plugin adds there.
    test("covclear runs with the environment Ceedling gives Bullseye's tools", async () => {
        const world = bullseyeWorld(undefined, bullseyeConfig({ environment: ['- :path: "/opt/bullseye/bin:/usr/bin"', '- :covfile: test.cov', '- :covlm: "/shared/bullseye.lmgr"'] }));
        const { engine, file } = await discovered(world);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        const env = resets(world)[0]?.env ?? {};
        assert.deepStrictEqual([env.PATH, env.COVLM], ['/opt/bullseye/bin:/usr/bin', '/shared/bullseye.lmgr']);
    });

    // A killed Bullseye tool holds a floating license for 10 minutes, so covclear is never killed
    // for a cancelled request. It is never started for one, and a hung one times out.
    test('covclear never starts for a cancelled request, and gets a timeout rather than the cancellation', async () => {
        const world = bullseyeWorld();
        const { engine, file } = await discovered(world);
        const cancelled = token();
        cancelled.fire();
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, cancelled, coverageMode('bullseye'));
        assert.deepStrictEqual(resets(world), []);
        assert.deepStrictEqual(coverageCalls(reporter), []);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.strictEqual(resets(world)[0]?.timeout, 120_000);
    });

    test('a failed reset is noticed, once per request, and the run goes on to report its coverage', async () => {
        const world = bullseyeWorld();
        world.handlers.unshift((command) => /^covclear /.test(command) ? { error: true, stderr: 'covclear: not found' } : undefined);
        const logs: LogCall[] = [];
        const { engine, file } = await discovered(world, { logs });
        const reporter = recordingReporter();
        const mode = coverageMode('bullseye');
        await engine.runFile('default', file, reporter, token(), mode);
        await engine.runFile('default', file, reporter, token(), mode);
        const [notice, ...reports] = coverageCalls(reporter) as Array<{ kind: string, message?: string }>;
        assert.strictEqual(notice.kind, 'notice');
        assert.match(notice.message ?? '', new RegExp(`'default'.*${COVFILE}.*earlier runs.*PATH.*ceedling bullseye:license`));
        assert.deepStrictEqual(reports.map((r) => r.kind), ['report', 'report']);
        assert.strictEqual(resets(world).length, 1);
        assert.ok(logs.some((l) => l.level === 'warn' && /covclear: not found/.test(l.message)), "covclear's output is logged");
    });

    test('projects in one directory share its coverage file and one reset, and projects apart reset their own', async () => {
        const run = async (a: string, b: string) => {
            const world = bullseyeWorld();
            const settings = twoProjects(world, a, b);
            for (const dir of ['fw', 'a', 'b']) world.write(`${WS}/${dir}/test.cov`, 'instrumented');
            for (const dir of ['fw', 'a', 'b']) world.write(`${WS}/${dir}/test/test_calc.c`, 'void test_add(void) {}\n');
            const engine = makeEngine(world, { settings });
            const projects = await engine.discover();
            const mode = coverageMode('bullseye');
            // eslint-disable-next-line no-await-in-loop -- one request's entries run in turn, as the controller runs them
            for (const project of projects) await engine.runFile(project.projectKey, project.files[0], recordingReporter(), token(), mode);
            return resets(world).map((c) => [c.cwd]);
        };
        assert.deepStrictEqual(await run('fw/a.yml', 'fw/b.yml'), [[`${WS}/fw`]]);
        assert.deepStrictEqual(await run('a', 'b'), [[`${WS}/a`], [`${WS}/b`]]);
    });

    // Bullseye records whether each probe ran, not how often, so a test run twice counts once.
    test("a function run's whole-file fallback clears nothing and resets nothing again", async () => {
        const world = bullseyeWorld();
        world.handlers.unshift((command) => /^ceedling bullseye:.*--test-case/.test(command)
            ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add', 'test/test_calc.c::test_add_more'] }), 'build', 'bullseye') }
            : undefined);
        const { engine, file } = await discovered(world);
        await engine.runFunction('default', file, file.functions[0], recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commands.map((c) => c.command).filter((c) => /^(covclear|ceedling bullseye:)/.test(c)), [
            'covclear -q --file test.cov',
            `ceedling bullseye:test_calc.c --test-case=test_add --force-test-rerun ${PROJECT_ARGS}`,
            `ceedling bullseye:test_calc.c --force-test-rerun ${PROJECT_ARGS}`,
        ]);
        assert.ok(world.files.has(COVFILE));
    });

    test("a native report is Bullseye's own XML, so the run says to choose Cobertura and never reads it", async () => {
        const world = bullseyeWorld({ [BULLSEYE_REPORT]: '<BullseyeCoverage/>' }, bullseyeConfig({ xmlReport: ':native' }));
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.deepStrictEqual(coverageCalls(reporter).map((c) => (c as { kind: string }).kind), ['missing']);
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /:bullseye: ↳ :xml_report: to :cobertura/);
        assert.ok(!world.reads.includes(BULLSEYE_REPORT));
    });

    test('reports deferred to the report:bullseye task are generated in the same run', async () => {
        const world = bullseyeWorld(undefined, bullseyeConfig({ reportTask: true }));
        const { engine, file } = await discovered(world);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling bullseye:/), [`ceedling bullseye:test_calc.c report:bullseye --force-test-rerun ${PROJECT_ARGS}`]);
    });

    test("a project without the run's plugin runs its tests plainly, and says why it has no coverage", async () => {
        const world = coverageWorld();
        world.handlers.push((command) => /^ceedling test:/.test(command) ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] })) } : undefined);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commandsMatching(/^ceedling (test|gcov|bullseye):/), [`ceedling test:test/test_calc.c --force-test-rerun ${PROJECT_ARGS}`]);
        assert.deepStrictEqual(reporter.of('passed').map((c) => c[1]), ['test/test_calc.c::test_add']);
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /doesn't enable Ceedling's Bullseye plugin/);
        assert.deepStrictEqual(resets(world), []);
    });

    test("a project enabling both plugins measures through the request's", async () => {
        const world = bullseyeWorld(undefined, bullseyeConfig({ gcov: true }));
        world.handlers.push((command) => /^ceedling gcov:/.test(command) ? { writes: world.reportWrite(cppunit({ passed: ['test/test_calc.c::test_add'] }), 'build', 'gcov') } : undefined);
        const { engine, file } = await discovered(world);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('gcov'));
        assert.deepStrictEqual(resets(world), []);
        await engine.runFile('default', file, recordingReporter(), token(), coverageMode('bullseye'));
        assert.deepStrictEqual(world.commandsMatching(/^(covclear|ceedling (gcov|bullseye):)/).map((c) => c.split(' ')[0] === 'covclear' ? 'covclear' : c.split(' ')[1]),
            ['gcov:test_calc.c', 'covclear', 'bullseye:test_calc.c']);
    });

    test('a stale report is deleted before each build, so a build writing none says what to check', async () => {
        const world = bullseyeWorld({});
        world.write(BULLSEYE_REPORT, CALC_COVERAGE);
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /wrote no coverage report.*covxml.*ceedling bullseye:license/);
    });

    test('a report covering no source files says what Bullseye leaves out', async () => {
        const world = bullseyeWorld({ [BULLSEYE_REPORT]: cobertura(['/ws/'], []) });
        const { engine, file } = await discovered(world);
        const reporter = recordingReporter();
        await engine.runFile('default', file, reporter, token(), coverageMode('bullseye'));
        assert.match((coverageCalls(reporter)[0] as { message: string }).message, /covers no source files.*test files, mocks/);
    });
});
