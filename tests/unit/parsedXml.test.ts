import * as assert from 'assert';
import { list } from '../../src/parsedXml';

// xml2js with `explicitArray: false` gives a container holding one child as the child itself,
// and an empty self-closing container as ''. YAML gives an empty setting as null.
suite('list', () => {
    test('an absent, null, or empty value is an empty list', () => {
        assert.deepStrictEqual([undefined, null, ''].map(list), [[], [], []]);
    });

    test('a single value is a list of itself, and a list stays as it is', () => {
        assert.deepStrictEqual(list('a'), ['a']);
        assert.deepStrictEqual(list(0), [0]);
        assert.deepStrictEqual(list(['a', 'b']), ['a', 'b']);
    });
});
