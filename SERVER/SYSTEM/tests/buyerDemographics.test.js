import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStructuredBuyerAddresses, buyerAgeOn, getBuyerAddressOptions, presentLocationSnapshot } from '../services/buyerAddress.service.js';
import { aggregatePaymentReceipts, aggregateSalesAnalytics } from '../controllers/Lot_Projects/Dashboard/salesAnalytics.service.js';
import { BUYER_ADDRESS_DETAILS_MAX_LENGTH, formatBuyerAddress, getBuyerAddressDetails, withBuyerAddressDetails } from '../../../CLIENT/SYSTEM/src/utils/buyerAddress.js';
import { reviewComparisonSnapshots } from '../../../CLIENT/SYSTEM/src/utils/reviewSnapshotFormat.js';

test('PSGC address hierarchy supports Cavite, province-free NCR and Manila districts', () => {
  assert.equal(getBuyerAddressOptions({ level: 'region' }).length, 18);
  assert.equal(getBuyerAddressOptions({ level: 'province', parent: '1300000000' }).length, 0);
  assert.equal(getBuyerAddressOptions({ level: 'province', parent: '0400000000' }).some(row => row.name === 'Cavite'), true);
  assert.ok(getBuyerAddressOptions({ level: 'barangay', parent: '1380600000' }).length >= 890);
  assert.throws(() => applyStructuredBuyerAddresses({
    structuredAddresses: { present: { countryCode: 'PH', regionCode: '1300000000', provinceCode: '0402100000', cityCode: '1381300000' } },
  }, false), /valid Philippine region/);
});

test('buyer address normalization keeps historical text and synchronizes addresses independently', () => {
  const legacy = { presentAddress: 'Stored as entered', presentZipCode: '4100' };
  assert.equal(applyStructuredBuyerAddresses(legacy, false), legacy);
  const buyer = applyStructuredBuyerAddresses({
    structuredAddresses: {
      present: {
        countryCode: 'PH', regionCode: '1300000000', cityCode: '1381300000',
        countryName: 'Untrusted client label', street: 'Example Street', postalCode: '1100',
      },
      permanentSameAsPresent: true,
      secondPresent: { countryCode: 'CA', cityName: 'Toronto', postalCode: 'M5V 2T6' },
      secondPermanent: { countryCode: 'GB', cityName: 'London', postalCode: 'SW1A 1AA' },
    },
  }, true);
  assert.equal(buyer.presentAddress, buyer.permanentAddress);
  assert.match(buyer.presentAddress, /Philippines$/);
  assert.equal(buyer.presentZipCode, '1100');
  assert.equal(buyer.secondBuyerPresentAddress, 'Toronto, Canada');
  assert.equal(buyer.secondBuyerPermanentAddress, 'London, United Kingdom');
  assert.equal(buyer.secondBuyerPermanentZipCode, 'SW1A 1AA');
  const residence = presentLocationSnapshot(buyer.structuredAddresses.present);
  assert.deepEqual(residence, {
    countryCode: 'PH', countryName: 'Philippines', regionCode: '1300000000',
    regionName: 'National Capital Region (NCR)', cityCode: '1381300000', cityName: 'Quezon City',
  });
  assert.throws(() => applyStructuredBuyerAddresses({
    structuredAddresses: { present: { ...buyer.structuredAddresses.present, postalCode: 'ABC' } },
  }, false), /four-digit Philippine postal code/);
});

test('the combined detail field preserves and replaces legacy buyer address parts', () => {
  const address = {
    countryCode: 'CA', countryName: 'Canada', cityName: 'Toronto', postalCode: 'M5V 2T6',
    house: '25', unit: 'Unit 4', street: 'Example Street', subdivision: 'Example Village', additional: 'Near the park',
  };
  assert.equal(getBuyerAddressDetails(address), '25, Unit 4, Example Street, Example Village, Near the park');
  assert.equal(formatBuyerAddress(withBuyerAddressDetails(address, getBuyerAddressDetails(address))), formatBuyerAddress(address));

  const replacement = 'Example Street '.repeat(80).trimEnd();
  const draft = withBuyerAddressDetails(address, `${replacement} `);
  assert.equal(getBuyerAddressDetails(draft), `${replacement} `);
  const { structuredAddresses, presentAddress, presentZipCode } = applyStructuredBuyerAddresses({
    structuredAddresses: { present: draft },
  }, false);
  assert.equal(getBuyerAddressDetails(structuredAddresses.present), replacement);
  assert.equal(presentAddress, `${replacement}, Toronto, Canada`);
  assert.equal(presentZipCode, 'M5V 2T6');

  const legacyPart = 'A'.repeat(300);
  const longestDetails = getBuyerAddressDetails({
    house: legacyPart, unit: legacyPart, street: legacyPart, subdivision: legacyPart, additional: legacyPart,
  });
  assert.equal(longestDetails.length, BUYER_ADDRESS_DETAILS_MAX_LENGTH);
  const saved = applyStructuredBuyerAddresses({
    structuredAddresses: { present: withBuyerAddressDetails(address, longestDetails) },
  }, false);
  assert.equal(saved.structuredAddresses.present.additional, longestDetails);
});

