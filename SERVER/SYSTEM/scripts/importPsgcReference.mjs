import { readFile, writeFile } from 'node:fs/promises';

// Input is the versioned PSGC flat export from the barangay project.
const [, , filename, version, mirror] = process.argv;
if (!filename || !/^\d{4}-Q[1-4]$/.test(version || '') || !mirror) {
  throw new Error('Usage: node scripts/importPsgcReference.mjs barangay_flat.json YYYY-QN release-url');
}
const source = JSON.parse(await readFile(filename, 'utf8'));
const records = new Map(source.map(row => [row.psgc_id, row]));
const cityTypes = new Set(['highly_urbanized_city', 'independent_component_city', 'component_city', 'municipality']);
const levels = { region: 'region', province: 'province', barangay: 'barangay' };
const areas = source.flatMap(row => {
  // The export also has a statistical counterpart for Isabela City in Region IX.
  // The administrative city has a distinct code and is included once.
  if (row.psgc_id === '0990100000') return [];
  const level = cityTypes.has(row.type) ? 'city' : levels[row.type];
  if (!level) return [];
  let parent = records.get(row.parent_psgc_id);
  if (parent?.type === 'submunicipality' || parent?.type === 'special_geographic_area' || parent?.psgc_id === '0990100000') {
    parent = records.get(parent.parent_psgc_id);
  }
  return [[row.psgc_id, row.name, level, parent?.psgc_id || null]];
});
const included = new Set(areas.map(([code]) => code));
if (included.size !== areas.length || areas.some(([, , , parent]) => parent && !included.has(parent))) {
  throw new Error('PSGC file contains duplicate codes or missing administrative parents.');
}
const totals = Object.fromEntries(['region', 'province', 'city', 'barangay'].map(level => [
  level, areas.filter(area => area[2] === level).length,
]));
if (totals.region < 17 || totals.province < 80 || totals.city < 1500 || totals.barangay < 40000) {
  throw new Error('The file does not contain the full PSGC reference.');
}
await writeFile(new URL('../data/psgc-reference.json', import.meta.url),
  JSON.stringify({ version, source: 'https://psa.gov.ph/classification/psgc', mirror, totals, areas }) + '\n');
console.log(totals);
