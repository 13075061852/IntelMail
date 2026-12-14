import ExcelJS from "exceljs";
import Papa from "papaparse";
import { uniqueImportHeaders } from "./import-analysis.js";

export type ImportRows = Record<string, string>[];

export function rowsFromWorkbook(workbook: ExcelJS.Workbook): ImportRows {
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("工作簿为空");
  const headers = uniqueImportHeaders(
    Array.from(
      { length: sheet.columnCount },
      (_, i) => sheet.getRow(1).getCell(i + 1).text,
    ),
  );
  const rows: ImportRows = [];
  sheet.eachRow((row, index) => {
    if (index > 1)
      rows.push(
        Object.fromEntries(
          headers.map((header, i) => [header, row.getCell(i + 1).text]),
        ),
      );
  });
  return rows;
}

export async function readCustomerFile(file: File): Promise<ImportRows> {
  if (/\.xlsx$/i.test(file.name)) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await file.arrayBuffer());
    return rowsFromWorkbook(workbook);
  }
  const parsed = Papa.parse<Record<string, unknown>>(await file.text(), {
    header: true,
    skipEmptyLines: true,
  });
  if (parsed.errors.length) throw new Error("CSV 格式错误，请检查引号和分隔符");
  return parsed.data.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, String(value ?? "")]),
    ),
  );
}
