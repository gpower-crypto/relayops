import {createPool} from '../../../packages/db/src/db.ts';
import {loadConfig,logEvent} from '../../../packages/domain/src/runtime.ts';
import {createApp} from './app.ts';
import {webhookHandler} from './webhook.ts';
const config=loadConfig();const db=createPool(config.databaseUrl);
const server=createApp(db,config,{webhook:webhookHandler(db,config)}).listen(config.port,()=>logEvent('api.started',{port:config.port,mode:config.mode}));
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{server.close(()=>{void db.end();});setTimeout(()=>process.exit(1),10000).unref();});
