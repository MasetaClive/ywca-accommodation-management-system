import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sources = ['date','account','debit','credit','amount','direction','reference','paymentId','shiftId','batchId','journalReference','currency','taxCode'];
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function loadSage50Configuration() {
  if (!process.env.ACCOMMO_SAGE50_CONFIG_PATH) return {};
  try { return JSON.parse(readFileSync(process.env.ACCOMMO_SAGE50_CONFIG_PATH, 'utf8')); }
  catch { return { configurationError: 'Sage 50 configuration could not be read. Contact the administrator.' }; }
}
export function configurationErrors(config, methods, currency) {
  const errors = [];
  if (config.configurationError) errors.push(config.configurationError);
  if (!config.enabled || config.layoutConfirmed !== true || !config.layoutReference) errors.push('Official Sage 50c Pastel Partner CSV layout is not confirmed.');
  if (config.mappingsConfirmed !== true || config.taxTreatmentConfirmed !== true) errors.push('YWCA account mappings and tax treatment require confirmation.');
  if (!/^[A-Z]{3}$/.test(currency || '') || config.currency !== currency) errors.push('Payment currency must match the confirmed journal currency.');
  for (const method of methods) {
    const mapping = config.mappings?.[method];
    if (!mapping || ![mapping.debitAccount,mapping.creditAccount].every(v => typeof v === 'string' && v.trim()) || typeof mapping.taxCode !== 'string') errors.push(`Incomplete debit, credit or explicit tax mapping for ${method}.`);
  }
  if (!['comma','semicolon','tab'].includes(config.delimiter) || typeof config.includeHeader !== 'boolean' ||
      !['YYYY-MM-DD','DD/MM/YYYY'].includes(config.dateFormat) || !['utf8','utf8-bom'].includes(config.encoding) ||
      !Array.isArray(config.columns) || !config.columns.length || config.columns.some(c => !c || typeof c.name !== 'string' ||
        (Object.hasOwn(c,'constant') ? typeof c.constant !== 'string' : !sources.includes(c.source)))) errors.push('CSV columns, delimiter, header, encoding and date layout must be explicitly configured.');
  const fields=new Set(Array.isArray(config.columns)?config.columns.filter(c=>c && !Object.hasOwn(c,'constant')).map(c=>c.source):[]);
  if (!fields.has('account') || !fields.has('date') || !fields.has('reference') ||
      !(fields.has('debit') && fields.has('credit') || fields.has('amount') && fields.has('direction'))) errors.push('The configured columns must preserve dates, accounts, payment references and debit/credit amounts.');
  return errors;
}
export function csv(rows, review = true, delimiter = ',') {
  return rows.map(row => row.map(value => {
    let text = String(value ?? '');
    if (review && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  }).join(delimiter)).join('\r\n') + '\r\n';
}
export function formatSage50Csv(journal, config) {
  const errors = configurationErrors(config, [...new Set(journal.payments.map(p => p.method === 'transfer' ? 'bank_transfer' : p.method))], journal.currency);
  if (errors.length || journal.debitCents !== journal.creditCents || journal.debitCents !== journal.totalCents) throw Object.assign(new Error('Pastel export is blocked: ' + errors.join(' ')), { status: 409 });
  const rows = [];
  if (config.includeHeader) rows.push(config.columns.map(c => c.name));
  for (const entry of journal.entries) {
    const date = entry.date.slice(0,10);
    const values = { ...entry, date: config.dateFormat === 'DD/MM/YYYY' ? date.split('-').reverse().join('/') : date,
      debit: (entry.debitCents/100).toFixed(2), credit: (entry.creditCents/100).toFixed(2), amount: ((entry.debitCents || entry.creditCents)/100).toFixed(2),
      shiftId: journal.shiftId, batchId: journal.batchId, journalReference: journal.reference };
    rows.push(config.columns.map(c => Object.hasOwn(c,'constant') ? c.constant : values[c.source]));
  }
  // Reject spreadsheet formula payloads in real exports rather than changing import data.
  if (rows.some(row => row.some(value => /^\s*[=+@-]/.test(String(value ?? ''))))) throw Object.assign(new Error('A CSV field contains unsafe leading characters; review the source/reference.'), { status: 409 });
  return (config.encoding === 'utf8-bom' ? '\uFEFF' : '') + csv(rows,false,{comma:',',semicolon:';',tab:'\t'}[config.delimiter]);
}
