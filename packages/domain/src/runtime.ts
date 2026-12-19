import {decimalId} from '../../contracts/src/primitives.ts';
export type Mode='local-simulated'|'github';
export function loadConfig(env:NodeJS.ProcessEnv=process.env){
  const production=env.NODE_ENV==='production';
  const mode=env.APP_MODE;
  if(mode!=='local-simulated'&&mode!=='github')throw new Error('APP_MODE must be explicit');
  if(production&&mode==='local-simulated')throw new Error('Simulation is forbidden in production');
  const origin=new URL(env.APP_ORIGIN??'http://localhost:3000');
  if(origin.origin!==origin.href.replace(/\/$/,'')||origin.username||origin.password)throw new Error('APP_ORIGIN must be an origin');
  if(production&&origin.protocol!=='https:')throw new Error('HTTPS required in production');
  const sessionSecret=env.SESSION_SECRET??'';
  const webhookSecret=env.GITHUB_WEBHOOK_SECRET??'';
  if(sessionSecret.length<32||webhookSecret.length<32||/replace-with|placeholder/i.test(sessionSecret+webhookSecret))throw new Error('Generate separate session and webhook secrets');
  if(sessionSecret===webhookSecret)throw new Error('Secrets must be independent');
  if(mode==='github'&&env.SIMULATOR_URL)throw new Error('Provider override forbidden in GitHub mode');
  if(mode==='github'&&!env.GITHUB_APP_PRIVATE_KEY_FILE)throw new Error('GitHub App private key file required');
  const port=Number(env.PORT??3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid PORT');
  return {mode:mode as Mode,production,origin:origin.origin,port,sessionSecret,webhookSecret,appId:decimalId(env.GITHUB_APP_ID??'1'),apiVersion:env.GITHUB_API_VERSION??'2026-03-10',writesEnabled:env.RERUN_ENABLED==='true',simulatorUrl:env.SIMULATOR_URL,privateKeyFile:env.GITHUB_APP_PRIVATE_KEY_FILE,logHosts:(env.LOG_DOWNLOAD_HOST_ALLOWLIST??'').split(',').map(s=>s.trim()).filter(Boolean),databaseUrl:env.DATABASE_URL};
}
export type Config=ReturnType<typeof loadConfig>;
export function logEvent(event:string,fields:Record<string,string|number|boolean|null>={}){
  console.log(JSON.stringify({at:new Date().toISOString(),event,...fields}));
}
