// The test tree discovery produces, and the interface a run reports results through. Engine and
// controller share these types. Ids are scoped to one project, as `file::function` for a
// function and `file::function(args)` for a parameterized case, matching the names in Ceedling's
// reports.

import { type CoverageReport } from './coberturaReport';
import { COVERAGE_PLUGIN, type CoveragePlugin } from './coveragePlugins';

export type CeedlingTestCase = { id: string, label: string, line: number };

export type CeedlingTestFunction = {
    id: string,
    label: string,
    line: number,
    // Empty unless the function is parameterized, in which case only the cases get results.
    cases: CeedlingTestCase[],
};

export type CeedlingFileNode = {
    // The project-relative path `ceedling files:test` lists, e.g. `test/test_foo.c`.
    id: string,
    label: string,
    absPath: string,
    projectKey: string,
    functions: CeedlingTestFunction[],
};

// `name` is the project's own, from settings or its configuration. `label` falls back to its key.
export type CeedlingProjectNode = { projectKey: string, label: string, name?: string, files: CeedlingFileNode[] };

// What a coverage run found: the report read, or why there is none to show. A notice says what
// limits a report it still shows.
export type CoverageOutcome =
    | ({ kind: 'report' } & CoverageReport)
    | { kind: 'missing', message: string }
    | { kind: 'notice', message: string };

// A run's results for one project. The controller maps ids onto TestItems.
export interface RunReporter {
    started(id: string): void;
    passed(id: string): void;
    // `line` is 0-based, in the test's own file.
    failed(id: string, message: string, line?: number): void;
    skipped(id: string): void;
    // `location` names the compiler diagnostic that best explains a missing report. Its file
    // may be a header or source file rather than the test file.
    errored(id: string, message: string, location?: { file: string, line: number }): void;
    appendOutput(text: string): void;
    // Once per completed coverage build, and for a notice before one.
    coverage(outcome: CoverageOutcome): void;
}

// The ids that receive results: each parameterized function's cases, else the function itself.
export function leafIds(functions: readonly CeedlingTestFunction[]): string[] {
    return functions.flatMap((fn) => fn.cases.length > 0 ? fn.cases.map((c) => c.id) : [fn.id]);
}

// A function's id and each of its cases' ids.
export function functionIds(fn: CeedlingTestFunction): string[] {
    return [fn.id, ...fn.cases.map((c) => c.id)];
}

// Every id within a file, the file's own included, for marking a whole file started or errored.
export function allIds(file: CeedlingFileNode): string[] {
    return [file.id, ...file.functions.flatMap(functionIds)];
}

// A folder's entry in the Testing view: its only project's name, else the folder's name with a
// trailing '/' marking a directory. With several projects, each node beneath carries its own name.
export function controllerLabel(folderName: string, projects: readonly Pick<CeedlingProjectNode, 'name'>[]): string {
    return (projects.length === 1 ? projects[0]?.name : undefined) ?? `${folderName}/`;
}

// A folder offering one coverage plugin offers plain Coverage. With several, each profile names its own.
export function coverageProfileLabel(plugin: CoveragePlugin, offered: readonly CoveragePlugin[]): string {
    return offered.length > 1 ? `Coverage (${COVERAGE_PLUGIN[plugin].label})` : 'Coverage';
}
