import { parentPort, workerData } from "node:worker_threads";
import ExcelJS from "exceljs";
import { rowsFromWorkbook } from "../shared/customer-import-file.js";
import { inferImportMapping, importCustomersFromRows } from "../shared/import-analysis.js";

try {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(workerData);
  const rows = rowsFromWorkbook(workbook);
  parentPort?.postMessage({
    customers: importCustomersFromRows(rows, inferImportMapping(rows).mapping),
  });
} catch (error) {
  parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
