import { readFileSync } from 'node:fs';

const reference = JSON.parse(readFileSync(new URL('../data/psgc-reference.json', import.meta.url), 'utf8'));
const geography = new Map(reference.areas.map(([code, name, level, parent]) => [code, { code, name, level, parent }]));
const children = new Map();
for (const area of geography.values()) {
  if (!children.has(area.parent)) children.set(area.parent, []);
  children.get(area.parent).push(area);
}
const countryNames = new Intl.DisplayNames('en', { type: 'region' });
const countryCodes = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '));
const countries = [...countryCodes].map(code => ({ code, name: countryNames.of(code) })).sort((a, b) => a.name.localeCompare(b.name));
const invalid = message => Object.assign(new Error(message), { statusCode: 400 });
const text = (value, max = 255) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '';
const locations = ['country', 'region', 'province', 'city', 'barangay'];
const details = ['house', 'unit', 'street', 'subdivision', 'additional'];
// The combined field can hold all five legacy entries and their separators.
const BUYER_ADDRESS_DETAILS_MAX_LENGTH = 1508;

export function getBuyerAddressOptions({ level, parent } = {}) {
  if (level === 'country') return countries;
  const parentCode = level === 'region' ? null : text(parent, 10);
  return (children.get(parentCode) || []).filter(area => area.level === level)
    .map(({ code, name }) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export function getBuyerAddressReference(req, res) {
  res.set('Cache-Control', 'public, max-age=3600');
  return res.json({ data: getBuyerAddressOptions(req.query), version: reference.version });
}

function normalizeAddress(input = {}) {
  const countryCode = text(input.countryCode).toUpperCase();
  if (!countryCodes.has(countryCode)) throw invalid('Choose a country for the structured address.');
  const result = { countryCode, countryName: countryNames.of(countryCode), postalCode: text(input.postalCode, 20) };
  if (result.postalCode && !(countryCode === 'PH' ? /^\d{4}$/ : /^[\p{L}\p{N}][\p{L}\p{N} -]{0,19}$/u).test(result.postalCode)) {
    throw invalid(countryCode === 'PH' ? 'Enter a four-digit Philippine postal code.' : 'Enter a valid postal or ZIP code.');
  }
  for (const field of details) {
    result[field] = text(input[field], field === 'additional' ? BUYER_ADDRESS_DETAILS_MAX_LENGTH : 300);
  }
  if (countryCode !== 'PH') {
    for (const field of ['region', 'province', 'city']) result[`${field}Name`] = text(input[`${field}Name`]);
    return result;
  }
  let parent = null;
  for (const field of locations.slice(1)) {
    const code = text(input[`${field}Code`]);
    if (!code && (field === 'province' || field === 'barangay')) continue;
    const area = geography.get(code);
    if (area?.level !== field || area.parent !== parent) throw invalid('Choose a valid Philippine region, city or municipality, and any applicable province or barangay.');
    result[`${field}Code`] = code;
    result[`${field}Name`] = area.name;
    parent = code;
  }
  return result;
}

export function formatBuyerStreetAddress(address) {
  if (!address) return '';
  return [...details.map(field => address[field]), ...[...locations].reverse().map(field => address[`${field}Name`])]
    .filter(Boolean).join(', ');
}

const addressKeys = {
  present: ['presentAddress', 'presentZipCode'],
  permanent: ['permanentAddress', 'permanentZipCode'],
  secondPresent: ['secondBuyerPresentAddress', 'secondBuyerPresentZipCode'],
  secondPermanent: ['secondBuyerPermanentAddress', 'secondBuyerPermanentZipCode'],
};

export function applyStructuredBuyerAddresses(profile, hasSecondBuyer) {
  if (profile.structuredAddresses == null) return profile;
  const raw = profile.structuredAddresses;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Structured addresses must be an object.');
  const structuredAddresses = {};
  const values = {};
  for (const [slot, [addressKey, zipKey]] of Object.entries(addressKeys)) {
    if (slot.startsWith('second') && !hasSecondBuyer) continue;
    const sameKey = slot === 'permanent' ? 'permanentSameAsPresent' : slot === 'secondPermanent' ? 'secondPermanentSameAsPresent' : null;
    const same = sameKey && raw[sameKey] === true;
    if (sameKey && Object.hasOwn(raw, sameKey)) structuredAddresses[sameKey] = Boolean(same);
    if (!Object.hasOwn(raw, slot) && !same) continue;
    const presentSlot = slot === 'permanent' ? 'present' : 'secondPresent';
    const input = same ? raw[presentSlot] ?? null : raw[slot];
    const address = input === null ? null : normalizeAddress(input);
    structuredAddresses[slot] = address;
    const [legacyAddress, legacyZip] = same ? addressKeys[presentSlot] : [addressKey, zipKey];
    values[addressKey] = address ? formatBuyerStreetAddress(address) : profile[legacyAddress] || '';
    values[zipKey] = address ? address.postalCode : profile[legacyZip] || '';
  }
  return { ...profile, ...values, structuredAddresses };
}

export function presentLocationSnapshot(address) {
  if (!address) return null;
  return Object.fromEntries(locations.slice(0, 4).flatMap(field =>
    ['Code', 'Name'].map(suffix => `${field}${suffix}`).filter(key => address[key]).map(key => [key, address[key]])
  ));
}

export function buyerAgeOn(birthDate, contractDate) {
  const dob = String(birthDate || '').slice(0, 10);
  const date = String(contractDate || '').slice(0, 10);
  if (![dob, date].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value)) || dob > date) return null;
  return Number(date.slice(0, 4)) - Number(dob.slice(0, 4)) - Number(date.slice(5) < dob.slice(5));
}
