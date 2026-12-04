// Display guidance only; backend always enforces its own transaction-time clock.
export function serverTimeEstimate(anchor,monotonicNow) {
  if(!anchor||!Number.isFinite(anchor.ms)||!Number.isFinite(anchor.receivedAt)||!Number.isFinite(monotonicNow)) return NaN;
  return anchor.ms+Math.max(0,monotonicNow-anchor.receivedAt);
}
export function checkInAvailability(booking,now) {
  if(!booking) return {allowed:false,message:'Select a booking.'};
  const start=Date.parse(booking.checkInExpectedAt),end=booking.checkOutExpectedAt?Date.parse(booking.checkOutExpectedAt):start+Number(booking.expectedNights)*86400000;
  if(!booking.checkInExpectedAt||!Number.isFinite(start)||!Number.isFinite(end)||end<=start) return {allowed:false,message:'Booking dates require review before check-in.'};
  if(!Number.isFinite(now)) return {allowed:false,message:'Refresh reception to obtain the server time before check-in.'};
  if(now<start) return {allowed:false,message:'Check-in is not available before the scheduled arrival time.'};
  if(now>=end) return {allowed:false,message:'The scheduled checkout time has been reached. This booking can no longer be checked in.'};
  return {allowed:true,message:'Within the scheduled check-in interval.'};
}
