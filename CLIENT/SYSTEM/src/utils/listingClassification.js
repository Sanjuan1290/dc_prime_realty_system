export const LISTING_CLASSIFICATIONS = Object.freeze([
  'Residential', 'Commercial', 'Industrial', 'Agricultural', 'General Purpose', 'Other',
])

export const getListingClassificationInput = (value) => {
  const classification = String(value ?? '').trim()
  if (classification && !LISTING_CLASSIFICATIONS.includes(classification)) {
    return { choice: 'Other', customValue: classification }
  }
  return { choice: classification, customValue: '' }
}

export const resolveListingClassification = ({ choice, customValue }) => {
  if (choice !== 'Other') return choice
  const classification = customValue.trim()
  return classification && classification.toLowerCase() !== 'other' ? classification : null
}
