import {useEffect,useRef} from 'react';
import {createAsyncState} from './asyncState.js';
import {createErrorOwnership} from './errorOwnership.js';
export function useAsyncState(writeError){
 const scope=useRef({active:true,epoch:0}),state=useRef(null),errors=useRef(null);
 if(!state.current)state.current=createAsyncState(()=>scope.current);
 if(!errors.current)errors.current=createErrorOwnership(writeError);
 useEffect(()=>{scope.current.active=true;return()=>{scope.current.active=false;scope.current.epoch++;};},[]);
 return {asyncState:state.current,errorOwner:errors.current,scope:scope.current};
}
