import type { Content, TableCell, TDocumentDefinitions } from "pdfmake/interfaces";

export type ElectronicsLabel = { id: string; item_name: string; qr_code: string };

const columnsPerSheet = 4;
const rowsPerSheet = 9;
const labelsPerSheet = columnsPerSheet * rowsPerSheet;
const codeWithName = /^([A-Z]{1,6}\d{1,8})\s+·\s+(.+)$/i;

function buildLabel(asset: ElectronicsLabel): TableCell {
  const title = asset.item_name.replace(/\s+/g, " ").trim();
  const knownCode = title.match(codeWithName);
  const code = knownCode?.[1] ?? asset.id.slice(0, 8);
  const name = knownCode?.[2] ?? title;
  return {
    columnGap: 7,
    columns: [
      { qr: asset.qr_code, fit: 43, eccLevel: "M", width: 39, margin: [0, 14, 0, 0] },
      {
        width: "*",
        margin: [0, name.length > 75 ? 0 : 10, 0, 0],
        stack: [
          { text: `ID ${code}`, fontSize: 9.5, bold: true, margin: [0, 0, 0, 4] },
          { text: name, fontSize: name.length > 75 ? 7.5 : 8.5, wordBreak: /\S{18}/.test(name) ? "break-all" : "normal" },
        ],
      },
    ],
  };
}

export function buildElectronicsLabelsPdf(assets: readonly ElectronicsLabel[], locationName: string): TDocumentDefinitions {
  const sheets: Content[] = [];
  for (let offset = 0; offset < assets.length; offset += labelsPerSheet) {
    const labels = assets.slice(offset, offset + labelsPerSheet);
    const rows: TableCell[][] = [];
    for (let index = 0; index < labels.length; index += columnsPerSheet) {
      const row = labels.slice(index, index + columnsPerSheet).map(buildLabel);
      while (row.length < columnsPerSheet) row.push({ text: "", border: [false, false, false, false] });
      rows.push(row);
    }
    sheets.push({
      pageBreak: offset ? "before" : undefined,
      table: { widths: Array<number>(columnsPerSheet).fill(123), heights: 63, dontBreakRows: true, body: rows },
      layout: {
        hLineWidth: () => 0.5,
        vLineWidth: () => 0.5,
        hLineColor: () => "#858585",
        vLineColor: () => "#858585",
        hLineStyle: () => ({ dash: { length: 2, space: 2 } }),
        vLineStyle: () => ({ dash: { length: 2, space: 2 } }),
        paddingLeft: () => 7,
        paddingRight: () => 7,
        paddingTop: () => 6,
        paddingBottom: () => 6,
      },
    });
  }
  return {
    info: { title: `QR-этикетки · ${locationName}` },
    pageSize: "A4",
    pageMargins: [20, 24, 20, 24],
    defaultStyle: { font: "Roboto", color: "#151515" },
    content: sheets,
  };
}

export async function downloadElectronicsPdf(document: TDocumentDefinitions, filename: string): Promise<void> {
  const [pdfModule, fontModule] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const pdf = (pdfModule as unknown as { default?: typeof pdfModule }).default || pdfModule;
  const fonts = ((fontModule as unknown as { default?: Record<string, string> }).default || fontModule) as Record<string, string>;
  await new Promise<void>(resolve => pdf.createPdf(document, undefined, undefined, fonts).download(filename, resolve));
}
