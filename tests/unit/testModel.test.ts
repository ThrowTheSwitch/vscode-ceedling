import * as assert from 'assert';
import { controllerLabel, coverageProfileLabel } from '../../src/testModel';

// A trailing '/' marks a label naming a directory, here the workspace folder.
suite('controllerLabel', () => {
    test("a folder's entry is the folder's name, as a directory", () => {
        assert.strictEqual(controllerLabel('firmware', [{ name: undefined }]), 'firmware/');
        assert.strictEqual(controllerLabel('Space Modulator', [{ name: undefined }]), 'Space Modulator/');
    });

    test("a folder's only project with a name names the entry", () => {
        assert.strictEqual(controllerLabel('firmware', [{ name: 'Q-36' }]), 'Q-36');
    });

    // Each project node beneath carries its own name.
    test('a folder holding several projects, or none, is named by the folder', () => {
        assert.strictEqual(controllerLabel('firmware', [{ name: 'App' }, { name: 'Boot' }]), 'firmware/');
        assert.strictEqual(controllerLabel('firmware', []), 'firmware/');
    });
});

suite('coverageProfileLabel', () => {
    test("a folder offering one coverage plugin offers plain Coverage", () => {
        assert.strictEqual(coverageProfileLabel('gcov', ['gcov']), 'Coverage');
        assert.strictEqual(coverageProfileLabel('bullseye', ['bullseye']), 'Coverage');
    });

    test('a folder offering both names each profile by its plugin', () => {
        assert.deepStrictEqual(['gcov', 'bullseye'].map((plugin) => coverageProfileLabel(plugin as 'gcov' | 'bullseye', ['gcov', 'bullseye'])),
            ['Coverage (gcov)', 'Coverage (Bullseye)']);
    });
});
