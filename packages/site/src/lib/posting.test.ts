import assert from "node:assert/strict";
import { test } from "node:test";
import { blueskyAccount } from "./posting.ts";

test("blueskyAccount: the account's link once config/posting.json has a handle; none while it is empty or isn't a handle", () => {
  assert.equal(blueskyAccount({ enabled: false, dailyCap: 5, siteUrl: "https://a.example/", handle: "" }), undefined);
  assert.deepEqual(blueskyAccount({ handle: "glonzo.bsky.social" }), { handle: "glonzo.bsky.social", url: "https://bsky.app/profile/glonzo.bsky.social" });
  for (const handle of ["glonzo", "<b>x</b>.bsky.social", "a b.bsky.social", "glonzo.bsky.social/../x", 7, undefined]) {
    assert.equal(blueskyAccount({ handle }), undefined, String(handle));
  }
  assert.equal(blueskyAccount(null), undefined);
});
