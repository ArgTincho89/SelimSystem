const SecretaryAssetFields = {
  characteristics: { label: 'Características', type: 'string' },
  coveredAreaM2: { label: 'Superficie cubierta (m²)', type: 'integer' },
  freeAreaM2: { label: 'Superficie libre (m²)', type: 'integer' },
  cadastralId: { label: 'Identificación catastral', type: 'string' },
  deedNumber: { label: 'Número de escritura', type: 'string' },
  deedDate: { label: 'Fecha de escritura', type: 'string' },
  registryNumber: { label: 'Número de matrícula', type: 'string' },
  constructionEndDate: { label: 'Fecha de final de obra', type: 'string' },
  constructionDate: { label: 'Fecha de construcción', type: 'string' },
  notes: { label: 'Notas', type: 'string' }
};

if (typeof module !== 'undefined' && module.exports) module.exports = SecretaryAssetFields;
