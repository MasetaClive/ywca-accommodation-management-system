export const sage50 = Object.freeze({
  id: 'sage50', name: 'Sage 50 Pastel', enabled: false,
  requirements: 'Confirm the installed Sage 50 version, documented import layout, currency and account mappings before enabling export.',
  prepare(batch) { return { product: this.id, batchId: batch.id, totalCents: batch.total_cents, format: null, exportEnabled: false }; },
  async post() { throw new Error('Sage 50 export is disabled; no import format or mappings have been configured.'); },
});
