import { createHash } from 'node:crypto';
export const FIXTURE_VERSION='relayops-r1-v1';
export const scopes=[{installationId:'101',repoId:'501',fullName:'example/acme-web',workflowId:'42'},{installationId:'102',repoId:'502',fullName:'example/other-team',workflowId:'43'},{installationId:'101',repoId:'503',fullName:'example/restricted',workflowId:'44'}] as const;
export const LOG_LINES=100000;
export function fixtureLine(i:number):string {
  if (i===73421) return '[09:14:21] ERROR registry timeout after 10000ms: ETIMEDOUT — investigate dependency fetch';
  if (i===5) return '\u001b[33mWARN\u001b[0m <script>literal log text</script> — synthetic Unicode: café';
  if (i===10) return 'long synthetic diagnostic: '+'x'.repeat(18000);
  if (i%997===0) return 'WARN registry timeout: retry budget reached for fixture request '+i;
  return '[ci/fixture '+String(i).padStart(6,'0')+'] checking dependency graph and running deterministic package validation: completed synthetic task '+(i%193);
}
export function fixtureLog(count=LOG_LINES):Buffer {
  if (!Number.isInteger(count)||count<1||count>LOG_LINES) throw new Error('fixture count');
  return Buffer.from(Array.from({length:count},(_,i)=>fixtureLine(i+1)).join('\n')+'\n','utf8');
}
export function fixtureManifest(count=LOG_LINES) {
  const bytes=fixtureLog(count);
  return {version:FIXTURE_VERSION,lines:count,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
export function fixtureRuns(scopeIndex=0,count=500,now=Date.now()) {
  const scope=scopes[scopeIndex]; if(!scope) throw new Error('fixture scope');
  return Array.from({length:count},(_,i)=>{
    const id=81042-i+scopeIndex*100000, failed=i%3===0, created=new Date(now-180000-i*600000).toISOString(), updated=new Date(now-38000-i*600000).toISOString();
    return {id,workflow_id:Number(scope.workflowId),name:i%2===0?'CI':'API checks',run_number:1842-i,run_attempt:i===0?1:1+i%3,status:'completed',conclusion:failed?'failure':'success',head_sha:'8c21de4b7f1f83d7130000000000000000000000',head_branch:i%4===0?'main':'feature/auth',event:'push',actor:{login:'dev-example'},created_at:created,updated_at:updated,run_started_at:created,repository:{id:Number(scope.repoId),full_name:scope.fullName}};
  });
}
export function fixtureWebhook(run:ReturnType<typeof fixtureRuns>[number],scopeIndex=0) {
  const scope=scopes[scopeIndex]; if(!scope)throw new Error('fixture scope');
  return Buffer.from(JSON.stringify({action:'completed',installation:{id:Number(scope.installationId)},repository:run.repository,workflow_run:run})+'\n');
}
