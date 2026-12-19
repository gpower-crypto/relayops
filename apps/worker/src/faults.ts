import type {Config} from '../../../packages/domain/src/runtime.ts';
export function crashPoint(config:Config,point:string){
  if(config.mode==='local-simulated'&&process.env.NODE_ENV==='test'&&process.env.RELAYOPS_TEST_CRASH_POINT===point){
    // Real process death; uncommitted PostgreSQL transactions must roll back.
    process.exit(97);
  }
}
