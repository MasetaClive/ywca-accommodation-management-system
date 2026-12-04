import {defineConfig} from '../frontend/node_modules/@playwright/test/index.mjs';import base from '../frontend/playwright.config.mjs';
export default defineConfig({...base,testDir:import.meta.dirname,testMatch:'*.spec.mjs',timeout:120000,reporter:[['list'],['json',{outputFile:import.meta.dirname+'/browser-results.json'}]],outputDir:import.meta.dirname+'/browser-artifacts'});
