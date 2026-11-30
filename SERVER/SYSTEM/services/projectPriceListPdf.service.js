import { BULK_STATUS_OPTIONS } from '../controllers/Lot_Projects/Listings/listingBulkFields.js';
import { buildPdfBuffer, createContentBuilder, PAGE_HEIGHT, PAGE_WIDTH } from './paymentSoaPdf.service.js';

const columns = [
  ['No.', 26], ['ID', 80], ['Status', 63], ['Orientation', 56], ['Lot Area', 44],
  ['Cash Price per SQM', 62], ['Cash Selling Price (w/o LMF)', 70], ['Installment Price per SQM', 62],
  ['Installment Selling Price (w/o LMF)', 76], ['Reservation Fee', 62], ['Net After Reservation', 65],
  ['Straight Payment (Months)', 53], ['Straight Payment (Monthly)', 74],
];
const tableWidth = columns.reduce((sum, [, width]) => sum + width, 0);
const left = (PAGE_WIDTH - tableWidth) / 2;
const fontSize = 7.5;
const lineHeight = 9;
const cellPadding = 4;
const rowPadding = 3;
const lastRowBottom = PAGE_HEIGHT - 55;
const amount = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', currencyDisplay: 'code' });
const areaNumber = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });

const measure = (value) => Array.from(value).reduce((sum, char) => sum + (
  /[MWmw@%&]/.test(char) ? 0.95 : /[ilI.,' ]/.test(char) ? 0.32 : /[0-9]/.test(char) ? 0.556 : 0.62
), 0) * fontSize;

const cellLines = (value, width) => {
  const limit = width - cellPadding * 2;
  const lines = [];
  let line = '';
  for (const word of String(value).trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= limit) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (measure(line + char) > limit) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  return [...lines, line];
};

const listingCells = (listing, index, months) => {
  const area = Number(listing.area || 0);
  const cashRate = Number(listing.cashPricePerSqm ?? listing.pricePerSqm ?? 0);
  const installmentRate = Number(listing.installmentPricePerSqm ?? listing.pricePerSqm ?? 0);
  const cashPrice = Number(listing.cashNetSellingPrice ?? area * cashRate);
  const installmentPrice = Number(listing.installmentNetSellingPrice ?? area * installmentRate);
  const reservation = Number(listing.reservationFee || 0);
  const afterReservation = Math.max(installmentPrice - reservation, 0);
  return [index + 1, listing.unitCode || '-', listing.status || '-', String(listing.lotType || '-').toUpperCase(),
    areaNumber.format(area), amount.format(cashRate), amount.format(cashPrice), amount.format(installmentRate),
    amount.format(installmentPrice), amount.format(reservation), amount.format(afterReservation), months,
    amount.format(afterReservation / months)];
};

function drawRow(pdf, cells, top, height, header = false) {
  let x = left;
  for (const [index, [, width]] of columns.entries()) {
    const lines = cells[index];
    pdf.rect(x, top, width, height, { lineWidth: 0.35, fill: header ? [0.89, 0.91, 0.94] : undefined });
    const textTop = top + (height - lines.length * lineHeight) / 2;
    for (const [lineIndex, line] of lines.entries()) {
      const space = width - cellPadding * 2 - measure(line);
      pdf.text(line, x + cellPadding + (header || index < 4 || index === 11 ? space / 2 : space), textTop + lineIndex * lineHeight, {
        size: fontSize, bold: header || index === 1 || index === 12,
      });
    }
    x += width;
  }
}

export function buildProjectPriceListPdf({ project, listings, statusFilter, printedAt }, requestedMonths) {
  const selectedMonths = Number(requestedMonths);
  const months = Number.isInteger(selectedMonths) && selectedMonths >= 1 && selectedMonths <= 120 ? selectedMonths : 20;
  const status = BULK_STATUS_OPTIONS.find(([key]) => key === statusFilter)?.[1] || 'Available Only';
  const title = `${project.name || 'Lot Project'} Price Inventory`;
  const centered = { align: 'center', width: tableWidth };
  const masthead = createContentBuilder();
  masthead.text('D&C Prime Realty', left, 32, { ...centered, size: 10, bold: true });
  const dateTop = 57 + masthead.wrappedText(title, left, 49, tableWidth, { ...centered, size: 16, bold: true });
  masthead.text(`As of ${printedAt}`, left, dateTop, { ...centered, size: 9, bold: true });
  const detailsTop = dateTop + 16;
  const firstRowTop = detailsTop + masthead.wrappedText(
    `${project.location || '-'} | Project Code: ${project.locationCode || '-'} | Units: ${status} | Records: ${listings.length}`,
    left, detailsTop, tableWidth, { ...centered, size: 8 }
  ) + 12;
  const headings = columns.map(([label, width]) => cellLines(label, width));
  const headingHeight = Math.max(...headings.map((lines) => lines.length)) * lineHeight + rowPadding * 2;
  const sheets = [[]];
  let top = firstRowTop + headingHeight;
  listings.forEach((listing, index) => {
    const cells = listingCells(listing, index, months).map((value, col) => cellLines(value, columns[col][1]));
    const height = Math.max(...cells.map((lines) => lines.length)) * lineHeight + rowPadding;
    if (top + height > lastRowBottom && sheets.at(-1).length) {
      sheets.push([]);
      top = firstRowTop + headingHeight;
    }
    sheets.at(-1).push({ cells, top, height });
    top += height;
  });

  const pages = sheets.map((rows, index) => {
    const pdf = createContentBuilder();
    pdf.commands.push(...masthead.commands);
    drawRow(pdf, headings, firstRowTop, headingHeight, true);
    rows.forEach((row) => drawRow(pdf, row.cells, row.top, row.height));
    if (!rows.length) {
      pdf.rect(left, firstRowTop + headingHeight, tableWidth, 30, { lineWidth: 0.35 });
      pdf.text('No listings found for the selected status.', left, firstRowTop + headingHeight + 10, { ...centered, size: 9 });
    }
    if (index === sheets.length - 1) {
      pdf.wrappedText(`Prices are subject to change without prior notice. Straight-payment figures use the installment selling price without LMF, less the reservation fee, divided into ${months} months.`,
        left, lastRowBottom + 8, tableWidth, { size: 8 });
    }
    pdf.text(`Page ${index + 1} of ${sheets.length}`, left, PAGE_HEIGHT - 24, { ...centered, size: 8 });
    return pdf.commands.join('\n');
  });
  return buildPdfBuffer(pages, { title, compressStreams: true });
}
