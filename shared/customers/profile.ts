import { z } from "zod";
import type { Customer, CustomerInput } from "../domain.js";

export const customerInput = z.object({
  name: z.string().trim().max(200),
  email: z.string().trim().email().or(z.literal("")),
  sourceRows: z.array(z.record(z.string(), z.string())).optional(),
  website: z.string().trim().url().or(z.literal("")),
  country: z.string().max(100),
  contact: z.string().max(100),
  industry: z.string().max(200),
});

export const researchIdentity = (c: CustomerInput) => ({
  name: c.name.trim(),
  email: c.email.trim().toLowerCase(),
  website: c.website.trim(),
  contact: c.contact.trim(),
});

export type PastResearch = ReturnType<typeof researchIdentity> & {
  at: string;
  research?: string;
  researchNotes?: string;
  sources: Customer["sources"];
};

/** Preserve provenance, but never use the previous prospect as evidence for the next one. */
export function changeProfile(c: Customer, next: CustomerInput) {
  const previous = researchIdentity(c);
  if (JSON.stringify(previous) !== JSON.stringify(researchIdentity(next))) {
    if (c.research || c.researchNotes || c.sources.length) {
      (c.researchHistory ??= []).push({
        ...previous,
        at: new Date().toISOString(),
        research: c.research,
        researchNotes: c.researchNotes,
        sources: c.sources,
      });
    }
    c.sources = [];
    delete c.research;
    delete c.researchNotes;
    for (const draft of c.drafts) {
      delete draft.approvedVersion;
      delete draft.approvedRecipient;
      delete draft.approvedCompany;
      delete draft.approvedSenderId;
      draft.identityChanged = true;
    }
    if (c.status === "approved") c.status = "review";
    // Raw columns refer to the original customer. Keep them locally for audit.
    if (c.sourceRows?.length) c.sourceIdentityChanged = true;
  }
  c.name = next.name;
  c.email = next.email;
  c.website = next.website;
  c.country = next.country;
  c.contact = next.contact;
  c.industry = next.industry;
}
