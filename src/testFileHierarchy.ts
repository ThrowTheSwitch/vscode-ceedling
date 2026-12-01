// A project's test files grouped by folder, for ceedlingExplorer.testFileHierarchy, which nests each
// file in the Testing view under one node per folder of its path. It has no `vscode` dependency.
import type { PlatformPaths } from './platformPaths';
import type { CeedlingFileNode } from './testModel';

export type TestFolder = {
    // The folder's path within the project, '/'-separated with a trailing '/', so it never equals
    // a test file's id.
    id: string,
    // The folder's own name, with a trailing '/' marking it a directory.
    label: string,
    folders: TestFolder[],
    files: CeedlingFileNode[],
};

// The root, with an empty id, holds the top-level folders and the files in no folder, including
// any outside the project.
export function groupByFolder(files: readonly CeedlingFileNode[], projectAbsPath: string, paths: PlatformPaths): TestFolder {
    const root: TestFolder = { id: '', label: '', folders: [], files: [] };
    for (const file of files) {
        let folder = root;
        for (const name of pathInProject(file.absPath, projectAbsPath, paths)?.split('/').slice(0, -1) ?? []) {
            const id = `${folder.id}${name}/`;
            let child = folder.folders.find((f) => f.id === id);
            if (child === undefined) {
                child = { id, label: `${name}/`, folders: [], files: [] };
                folder.folders.push(child);
            }
            folder = child;
        }
        folder.files.push(file);
    }
    return root;
}

// A folder's own files first, then each subfolder's.
export function filesInFolder(folder: TestFolder): CeedlingFileNode[] {
    return [...folder.files, ...folder.folders.flatMap((child) => filesInFolder(child))];
}

// A file's path within its project, '/'-separated, or undefined for a file outside it. Ceedling
// lists a file as its :paths ↳ :test entry names it, so a file inside the project may still be
// listed through `..` or by an absolute path. Its resolved path tells.
export function pathInProject(absPath: string, projectAbsPath: string, paths: PlatformPaths): string | undefined {
    const relative = paths.relative(projectAbsPath, absPath);
    const names = relative.split(paths.sep);
    // Across Windows drives, relative() gives back the absolute path.
    return names[0] === '..' || paths.isAbsolute(relative) ? undefined : names.join('/');
}
