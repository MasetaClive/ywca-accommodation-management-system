import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',testMatch:'**/workflows.spec.mjs',workers:1,fullyParallel:false,retries:0,timeout:90000,expect:{timeout:7000},reporter:[['list'],['html',{outputFolder:'playwright-report',open:'never'}],['json',{outputFile:'test-results/e2e-results.json'}]],outputDir:'test-results/browser',use:{baseURL:'http://127.0.0.1:5297',headless:true,channel:'msedge',trace:'retain-on-failure',screenshot:'only-on-failure',video:'off',timezoneId:'Africa/Harare'}});

