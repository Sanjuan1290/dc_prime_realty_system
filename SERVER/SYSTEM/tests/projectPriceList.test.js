  import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { BULK_STATUS_OPTIONS } from '../controllers/Lot_Projects/Listings/listingBulkFields.js';
import { buildProjectPriceListPdf } from '../services/projectPriceListPdf.service.js';

const readDashboardController = () =>
  readFile(new URL('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js', import.meta.url), 'utf8');

const readProjectsRouter = () =>
  readFile(new URL('../routers/System/projects.routers.js', import.meta.url), 'utf8');

const getPriceListSource = (source) => {
  const start = source.indexOf('export const getLotProjectPriceList');
  assert.notEqual(start, -1, 'getLotProjectPriceList must exist');
  return source.slice(start);
};

test('project price list uses listing inventory pricing without an out-of-scope TCP expression', async () => {
  const source = getPriceListSource(await readDashboardController());

  assert.doesNotMatch(source, /effectiveTcpExpr/);
  assert.match(source, /SELECT\s+l\.\*,\s+\$\{cadastralSelect\}/s);
  assert.match(source, /listings:\s*rows\.map\(mapListingRow\)/);
  assert.match(source, /requestedStatus = String\(req\.query\.status \|\| 'available'\)/);
  // Price List now reuses the canonical status options used by Excel exports.
  // Verify the actual statuses and the connection instead of expecting a duplicate inline array.
  assert.deepEqual(BULK_STATUS_OPTIONS.map(([value]) => value), [
    'available', 'all', 'hold', 'sold', 'fully_paid', 'pending_for_cancellation', 'cancelled',
  ]);
  assert.match(await readDashboardController(), /import\s*\{\s*BULK_STATUS_OPTIONS\s*\}\s*from\s*'\.\.\/Listings\/listingBulkFields\.js'/);
  assert.match(source, /supportedStatuses = new Set\(BULK_STATUS_OPTIONS\.map\(\(\[value\]\) => value\)\)/);
  assert.match(source, /statusFilter === 'all'/);
  assert.match(source, /statusFilter === 'fully_paid'/);
  assert.match(source, /statusFilter === 'sold'/);
  assert.match(source, /statusFilter,/);
});

test('project price list response still exposes dual cash and installment values through mapListingRow', async () => {
  const sharedSource = await readFile(
    new URL('../controllers/Lot_Projects/_shared/lotProject.shared.js', import.meta.url),
    'utf8'
  );

  assert.match(sharedSource, /installmentPricePerSqm:\s*installmentPricing\.pricePerSqm/);
  assert.match(sharedSource, /cashPricePerSqm:\s*cashPricing\.pricePerSqm/);
  assert.match(sharedSource, /installmentTcp:\s*installmentPricing\.tcp/);
  assert.match(sharedSource, /cashTcp:\s*cashPricing\.tcp/);
});

test('project unit price list matches the inventory sheet columns and straight-payment formula', async () => {
  const printSource = await readFile(
    new URL('../../../CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Printouts/ProjectPriceListPrintPage.jsx', import.meta.url),
    'utf8'
  );

  for (const heading of [
    'Orientation',
    'Cash Price per SQM',
    'Cash Selling Price (w/o LMF)',
    'Installment Price per SQM',
    'Installment Selling Price (w/o LMF)',
    'Reservation Fee',
    'Net After Reservation',
    'Straight Payment (Months)',
    'Straight Payment (Monthly)',
  ]) {
    assert.match(printSource, new RegExp(heading.replace(/[()]/g, '\\$&')));
  }

  assert.match(printSource, /const DEFAULT_STRAIGHT_PAYMENT_MONTHS = 20/);
  assert.match(printSource, /installmentSellingPrice - reservationFee/);
  assert.match(printSource, /const searchParams = new URLSearchParams\(window\.location\.search\)/);
  assert.match(printSource, /searchParams\.get\('straightPaymentMonths'\)/);
  assert.match(printSource, /searchParams\.get\('status'\)/);
  assert.match(printSource, /getPriceListValues\(listing, straightPaymentMonths\)/);
  assert.match(printSource, /netAfterReservation \/ straightPaymentMonths/);
  assert.match(printSource, /pageOrientation="landscape"/);
  assert.doesNotMatch(printSource, />Installment TCP</);
  assert.doesNotMatch(printSource, />Cash TCP</);
  assert.doesNotMatch(printSource, />LMF Rate</);
  assert.match(printSource, /const listings = payload\.listings \|\| \[\]/);
  assert.match(printSource, /PRICE_LIST_STATUS_LABELS/);
  assert.match(printSource, />Status<\/th>/);
  assert.match(printSource, /listing\.status \|\| '-'/);
  assert.match(printSource, /No listings found for the selected status/);
  assert.doesNotMatch(printSource, /const availableListings = listings\.filter/);
  assert.match(printSource, /colSpan=\{13\}/);
});

test('project price list print audit endpoint is registered', async () => {
  const routerSource = await readProjectsRouter();

  assert.match(
    routerSource,
    /router\.post\('\/lot-projects\/:projectSlug\/price-list\/print-audit',\s*requirePermission\(PERMISSIONS\.SYSTEM_PROJECTS_PRINT_PRICE_LIST\),\s*auditLotProjectPriceListPrint\);/
  );
});

test('direct PDF uses landscape pages, repeats headings, and preserves all 63 filtered listings', () => {
  const listings = Array.from({ length: 63 }, (_, index) => ({
    unitCode: `QA-${String(index + 1).padStart(3, '0')}`, status: 'Available', lotType: 'Inner',
    area: 300, cashPricePerSqm: 1800, installmentPricePerSqm: 2000, reservationFee: 50000,
  }));
  const pdf = buildProjectPriceListPdf({
    project: { name: 'QA Estates', location: 'Cavite', locationCode: 'QA' },
    listings, statusFilter: 'available', printedAt: '2026-11-30',
  }, 25);
  const raw = pdf.toString('latin1');
  assert.equal(raw.match(/\/Count (\d+)/)?.[1], '2');
  assert.equal([...raw.matchAll(/\/MediaBox \[0 0 841.89 595.28\]/g)].length, 2);
  const pages = [...raw.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)].map((match) => {
    const start = match.index + match[0].length;
    return inflateSync(pdf.subarray(start, start + Number(match[1]))).toString('latin1');
  });
  assert.equal(pages.length, 2);
  for (const [index, page] of pages.entries()) {
    assert.match(page, /\(Orientation\)/);
    assert.match(page, /\(PHP 22,000\.00\)/);
    assert.match(page, new RegExp(`\\(Page ${index + 1} of 2\\)`));
    assert.match(page, /Units: Available Only \| Records: 63/);
  }
  const text = pages.join('');
  assert.deepEqual(text.match(/QA-\d{3}/g), listings.map((listing) => listing.unitCode));
});




