// Every test case the extension discovers must be one Ceedling reports, under the same name. The
// project holds the fixture files whose names follow Unity's harder rules: test_unity_parity.c, and
// from 1.2.4 test_param_literals.c, whose cases hold braces, as earlier releases can't build. Run as
// a project, then file by file, each discovered case must pass, and Ceedling's own report must name
// exactly those cases. Unity's runner generator changes with Ceedling, so a release that names a
// case another way fails here.
//
// usage: node cases.js
import * as fs from 'fs';
import { leafIds } from '../../src/testModel';
import { parseCppUnitReport } from '../../src/testResults';
import { capabilities, ceedlingVersion, main, makeEngine, only, parseArgs, recordingReporter, stage, tally, token, WS } from './harness';

const LITERALS = ['test_param_literals.c', 'point.h'];

main('cases', async (checks) => {
    parseArgs([]);
    stage('tests/fixtures/capture/project.yml', 'project/project.yml');
    const braced = capabilities().bracedTestArguments;
    for (const name of ['test_unity_parity.c', ...(braced ? LITERALS : [])]) stage(`tests/fixtures/source/${name}`, `project/test/${name}`);
    const { engine } = makeEngine({ projects: [{ path: 'project', debugLaunchConfig: 'dbg' }] });
    const project = only(await engine.discover());
    console.log(`Ceedling ${ceedlingVersion()}: ${project.files.map((f) => `${f.id} (${leafIds(f.functions).length} cases)`).join(', ')}`);

    const check = async (label: string, discovered: string[], run: (reporter: ReturnType<typeof recordingReporter>) => Promise<void>) => {
        const reporter = recordingReporter();
        await run(reporter);
        const reported = await parseCppUnitReport(fs.readFileSync(`${WS}/project/build/artifacts/test/cppunit_tests_report.xml`, 'utf8'));
        const names = reported.passed.map((t) => t.name).sort();
        checks.expect(names.join('\n') === [...discovered].sort().join('\n'), `${label}: Ceedling reported ${names.join(' | ')}, but the extension discovered ${discovered.join(' | ')}`);
        checks.expect(discovered.length > 0 && discovered.every((id) => reporter.results.get(id) === 'passed'), `${label}: ${tally(reporter.results)}`);
    };
    await check('the project', project.files.flatMap((f) => leafIds(f.functions)), (r) => engine.runProjectAll('project', project.files, r, token()));
    for (const file of project.files) {
        // eslint-disable-next-line no-await-in-loop -- each run's report replaces the last one's
        await check(file.id, leafIds(file.functions), (r) => engine.runFile('project', file, r, token()));
    }
    engine.dispose();
});
