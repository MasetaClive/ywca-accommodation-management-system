import {expect}from '@playwright/test';
// Observe initial authoritative reads before login; the reception heading alone is not hydration.
export async function waitForDashboardHydration(page,submit){
 const responses=['/api/dashboard','/api/clients','/api/payment-policy'].map(path=>page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='GET'));
 for(const pending of responses)void pending.catch(()=>{});
 await submit();
 for(const response of await Promise.all(responses)){expect(response.status()).toBe(200);await response.finished();}
 await expect(page.getByRole('heading',{name:'1. Available rooms',exact:true})).toBeVisible();
 await expect(page.locator('.loading-pill')).toHaveCount(0);
}
