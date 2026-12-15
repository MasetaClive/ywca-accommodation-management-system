// One writer generation per displayed error. Read completions may only write to the generation they observed.
export function createErrorOwnership(write){
 let generation=0;
 const set=value=>{generation++;write(value);};
 return {set,capture:()=>generation,setIfCurrent(owner,value){if(owner!==generation)return false;set(value);return true;}};
}
