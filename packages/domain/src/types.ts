import type {Scope,Status,Conclusion,RecoveryState} from '../../contracts/src/index.ts';
export type Observation = Scope & {runId:string;workflowId:string;workflowName:string;runNumber:number;headSha:string;branch:string|null;actor:string|null;trigger:string;createdAt:string;attemptNo:number;status:Status;conclusion:Conclusion;providerUpdatedAt:string|null;startedAt:string|null;completedAt:string|null;observedAt:string;source:'webhook'|'readback'|'sync'};
export type AttemptIdentity=Scope & {runId:string;attemptNo:number};
export type JobIdentity=AttemptIdentity & {jobId:string};
export type WorkKind='inbox'|'sync'|'scope'|'hydrate'|'log'|'recovery'|'retention';
export type Lease=Scope & {id:string;kind:WorkKind;subjectKey:string;fence:string;tries:number;payload:Record<string,unknown>};
export type RecoveryGuard=Scope & {id:string;runId:string;sourceAttempt:number;state:RecoveryState;dispatchStartedAt:string|null};
