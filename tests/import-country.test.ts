import { test } from "node:test";
import assert from "node:assert/strict";
import { countryFromAddress } from "../shared/customers/import-country.js";
import { importCustomersFromRows } from "../shared/customers/import-analysis.js";
import { applyCommand, emptyState } from "../shared/domain.js";

const emptyMapping = {
  name: null,
  email: null,
  website: null,
  country: null,
  contact: null,
  industry: null,
};

test("country is recovered from the tail of an address", () => {
  assert.equal(
    countryFromAddress("Edison, New Jersey, United States"),
    "United States",
  );
  assert.equal(
    countryFromAddress(
      "744 Alabama St, San Francisco, California, United States, 94110",
    ),
    "United States",
  );
  assert.equal(countryFromAddress("Berlin, Germany"), "Germany");
  assert.equal(countryFromAddress("上海市, 中国"), "China");
  assert.equal(
    countryFromAddress("1 Raffles Place, Singapore 048616"),
    "Singapore",
  );
  assert.equal(countryFromAddress("Toronto, ON, Canada"), "Canada");
  assert.equal(countryFromAddress("London, UK"), "United Kingdom");
  // A state or street name alone must not be read as a country.
  assert.equal(countryFromAddress("Edison, NJ"), undefined);
  assert.equal(countryFromAddress("80 Carter Dr, Edison"), undefined);
  assert.equal(countryFromAddress(""), undefined);
});

test("imports fill the country column from the address when no country column exists", () => {
  const rows = [
    {
      "First Name": "Stanley",
      "Last Name": "Cohen",
      "Company Name": "BEACH TRADING COMPANY, INC.",
      Email: "scohen@beachcamera.com",
      Address: "Edison, New Jersey, United States",
      "Company Address":
        "80 Carter Dr, Edison, New Jersey, United States, 08817",
    },
    {
      "First Name": "Jane",
      "Last Name": "Lee",
      "Company Name": "Wildebeest",
      Email: "jane@wildebeest.co",
      Address: "Berlin, Germany",
      "Company Address": "",
    },
  ];
  const customers = importCustomersFromRows(rows, emptyMapping);
  assert.equal(customers[0].country, "United States");
  assert.equal(customers[1].country, "Germany");
  // The original columns are still kept exactly as imported.
  assert.equal(
    customers[0].sourceRows?.[0]?.Address,
    "Edison, New Jersey, United States",
  );
});

test("an explicit country column always wins over the address", () => {
  const customers = importCustomersFromRows(
    [
      {
        Company: "Acme",
        Address: "Edison, New Jersey, United States",
        Country: "Canada",
      },
    ],
    { ...emptyMapping, country: "Country" },
  );
  assert.equal(customers[0].country, "Canada");
});

test("re-importing the same file fills missing profile fields", () => {
  const rows = [
    {
      "Company Name": "BEACH TRADING COMPANY, INC.",
      Email: "scohen@beachcamera.com",
      Address: "Edison, New Jersey, United States",
    },
  ];
  const mapping = { ...emptyMapping, name: "Company Name", email: "Email" };
  const first = applyCommand(emptyState(), {
    type: "import",
    customers: importCustomersFromRows(rows, mapping),
  });
  // What a customer looked like before the address inference existed.
  first.customers[0].country = "";
  const again = applyCommand(first, {
    type: "import",
    customers: importCustomersFromRows(rows, mapping),
  });
  assert.equal(again.customers.length, 1);
  assert.equal(again.customers[0].country, "United States");
});
