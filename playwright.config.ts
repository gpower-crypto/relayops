import {defineConfig,devices} from '@playwright/test';
const baseURL=process.env.APP_ORIGIN??'http://localhost:3000';
if(process.env.APP_MODE!=='local-simulated'||!['localhost','127.0.0.1'].includes(new URL(baseURL).hostname))throw new Error('E2E requires local simulator mode and loopback URL');
export default defineConfig({testDir:'tests/e2e',fullyParallel:false,workers:1,timeout:180000,expect:{timeout:90000},reporter:[['list'],['html',{open:'never'}]],use:{...devices['Desktop Chrome'],baseURL,trace:'retain-on-failure',screenshot:'only-on-failure'}});
