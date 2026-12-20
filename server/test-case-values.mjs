import { CASE_FIELDS, caseValues, validateCase } from '../dist/testing/case-editor.mjs';
import { TestStoreError } from './test-errors.mjs';

export const invalidCase = () => new TestStoreError(400, 'invalid_case');
export const object = value => value && typeof value === 'object' && !Array.isArray(value);
export const requestToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);

const limits = { id: 32, title: 500, category: 120, priority: 32, type: 32, status: 32, reference: 2000 };

export function normalizeCaseValues(input) {
  if (!object(input) || Object.keys(input).some(key => !CASE_FIELDS.includes(key))) throw invalidCase();
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string' || value.length > (limits[key] || 20000) || value.includes('\0')) throw invalidCase();
  }
  const values = caseValues(input);
  values.category = values.category.trim();
  if (Object.keys(validateCase(values)).length || !/^TC-[1-9]\d{0,9}$/.test(values.id)) throw invalidCase();
  if (!['', 'High', 'Medium', 'Low'].includes(values.priority) || !['', 'Manual', 'Automated', 'Exploratory'].includes(values.type)) throw invalidCase();
  return values;
}
