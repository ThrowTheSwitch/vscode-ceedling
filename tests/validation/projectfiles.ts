// Which project file a project loads, against Ceedling's own lookup in the same directory, and the
// name the project then shows. Each file sets its own `:project` ↳ `:name`, so the engine's label,
// read from the real dumpconfig, tells which file loaded:
// - project.yml alone loads on every version, labeled by its name.
// - ceedling.yml alone loads from 1.2.0, as Ceedling finds it. Before, Ceedling finds no project
//   file, and the engine's load error names the fixes.
// - Both files: from 1.2.0, Ceedling and the engine refuse the ambiguity. Before, both load
//   project.yml.
// - ceedling.yml named in a project path loads on every version, as `--project` names it.
// - A launcher handing off, through WHICH_CEEDLING, to an installation from before 1.2.0 refuses a
//   lone ceedling.yml whatever its own release, since that installation looks again itself.
// Each project that loads also runs its test, so the file that named it builds as well.
//
// usage: node projectfiles.js
import * as fs from 'fs';
import semver from 'semver';
import { CeedlingLoadError } from '../../src/ceedlingProjectConfig';
import { ceedlingRelease } from '../../src/ceedlingVersions';
import { capabilities, ceedlingAlone, ceedlingVersion, fileOf, INSTALLATIONS, main, makeEngine, only, parseArgs, recordingReporter, stage, token, WS } from './harness';

const PROJECT = `${WS}/project`;
const TEST = 'test/test_one.c';
const PROJECT_FILES = ['project.yml', 'ceedling.yml'] as const;
type ProjectFile = typeof PROJECT_FILES[number];
const NAME: Record<ProjectFile, string> = { 'project.yml': 'From project.yml', 'ceedling.yml': 'From ceedling.yml' };

// What the engine made of the project: its label and its test's result, or its load error.
type Outcome = { label: string, result: string | undefined } | { error: string };

// The files present, the project path, the command Ceedling runs alone, and the label the engine
// shows. An undefined label means both refuse, the engine with `refusal` and Ceedling with `ceedlingRefusal`.
type Case = { name: string, files: ProjectFile[], path: string, ceedling: string[], label: string | undefined, refusal?: RegExp, ceedlingRefusal?: RegExp };

const describeLoad = (outcome: Outcome) => 'error' in outcome ? `load error: ${outcome.error}` : `'${outcome.label}', ${TEST} ${outcome.result ?? 'not run'}`;

// Leaves only `files` in the project, then discovers it through `path` and runs its test.
async function load(files: readonly ProjectFile[], path: string): Promise<Outcome> {
    for (const file of PROJECT_FILES) fs.rmSync(`${PROJECT}/${file}`, { force: true });
    for (const file of files) fs.copyFileSync(`${WS}/configs/${file}`, `${PROJECT}/${file}`);
    const { engine } = makeEngine({ projects: [{ path }] });
    try {
        const project = only(await engine.discover());
        const reporter = recordingReporter();
        await engine.runFile(project.projectKey, fileOf(project, TEST), reporter, token());
        return { label: project.label, result: reporter.results.get(`${TEST}::test_one`) };
    } catch (error) {
        if (error instanceof CeedlingLoadError) return { error: error.message };
        throw error;
    } finally {
        engine.dispose();
    }
}

main('projectfiles', async (checks) => {
    parseArgs([]);
    stage('tests/validation/workspaces/projectfiles');
    const own = ceedlingVersion();
    const lookup = capabilities().ceedlingYml;
    console.log(`Ceedling ${own}: ceedling.yml is ${lookup ? '' : 'not '}a default project file`);

    const check = async ({ name, files, path, ceedling, label, refusal, ceedlingRefusal }: Case) => {
        const outcome = await load(files, path);
        const alone = ceedlingAlone(ceedling, PROJECT);
        const aloneText = alone.runs ? 'runs' : `fails: ${alone.exception ?? alone.output.trim().split('\n').pop() ?? ''}`;
        console.log(`${name}: ${describeLoad(outcome)}; ceedling ${ceedling.join(' ')} ${aloneText}`);
        if (label === undefined) {
            checks.expect('error' in outcome && refusal?.test(outcome.error) === true, `${name}: expected a load error matching ${String(refusal)}, got ${describeLoad(outcome)}`);
            checks.expect(!alone.runs && ceedlingRefusal?.test(alone.output) === true, `${name}: expected Ceedling alone to refuse with ${String(ceedlingRefusal)}, but it ${aloneText}`);
        } else {
            checks.expect(!('error' in outcome) && outcome.label === label && outcome.result === 'passed', `${name}: expected '${label}' with ${TEST} passed, got ${describeLoad(outcome)}`);
            checks.expect(alone.runs, `${name}: the engine loads it, but Ceedling alone ${aloneText}`);
        }
    };

    const cases: Case[] = [
        { name: 'project.yml alone', files: ['project.yml'], path: 'project', ceedling: ['files:test'], label: NAME['project.yml'] },
        {
            name: 'ceedling.yml alone', files: ['ceedling.yml'], path: 'project', ceedling: ['files:test'], label: lookup ? NAME['ceedling.yml'] : undefined,
            refusal: /Only ceedling\.yml exists.*Rename it project\.yml/s, ceedlingRefusal: /default \.\/project\.yml not found/,
        },
        {
            name: 'both files', files: ['project.yml', 'ceedling.yml'], path: 'project', ceedling: ['files:test'], label: lookup ? undefined : NAME['project.yml'],
            refusal: /Both project\.yml and ceedling\.yml exist/, ceedlingRefusal: /Ambiguous default project file/,
        },
        { name: 'ceedling.yml in a project path', files: ['ceedling.yml'], path: 'project/ceedling.yml', ceedling: ['--project', 'ceedling.yml', 'files:test'], label: NAME['ceedling.yml'] },
    ];
    for (const one of cases) {
        // eslint-disable-next-line no-await-in-loop -- each case rewrites the one project
        await check(one);
    }

    // The newest other installation from before 1.2.0 that this launcher can run.
    const releaseOf = (name: string) => ceedlingRelease(name) ?? name;
    const older = !fs.existsSync(INSTALLATIONS) ? [] : fs.readdirSync(INSTALLATIONS)
        .filter((name) => semver.lt(releaseOf(name), '1.2.0') && semver.lt(releaseOf(name), own)).sort((a, b) => semver.rcompare(releaseOf(a), releaseOf(b)));
    for (const file of PROJECT_FILES) fs.rmSync(`${PROJECT}/${file}`, { force: true });
    fs.copyFileSync(`${WS}/configs/project.yml`, `${PROJECT}/project.yml`);
    const installation = older.find((name) => {
        process.env.WHICH_CEEDLING = `${INSTALLATIONS}/${name}`;
        return ceedlingAlone(['files:test'], PROJECT).runs;
    });
    if (installation === undefined) {
        delete process.env.WHICH_CEEDLING;
        console.log('hand-off: skipped, since the launcher runs no older installation from before 1.2.0');
        return;
    }
    process.env.WHICH_CEEDLING = `${INSTALLATIONS}/${installation}`;
    try {
        await check({
            name: `ceedling.yml alone, handed off to ${installation}`, files: ['ceedling.yml'], path: 'project', ceedling: ['files:test'], label: undefined,
            refusal: /Only ceedling\.yml exists/, ceedlingRefusal: /default \.\/project\.yml not found/,
        });
    } finally {
        delete process.env.WHICH_CEEDLING;
    }
});
