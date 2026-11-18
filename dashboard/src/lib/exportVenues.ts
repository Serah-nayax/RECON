import ExcelJS from "exceljs";
import type { OverviewVenue, VenueStatus } from "./qualifyApi";

export const STATUS_LABEL: Record<VenueStatus, string> = {
  CLIENT: "Already client",
  QUALIFY: "Qualify",
  BORDERLINE: "Borderline",
  DISQUALIFY: "Disqualify",
  FAILED: "Not scored",
  PENDING: "In progress",
};

const STATUS_FILL: Partial<Record<VenueStatus, { bg: string; fg: string }>> = {
  CLIENT: { bg: "FFDBEAFE", fg: "FF1E40AF" },
  QUALIFY: { bg: "FFD1FAE5", fg: "FF065F46" },
  BORDERLINE: { bg: "FFFEF3C7", fg: "FF92400E" },
  DISQUALIFY: { bg: "FFFEE2E2", fg: "FF991B1B" },
  FAILED: { bg: "FFF3F4F6", fg: "FF6B7280" },
};

function day(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

/** One row per venue (deduplicated), best scores first: the list the team works from. */
export async function exportVenuesXlsx(venues: OverviewVenue[], title: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "RECON";
  wb.created = new Date();
  const ws = wb.addWorksheet("Venues", { views: [{ state: "frozen", ySplit: 1 }] });
  const origin = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, "")}`;

  ws.columns = [
    { header: "Venue", key: "name", width: 34 },
    { header: "Status", key: "status", width: 15 },
    { header: "Score", key: "score", width: 8 },
    { header: "Country", key: "country", width: 16 },
    { header: "Address", key: "address", width: 42 },
    { header: "Phone", key: "phone", width: 18 },
    { header: "Website", key: "url", width: 32 },
    { header: "Recommended action", key: "action", width: 60 },
    { header: "ICP", key: "icp", width: 26 },
    { header: "Tigapo operator", key: "operator", width: 22 },
    { header: "Last qualified", key: "lastAt", width: 14 },
    { header: "Times qualified", key: "runs", width: 10 },
    { header: "Open in RECON", key: "open", width: 16 },
  ];

  const sorted = [...venues].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name));
  for (const v of sorted) {
    const row = ws.addRow({
      name: v.name,
      status: STATUS_LABEL[v.status],
      score: v.score ?? "",
      country: v.country,
      address: v.address ?? "",
      phone: v.phone ?? "",
      url: v.url ? { text: v.url, hyperlink: v.url } : "",
      action: v.recommendedAction ?? (v.status === "FAILED" ? v.error ?? "" : ""),
      icp: v.icp,
      operator: v.tigapoOperator ?? "",
      lastAt: day(v.lastAt),
      runs: v.runs,
      open: { text: "Open", hyperlink: `${origin}/qualify?batch=${v.batchId}` },
    });
    const fill = STATUS_FILL[v.status];
    if (fill) {
      const cell = row.getCell("status");
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill.bg } };
      cell.font = { bold: true, color: { argb: fill.fg } };
    }
    for (const key of ["url", "open"]) {
      const cell = row.getCell(key);
      if (cell.value) cell.font = { color: { argb: "FF2563EB" }, underline: true };
    }
    row.getCell("action").alignment = { wrapText: true, vertical: "top" };
    row.alignment = { vertical: "top" };
  }

  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  header.height = 22;
  header.alignment = { vertical: "middle" };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `RECON ${title} ${new Date().toISOString().slice(0, 10)}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
