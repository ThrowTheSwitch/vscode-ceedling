import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// The release workflows' shell scripts, run through bash as the workflows run them. They run on
// Linux runners only, so Windows skips them.

// Compiled tests run from out-test/tests/unit, three levels below the repository.
const scripts = path.resolve(__dirname, '..', '..', '..', '.github', 'workflows');

type Run = { status: number | null, stdout: string, stderr: string };

function run(script: string, ...args: string[]): Run {
    return runWith({}, script, ...args);
}

function runWith(env: NodeJS.ProcessEnv, script: string, ...args: string[]): Run {
    const result = spawnSync('bash', [path.join(scripts, script), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// Stands in for curl in the rehearsal. The exchange is the request carrying a FederatedToken; any
// other is GitHub's token request. Each answers from FAKE_* variables: a status written as
// -w would, a body written to -o's file, or, with FAKE_*_FAIL, curl's network failure.
const FAKE_CURL = `#!/usr/bin/env bash
out=; exchange=
while [ $# -gt 0 ]; do
    case "$1" in
        -o) out="$2"; shift ;;
        *FederatedToken*) exchange=1 ;;
    esac
    shift
done
if [ -n "$exchange" ]; then
    echo exchange >> "$FAKE_LOG"
    [ -n "\${FAKE_EXCHANGE_FAIL:-}" ] && { echo 'curl: (6) Could not resolve host' >&2; exit 6; }
    printf '%s' "$FAKE_EXCHANGE_BODY" > "$out"; printf '%s' "$FAKE_EXCHANGE_STATUS"
else
    echo token >> "$FAKE_LOG"
    [ -n "\${FAKE_TOKEN_FAIL:-}" ] && { echo 'curl: (6) Could not resolve host' >&2; exit 6; }
    printf '%s' "$FAKE_TOKEN_BODY" > "$out"; printf '%s' "$FAKE_TOKEN_STATUS"
fi
`;

const CHANGELOG = [
    '# Changelog',
    '',
    'Preamble.',
    '',
    '---',
    '',
    '# [Unreleased]',
    '',
    '## Added',
    '',
    '* Next thing.',
    '',
    '---',
    '',
    '# [2.1.0] — 2026-12-10',
    '',
    '## Added',
    '',
    '* A feature.',
    '',
    '---',
    '',
    '* After a mid-section rule.',
    '',
    '<br/>',
    '',
    '---',
    '',
    '# [2.0.1] — 2026-08-31',
    '',
    '# [2x0x0] — not a version',
    '',
    '* Only matched if dots were wildcards.',
    '',
    '# [1.0.0] — 2025-09-14',
    '',
    '* The first.',
    '',
].join('\n');

suite('release scripts', function () {
    let directory: string;

    suiteSetup(function () {
        if (process.platform === 'win32') this.skip();
    });

    setup(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-scripts-'));
        fs.writeFileSync(path.join(directory, 'CHANGELOG.md'), CHANGELOG);
    });

    teardown(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    const changelog = () => path.join(directory, 'CHANGELOG.md');
    const notes = () => path.join(directory, 'notes.md');
    const read = (file: string) => fs.readFileSync(file, 'utf8');

    suite('extract_changelog.sh', () => {
        test('writes a version\'s section without its heading, trimming the trailing rules and blank lines', () => {
            const result = run('extract_changelog.sh', '2.1.0', changelog(), notes());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.strictEqual(read(notes()), '\n## Added\n\n* A feature.\n\n---\n\n* After a mid-section rule.\n');
        });

        test('takes Unreleased as a version', () => {
            const result = run('extract_changelog.sh', 'Unreleased', changelog(), notes());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.strictEqual(read(notes()), '\n## Added\n\n* Next thing.\n');
        });

        test('matches the dots in a version literally', () => {
            assert.strictEqual(run('extract_changelog.sh', '2.0.0', changelog(), notes()).status, 1);
        });

        test('fails for a version with no section, and for an empty one', () => {
            assert.strictEqual(run('extract_changelog.sh', '9.9.9', changelog(), notes()).status, 1);
            assert.strictEqual(run('extract_changelog.sh', '2.0.1', changelog(), notes()).status, 1);
        });

        test('fails for a missing changelog', () => {
            assert.strictEqual(run('extract_changelog.sh', '2.1.0', path.join(directory, 'missing.md'), notes()).status, 1);
        });
    });

    suite('release_notes.sh', () => {
        test('a release takes its version\'s section', () => {
            const result = run('release_notes.sh', 'v2.1.0', changelog(), notes());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.match(read(notes()), /\* A feature\./);
        });

        test('a release without its version\'s section fails, naming the fix', () => {
            const result = run('release_notes.sh', 'v2.2.0', changelog(), notes());
            assert.strictEqual(result.status, 2);
            assert.match(result.stderr, /# \[2\.2\.0\]/);
        });

        test('a prerelease takes its version\'s section when there is one', () => {
            const result = run('release_notes.sh', 'v2.1.0-pre.2', changelog(), notes());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.match(read(notes()), /\* A feature\./);
        });

        test('a prerelease falls back to Unreleased', () => {
            const result = run('release_notes.sh', 'v2.2.0-beta.1', changelog(), notes());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.match(read(notes()), /\* Next thing\./);
        });

        test('a prerelease with neither section leaves the notes to GitHub', () => {
            fs.writeFileSync(changelog(), '# Changelog\n\n# [1.0.0]\n\n* The first.\n');
            assert.strictEqual(run('release_notes.sh', 'v2.2.0-pre.1', changelog(), notes()).status, 1);
        });
    });

    suite('stamp_extension_version.sh', () => {
        const manifest = () => path.join(directory, 'package.json');
        const lock = () => path.join(directory, 'package-lock.json');
        const versions = () => [
            (JSON.parse(read(manifest())) as { version: string }).version,
            (JSON.parse(read(lock())) as { version: string }).version,
            (JSON.parse(read(lock())) as { packages: { '': { version: string } } }).packages[''].version,
        ];

        setup(() => {
            fs.writeFileSync(manifest(), JSON.stringify({ name: 'stamped', version: '2.1.0-dev' }, undefined, 2) + '\n');
            fs.writeFileSync(lock(), JSON.stringify({
                name: 'stamped', version: '2.1.0-dev', lockfileVersion: 3, requires: true,
                packages: { '': { name: 'stamped', version: '2.1.0-dev' } },
            }, undefined, 2) + '\n');
        });

        test('stamps a release tag\'s version into package.json and its lock file', () => {
            const result = run('stamp_extension_version.sh', 'v2.1.0', manifest());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.deepStrictEqual(versions(), ['2.1.0', '2.1.0', '2.1.0']);
        });

        test('keeps a prerelease tag\'s suffix', () => {
            const result = run('stamp_extension_version.sh', 'v2.1.0-pre.1', manifest());
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            assert.deepStrictEqual(versions(), ['2.1.0-pre.1', '2.1.0-pre.1', '2.1.0-pre.1']);
        });

        test('refuses a tag that isn\'t v and a version', () => {
            assert.strictEqual(run('stamp_extension_version.sh', 'release-2', manifest()).status, 1);
            assert.deepStrictEqual(versions(), ['2.1.0-dev', '2.1.0-dev', '2.1.0-dev']);
        });

        test('refuses a tag whose version isn\'t semantic', () => {
            assert.strictEqual(run('stamp_extension_version.sh', 'v2.1', manifest()).status, 1);
            assert.deepStrictEqual(versions(), ['2.1.0-dev', '2.1.0-dev', '2.1.0-dev']);
        });

        test('fails for a missing package.json', () => {
            assert.strictEqual(run('stamp_extension_version.sh', 'v2.1.0', path.join(directory, 'missing', 'package.json')).status, 1);
        });
    });

    suite('docs_deployment.sh', () => {
        function decide(tag: string, ...tags: string[]): Record<string, string> {
            const result = runWith({ TAGS: tags.join('\n') }, 'docs_deployment.sh', tag);
            assert.strictEqual(result.status, 0, result.stderr);
            return Object.fromEntries(result.stdout.trim().split('\n').map(line => {
                const equals = line.indexOf('=');
                return [line.slice(0, equals), line.slice(equals + 1)];
            }));
        }

        function assertDecision(decision: Record<string, string>, deploy: string, recipe: string, version: string): void {
            assert.deepStrictEqual([decision.deploy, decision.recipe, decision.version], [deploy, recipe, version]);
            assert.ok(decision.reason);
        }

        test('a release of the newest minor takes latest', () => {
            assertDecision(decide('v2.2.0', 'v2.1.0', 'v2.2.0'), 'true', 'docs-deploy-latest', '2.2.0');
        });

        test('a patch release publishes its minor release\'s x.y.0', () => {
            assertDecision(decide('v2.1.3', 'v2.1.0', 'v2.1.3'), 'true', 'docs-deploy-latest', '2.1.0');
        });

        test('a patch to an older minor leaves latest alone, comparing versions as numbers', () => {
            assertDecision(decide('v2.9.4', 'v2.9.0', 'v2.10.0'), 'true', 'docs-deploy', '2.9.0');
            assertDecision(decide('v2.9.4', 'v2.9.0', 'v3.0.0'), 'true', 'docs-deploy', '2.9.0');
            assertDecision(decide('v3.0.0', 'v2.9.0', 'v3.0.0'), 'true', 'docs-deploy-latest', '3.0.0');
        });

        test('a newer minor\'s prerelease doesn\'t keep a release from latest', () => {
            assertDecision(decide('v2.1.1', 'v2.1.0', 'v2.2.0-pre.1'), 'true', 'docs-deploy-latest', '2.1.0');
        });

        test('an unreleased minor\'s prereleases publish with the prerelease banner', () => {
            for (const tag of ['v2.2.0-pre.1', 'v2.2.0-beta.2', 'v2.2.0-alpha.10']) {
                assertDecision(decide(tag, 'v2.1.0', tag), 'true', 'docs-deploy-prerelease', '2.2.0');
            }
        });

        test('a prerelease of a released minor publishes nothing', () => {
            assertDecision(decide('v2.1.1-pre.1', 'v2.1.0'), 'false', '', '2.1.0');
            assertDecision(decide('v2.1.0-pre.3', 'v2.1.0'), 'false', '', '2.1.0');
        });

        test('a patch prerelease publishes nothing, even before its minor is released', () => {
            assertDecision(decide('v2.2.1-pre.1', 'v2.1.0'), 'false', '', '2.2.0');
        });

        test('the first release needs no earlier tag', () => {
            assertDecision(decide('v1.0.0'), 'true', 'docs-deploy-latest', '1.0.0');
        });

        test('refuses a tag that is neither a release nor a prerelease', () => {
            for (const tag of ['v2.1', '2.1.0', 'v2.1.0-rc.1', 'v2.1.0-pre', 'docs-2.1.0']) {
                const result = runWith({ TAGS: '' }, 'docs_deployment.sh', tag);
                assert.strictEqual(result.status, 1, tag);
                assert.match(result.stderr, /neither a release tag/);
            }
        });

        // The workflow runs `just <recipe>`, so a renamed recipe would fail only at a release.
        test('names only recipes the Justfile has', () => {
            const justfile = fs.readFileSync(path.resolve(scripts, '..', '..', 'Justfile'), 'utf8');
            for (const recipe of ['docs-deploy', 'docs-deploy-latest', 'docs-deploy-prerelease']) {
                assert.match(justfile, new RegExp(`^${recipe} VERSION:`, 'm'));
            }
        });
    });

    suite('rehearse_marketplace_exchange.sh', () => {
        const OIDC = 'OIDC-SECRET-TOKEN';
        const CREDENTIAL = 'MARKETPLACE-SECRET-CREDENTIAL';
        const log = () => path.join(directory, 'curl.log');
        const requests = () => fs.existsSync(log()) ? read(log()).trim().split('\n') : [];
        const rehearse = (env: NodeJS.ProcessEnv) => runWith({
            PATH: `${directory}${path.delimiter}${process.env.PATH ?? ''}`,
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example/?api-version=2.0',
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
            FAKE_LOG: log(),
            FAKE_TOKEN_STATUS: '200', FAKE_TOKEN_BODY: JSON.stringify({ value: OIDC }),
            FAKE_EXCHANGE_STATUS: '200', FAKE_EXCHANGE_BODY: JSON.stringify({ credential: CREDENTIAL }),
            ...env,
        }, 'rehearse_marketplace_exchange.sh', 'throw-the-switch');
        // A secret may appear only in the line that masks it, before anything else prints it.
        const unmasked = (result: Run, secret: string) => (result.stdout + result.stderr).split('\n')
            .filter((line) => line.includes(secret) && line !== `::add-mask::${secret}`);

        setup(() => {
            fs.writeFileSync(path.join(directory, 'curl'), FAKE_CURL, { mode: 0o755 });
        });

        test('passes when the Marketplace issues a credential, masking both secrets first', () => {
            const result = rehearse({});
            assert.strictEqual(result.status, 0, result.stdout + result.stderr);
            const lines = result.stdout.trim().split('\n');
            assert.deepStrictEqual(lines.slice(0, 2), [`::add-mask::${OIDC}`, `::add-mask::${CREDENTIAL}`]);
            assert.match(lines[2] ?? '', /issued a publishing credential for 'throw-the-switch'/);
        });

        test('fails without GitHub\'s token request, naming the permission', () => {
            const result = rehearse({ ACTIONS_ID_TOKEN_REQUEST_URL: '' });
            assert.strictEqual(result.status, 1);
            assert.match(result.stderr, /id-token: write/);
            assert.deepStrictEqual(requests(), []);
        });

        test('fails when GitHub returns no token, before any exchange', () => {
            const result = rehearse({ FAKE_TOKEN_BODY: '{}' });
            assert.strictEqual(result.status, 1);
            assert.match(result.stderr, /OIDC token request returned no token/);
            assert.deepStrictEqual(requests(), ['token']);
        });

        test('names the request that couldn\'t connect', () => {
            const token = rehearse({ FAKE_TOKEN_FAIL: '1' });
            assert.strictEqual(token.status, 1);
            assert.match(token.stderr, /OIDC token request failed/);
            fs.rmSync(log());
            const exchange = rehearse({ FAKE_EXCHANGE_FAIL: '1' });
            assert.strictEqual(exchange.status, 1);
            assert.match(exchange.stderr, /Marketplace exchange failed/);
        });

        test('shows the Marketplace\'s reason for a refusal, and no secret', () => {
            const result = rehearse({ FAKE_EXCHANGE_STATUS: '401', FAKE_EXCHANGE_BODY: '{"message":"No matching policy"}' });
            assert.strictEqual(result.status, 1);
            assert.match(result.stderr, /HTTP 401/);
            assert.match(result.stderr, /No matching policy/);
            assert.deepStrictEqual(unmasked(result, OIDC), []);
        });

        test('prints nothing of a success that carries no credential', () => {
            const result = rehearse({ FAKE_EXCHANGE_BODY: JSON.stringify({ token: CREDENTIAL }) });
            assert.strictEqual(result.status, 1);
            assert.match(result.stderr, /returned no credential/);
            assert.deepStrictEqual(unmasked(result, CREDENTIAL), []);
        });
    });
});
