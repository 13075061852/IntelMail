import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanSnippet,
  companyNameFrom,
  contactEmail,
  isBlockedHost,
} from "../electron/customers/lead-discovery.js";

test("directory and data-broker hosts are rejected as prospects", () => {
  for (const host of [
    "www.datanyze.com",
    "pitchbook.com",
    "linkedin.com",
    "en.wikipedia.org",
    "crunchbase.com",
  ])
    assert.equal(isBlockedHost(host), true, host);
  assert.equal(isBlockedHost("www.campman.com"), false);
});

test("crawled listing titles never become the company name", () => {
  assert.equal(
    companyNameFrom(
      "# recreational equipment inc - Company Profile ... Recreational equipment inc",
      "rei.com",
    ),
    "Rei",
  );
  assert.equal(
    companyNameFrom(
      "Campman Company Name # Campman Main Industry Sporting & Recreational",
      "campman.com",
    ),
    "Campman",
  );
  assert.equal(
    companyNameFrom(
      "Private Market Data, Research & Tools - PitchBook",
      "pitchbook.com",
    ),
    "Pitchbook",
  );
  assert.equal(
    companyNameFrom("CampMan | Outdoor Gear", "campman.com"),
    "CampMan",
  );
  assert.equal(
    companyNameFrom(undefined, "www.north-ridge.com"),
    "North Ridge",
  );
});

test("only the prospect's own domain counts as its contact address", () => {
  const text = "Sales: info@datanyze.com, team@campman.com";
  assert.equal(contactEmail(text, "campman.com"), "team@campman.com");
  assert.equal(contactEmail("info@datanyze.com", "campman.com"), "");
  assert.equal(
    contactEmail("hello@shop.campman.co.uk", "campman.co.uk"),
    "hello@shop.campman.co.uk",
  );
});

test("crawled snippets lose markdown noise and stay short", () => {
  assert.equal(
    cleanSnippet("## Campman ## Outdoor Overview ## -- Year Founded - 1938"),
    "Campman Outdoor Year Founded - 1938",
  );
  assert.equal(
    cleanSnippet(
      "Recreational Equipment Inc - Company Profile ... Recreational Equipment Inc (REI) is a retailer of outdoor gear.",
    ),
    "Recreational Equipment Inc (REI) is a retailer of outdoor gear.",
  );
  const long = cleanSnippet(`${"word ".repeat(80)}`, 60);
  assert.ok(long.length <= 61);
  assert.ok(long.endsWith("…"));
});

test("contact addresses respect public and private suffixes and prefer exact host", () => {
  assert.equal(
    contactEmail("bad@unrelated.co.in good@supplier.co.in", "supplier.co.in"),
    "good@supplier.co.in",
  );
  assert.equal(contactEmail("other@outsider.com.tw", "supplier.com.tw"), "");
  assert.equal(contactEmail("other@other.github.io", "supplier.github.io"), "");
  assert.equal(
    contactEmail("info@example.com team@shop.example.com", "shop.example.com"),
    "team@shop.example.com",
  );
});
