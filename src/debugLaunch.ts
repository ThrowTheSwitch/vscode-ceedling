// What a Testing view debug request debugs, and the launch configuration that debugs it. It has
// no `vscode` dependency. The controller starts the debug session.

import util from 'util';
import { type RunPlanEntry } from './runPlan';
import { type CeedlingFileNode } from './testModel';

// The launch.json token that stands for the built test executable, relative to Ceedling's test
// output directory.
const EXECUTABLE_TOKEN_TEXT = '${command:ceedlingExplorer.debugTestExecutable}';
const EXECUTABLE_TOKEN = /\$\{command:ceedlingExplorer\.debugTestExecutable\}/g;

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

// Why a debug session VS Code wouldn't start, as far as the extension can tell. A launch
// configuration whose program names a missing executable is the likeliest cause, so a missing
// executable is named, at the whole path the extension expected it.
export function debugStartFailure(configName: string, missing: string | undefined): string {
    const failed = `The debugger could not be started with '${configName}'.`;
    return missing === undefined
        ? `${failed} Check that configuration in launch.json.`
        : `${failed} No test executable exists at ${missing}, where the extension expected the build to leave it.`;
}

// What a debug build left missing, told before the debugger starts, since a debugger reports only
// that its program doesn't exist, if it reports anything.
export function missingExecutableWarning(missing: string): string {
    return `The build left no test executable at ${missing}, where the extension expected it. The debugger will likely fail to start.`;
}

// Whether the named configuration names the built executable anywhere, through the token. One that
// doesn't debugs whatever its own program names, which may be stale or another test's.
export function usesExecutableToken(configurations: readonly { name: string }[], name: string): boolean {
    const uses = (value: unknown): boolean => typeof value === 'string' ? value.includes(EXECUTABLE_TOKEN_TEXT)
        : typeof value === 'object' && value !== null && Object.values(value).some(uses);
    return uses(configurations.find((c) => c.name === name));
}

export function tokenUnusedWarning(configName: string): string {
    return `Launch configuration '${configName}' doesn't use ${EXECUTABLE_TOKEN_TEXT}, so it debugs whatever its program names, not the test executable the build just produced.`;
}

// An unexpected failure while debugging, shown as well as logged, so it is never silent.
export function debugError(fileId: string, error: unknown): string {
    const message = error instanceof Error ? error.message : util.format(error);
    return `Debugging ${fileId} failed: ${message}. The Ceedling Explorer log has the details.`;
}