test('analytics count each account once, group ages at reservation, and reconcile cash and installment', () => {
  assert.equal(buyerAgeOn('2002-12-14', '2026-12-13'), 23);
  assert.equal(buyerAgeOn('2002-12-13', '2026-12-13'), 24);
  assert.equal(buyerAgeOn('2027-01-01', '2026-12-13'), null);
  const rows = [17, 24, 34, 44, 54, 64, 65, null].map((age, index) => ({
    account_id: 10 + index, project_id: index < 4 ? 1 : 2, project_name: index < 4 ? 'North' : 'South',
    contract_date: index < 4 ? '2026-03-01' : '2026-11-16', age,
    pricing_mode: index === 7 ? null : index < 4 ? 'cash' : 'installment',
    net_value: 100, sale_discount: 10, lmf: 2, collected: index < 4 ? 100 : 20,
    seller_id: 30, members: index === 0 ? [{ area: 10 }, { area: 20 }] : null, area: 50,
  }));
  const report = aggregateSalesAnalytics([...rows, rows[0]], [
    { account_id: 10, seller_id: 30 }, { account_id: 10, seller_id: 40 }, { account_id: 10, seller_id: 40 },
  ]);
  assert.equal(report.total.transactions, 8);
  assert.equal(report.total.units, 9);
  assert.equal(report.total.gross, 880);
  assert.equal(report.total.discount, 80);
  assert.equal(report.total.collected, 480);
  assert.equal(report.total.net, report.modes.cash.net + report.modes.installment.net + report.modes.unclassified.net);
  assert.equal(report.locations.city[0].label, 'Unclassified');
  assert.deepEqual(report.ages.map(row => row.count), new Array(8).fill(1));
  assert.deepEqual(report.periods.quarter.map(row => row.label), ['2026 Q1', '2026 Q4']);
  assert.equal(report.sellers.find(row => row.id === 40).team.transactions, 1);
  assert.equal(report.sellers.find(row => row.id === 30).team.transactions, 0);
  assert.equal(report.projects.reduce((sum, row) => sum + row.net, 0), report.total.net);
});

test('network net sales use the sale price after discount and count combined contracts once', () => {
  const sale = { account_id: 10, account_status: 'active', project_id: 1, contract_date: '2026-12-27', seller_id: 30,
    base_value: 780000, sale_discount: 39000, net_value: 741000, lmf: 78000, tcp_value: 819000,
    members: [{ area: 150 }, { area: 150 }] };
  const report = aggregateSalesAnalytics([
    sale, sale,
    { ...sale, account_id: 11, account_status: 'cancelled' },
    { ...sale, account_id: 12, seller_id: null, net_value: 200000 },
    { ...sale, account_id: null, reservation_id: 50, activity_only: 1 },
  ], [{ account_id: 10, seller_id: 40 }], {
    sellerIdentities: new Map([[30, { groupId: 3, group: 'Original Network' }], [40, { groupId: 4, group: 'Other Network' }]]),
  });
  assert.deepEqual(report.networks, [
    { id: 3, label: 'Original Network', net: 741000, transactions: 1 },
    { id: 0, label: 'Unassigned network', net: 200000, transactions: 1 },
  ]);
  assert.equal(report.networks.reduce((sum, row) => sum + row.net, 0), report.total.net);
  assert.equal(report.networks.reduce((sum, row) => sum + row.transactions, 0), report.total.transactions);
});

test('payment receipt trends use individual amounts for typical payments and group by receipt dates', () => {
  const receipts = aggregatePaymentReceipts([
    { payment_date: '2026-11-16', amount: '4000.01' },
    { payment_date: '2026-11-16', amount: '50000' },
    { payment_date: '2026-11-30', amount: '2000.02' },
    { payment_date: '2026-12-16', amount: '6000.02' },
  ], ['2026-10', '2026-11', '2026-12']);

  assert.deepEqual(receipts.month, [
    { key: '2026-10', paymentCount: 0, totalReceived: 0, typicalPayment: null },
    { key: '2026-11', paymentCount: 3, totalReceived: 56000.03, typicalPayment: 4000.01 },
    { key: '2026-12', paymentCount: 1, totalReceived: 6000.02, typicalPayment: 6000.02 },
  ]);
  assert.deepEqual(receipts.day[0], { key: '2026-11-16', paymentCount: 2, totalReceived: 54000.01, typicalPayment: 27000.01 });
  assert.deepEqual(receipts.dayOfMonth[0], { key: '16', paymentCount: 3, totalReceived: 60000.03, typicalPayment: 6000.02 });
});

