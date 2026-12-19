import {z} from 'zod';
import {Id,Status,Conclusion,AttemptNumber,Timestamp,type Scope,type Job} from '../../contracts/src/index.ts';
import {decimalId,parseProviderJson} from '../../contracts/src/primitives.ts';
import type {Observation} from '../../domain/src/types.ts';
const ProviderId=z.union([Id,z.number().int().positive().safe()]).transform(decimalId);
const ProviderRun=z.object({id:ProviderId,workflow_id:ProviderId,run_number:z.number().int().positive().safe(),run_attempt:AttemptNumber,name:z.string().max(255).nullable().optional(),head_sha:z.string().regex(/^[a-fA-F0-9]{40,64}$/),head_branch:z.string().max(255).nullable().optional(),event:z.string().max(100),actor:z.object({login:z.string().max(255)}).nullable().optional(),created_at:Timestamp,updated_at:Timestamp.nullable().optional(),run_started_at:Timestamp.nullable().optional(),completed_at:Timestamp.nullable().optional(),status:z.string().nullable(),conclusion:z.string().nullable().optional(),repository:z.object({id:ProviderId,full_name:z.string().max(255)}).optional()});
const ProviderJob=z.object({id:ProviderId,run_id:ProviderId,run_attempt:AttemptNumber.optional(),name:z.string().max(255),status:z.string(),conclusion:z.string().nullable().optional(),started_at:Timestamp.nullable().optional(),completed_at:Timestamp.nullable().optional(),steps:z.array(z.object({number:z.number().int().positive(),name:z.string().max(500),status:z.string(),conclusion:z.string().nullable().optional()})).max(1000).optional()});
const Webhook=z.object({action:z.string().max(100),installation:z.object({id:ProviderId}),repository:z.object({id:ProviderId,full_name:z.string().max(255)}),workflow_run:ProviderRun});
function status(s:string|null):Status{const r=Status.safeParse(s);return r.success?r.data:'unknown';}
function conclusion(s:string|null|undefined,state:Status):Conclusion{if(state!=='completed')return null;if(s==null)return null;const r=Conclusion.safeParse(s);return r.success?r.data:'unknown';}
export function normalizeRun(raw:unknown,s:Scope,source:Observation['source'],now=new Date()):Observation{
  const r=ProviderRun.parse(raw);
  if(r.repository&&r.repository.id!==s.repoId)throw new Error('provider_identity_mismatch');
  const state=status(r.status);
  return {...s,runId:r.id,workflowId:r.workflow_id,workflowName:r.name??'Workflow '+r.workflow_id,runNumber:r.run_number,headSha:r.head_sha.toLowerCase(),branch:r.head_branch??null,actor:r.actor?.login??null,trigger:r.event,createdAt:r.created_at,attemptNo:r.run_attempt,status:state,conclusion:conclusion(r.conclusion,state),providerUpdatedAt:r.updated_at??null,startedAt:r.run_started_at??null,completedAt:state==='completed'?r.completed_at??null:null,observedAt:now.toISOString(),source};
}
export function decodeWorkflowWebhook(raw:Buffer,now=new Date()){
  const payload=Webhook.parse(parseProviderJson(raw.toString('utf8')));
  const scope={installationId:payload.installation.id,repoId:payload.repository.id};
  return {action:payload.action,scope,observation:normalizeRun(payload.workflow_run,scope,'webhook',now)};
}
export function normalizeJob(raw:unknown,runId:string,attempt:number):Job{
  const j=ProviderJob.parse(raw);if(j.run_id!==runId||j.run_attempt!==undefined&&j.run_attempt!==attempt)throw new Error('provider_identity_mismatch');
  const state=status(j.status);
  return {jobId:j.id,attemptNo:attempt,name:j.name,status:state,conclusion:conclusion(j.conclusion,state),startedAt:j.started_at??null,completedAt:j.completed_at??null,steps:(j.steps??[]).map(s=>({number:s.number,name:s.name,status:status(s.status),conclusion:conclusion(s.conclusion,status(s.status))})),logState:'pending'};
}
