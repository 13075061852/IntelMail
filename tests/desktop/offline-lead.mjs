import { LeadJobService } from "../../dist-electron/electron/customers/lead-jobs.js";
const start = LeadJobService.prototype.start;
const gate = Promise.withResolvers();
globalThis.leadGate = gate;
LeadJobService.prototype.start = function (request) {
  // Keep the real config lookup, IPC, job lifecycle and cancellation.
  this.discover = async (criteria, _config, signal, report) => {
    report({ stage: "search", message: "离线检索中" });
    await gate.promise;
    signal.throwIfAborted();
    const candidate = (name, email, website) => ({
      name,
      email,
      website,
      country: criteria.country ?? "",
      industry: criteria.industry ?? "",
      reason: "Outdoor furniture",
      sources: [
        {
          url: website + "/contact",
          title: name,
          excerpt: "Company contact",
          fetchedAt: new Date().toISOString(),
        },
      ],
    });
    return [
      candidate(
        "Peak Design Fixture",
        "test@example.com",
        "https://example.com",
      ),
      candidate("Unselected Fixture", "", "https://example.org"),
    ];
  };
  return start.call(this, request);
};
