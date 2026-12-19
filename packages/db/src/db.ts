import pg,{type PoolClient,type QueryResultRow} from 'pg';
const {Pool}=pg;
export type Tx=PoolClient;
export type Queryable=Pick<PoolClient,'query'>;
export function createPool(url=process.env.DATABASE_URL) {
  if(!url)throw new Error('DATABASE_URL required');
  return new Pool({connectionString:url,max:12,connectionTimeoutMillis:5000,idleTimeoutMillis:30000,statement_timeout:5000});
}
export type Database=ReturnType<typeof createPool>;
export async function one<T extends QueryResultRow>(q:Queryable,sql:string,params:unknown[]=[]):Promise<T|null> {
  const result=await q.query<T>(sql,params);
  return result.rows[0]??null;
}
export async function many<T extends QueryResultRow>(q:Queryable,sql:string,params:unknown[]=[]):Promise<T[]> {
  return (await q.query<T>(sql,params)).rows;
}
export async function transaction<T>(pool:Database,fn:(tx:Tx)=>Promise<T>,isolation:'READ COMMITTED'|'REPEATABLE READ'='READ COMMITTED'):Promise<T> {
  const tx=await pool.connect();
  try {await tx.query('BEGIN ISOLATION LEVEL '+isolation);const result=await fn(tx);await tx.query('COMMIT');return result;}
  catch(e){await tx.query('ROLLBACK').catch(()=>{});throw e;}
  finally{tx.release();}
}
export function sqlCode(e:unknown):string|undefined {
  return typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'?e.code:undefined;
}
