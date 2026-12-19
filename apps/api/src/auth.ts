import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import argon2 from 'argon2';
import {Router,type Request,type Response,type RequestHandler} from 'express';
import rateLimit from 'express-rate-limit';
import {LoginInput} from '../../../packages/contracts/src/index.ts';
import {one,type Database} from '../../../packages/db/src/db.ts';
import {requiredIso} from '../../../packages/db/src/scoped-queries.ts';
import {DomainError} from '../../../packages/domain/src/errors.ts';
import type {Config} from '../../../packages/domain/src/runtime.ts';
const cookieName='relayops_session';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const randomToken=()=>randomBytes(32).toString('base64url');
const cookieOptions=(config:Config)=>({httpOnly:true,secure:config.production||config.origin.startsWith('https:'),sameSite:'lax' as const,path:'/'});
export type AuthSession={id_hash:string;user_id:string;login:string;csrf_hash:string;csrf_token:string;epoch:string;expires_at:Date;idle_at:Date};
type SessionRow=AuthSession;
const dto=(s:AuthSession)=>({user:{id:s.user_id,login:s.login},sessionEpoch:s.epoch,csrfToken:s.csrf_token,expiresAt:requiredIso(s.expires_at)});
function unauthenticated(){return new DomainError(401,'unauthenticated','Sign in to continue.');}
export function cookieToken(req:Request):string|null{
  const token:unknown=req.cookies?.[cookieName];return typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token)?token:null;
}
export async function loadSession(db:Database,req:Request,touch=true):Promise<AuthSession|null>{
  const token=cookieToken(req);if(!token)return null;
  const key=digest(token);
  // Validate against PostgreSQL on every request. Coalesce idle-expiry writes within
  // 15 seconds (conservatively expires up to 15 seconds early), never cache grants.
  const current=await one<SessionRow>(db,`SELECT s.*,u.login FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=$1 AND u.active AND s.expires_at>now() AND s.idle_at>now()`,[key]);
  if(!current||!touch)return current;
  const target=Math.min(current.expires_at.getTime(),Date.now()+30*60000);
  if(target-current.idle_at.getTime()<=15000)return current;
  return one<SessionRow>(db,`UPDATE sessions s SET idle_at=LEAST(s.expires_at,now()+interval '30 minutes') FROM users u WHERE s.id_hash=$1 AND u.id=s.user_id AND u.active AND s.expires_at>now() AND s.idle_at>now() RETURNING s.*,u.login`,[key]);
}
export function session(res:Response):AuthSession {const s:unknown=res.locals.auth;if(!s)throw unauthenticated();return s as AuthSession;}
export const requireSession=(db:Database):RequestHandler=>async(req,res,next)=>{
  const s=await loadSession(db,req,true);if(!s)throw unauthenticated();res.locals.auth=s;next();
};
export function requireOrigin(req:Request,config:Config){
  if(req.get('origin')!==config.origin)throw new DomainError(403,'origin_forbidden','Request origin is not allowed.');
}
export const requireCsrf=(config:Config):RequestHandler=>(req,res,next)=>{
  requireOrigin(req,config);const token=req.get('x-csrf-token');const s=session(res);
  if(!token||token.length>128||!timingSafeEqual(Buffer.from(digest(token),'hex'),Buffer.from(s.csrf_hash,'hex')))throw new DomainError(403,'csrf_failed','Session confirmation is invalid. Refresh and try again.');
  next();
};
export function authRouter(db:Database,config:Config){
  const router=Router();let dummyHash:Promise<string>|undefined;
  const limiter=rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:'draft-7',legacyHeaders:false,handler:(_req,_res,next)=>next(new DomainError(429,'rate_limited','Too many sign-in attempts. Try again later.',{retryAfter:900}))});
  router.post('/session',limiter,async(req,res)=>{
    requireOrigin(req,config);const input=LoginInput.parse(req.body);
    const user=await one<{id:string;login:string;password_hash:string;active:boolean}>(db,'SELECT id,login,password_hash,active FROM users WHERE login=$1',[input.login]);
    dummyHash??=argon2.hash(randomToken(),{type:argon2.argon2id});
    const ok=await argon2.verify(user?.password_hash??await dummyHash,input.password).catch(()=>false);
    if(!user||!user.active||!ok)throw new DomainError(401,'invalid_credentials','Invalid login or password.');
    const old=cookieToken(req);if(old)await db.query('DELETE FROM sessions WHERE id_hash=$1',[digest(old)]);
    const token=randomToken(),csrf=randomToken();
    const s=await one<SessionRow>(db,`INSERT INTO sessions(id_hash,user_id,csrf_hash,csrf_token,expires_at,idle_at) VALUES($1,$2,$3,$4,now()+interval '8 hours',now()+interval '30 minutes') RETURNING *, $5::text login`,[digest(token),user.id,digest(csrf),csrf,user.login]);
    res.cookie(cookieName,token,{...cookieOptions(config),maxAge:8*3600000});res.json(dto(s!));
  });
  router.get('/session',requireSession(db),(_req,res)=>{res.json(dto(session(res)));});
  router.delete('/session',requireSession(db),requireCsrf(config),async(_req,res)=>{
    await db.query('DELETE FROM sessions WHERE id_hash=$1',[session(res).id_hash]);res.clearCookie(cookieName,cookieOptions(config)).status(204).end();
  });
  return router;
}
