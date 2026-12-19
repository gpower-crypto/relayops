import argon2 from 'argon2';
import {createPool,transaction} from '../packages/db/src/db.ts';
import {Id,Role} from '../packages/contracts/src/index.ts';
if(process.env.APP_MODE!=='github'||process.env.RELAYOPS_ALLOW_PROVISION!=='true')throw new Error('Explicit real-mode administrative provisioning required; do not run for R1 local verification.');
const [login,installation,repository,fullName,workflow,roleArg]=process.argv.slice(2);
const role=Role.parse(roleArg),installationId=Id.parse(installation),repoId=Id.parse(repository),workflowId=Id.parse(workflow);
if(!login||login.length>120||!fullName||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName))throw new Error('Expected login installationId repoId owner/repo workflowId role');
const password=process.env.RELAYOPS_PROVISION_PASSWORD;
if(!password||password.length<20)throw new Error('Provision password must be set securely in environment and at least 20 characters');
const db=createPool();
try{const hash=await argon2.hash(password,{type:argon2.argon2id});await transaction(db,async tx=>{
  await tx.query('INSERT INTO installations(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[installationId,fullName.split('/')[0]]);
  await tx.query('INSERT INTO repositories(installation_id,repo_id,full_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[installationId,repoId,fullName]);
  await tx.query('INSERT INTO repo_seq(installation_id,repo_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[installationId,repoId]);
  await tx.query('INSERT INTO workflow_allowlist(installation_id,repo_id,workflow_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[installationId,repoId,workflowId]);
  await tx.query('INSERT INTO users(login,password_hash) VALUES($1,$2)',[login,hash]);
  await tx.query('INSERT INTO repo_grants(user_id,installation_id,repo_id,role) SELECT id,$2,$3,$4 FROM users WHERE login=$1',[login,installationId,repoId,role]);
});console.log('New account and grant created. No provider request made.');}finally{await db.end();}
