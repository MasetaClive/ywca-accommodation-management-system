import {spawn as nodeSpawn} from 'node:child_process';
export function spawn(command,args,options={}) {
 if(args[0]!=='src/server.js') return nodeSpawn(command,args,options);
 const child=nodeSpawn(command,['--experimental-test-module-mocks','tests/helpers/graceful-worker.mjs',...args.slice(1)],{...options,stdio:[...(Array.isArray(options.stdio)?options.stdio:['ignore','ignore','ignore']),'ipc']});
 child.kill=()=>{if(child.connected)child.send({type:'close-isolated-fixture'});return true;};return child;
}
let sequence=0;
export function setClock(child,time){return new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{child.off('message',listener);reject(Error('Fixture clock acknowledgement timed out'));},5000);function listener(m){if(m?.type==='clock-set'&&m.id===id){clearTimeout(timer);child.off('message',listener);resolve();}}child.on('message',listener);child.send({type:'set-clock',time,id});});}
