import {installAsyncContext} from './helpers/async-harness.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {parse} from '@babel/parser';

const source=readFileSync(new URL('../src/App.jsx',import.meta.url),'utf8');
const ast=parse(source,{sourceType:'module',plugins:['jsx']});
let handler;
function visit(node){
  if(!node || typeof node!=='object')return;
  if(node.type==='FunctionDeclaration' && node.id.name==='handleLogin')handler=source.slice(node.start,node.end);
  for(const value of Object.values(node)){
    if(Array.isArray(value))value.forEach(visit);
    else if(value && typeof value==='object')visit(value);
  }
}
visit(ast);
assert.ok(handler);
function setup(fields,status=200){
  const calls=[];
  const result={token:'synthetic-token',user:{id:1,role:'manager'}};
  const state={};
  const context=vm.createContext({
    sessionRequests:{current:{active:true}},staleRequest:()=>new Error('Stale request'),signingIn:false,setSigningIn:value=>state.signingIn=value,setShowLoginPassword:value=>state.showLoginPassword=value,API_BASE_URL:'/api',FormData:class{constructor(form){this.form=form;}get(name){return this.form[name];}},
    loginForm:{email:'stale@example.test',password:'stale-synthetic-value'},
    fetch:async(url,options)=>{calls.push({url,options});return {ok:status===200,json:async()=>status===200?result:{message:'Invalid email or password.'}};},
    setToken:value=>state.token=value,setUser:value=>state.user=value,setError:value=>state.error=value
  });
  installAsyncContext(context);vm.runInContext(handler,context);
  const event={currentTarget:fields,preventDefault:()=>{state.prevented=true;}};
  return {context,calls,state,event};
}
test('login sends trimmed email and exact password as JSON to the existing endpoint',async()=>{
  const fixture=setup({email:'  manager@accommo.local  ',password:'  Synthetic-password-493!  '});
  await fixture.context.handleLogin(fixture.event);
  assert.equal(fixture.state.prevented,true);
  assert.equal(fixture.calls[0].url,'/api/auth/login');
  assert.equal(fixture.calls[0].options.headers['Content-Type'],'application/json');
  assert.deepEqual(JSON.parse(fixture.calls[0].options.body),{
    email:'manager@accommo.local',password:'  Synthetic-password-493!  '
  });
  assert.equal(fixture.state.token,'synthetic-token');
});
test('login uses submitted DOM fields so browser autofill cannot send stale React state',async()=>{
  const fixture=setup({email:'matron@accommo.local',password:'Synthetic-autofill-492!'});
  await fixture.context.handleLogin(fixture.event);
  assert.equal(JSON.parse(fixture.calls[0].options.body).email,'matron@accommo.local');
  assert.equal(JSON.parse(fixture.calls[0].options.body).password,'Synthetic-autofill-492!');
});
test('invalid credentials retain the backend error and do not establish a frontend session',async()=>{
  const fixture=setup({email:'manager@accommo.local',password:'Synthetic-wrong-credential'},401);
  await fixture.context.handleLogin(fixture.event);
  assert.equal(fixture.state.error,'Invalid email or password.');
  assert.equal(fixture.state.token,undefined);
});
