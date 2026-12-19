import {readFileSync} from 'node:fs';
import {createAppAuth} from '@octokit/auth-app';
import type {Config} from '../../domain/src/runtime.ts';
import {GitHubAdapter} from './adapter.ts';
export function createProvider(config:Config){
  if(config.mode==='local-simulated'){
    const jwt=process.env.SIMULATOR_APP_JWT;
    if(!jwt||!config.simulatorUrl)throw new Error('Local simulator credentials and origin required');
    return new GitHubAdapter({mode:config.mode,baseUrl:config.simulatorUrl,appJwt:async()=>jwt,apiVersion:config.apiVersion});
  }
  if(!config.privateKeyFile)throw new Error('App private key required');
  const auth=createAppAuth({appId:config.appId,privateKey:readFileSync(config.privateKeyFile,'utf8')});
  return new GitHubAdapter({mode:'github',appJwt:async()=>{const result=await auth({type:'app'});return result.token;},apiVersion:config.apiVersion,logHosts:config.logHosts});
}
