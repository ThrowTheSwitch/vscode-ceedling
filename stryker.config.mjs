// Mutation testing with StrykerJS, run in the sidecar by `just mutate`. Stryker changes the
// extension's source one small way at a time, a mutant, and runs the unit tests against each.
// A mutant no test fails on survives, and marks code the tests run but don't check. See
// docs/Development.md.

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
    // `just mutate <files…>` narrows this with --mutate.
    mutate: ['src/**/*.ts'],

    // The unit tests run as `npm run test:unit` runs them: compiled by tsc, then run by Mocha. The
    // mutants are compiled together, once, and each test run switches one on.
    buildCommand: 'npx tsc -p test.tsconfig.json',
    testRunner: 'mocha',
    mochaOptions: {
        spec: ['out-test/tests/unit/**/*.test.js'],
        ui: 'tdd',
    },
    // Runs only the tests that reach a mutant, rather than every test for every mutant.
    coverageAnalysis: 'perTest',

    // Type-checks each mutant first. One that wouldn't compile is discarded as a compile error, so
    // a survivor is a gap in the tests, never a type error the compiler would have caught.
    checkers: ['typescript'],
    tsconfigFile: 'test.tsconfig.json',
    // The one build compiles every mutant together, which can widen a type a test relies on. Stryker
    // turns off type checking there, in tests/ as in src/, and the checker above checks each alone.
    disableTypeChecks: '{src,tests}/**/*.ts',

    // Reuses results for mutants whose code and tests haven't changed since the last run.
    // `just mutate --force` runs them all. The results file is gitignored.
    incremental: true,
    incrementalFile: 'reports/stryker-incremental.json',

    // The HTML report lands in reports/mutation/mutation.html. The sidecar has no terminal, which
    // Stryker's redrawn progress bar needs, so progress prints as lines.
    reporters: ['clear-text', 'progress-append-only', 'html'],

    // Stryker copies the project into a sandbox for each run. Build output, reports, and the
    // docs site's files are rebuilt or unused there. Each is anchored at the root, since an
    // unanchored `coverage/` would also drop the validation suites' coverage workspace.
    ignorePatterns: ['/out/', '/out-test/', '/out-validate/', '/coverage/', '/site/', '/.docsenv/', '/.vscode-test/', '/tests/manual/**/build/', '/*.vsix'],
};
