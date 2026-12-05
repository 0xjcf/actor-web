import assert from 'node:assert/strict';

export const columns = [
  'entry',
  'name',
  'checkout_version',
  'checkout_kind',
  'npm_version',
  'npm_kind',
  'declaration_or_bin_in_package',
  'proposed_tier',
  'review_note',
];

export const surfaceKey = (entry, name, kind) =>
  kind === 'binary' ? `${entry}:bin:${name}` : `${entry}:${name}`;

// The generator quotes every cell. Notes can contain commas, quotes and newlines.
function* inventoryRecords(text) {
  const cell = /"((?:[^"]|"")*)"(,|\r?\n|$)/y;
  let record = [];
  while (cell.lastIndex < text.length) {
    const offset = cell.lastIndex;
    const match = cell.exec(text);
    assert.ok(match, `Malformed inventory CSV at offset ${offset}`);
    record.push(match[1].replaceAll('""', '"'));
    if (match[2] !== ',') {
      assert.equal(record.length, columns.length, 'Unexpected inventory column count');
      yield record;
      record = [];
    }
  }
  assert.equal(record.length, 0, 'Incomplete inventory record');
}

export function compareCheckout(text, measured) {
  const records = inventoryRecords(text);
  assert.deepEqual(records.next().value, columns, 'Unexpected inventory header');
  const expected = new Map();
  for (const [entry, name, , kind] of records) {
    if (!kind) continue; // Published-only name, not a checkout export.
    assert.ok(['type', 'value', 'value+type', 'binary'].includes(kind), `Unknown kind: ${kind}`);
    const key = surfaceKey(entry, name, kind);
    assert.ok(!expected.has(key), `Duplicate inventory key: ${key}`);
    expected.set(key, kind);
  }

  const differences = [];
  for (const key of [...new Set([...expected.keys(), ...measured.keys()])].sort()) {
    const before = expected.get(key);
    const after = measured.get(key)?.kind;
    if (!before) differences.push(`added   ${key} (${after})`);
    else if (!after) differences.push(`removed ${key} (${before})`);
    else if (before !== after) differences.push(`changed ${key} (${before} -> ${after})`);
  }
  return differences;
}
