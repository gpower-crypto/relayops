import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from '../../packages/domain/src/runtime.ts';
const base={APP_MODE:'local-simulated',NODE_ENV:'test',APP_ORIGIN:'http://localhost:3000',SESSION_SECRET:'a'.repeat(40),GITHUB_WEBHOOK_SECRET:'b'.repeat(40),GITHUB_APP_ID:'1'};
test('production and provider configuration fail closed',()=>{
  assert.throws(()=>loadConfig({...base,NODE_ENV:'production'}),/Simulation is forbidden/);
  assert.throws(()=>loadConfig({...base,APP_MODE:'github'}),/private key/);
  assert.throws(()=>loadConfig({...base,APP_MODE:'github',SIMULATOR_URL:'http://localhost:4100',GITHUB_APP_PRIVATE_KEY_FILE:'/fixture/key'}),/override forbidden/);
  assert.throws(()=>loadConfig({...base,APP_MODE:'github',NODE_ENV:'production',GITHUB_APP_PRIVATE_KEY_FILE:'/fixture/key'}),/HTTPS required/);
  assert.throws(()=>loadConfig({...base,GITHUB_WEBHOOK_SECRET:base.SESSION_SECRET}),/independent/);
  assert.equal(loadConfig(base).writesEnabled,false);
});
