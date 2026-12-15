export function createRequestScope(){return {active:true,epoch:0,controllers:new Set()};}
export function stopRequestScope(scope){scope.active=false;scope.epoch=(scope.epoch||0)+1;for(const c of scope.controllers)c.abort();scope.controllers.clear();}
export function staleRequest(){return Object.assign(new Error('The request belongs to a closed session or superseded view.'),{name:'AbortError'});}
export function fieldsFromError(error){const fields={};for(const [key,value]of Object.entries(error.validationErrors||{})){if(key!=='_errors'&&value?._errors?.length)fields[key]=value._errors.join(' ');}return fields;}
