// Reading parsed data whose every value is untyped: XML as xml2js parses it with
// `explicitArray: false`, and YAML as js-yaml loads it. That option yields a bare object for a
// container holding one child, and an empty string for an empty self-closing container. `list`
// makes both a list.
import xml2js from 'xml2js';

// Every reader here expects `explicitArray: false`.
export function parseXml(xml: string): Promise<unknown> {
    return new xml2js.Parser({ explicitArray: false }).parseStringPromise(xml) as Promise<unknown>;
}

// The value at a path of keys, or undefined anywhere along a missing path.
export function field(value: unknown, ...keys: string[]): unknown {
    let found = value;
    for (const key of keys) {
        if (typeof found !== 'object' || found === null) {
            return undefined;
        }
        found = (found as Record<string, unknown>)[key];
    }
    return found;
}

// The text of a value, or '' when it isn't text.
export function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

export function list(value: unknown): unknown[] {
    if (value === undefined || value === null || value === '') {
        return [];
    }
    return Array.isArray(value) ? value : [value];
}

// The strings of a list setting. Anything else in the list, or a setting that isn't one, is ignored.
export function stringList(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

// The text at a path of keys, or `fallback` where the path holds anything else.
export function stringSetting(value: unknown, fallback: string, ...keys: string[]): string {
    const found = field(value, ...keys);
    return typeof found === 'string' ? found : fallback;
}

// Every text of a setting that may be text or a list, as Ceedling reads a file type's extensions,
// or `fallback` where the setting is neither. Anything else in a list is ignored.
export function stringsSetting(value: unknown, fallback: readonly string[], ...keys: string[]): string[] {
    const found = field(value, ...keys);
    return typeof found === 'string' ? [found] : Array.isArray(found) ? stringList(found) : [...fallback];
}

// The first of a setting that may be text or a list, as Ceedling takes a file type's extension
// for a file it names, or `fallback` where the first is no text. Empty text is text, an
// executable with no extension.
export function firstStringSetting(value: unknown, fallback: string, ...keys: string[]): string {
    const found = field(value, ...keys);
    const first: unknown = Array.isArray(found) ? found[0] : found;
    return typeof first === 'string' ? first : fallback;
}
