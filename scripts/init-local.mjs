import {randomBytes} from 'node:crypto';
import {writeFileSync,existsSync} from 'node:fs';
const file='.env';
if(existsSync(file))throw new Error('.env already exists; refusing to overwrite local configuration');
const token=()=>randomBytes(32).toString('base64url');
const password=token();
const values={NODE_ENV:'development',APP_MODE:'local-simulated',APP_ORIGIN:'http://localhost:3000',PORT:'3000',POSTGRES_PASSWORD:password,DATABASE_URL:'postgresql://relayops:'+password+'@localhost:5432/relayops',TEST_DATABASE_URL:'postgresql://relayops:'+password+'@localhost:5432/relayops_test',SESSION_SECRET:token(),GITHUB_WEBHOOK_SECRET:token(),GITHUB_APP_ID:'1',GITHUB_API_VERSION:'2026-03-10',SIMULATOR_URL:'http://localhost:4100',SIMULATOR_APP_JWT:token(),SIMULATOR_CONTROL_SECRET:token(),SIMULATOR_RUNS:'500',SIMULATOR_LOG_LINES:'100000',DEMO_OPERATOR_PASSWORD:token(),DEMO_VIEWER_PASSWORD:token(),DEMO_OTHER_PASSWORD:token(),RERUN_ENABLED:'true'};
writeFileSync(file,Object.entries(values).map(([k,v])=>k+'='+v).join('\n')+'\n',{mode:0o600,flag:'wx'});
console.log('Generated local-only .env with distinct credentials. See DEMO_*_PASSWORD for the three fixture accounts. Do not commit or share this file.');
