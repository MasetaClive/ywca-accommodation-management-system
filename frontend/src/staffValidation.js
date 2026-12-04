// Match the backend Zod email syntax; uniqueness is authoritative on the server.
const emailPattern=/^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
export function validateStaff(form,creating=true){
 const errors={};const n=form.name.trim();
 if(n.length<2||n.length>100)errors.name='Name must contain 2–100 characters.';
 if(!emailPattern.test(form.email))errors.email='Enter a valid email address without surrounding spaces.';
 if(!['manager','matron'].includes(form.role))errors.role='Select Manager or Matron.';
 if(creating&&(form.password.length<12||new TextEncoder().encode(form.password).length>72||form.password==='ChangeMe123!'))errors.password='Use at least 12 characters, at most 72 UTF-8 bytes, and a non-default password.';
 return errors;
}
export function staffErrorFields(error){const out={};for(const key of ['name','email','password','role']){const messages=error.validationErrors?.[key]?._errors;if(messages?.length)out[key]=messages.join(' ');}return out;}
