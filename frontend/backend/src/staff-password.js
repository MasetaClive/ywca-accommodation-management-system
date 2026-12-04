// Shared existing bcrypt limits; fresh setup retains its stronger minimum.
export const validStaffPassword=(value,minimum=12)=>typeof value==='string' && value.length>=minimum && Buffer.byteLength(value,'utf8')<=72 && value!=='ChangeMe123!';
