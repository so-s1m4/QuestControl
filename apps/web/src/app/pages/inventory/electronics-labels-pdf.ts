import { inventoryIdentity } from "./inventory-display";
import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";

export type ElectronicsLabel = { id: string; item_name: string; qr_code: string };

const pt = 72 / 25.4;
const labelWidth = 35 * pt;
const labelHeight = 20 * pt;
const columnsPerSheet = 5;
const rowsPerSheet = 13;
const labelsPerSheet = columnsPerSheet * rowsPerSheet;

// Keep the cut grid fixed. Approximate widest Roboto glyphs conservatively and shrink
// long names until every line fits beside the QR without crossing the cut line.
function fitLabelName(name: string) {
  function wrap(fontSize: number) {
    const lines: string[] = [];
    let line = "", width = 0;
    for (const char of name) {
      const advance = (/\s/u.test(char) ? 0.32 : /[il.,:;|!]/u.test(char) ? 0.36
        : /[WwMmЖШЩЮФ@%]/u.test(char) || char.codePointAt(0)! > 0x7ff ? 1.12 : 0.85) * fontSize;
      if (line && width + advance > 49.5) {
        const lastSpace = line.lastIndexOf(" ");
        if (lastSpace >= Math.ceil(line.length / 2)) {
          lines.push(line.slice(0, lastSpace));
          line = line.slice(lastSpace + 1);
          // The carry contains at most half a line; overestimate its width.
          width = [...line].length * 1.12 * fontSize;
        } else {
          lines.push(line);
          line = ""; width = 0;
        }
      }
      if (!line && !char.trim()) continue;
      line += char;
      width += advance;
    }
    if (line) lines.push(line);
    return lines;
  }
  let fontSize = 7;
  let lines = wrap(fontSize);
  while (lines.length * fontSize * 1.12 > 38 && fontSize > 3) {
    fontSize -= 0.25;
    lines = wrap(fontSize);
  }
  return { lines, fontSize };
}

export function buildElectronicsLabelsPdf(assets: readonly ElectronicsLabel[], locationName: string): TDocumentDefinitions {
  const sheets: Content[] = [];
  for (let offset = 0; offset < assets.length; offset += labelsPerSheet) {
    // All coordinates are absolute so even a long name cannot shift the next physical label.
    const marks: Content[] = [];
    for (const [index, item] of assets.slice(offset, offset + labelsPerSheet).entries()) {
      const x = (210 * pt - columnsPerSheet * labelWidth) / 2 + index % columnsPerSheet * labelWidth;
      const y = (297 * pt - rowsPerSheet * labelHeight) / 2 + Math.floor(index / columnsPerSheet) * labelHeight;
      const { code, name } = inventoryIdentity(item.id, item.item_name);
      const { lines, fontSize } = fitLabelName(name);
      marks.push(
        { absolutePosition: { x, y }, canvas: [{ type: "rect", x: 0, y: 0, w: labelWidth, h: labelHeight, lineWidth: 0.35, lineColor: "#aaa", dash: { length: 1.5 } }] },
        { absolutePosition: {x:x+4,y:y+(labelHeight-38)/2}, qr:item.qr_code,fit:38,eccLevel:"M" },
        { absolutePosition: {x:x+46,y:y+4}, text:code,fontSize:code.length>9?5.8:8,bold:true },
        { absolutePosition: {x:x+46,y:y+15}, text:lines.join("\n"),fontSize,lineHeight:0.93 },
      );
    }
    sheets.push({stack: marks, ...(offset ? {pageBreak: "before" as const} : {})});
  }
  return {
    info: { title: `QR-этикетки · ${locationName}` },
    pageSize: "A4", pageMargins: 0, defaultStyle: {font:"Roboto",color:"#151515"}, content:sheets,
  };
}

export async function downloadElectronicsPdf(document: TDocumentDefinitions, filename: string): Promise<void> {
  const [pdfModule, fontModule] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const pdf = (pdfModule as unknown as { default?: typeof pdfModule }).default || pdfModule;
  const fonts = ((fontModule as unknown as { default?: Record<string, string> }).default || fontModule) as Record<string, string>;
  await new Promise<void>(resolve => pdf.createPdf(document, undefined, undefined, fonts).download(filename, resolve));
}
