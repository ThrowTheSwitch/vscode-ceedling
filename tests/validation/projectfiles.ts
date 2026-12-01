// Which project file a project loads, against Ceedling's own lookup in the same directory, and the
// name the project then shows. Each file sets its own `:project` ↳ `:name`, so the engine's label,
// read from the real dumpconfig, tells which file loaded:
// - project.yml alone loads on every version, labeled by its name.
// - ceedling.yml alone loads from 1.2.0, as Ceedling finds it. Before, Ceedling finds no project
//   file, and the engine's load error names the fixes.
// - Both files: from 1.2.0, Ceedling and the engine refuse the ambiguity. Before, both load
//   project.yml.
// - ceedling.yml named in a project path loads on every version, as `--project` names it.
// A project that loads runs its test, so the file Ceedling loaded also builds.
//
// usage: node projectfiles.js
import * as fs from 'fs';
import { CeedlingLoadError } from '../../src/ceedlingProjectConfig';
import { capabilities, ceedlingAlone, ceedlingVersion, fileOf, main, makeEngine, only, parseArgs, recordingReporter, stage, token, WS } from './harness';

const PROJECT = `${WS}/project`;
const TEST = 'test/test_one.c';
const PROJECT_FILES = ['project.yml', 'ceedling.yml'] as const;
type ProjectFile = typeof PROJECT_FILES[number];
const NAME: Record<ProjectFile, string> = { 'project.yml': 'From project.yml', 'ceedling.yml': 'From ceedling.yml' };

// What the engine made of the project: its label and its test's result, or its load error.
type Outcome = { label: string, result: string | undefined } | { error: string };

const describe = (outcome: Outcome) => 'error' in outcome ? `load error: ${outcome.error}` : `'${outcome.label}', ${TEST} ${outcome.result ?? 'not run'}`;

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
    const lookup = capabilities().ceedlingYml;
    console.log(`Ceedling ${ceedlingVersion()}: ceedling.yml is ${lookup ? '' : 'not '}a default project file`);

    // Each case: the files present, the project path, what Ceedling alone runs, and the label a load shows.
    const cases: Array<{ name: string, files: ProjectFile[], path: string, ceedling: string[], label: string | undefined, refusal?: RegExp }> = [
        { name: 'project.yml alone', files: ['project.yml'], path: 'project', ceedling: ['files:test'], label: NAME['project.yml'] },
        {
            name: 'ceedling.yml alone', files: ['ceedling.yml'], path: 'project', ceedling: ['files:test'],
            label: lookup ? NAME['ceedling.yml'] : undefined, refusal: /only ceedling\.yml.*Rename it project\.yml/s,
        },
        {
            name: 'both files', files: ['project.yml', 'ceedling.yml'], path: 'project', ceedling: ['files:test'],
            label: lookup ? undefined : NAME['project.yml'], refusal: /Both project\.yml and ceedling\.yml exist/,
        },
        { name: 'ceedling.yml in a project path', files: ['ceedling.yml'], path: 'project/ceedling.yml', ceedling: ['--project', 'ceedling.yml', 'files:test'], label: NAME['ceedling.yml'] },
    ];
    for (const { name, files, path, ceedling, label, refusal } of cases) {
        // eslint-disable-next-line no-await-in-loop -- each case rewrites the one project
        const outcome = await load(files, path);
        const alone = ceedlingAlone(ceedling, PROJECT);
        console.log(`${name}: ${describe(outcome)}; ceedling ${ceedling.join(' ')} ${alone.runs ? 'runs' : `fails: ${alone.exception ?? alone.output.trim().split('\n').pop() ?? ''}`}`);
        checks.expect(alone.runs === (label !== undefined), `${name}: Ceedling alone ${alone.runs ? 'runs' : 'fails'}, but the engine should ${label === undefined ? 'refuse' : 'load'} it`);
        if (label === undefined) {
            checks.expect('error' in outcome && refusal !== undefined && refusal.test(outcome.error), `${name}: expected a load error matching ${String(refusal)}, got ${describe(outcome)}`);
        } else {
            checks.expect(!('error' in outcome) && outcome.label === label && outcome.result === 'passed', `${name}: expected '${label}' with ${TEST} passed, got ${describe(outcome)}`);
        }
    }
    if (lookup) {
        // Ceedling's own refusal, which the engine's message stands in for.
        for (const file of PROJECT_FILES) fs.copyFileSync(`${WS}/configs/${file}`, `${PROJECT}/${file}`);
        const alone = ceedlingAlone(['files:test'], PROJECT);
        checks.expect(/Ambiguous default project file/.test(alone.output), `both files: Ceedling alone should report the ambiguity, got ${alone.output.trim().slice(-300)}`);
    }
});
