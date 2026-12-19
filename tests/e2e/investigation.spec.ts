import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {signIn,openRun,confirm,simulator,scope,apiScope} from './helpers.ts';
test.describe.configure({mode:'serial'});
test('operator investigation, large log, accessible paging, reconnect and normal recovery',async({page,context,request},info)=>{
  await signIn(page);await page.goto(scope+'/runs');
  await expect(page.getByRole('heading',{name:'Workflow runs'})).toBeVisible();
  await openRun(page,'81042');
  const job=page.getByRole('button',{name:/Unit tests/}).first();await expect(job).toBeVisible();await job.click();
  await expect(page.getByLabel('Search all retained lines')).toBeVisible({timeout:120000});
  await page.getByLabel('Search all retained lines').fill('ETIMEDOUT');await page.getByRole('button',{name:'Search',exact:true}).click();
  await expect(page.getByText(/1 matches.*73421/)).toBeVisible();
  await expect(page.locator('[data-log-line="73421"]')).toContainText('ETIMEDOUT');
  expect(await page.locator('[data-log-line]').count()).toBeLessThan(200);
  await page.getByLabel('Accessible paged view').check();await expect(page.getByRole('region',{name:'Accessible paged log lines'})).toBeVisible();await expect(page.locator('[data-log-line="73421"]')).toContainText('ETIMEDOUT');
  await page.getByLabel('Accessible paged view').uncheck();
  await context.setOffline(true);await expect(page.getByRole('button',{name:'Rerun failed jobs',exact:true})).toBeDisabled();await context.setOffline(false);
  await expect(page.getByRole('button',{name:'Rerun failed jobs',exact:true})).toBeEnabled();
  await simulator(request,{repoId:'501',fault:'normal'});await confirm(page,'Transient registry failure in local fixture');
  await expect(page.getByRole('region',{name:'Recovery status'})).toContainText(/success|resolved/i,{timeout:90000});
  const ledger=await simulator(request);expect(ledger.ledger.filter((x:{runId:string})=>x.runId==='81042')).toHaveLength(1);
  expect(page.url()).toContain('attempt=1');await page.getByRole('button',{name:/View latest attempt/}).click();await expect(page).toHaveURL(/attempt=2/);
  const scan=await new AxeBuilder({page}).analyze();await info.attach('axe.json',{body:JSON.stringify(scan.violations,null,2),contentType:'application/json'});expect(scan.violations.filter(v=>['critical','serious'].includes(v.impact??''))).toEqual([]);
  await page.screenshot({path:info.outputPath('investigation.png'),fullPage:true});
});
test('lost acknowledgement remains distinct from observed outcome; no second provider POST',async({page,request})=>{
  await signIn(page);await openRun(page,'81039');await expect(page.getByRole('button',{name:'Rerun failed jobs',exact:true})).toBeEnabled();
  await simulator(request,{repoId:'501',fault:'timeout_after_effect'});await confirm(page,'Local simulator lost acknowledgement');
  await expect(page.getByRole('region',{name:'Recovery status'})).toContainText(/success|resolved/i,{timeout:90000});
  const ledger=await simulator(request);expect(ledger.ledger.filter((x:{runId:string})=>x.runId==='81039')).toHaveLength(1);
  await expect(page.getByRole('region',{name:'Recovery status'})).toContainText('Not observed');
});
test('viewer read-only and direct repository denial',async({page,context})=>{
  await signIn(page,'viewer');await openRun(page,'81042');await expect(page.getByRole('button',{name:'Rerun failed jobs',exact:true})).toBeDisabled();
  const r=await context.request.get('/api/v1/installations/102/repositories/502/runs');expect(r.status()).toBe(404);
  const authorized=await context.request.get(apiScope+'/runs?status=all');expect(authorized.ok()).toBeTruthy();
});
