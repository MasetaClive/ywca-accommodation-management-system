// Browser-only paper preferences. No financial data is stored here.
export const THERMAL_PREFERENCE_KEY = 'ywca.receipt.thermal-paper';
export const thermalFormats = ['thermal-58', 'thermal-80'];
export function preferredThermalPaper(storage) {
  try { const value = (storage ?? window.localStorage).getItem(THERMAL_PREFERENCE_KEY); return thermalFormats.includes(value) ? value : 'thermal-80'; }
  catch { return 'thermal-80'; }
}
export function rememberThermalPaper(storage, value) {
  if (!thermalFormats.includes(value)) return false;
  try { (storage ?? window.localStorage).setItem(THERMAL_PREFERENCE_KEY, value); return true; } catch { return false; }
}
export function receiptPageRule(format) {
  // Roll length and paper width are supplied by the Windows printer driver.
  // CSS does not support a fixed width with an automatic page height.
  if (thermalFormats.includes(format)) return '@page { size: auto; margin: 2mm; }';
  return '@page { size: A4; }';
}
