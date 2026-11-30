const standardClassifications = [
  'Residential', 'Commercial', 'Industrial', 'Agricultural', 'General Purpose',
];

export const normalizeListingClassification = (value) => {
  if (value == null) return '';
  if (typeof value !== 'string') {
    throw Object.assign(new Error('Classification must be text.'), { statusCode: 400 });
  }

  const classification = value.trim().replace(/\s+/g, ' ');
  if (classification.toLowerCase() === 'other') {
    throw Object.assign(new Error('Enter the custom classification name for Other.'), { statusCode: 400 });
  }
  if (classification.length > 100) {
    throw Object.assign(new Error('Classification must be 100 characters or fewer.'), { statusCode: 400 });
  }
  return standardClassifications.find((name) => name.toLowerCase() === classification.toLowerCase()) ?? classification;
};
