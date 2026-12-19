import argon2 from 'argon2';
import {createPool,transaction} from '../packages/db/src/db.ts';
import {scopes} from '../packages/contracts/src/fixtures.ts';
export async function seedLocal(db:ReturnType<typeof createPool>,env:NodeJS.ProcessEnv=process.env){
  if(env.APP_MODE!=='local-simulated'||env.NODE_ENV==='production')throw new Error('Fixture seed forbidden outside local simulator mode');
  const accounts=[{login:'operator',password:env.DEMO_OPERATOR_PASSWORD,scope:scopes[0],role:'operator'},{login:'viewer',password:env.DEMO_VIEWER_PASSWORD,scope:scopes[0],role:'viewer'},{login:'other',password:env.DEMO_OTHER_PASSWORD,scope:scopes[1],role:'operator'}];
  for(const a of accounts)if(!a.password||a.password.length<20)throw new Error('Generate local demo credentials');
  const hashes=await Promise.all(accounts.map(a=>argon2.hash(a.password!,{type:argon2.argon2id})));
  await transaction(db,async tx=>{
    for(const s of scopes){
      await tx.query('INSERT INTO installations(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[s.installationId,s.installationId==='101'?'Example Engineering':'Other Team']);
      await tx.query('INSERT INTO repositories(installation_id,repo_id,full_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[s.installationId,s.repoId,s.fullName]);
      await tx.query('INSERT INTO repo_seq(installation_id,repo_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[s.installationId,s.repoId]);
      await tx.query('INSERT INTO workflow_allowlist(installation_id,repo_id,workflow_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[s.installationId,s.repoId,s.workflowId]);
    }
    for(let i=0;i<accounts.length;i++){
      const a=accounts[i];
      await tx.query('INSERT INTO users(login,password_hash) VALUES($1,$2) ON CONFLICT(login) DO NOTHING',[a.login,hashes[i]]);
      await tx.query('INSERT INTO repo_grants(user_id,installation_id,repo_id,role) SELECT id,$2,$3,$4 FROM users WHERE login=$1 ON CONFLICT DO NOTHING',[a.login,a.scope.installationId,a.scope.repoId,a.role]);
    }
  });
}
if(process.argv[1]?.endsWith('/scripts/seed.ts')||process.argv[1]?.endsWith('\\scripts\\seed.ts')){
  const db=createPool();try{await seedLocal(db);console.log('Fixture scopes and accounts created. Provider authorization and runs are populated by the worker through HTTP.');}finally{await db.end();}
}
