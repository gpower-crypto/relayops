import {expect,type Page,type APIRequestContext} from '@playwright/test';
export const scope='/i/101/r/501',apiScope='/api/v1/installations/101/repositories/501';
export function localEnv(name:string){const v=process.env[name];if(!v)throw new Error('Missing '+name);return v;}
export async function signIn(page:Page,account:'operator'|'viewer'='operator'){
  await page.goto('/login');await page.getByLabel('Login',{exact:true}).fill(account);await page.getByLabel('Password',{exact:true}).fill(localEnv(account==='operator'?'DEMO_OPERATOR_PASSWORD':'DEMO_VIEWER_PASSWORD'));await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('heading',{name:'Choose a repository'})).toBeVisible();
}
export async function openRun(page:Page,id:string){
  await page.goto(scope+'/runs/'+id+'?attempt=1');await expect(page.getByRole('button',{name:'Rerun failed jobs',exact:true})).toBeVisible();
}
export async function simulator(request:APIRequestContext,body?:unknown){
  const base=localEnv('SIMULATOR_URL');if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw new Error('Only loopback simulator allowed');
  const headers={'x-simulator-control':localEnv('SIMULATOR_CONTROL_SECRET')};const r=body?await request.post(base+'/__control',{headers,data:body}):await request.get(base+'/__control',{headers});expect(r.ok()).toBeTruthy();return r.json();
}
export async function confirm(page:Page,reason:string){
  await page.getByRole('button',{name:'Rerun failed jobs',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByLabel('Reason for recovery').fill(reason);await page.getByRole('dialog').getByRole('button',{name:/confirm|submit|request/i}).last().click();
}
