import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDateTime } from "./format.ts";

test("formatDateTime gives a run's date and its time in UTC", () => {
  assert.equal(formatDateTime("2026-12-02T19:23:05Z"), "2 December 2026, 19:23 UTC");
  assert.equal(formatDateTime("2026-12-02T05:03:00Z"), "2 December 2026, 05:03 UTC");
  assert.throws(() => formatDateTime("yesterday"), /Not an ISO 8601 time/);
});