test('sales mode counts combined lots and separates final cancellations from sales transactions', () => {
  const sale = {
    project_id: 7, project_name: 'Bailen', contract_date: '2026-12-13', pricing_mode: 'installment',
    base_value: 2310000, net_value: 2310000, sale_discount: 0, lmf: 231000,
    members: [{ area: 300 }, { area: 300 }, { area: 300 }],
  };
  const combined = { ...sale, account_id: 1, account_status: 'active' };
  const report = aggregateSalesAnalytics([
    combined, combined,
    { ...sale, account_id: 2, account_status: 'cancelled' },
    { ...sale, account_id: 3, account_status: 'active', current_listing_fully_paid: 1, pricing_mode: 'cash', members: null },
    { ...sale, account_id: 4, account_status: 'closed_fully_paid', pricing_mode: 'cash', members: null },
    { ...sale, account_id: 5, account_status: 'pending_cancellation', pricing_mode: 'cash', members: null },
    { ...sale, reservation_id: 6, account_status: 'cancelled', activity_only: 1, pricing_mode: null, members: null },
  ]);
  const { installment, cash, unclassified } = report.modes;
  assert.equal(installment.transactions, 1);
  assert.equal(installment.units, 3);
  assert.equal(installment.activeUnits, 3);
  assert.equal(installment.cancelledTransactions, 1);
  assert.equal(installment.cancelledUnits, 3);
  assert.equal(installment.net, 2310000);
  assert.equal(cash.fullyPaidUnits, 2);
  assert.equal(cash.pendingCancellationUnits, 1);
  assert.equal(cash.activeUnits, 0);
  assert.equal(unclassified.transactions, 0);
  assert.equal(unclassified.cancelledUnits, 1);
  assert.equal(report.total.transactions, 4);
  assert.equal(report.total.units, 6);
  assert.equal(report.demographicsCount, 6);
});

test('buyer address reviews display saved geographic names alongside the formatted address', () => {
  const before = { profile: { presentAddress: 'Saved free-text address' } };
  const after = { profile: {
    presentAddress: 'Quezon City, Philippines',
    structuredAddresses: { present: { countryCode: 'PH', countryName: 'Philippines', cityCode: '1381300000', cityName: 'Quezon City' } },
  } };
  const [oldView, newView] = reviewComparisonSnapshots(before, after);
  assert.equal(oldView.profile.presentAddress, 'Saved free-text address');
  assert.equal(oldView.profile['Principal Buyer Present Address City / Municipality'], null);
  assert.equal(newView.profile['Principal Buyer Present Address City / Municipality'], 'Quezon City');
  assert.equal(Object.hasOwn(newView.profile, 'structuredAddresses'), false);
  assert.equal(after.profile.structuredAddresses.present.cityCode, '1381300000');
});

test('financial periods, seller activity and demographics use their own cancellation rules', () => {
  const sale = {
    project_id: 7, project_name: 'Bailen', contract_date: '2026-11-07', age: 40,
    pricing_mode: 'installment', base_value: 1000000, net_value: 900000,
    sale_discount: 100000, lmf: 100000, tcp_value: 1000000, collected: 50000,
    earned_dp_discount: 20000, seller_id: 9, area: 100,
  };
  const rows = [
    { ...sale, account_id: 1, account_status: 'pending_cancellation' },
    { ...sale, account_id: 2, account_status: 'cancelled', members: [{ area: 100 }, { area: 100 }, { area: 100 }] },
    { ...sale, account_id: 3, account_status: 'cancelled', present_location: { countryCode: 'PH', cityName: 'Bailen' } },
  ];
  const report = aggregateSalesAnalytics(rows, [
    { account_id: 2, seller_id: 12 }, { account_id: 2, seller_id: 12 }, { account_id: 3, seller_id: 12 },
  ], { from: '2026-07-15', to: '2026-12-04' });
  assert.equal(report.total.transactions, 1);
  assert.equal(report.total.gross, 1000000);
  assert.equal(report.total.net, 900000);
  assert.equal(report.total.tcp, 1000000);
  assert.equal(report.total.collected, 50000);
  assert.equal(report.demographicsCount, 3);
  assert.equal(report.locations.city.find(row => row.label === 'Bailen').share, 33.3);
  assert.deepEqual(report.periods.month.map(row => [row.label, row.net]), [
    ['2026-Jul', 0], ['2026-Aug', 0], ['2026-Sep', 0], ['2026-Oct', 0], ['2026-Nov', 900000], ['2026-Dec', 0],
  ]);
  assert.deepEqual(report.periods.quarter.map(row => row.net), [0, 900000]);
  assert.equal(report.sellers.find(row => row.id === 9).direct.transactions, 3);
  const manager = report.sellers.find(row => row.id === 12).team;
  assert.deepEqual([manager.transactions, manager.units, manager.cancelledUnits, manager.net], [2, 0, 4, 0]);
  const empty = aggregateSalesAnalytics([], [], { from: '2025-12-30', to: '2026-01-02' });
  assert.deepEqual(empty.periods.year.map(row => [row.label, row.net]), [['2025', 0], ['2026', 0]]);
  assert.deepEqual(empty.periods.quarter.map(row => row.label), ['2025 Q4', '2026 Q1']);
});
