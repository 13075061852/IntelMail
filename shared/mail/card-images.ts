import type { AppState, Company, Customer, Draft } from "../models.js";
import type { SendRecord } from "../workspace.js";
import type { MailDraft } from "./outgoing.js";

type ImageMapper = (image: string) => string;

/** Only named image fields participate. Original spreadsheet values, notes,
 * URLs and arbitrary strings in email bodies always remain literal. */
function company(value: Company, map: ImageMapper): Company {
  if (value.cardImage === undefined && value.personalCardImage === undefined)
    return value;
  return {
    ...value,
    ...(value.cardImage !== undefined
      ? { cardImage: map(value.cardImage) }
      : {}),
    ...(value.personalCardImage !== undefined
      ? { personalCardImage: map(value.personalCardImage) }
      : {}),
  };
}

function draft(value: Draft, map: ImageMapper, backup: boolean): Draft {
  if (!backup && !value.company && !value.approvedCompany) return value;
  const result = { ...value };
  if (value.company) result.company = company(value.company, map);
  if (backup) {
    // Restored drafts always need new approval. Submission records keep the original identity.
    delete result.approvedCompany;
    delete result.approvedVersion;
    delete result.approvedRecipient;
    delete result.approvedSenderId;
  } else if (value.approvedCompany)
    result.approvedCompany = company(value.approvedCompany, map);
  return result;
}

export function mapCardEntity(
  kind: string,
  item: unknown,
  map: ImageMapper,
  backup = false,
): unknown {
  if (kind === "customers") {
    const row = item as Customer;
    if (!row.drafts.length && !row.archivedDrafts?.length) return row;
    return {
      ...row,
      drafts: row.drafts.map((value) => draft(value, map, backup)),
      ...(row.archivedDrafts
        ? {
            archivedDrafts: row.archivedDrafts.map((value) =>
              draft(value, map, backup),
            ),
          }
        : {}),
    };
  }
  if (kind === "sendRecords") {
    const record = item as SendRecord;
    return record.company
      ? { ...record, company: company(record.company, map) }
      : record;
  }
  if (kind === "mailDrafts") {
    const row = item as MailDraft;
    return row.personalCardImage !== undefined
      ? { ...row, personalCardImage: map(row.personalCardImage) }
      : row;
  }
  return item;
}

export function mapCardImages<T extends Partial<AppState>>(
  data: T,
  map: ImageMapper,
  backup = false,
): T {
  const result = { ...data };
  if (data.company) result.company = company(data.company, map);
  if (data.companyProfiles)
    result.companyProfiles = Object.fromEntries(
      Object.entries(data.companyProfiles).map(([key, value]) => [
        key,
        company(value, map),
      ]),
    );
  for (const kind of ["customers", "mailDrafts", "sendRecords"] as const) {
    if (data[kind])
      Reflect.set(
        result,
        kind,
        data[kind].map((value) => mapCardEntity(kind, value, map, backup)),
      );
  }
  return result;
}

export function cardDictionary() {
  const images: string[] = [];
  const indexes = new Map<string, number>();
  function reference(image: string) {
    let index = indexes.get(image);
    if (index === undefined) {
      index = images.length;
      indexes.set(image, index);
      images.push(image);
    }
    return "image:" + index;
  }
  return { images, reference };
}

export function resolveImage(images: readonly string[], key: string) {
  const match = /^image:(0|[1-9]\d*)$/.exec(key);
  if (match) {
    const value = images[Number(match[1])];
    if (typeof value === "string") return value;
  }
  throw new Error("名片图片缺失或编号无效");
}
