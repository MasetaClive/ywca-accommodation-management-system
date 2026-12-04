export const validRoomKeyFormat = value => typeof value === 'string' && /^\d{40}$/.test(value.trim());
// A scanner may send multiple Enter keys before React can render a disabled button.
export async function requireRoomKeyScanning(request) {
  let capability;
  try { capability = await request('/room-key-scanning'); }
  catch (error) {
    if (error.status !== 404) throw error;
    throw new Error('Room key scanning requires approved backend activation and room key assignment.', { cause: error });
  }
  if (capability?.enabled !== true) throw new Error('Room key scanning requires approved backend activation and room key assignment.');
}
export async function requireRoomKeyCheckout(request, bookingId) {
  const requirements = await request(`/bookings/${bookingId}/checkout-requirements`);
  if (requirements?.legacyCheckoutAllowed !== true) await requireRoomKeyScanning(request);
}

export function createScanSubmission(submit) {
  let running = false;
  let completed = false;
  return async barcode => {
    if (running || completed) return false;
    running = true;
    try {
      await submit(barcode.trim());
      completed = true;
      return true;
    } finally { running = false; }
  };
}

export function trapDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')];
  if (!controls.length) { event.preventDefault(); return; }
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && event.target === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && event.target === last) { event.preventDefault(); first?.focus(); }
}
