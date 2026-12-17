import {waitForDashboardHydration} from './login-readiness.mjs';
import fs from 'node:fs';import path from 'node:path';
import {test as base,expect} from '@playwright/test';import {DatabaseSync} from 'node:sqlite';import {assertIsolated} from '../backend/tests/helpers/db-isolation.mjs';
export const test=base.extend({page:async({page},use)=>{
 assertIsolated({...process.env,ACCOMMO_DB_PATH:process.env.YWCA_E2E_DB});
 await page.context().route('**/*',route=>{const u=new URL(route.request().url());if(['http://127.0.0.1:5297','http://127.0.0.1:4297','ws://127.0.0.1:5297'].includes(u.origin)){if(u.pathname.startsWith('/api/'))return pace().then(()=>route.continue());return route.continue();}return route.abort('blockedbyclient');});
 await use(page);
}});export {expect};
export async function login(page,role='manager'){
 await page.goto('/');await expect(page.getByRole('heading',{name:'Sign In',exact:true})).toBeVisible();await page.getByLabel('Email Address').fill(role+'@e2e.test');await page.getByLabel('Password',{exact:true}).fill(role==='manager'?'Synthetic-Manager-4297!':'Synthetic-Matron-4297!');await waitForDashboardHydration(page,async()=>{const response=page.waitForResponse(r=>r.url().endsWith('/api/auth/login')&&r.request().method()==='POST');await page.getByRole('button',{name:'Sign In',exact:true}).click();expect((await response).status()).toBe(200);});
}
export async function api(page,route,body,method=body===undefined?'GET':'POST'){
 if(!route.startsWith('/')||route.startsWith('//')||route.includes('://'))throw Error('Only isolated relative API routes allowed');
 return page.evaluate(async({route,body,method})=>{const token=localStorage.getItem('token');const r=await fetch('/api'+route,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json()};},{route,body,method});
}
export function withDb(fn){const p=process.env.YWCA_E2E_DB;assertIsolated({...process.env,ACCOMMO_DB_PATH:p});const db=new DatabaseSync(p);try{return fn(db);}finally{db.close();}}

// Shared across worker restarts. Pace synthetic browser traffic; never disable the app limiter.
async function pace(){
 const dbPath=process.env.YWCA_E2E_DB;assertIsolated({...process.env,ACCOMMO_DB_PATH:dbPath});const file=path.join(path.dirname(dbPath),'request-budget.json');
 const previous=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];
 const slot=Math.max(Date.now(),(previous.at(-1)||0)+700);
 fs.writeFileSync(file,JSON.stringify([slot]));
 while(Date.now()<slot)await new Promise(r=>setTimeout(r,Math.min(1000,slot-Date.now())));
}
