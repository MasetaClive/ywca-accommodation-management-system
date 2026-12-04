// One bounded read at a time; no business mutations or offline queue.
export function createRefreshLoop(read,{interval=15000,maxDelay=120000,setTimer=setTimeout,clearTimer=clearTimeout,visible=()=>true,online=()=>true}={}){
 let timer,stopped=false,running=false,failures=0;
 const schedule=()=>{if(!stopped)timer=setTimer(tick,Math.min(interval*2**failures,maxDelay));};
 async function tick(){if(stopped||running)return;clearTimer(timer);if(!visible()||!online()){schedule();return;}running=true;try{failures=await read()===false?Math.min(failures+1,3):0;}catch{failures=Math.min(failures+1,3);}finally{running=false;schedule();}}
 schedule();return {wake:tick,stop(){stopped=true;clearTimer(timer);}};
}
