// Test files run at the same time, each with its own server: their port ranges must not overlap, and must stay below
// 32768, where Linux takes the ports of outgoing connections (one of those stopped a test server from starting in CI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('each test file has its own ports', () => {
  const ranges = fs.readdirSync(import.meta.dirname).filter((f) => f.endsWith('.test.js')).flatMap((f) =>
    [...fs.readFileSync(`${import.meta.dirname}/${f}`, 'utf8').matchAll(/(\d{4,5}) \+ Math\.floor\(Math\.random\(\) \* (\d+)\)/g)]
      .map((m) => ({ f, from: +m[1], to: +m[1] + +m[2] }))).sort((a, b) => a.from - b.from);
  assert.ok(ranges.length > 20);
  ranges.forEach((r, i) => {
    assert.ok(r.to < 32768, `${r.f}: ${r.to}`);
    assert.ok(!i || ranges[i - 1].to < r.from, `${ranges[i - 1]?.f} and ${r.f} share ports`);
  });
});
