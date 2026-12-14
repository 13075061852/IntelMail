import { readCustomerFile } from "../../../shared/customers/import-file";
import { inferImportMapping } from "../../../shared/customers/import-analysis";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const rows = await readCustomerFile(data);
    if (!rows.length) throw new Error("文档中没有可读取的数据");
    self.postMessage({ phase: "mapping" });
    self.postMessage({ rows, mapping: inferImportMapping(rows).mapping });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
