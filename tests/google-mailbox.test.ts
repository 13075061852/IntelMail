import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_ACCOUNTS_SECRET,
  googleHistorySecret,
  googleTokenSecret,
  parseGoogleAccounts,
  parseGoogleBundle,
  parseGooglePush,
  parseOAuthClient,
  parsePubsubKey,
  showGoogleAccountList,
} from "../shared/mail/google-mailbox.js";
import {
  BUILTIN_OAUTH_CLIENT,
  BUILTIN_PUBSUB_KEY,
} from "../shared/mail/google-builtin-credentials.js";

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

test("built-in credentials contain no hardcoded secrets for public repositories", () => {
  assert.equal(BUILTIN_OAUTH_CLIENT, "");
  assert.equal(BUILTIN_PUBSUB_KEY, "");
  assert.equal(parseOAuthClient(BUILTIN_OAUTH_CLIENT), undefined);
  assert.equal(parsePubsubKey(BUILTIN_PUBSUB_KEY), undefined);
  // Manual Client ID + Client Secret entry parses identically to downloaded JSON.
  assert.deepEqual(
    parseOAuthClient(
      JSON.stringify({
        client_id: "demo.apps.googleusercontent.com",
        client_secret: "demo-secret",
      }),
    ),
    {
      client_id: "demo.apps.googleusercontent.com",
      client_secret: "demo-secret",
    },
  );
  // Single unified bundle configures both OAuth and Pub/Sub in one import.
  const bundle = parseGoogleBundle(
    JSON.stringify({
      type: "intelmail-google-bundle",
      oauth: {
        installed: {
          client_id: "demo.apps.googleusercontent.com",
          client_secret: "demo-secret",
        },
      },
      pubsub: {
        type: "service_account",
        project_id: "my-project-intelmail",
        client_email: "reader@project.iam.gserviceaccount.com",
        private_key:
          "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
      },
    }),
  );
  assert.deepEqual(bundle?.oauth, {
    client_id: "demo.apps.googleusercontent.com",
    client_secret: "demo-secret",
  });
  assert.ok(bundle?.pubsubRaw && parsePubsubKey(bundle.pubsubRaw));
});

test("malformed OAuth and push credential fields never get coerced into a configured account", () => {
  for (const bad of [1, [], {}, null, true, "  "]) {
    assert.equal(
      parseOAuthClient(
        JSON.stringify({
          installed: { client_id: bad, client_secret: "dummy" },
        }),
      ),
      undefined,
    );
    assert.equal(
      parsePubsubKey(
        JSON.stringify({
          client_email: "sample@example.com",
          private_key: bad,
        }),
      ),
      undefined,
    );
  }
});
