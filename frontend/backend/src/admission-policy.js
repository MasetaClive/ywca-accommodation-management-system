// Clock dependency is injectable by isolated module tests, never by HTTP or env.
export function createAdmissionPolicy(clock = Date.now) {
  const now = () => clock();
  function assert(window) {
    const time=now();
    if(!Number.isFinite(time)) throw Object.assign(new Error('Server time is unavailable. Check-in cannot proceed.'),{status:503,rejectionReason:'server-time-unavailable'});
    if(!Number.isFinite(window.start)||!Number.isFinite(window.end)||window.end<=window.start) throw Object.assign(new Error('Booking dates require review before check-in.'),{status:409,rejectionReason:'invalid-schedule'});
    if(time<window.start) throw Object.assign(new Error('Check-in is not available before the scheduled arrival time.'),{status:409,rejectionReason:'arrival-not-reached'});
    if(time>=window.end) throw Object.assign(new Error('The scheduled checkout time has been reached. This booking can no longer be checked in.'),{status:409,rejectionReason:'stay-expired'});
    return time;
  }
  return {now,assert};
}
