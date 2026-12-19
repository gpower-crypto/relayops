import {defineConfig,devices} from '@playwright/test';
const baseURL=process.env.APP_ORIGIN??'http://localhost:3000';
if(process.env.APP_MODE!=='local-simulated'||!['localhost','127.0.0.1'].includes(new URL(baseURL).hostname))throw new Error('Performance requires local simulator and loopback API');
export default defineConfig({testDir:'.',outputDir:'../../perf-results',testMatch:'**/*.spec.ts',workers:1,timeout:600000,expect:{timeout:120000},reporter:'list',use:{...devices['Desktop Chrome'],baseURL,trace:'retain-on-failure'}});
