// A minimal one-page PDF writer: Helvetica text, no compression, so the file stays readable.
// Each line can be visible, invisible (text render mode 3: in the text layer, never painted)
// or white on the white page.

export interface PdfLine {
  text: string;
  size?: number;
  hide?: "invisible" | "white";
}

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

// Long hidden lines are fine: a text layer doesn't wrap and nobody sees them.
export function makePdf(lines: PdfLine[]): Uint8Array {
  const ops: string[] = ["BT", "/F1 11 Tf", "72 760 Td", "14 TL"];
  for (const line of lines) {
    const size = line.size ?? 11;
    ops.push(`/F1 ${size} Tf`);
    if (line.hide === "invisible") ops.push("3 Tr");
    if (line.hide === "white") ops.push("1 1 1 rg");
    ops.push(`(${esc(line.text)}) Tj T*`);
    if (line.hide === "invisible") ops.push("0 Tr");
    if (line.hide === "white") ops.push("0 0 0 rg");
  }
  ops.push("ET");
  const stream = ops.join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
  ];

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
