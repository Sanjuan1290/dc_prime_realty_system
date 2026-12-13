import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStructuredBuyerAddresses, buyerAgeOn, getBuyerAddressOptions, presentLocationSnapshot } from '../services/buyerAddress.service.js';
import { aggregateSalesAnalytics } from '../controllers/Lot_Projects/Dashboard/salesAnalytics.service.js';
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
