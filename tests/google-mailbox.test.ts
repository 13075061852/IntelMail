import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_ACCOUNTS_SECRET,
  googleHistorySecret,
  googleTokenSecret,
  parseGoogleAccounts,
  parseGooglePush,
  showGoogleAccountList,
} from "../shared/google-mailbox.js";

test("each mailbox gets its own secret row", () => {
  assert.equal(
    googleTokenSecret(" Dawson@Example.com "),
    "google-gmail-api:token:dawson@example.com",
  );
  assert.equal(
    googleHistorySecret("dawson@example.com"),
    "google-gmail-api:history:dawson@example.com",
  );
  assert.notEqual(
    googleTokenSecret("a@example.com"),
    googleTokenSecret("b@example.com"),
  );
  assert.equal(GOOGLE_ACCOUNTS_SECRET, "google-gmail-api:accounts");
});

test("the saved account list is normalised and deduplicated", () => {
  assert.deepEqual(
    parseGoogleAccounts(
      JSON.stringify(["A@Example.com", "a@example.com", "b@example.com"]),
    ),
    ["a@example.com", "b@example.com"],
  );
  for (const broken of [undefined, "", "not json", "{}", '["no-at-sign"]'])
    assert.deepEqual(parseGoogleAccounts(broken), []);
});

test("push notifications are routed by the mailbox they name", () => {
  const body = btoa(
    JSON.stringify({ emailAddress: "Dawson@Example.com", historyId: "1234" }),
  );
  assert.deepEqual(parseGooglePush(body), {
    email: "dawson@example.com",
    historyId: "1234",
  });
  // Already decoded JSON is accepted too.
  assert.deepEqual(
    parseGooglePush('{"emailAddress":"a@example.com","historyId":9}'),
    { email: "a@example.com", historyId: "9" },
  );
  assert.equal(parseGooglePush(btoa("{}")), undefined);
  assert.equal(parseGooglePush("garbage"), undefined);
});

test("one connected mailbox is not repeated as a list row", () => {
  assert.equal(showGoogleAccountList(1, true), false);
  assert.equal(showGoogleAccountList(2, true), true);
  // Saved but not active: the row is the only place the address appears.
  assert.equal(showGoogleAccountList(1, false), true);
  assert.equal(showGoogleAccountList(0, false), false);
});
