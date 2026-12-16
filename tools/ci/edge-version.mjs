import path from 'node:path';import {fileURLToPath}from 'node:url';
export async function captureEdgeVersion(engine){
 if(!engine)engine=(await import('../../frontend/node_modules/playwright-core/index.mjs')).chromium;
 const browser=await engine.launch({channel:'msedge',headless:true});
 try{const version=browser.version();if(!/^\d{1,4}\.\d{1,4}\.\d{1,6}\.\d{1,6}$/.test(version))throw Error('Microsoft Edge returned an unqualified version identifier');return {channel:'msedge',version};}finally{await browser.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{console.log(JSON.stringify(await captureEdgeVersion()));}catch{console.error(JSON.stringify({status:'FAIL',reason:'Microsoft Edge version could not be verified'}));process.exitCode=1;}}
