import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_ACCOUNTS_SECRET,
  googleHistorySecret,
  googleTokenSecret,
  parseGoogleAccounts,
  parseGooglePush,
  parseOAuthClient,
  parsePubsubKey,
  showGoogleAccountList,
} from "../shared/google-mailbox.js";
import {
  BUILTIN_OAUTH_CLIENT,
  BUILTIN_PUBSUB_KEY,
} from "../shared/google-builtin-credentials.js";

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

test("OAuth client JSON is read from downloaded app or web credentials", () => {
  const installed = JSON.stringify({
    installed: {
      client_id: "id.apps.googleusercontent.com",
      client_secret: "secret",
      redirect_uris: ["http://localhost"],
    },
  });
  assert.deepEqual(parseOAuthClient(installed), {
    client_id: "id.apps.googleusercontent.com",
    client_secret: "secret",
  });
  assert.deepEqual(
    parseOAuthClient(
      JSON.stringify({ web: { client_id: "web-id", client_secret: "s" } }),
    ),
    { client_id: "web-id", client_secret: "s" },
  );
  // Unrelated JSON, truncated files and a missing file never look configured.
  assert.equal(parseOAuthClient(undefined), undefined);
  assert.equal(parseOAuthClient("not json"), undefined);
  assert.equal(parseOAuthClient(JSON.stringify({ installed: {} })), undefined);
  assert.equal(
    parseOAuthClient(JSON.stringify({ installed: { client_id: "only" } })),
    undefined,
  );
});

test("Pub/Sub key import keeps the project and never invents credentials", () => {
  assert.deepEqual(
    parsePubsubKey(
      JSON.stringify({
        project_id: "my-project-intelmail",
        client_email: "reader@project.iam.gserviceaccount.com",
        private_key:
          "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      }),
    ),
    {
      projectId: "my-project-intelmail",
      credentials: {
        client_email: "reader@project.iam.gserviceaccount.com",
        private_key:
          "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      },
    },
  );
  // A key without a project id is not silently attached to another project.
  assert.equal(
    parsePubsubKey(JSON.stringify({ client_email: "x@y", private_key: "k" }))
      ?.projectId,
    "my-project-intelmail",
  );
  assert.equal(parsePubsubKey(undefined), undefined);
  assert.equal(parsePubsubKey("not json"), undefined);
  assert.equal(
    parsePubsubKey(JSON.stringify({ client_email: "x@y" })),
    undefined,
  );
});

test("built-in credentials are valid, so a new computer needs no import", () => {
  const oauth = parseOAuthClient(BUILTIN_OAUTH_CLIENT);
  assert.ok(oauth?.client_id.endsWith(".apps.googleusercontent.com"));
  assert.ok(oauth?.client_secret);
  const pubsub = parsePubsubKey(BUILTIN_PUBSUB_KEY);
  assert.equal(pubsub?.projectId, "my-project-intelmail");
  assert.match(pubsub?.credentials.client_email ?? "", /pubsub/);
  assert.match(
    pubsub?.credentials.private_key ?? "",
    /BEGIN PRIVATE KEY[\s\S]+END PRIVATE KEY/,
  );
});
