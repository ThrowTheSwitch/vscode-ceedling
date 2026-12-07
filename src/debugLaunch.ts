// What a Testing view debug request debugs, and the launch configuration that debugs it. It has
// no `vscode` dependency. The controller starts the debug session.

import util from 'util';
import type { PlatformPaths } from './platformPaths';
import { type RunPlanEntry } from './runPlan';
import { type CeedlingFileNode } from './testModel';

// The launch.json token that stands for the built test executable, relative to Ceedling's test
// output directory.
const EXECUTABLE_TOKEN_TEXT = '${command:ceedlingExplorer.debugTestExecutable}';
const EXECUTABLE_TOKEN = new RegExp(EXECUTABLE_TOKEN_TEXT.replace(/[$.{}]/g, '\\$&'), 'g');
// The workspace folder's variables, `${workspaceRoot}` being its older name.
const WORKSPACE_FOLDER = /\$\{(?:workspaceFolder|workspaceRoot)\}/g;

// Ceedling builds a whole test file into one executable, so a request covering several files
// debugs the first. `severalFiles` says the rest were left out.
export function debugTarget(plan: readonly RunPlanEntry[]): { file: CeedlingFileNode, severalFiles: boolean } | undefined {
    const files = plan.flatMap((entry) => entry.kind === 'project' ? entry.files : [entry.file]);
    const file = files[0];
    if (!file) {
        return undefined;
    }
    return { file, severalFiles: new Set(files.map((f) => `${f.projectKey}::${f.id}`)).size > 1 };
}

// A copy of the named configuration with the executable's path spliced into every occurrence of
// the token. VS Code never resolves the token itself, so debugging doesn't depend on when it
// would. undefined when launch.json has no configuration of that name.
export function resolveLaunchConfig<Config extends { name: string }>(configurations: readonly Config[], name: string, executableSubpath: string): Config | undefined {
    const found = configurations.find((c) => c.name === name);
    if (!found) {
        return undefined;
    }
    return splice(found, executableSubpath) as Config;
}

// A deep copy with the token replaced in every string. Replacing within strings, rather than in
// serialized JSON, keeps a backslash or quote in the path from being read as JSON escaping.
function splice(value: unknown, executableSubpath: string): unknown {
    if (typeof value === 'string') {
        return value.replace(EXECUTABLE_TOKEN, () => executableSubpath);
    }
    if (Array.isArray(value)) {
        return value.map((element) => splice(element, executableSubpath));
    }
    if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(Object.entries(value).map(([key, element]) => [key, splice(element, executableSubpath)]));
    }
    return value;
}

// Why a debug session VS Code wouldn't start, as far as the extension can tell. A missing
// executable, which a warning has already named, is the likeliest cause.
export function debugStartFailure(configName: string, missing: boolean): string {
    return missing
        ? `The debugger could not be started with '${configName}', likely because the test executable is missing, as the warning before this one says.`
        : `The debugger could not be started with '${configName}'. Check that configuration in launch.json.`;
}

// Whether the named configuration names the built executable anywhere, through the token. One that
// doesn't debugs whatever its own program names, which may be stale or another test's.
export function usesExecutableToken(configurations: ReadonlyArray<{ name: string, [key: string]: unknown }>, name: string): boolean {
    const uses = (value: unknown): boolean => typeof value === 'string' ? value.includes(EXECUTABLE_TOKEN_TEXT)
        : typeof value === 'object' && value !== null && Object.values(value).some(uses);
    return uses(configurations.find((c) => c.name === name));
}

// The whole paths the named configuration gives its debugger through the token, e.g. its `program`, so the
// controller can check each exists. Only a value that resolves to an absolute path, with nothing
// but the workspace folder for a variable, counts. Any other variable, such as `${config:…}`, is
// VS Code's to resolve, and text around a path, such as `--exe=…`, makes it no path.
export function programPaths(configurations: ReadonlyArray<{ name: string, [key: string]: unknown }>, name: string, executableSubpath: string, workspaceFolder: string, paths: PlatformPaths): string[] {
    const found: string[] = [];
    const visit = (value: unknown): void => {
        if (typeof value === 'string') {
            if (value.includes(EXECUTABLE_TOKEN_TEXT)) {
                const resolved = value.replace(EXECUTABLE_TOKEN, () => executableSubpath).replace(WORKSPACE_FOLDER, () => workspaceFolder);
                if (!resolved.includes('${') && paths.isAbsolute(resolved)) {
                    found.push(paths.normalize(resolved));
                }
            }
        } else if (typeof value === 'object' && value !== null) {
            Object.values(value).forEach(visit);
        }
    };
    visit(configurations.find((c) => c.name === name));
    return found;
}

// What to tell before the debugger starts, so it never shows only a symptom of a problem the
// extension already sees. `absPath` is the executable the build left, or expected and `missing`.
// A configuration without the token debugs its own program, so the miss can't stop it, and it is
// told once a session. `absentPrograms` are its paths that hold no file.
export function debugNotices(options: {
    configName: string, absPath: string, missing: boolean, usesToken: boolean, warnedTokenUnused: boolean, absentPrograms: readonly string[],
}): string[] {
    const { configName, absPath, missing, usesToken } = options;
    const notices: string[] = [];
    if (missing) {
        notices.push(`The build left no test executable at ${absPath}, where the extension expected it.${usesToken ? ' The debugger will likely fail to start.' : ''}`);
    }
    if (!usesToken && !options.warnedTokenUnused) {
        notices.push(`Launch configuration '${configName}' doesn't use ${EXECUTABLE_TOKEN_TEXT}, so it may not debug the test executable the build just produced.`);
    }
    if (!missing) {
        notices.push(...options.absentPrograms.map((program) => `Launch configuration '${configName}' names ${program}, which doesn't exist. The build left the test executable at ${absPath}.`));
    }
    return notices;
}

// An unexpected failure while debugging, shown as well as logged, so it is never silent.
export function debugError(fileId: string, error: unknown): string {
    const message = (error instanceof Error ? error.message : util.format(error)).replace(/\.$/, '');
    return `Debugging ${fileId} failed: ${message}. The Ceedling Explorer log has the details.`;
}
