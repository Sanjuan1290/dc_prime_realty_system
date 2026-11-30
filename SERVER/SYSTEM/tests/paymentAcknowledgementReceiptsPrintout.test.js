import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAcknowledgementBuyers, getAcknowledgementPayerName, isVerifiedAcknowledgementPayment } from '../../../CLIENT/shared/paymentAcknowledgement.js'
import { mapClientProfile, mapPaymentRow } from '../controllers/Lot_Projects/_shared/lotProject.shared.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dirname, '..', '..', '..')
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8')

test('listing printouts expose one acknowledgement receipt page per verified payment', () => {
  const printouts = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Printouts/Printouts.jsx')
  const listingProfile = read('CLIENT/SYSTEM/src/pages/Lot_Projects/ListingProfile.jsx')
  const app = read('CLIENT/SYSTEM/src/App.jsx')
  const receiptPage = read('CLIENT/SYSTEM/src/components/Lot_Projects/ListingProfileComponents/Printouts/PaymentAcknowledgementReceiptsPrintPage.jsx')
  const listingProfileController = read('SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js')

  assert.match(printouts, /title:\s*'Acknowledgement Receipts'/)
  assert.match(printouts, /path:\s*'acknowledgement-receipts'/)
  assert.match(printouts, /payments,\s*documents/)
  assert.match(listingProfile, /<Printouts[\s\S]*project=\{project\}[\s\S]*payments=\{payments\}/)
  assert.match(app, /PaymentAcknowledgementReceiptsPrintPage/)
  assert.match(app, /printouts\/acknowledgement-receipts/)
  assert.match(receiptPage, /verifiedPayments\.map\(\(payment\)/)
  assert.match(receiptPage, /queryFn: \(\) => useFetch\(profileUrl\)/)
  assert.match(receiptPage, /className="print-page[^"]*h-\[297mm\][^"]*w-\[210mm\]/)
  assert.match(receiptPage, /ACKNOWLEDGEMENT RECEIPT/)
  assert.match(receiptPage, /REFERENCE NUMBER/)
  assert.match(receiptPage, /amountToWords\(paymentAmount\)/)
  assert.match(listingProfileController, /SELECT company_address[\s\S]*FROM system_settings/)
  assert.match(listingProfileController, /companyAddress/)
  assert.match(receiptPage, /Company Address:/)
  assert.match(receiptPage, /companyAddress/)
  assert.match(receiptPage, /<p>Broker:<\/p>[\s\S]*&nbsp;[\s\S]*PRC No\. __________________/)
  assert.match(receiptPage, /&nbsp;<\/div>[\s\S]*<p className="mt-2">Witness<\/p>/)
  assert.doesNotMatch(receiptPage, /getBrokerDetails|payment\.verifiedBy/)
})

const buyerProfile = {
  buyer_full_name: 'Elena Cruz Del Rosario',
  buyer_civil_status: 'Married',
  second_buyer_first_name: 'Luis Antonio',
  second_buyer_middle_name: 'Diaz',
  second_buyer_last_name: 'San Juan',
  second_buyer_suffix: 'Jr.',
  second_buyer_full_name: 'Luis Antonio Diaz San Juan Jr.',
}

test('Single receipts exclude the second buyer even when civil status is Married', () => {
  const buyers = getAcknowledgementBuyers(mapClientProfile({ ...buyerProfile, buyer_type: 'single' }))
  assert.deepEqual(buyers.principal, { name: 'Elena Cruz Del Rosario', role: 'Principal Buyer' })
  assert.equal(buyers.second, null)
  assert.equal(buyers.requiresSecondBuyer, false)
})

test('Spouses and And Account receipts use the saved second buyer and role', () => {
  const secondBuyer = (type, role) => getAcknowledgementBuyers(mapClientProfile({
    ...buyerProfile, buyer_type: type, buyer_civil_status: 'Single', second_buyer_role: role,
  })).second
  assert.deepEqual(secondBuyer('spouses', 'co_owner'), { name: buyerProfile.second_buyer_full_name, role: 'Spouse' })
  assert.deepEqual(secondBuyer('and_account', 'second_buyer'), { name: buyerProfile.second_buyer_full_name, role: 'Second Buyer' })
  assert.equal(secondBuyer('and_account').role, 'Co-owner')
  assert.equal(secondBuyer('and_account', 'spouse').role, 'Spouse')
})

test('Legacy full names are usable and incomplete second buyers are flagged', () => {
  const base = { buyer_full_name: 'Elena Cruz Del Rosario', buyer_type: 'spouses' }
  const legacy = getAcknowledgementBuyers(mapClientProfile({ ...base, second_buyer_full_name: 'Luis San Juan' }))
  assert.deepEqual(legacy.second, { name: 'Luis San Juan', role: 'Spouse' })
  for (const secondBuyer of [
    {},
    { second_buyer_full_name: 'Luis' },
    { second_buyer_first_name: 'Luis Antonio', second_buyer_full_name: 'Luis Antonio' },
    { second_buyer_first_name: 'Luis', second_buyer_last_name: 'N/A' },
  ]) {
    const buyers = getAcknowledgementBuyers(mapClientProfile({ ...base, ...secondBuyer }))
    assert.equal(buyers.requiresSecondBuyer, true)
    assert.equal(buyers.second, null)
  }
})

test('Receipts use the persisted payer snapshot and fall back for older payments', () => {
  const principalName = 'Elena Cruz Del Rosario'
  for (const name of ['Luis Antonio Diaz San Juan Jr.', 'Maria Santos']) {
    const payment = mapPaymentRow({ lot_project_payment_received_from: name })
    assert.equal(payment.receivedFrom, name)
    assert.equal(getAcknowledgementPayerName(payment, principalName), name)
  }
  assert.equal(getAcknowledgementPayerName(mapPaymentRow({}), principalName), principalName)
})

test('Pending, rejected, cancelled, and unspecified payment statuses cannot generate receipts', () => {
  const payments = ['Pending', 'Rejected', 'Cancelled', '', 'Verified'].map((status) => ({ status }))
  assert.deepEqual(payments.filter(isVerifiedAcknowledgementPayment), [{ status: 'Verified' }])
})



