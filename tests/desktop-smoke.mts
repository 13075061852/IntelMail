import { executablePath, runCase, type Scenario } from "./desktop/fixture.mts";
import { workspace } from "./desktop/workspace.mts";

import { backup } from "./desktop/backup.mts";
import { approval } from "./desktop/approval.mts";
import { generation } from "./desktop/generation.mts";
import { mailbox } from "./desktop/mailbox.mts";
import { website } from "./desktop/website.mts";
import { largeList } from "./desktop/large-list.mts";
import { lead } from "./desktop/lead.mts";
import { settings } from "./desktop/settings.mts";
import { updates } from "./desktop/updates.mts";
const scenarios: Record<string, Scenario> = {
  workspace,
  settings,
  largeList,
  approval,
  backup,
};
if (!executablePath)
  Object.assign(scenarios, { lead, website, mailbox, generation, updates });
const selection = process.argv
  .find((arg) => arg.startsWith("--case="))
  ?.slice(7);
if (selection && !scenarios[selection])
  throw new Error("Unknown case " + selection);
for (const [name, work] of Object.entries(scenarios)) {
  if (!selection || selection === name) await runCase(name, work);
}
console.log(
  executablePath ? "Packaged desktop checks passed" : "Desktop checks passed",
);
