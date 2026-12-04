export const sage200 = Object.freeze({
  id: 'sage200', name: 'Sage 200 Evolution', enabled: false,
  requirements: 'Confirm licensed SDK/API access or a documented import integration, secure server-side credentials, currency and account mappings before enabling posting.',
  prepare(batch) { return { product: this.id, batchId: batch.id, totalCents: batch.total_cents, format: null, exportEnabled: false }; },
  async post() { throw new Error('Sage 200 posting is disabled; integration access and mappings have not been configured.'); },
});
