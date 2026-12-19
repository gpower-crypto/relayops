export type ObservationState = {status:string;conclusion:string|null;providerUpdatedAt:string|null;source:string};
export type ProjectionDecision = 'insert'|'advance'|'duplicate'|'ignore_stale'|'conflict'|'correct';
export function classifyObservation(current:ObservationState|null,incoming:ObservationState):ProjectionDecision {
  if(!current)return 'insert';
  const oldTime=current.providerUpdatedAt?Date.parse(current.providerUpdatedAt):null;
  const newTime=incoming.providerUpdatedAt?Date.parse(incoming.providerUpdatedAt):null;
  const older=oldTime!==null&&newTime!==null&&newTime<oldTime;
  if(current.status===incoming.status&&current.conclusion===incoming.conclusion)return 'duplicate';
  if(current.status==='completed') {
    if(incoming.status!=='completed')return 'ignore_stale';
    if(older)return 'ignore_stale';
    return incoming.source==='readback'?'correct':'conflict';
  }
  if(older)return 'ignore_stale';
  if(incoming.status==='completed')return 'advance';
  if(incoming.status==='unknown')return 'conflict';
  if(current.status==='unknown')return 'advance';
  const rank=(status:string)=>status==='in_progress'?2:1;
  if(rank(incoming.status)<rank(current.status))return 'ignore_stale';
  if(oldTime!==null&&newTime!==null&&oldTime===newTime&&rank(incoming.status)===rank(current.status))return incoming.source==='readback'?'correct':'conflict';
  return 'advance';
}
export type Admission = {role:'viewer'|'operator';scopeFresh:boolean;providerFresh:boolean;conflict:boolean;allowlisted:boolean;status:string;conclusion:string|null;createdAt:string;attempt:number;activeRecovery:boolean;dispatched:boolean;expectedAttempt?:number;version:string;expectedVersion?:string;now:number;writesEnabled:boolean};
export function eligibilityReason(a:Admission):string {
  if(a.role!=='operator')return 'action_forbidden';
  if(!a.writesEnabled)return 'writes_disabled';
  if(!a.scopeFresh||!a.providerFresh)return 'scope_unverified';
  if(a.conflict)return 'observation_conflict';
  if(a.activeRecovery)return 'recovery_active';
  if(a.dispatched)return 'source_attempt_dispatched';
  if(!a.allowlisted)return 'workflow_not_allowlisted';
  if(a.expectedAttempt!==undefined&&a.expectedAttempt!==a.attempt||a.expectedVersion!==undefined&&a.expectedVersion!==a.version)return 'stale_run';
  if(a.status!=='completed'||a.conclusion!=='failure')return 'not_failed';
  const created=Date.parse(a.createdAt);
  if(!Number.isFinite(created)||created>a.now||a.now-created>=30*86400000)return 'run_age_limit';
  if(!Number.isInteger(a.attempt)||a.attempt<1||a.attempt>50)return 'attempt_limit';
  return 'eligible';
}
export type RecoveryObservation = {state:string;sourceAttempt:number;dispatchStartedAt:string|null;observedAttempt:number|null};
export function observedRecovery(r:RecoveryObservation,attempt:number,status:string,conclusion:string|null):{state:string;observedAttempt:number}|null {
  if(!r.dispatchStartedAt||attempt<=r.sourceAttempt||['rejected_no_send','resolved_success','resolved_failure'].includes(r.state))return null;
  // A later attempt is correlation, not proof of causation. Keep the first observed newer attempt.
  if(r.observedAttempt!==null&&r.observedAttempt!==attempt)return null;
  // Do not release a guard while the original dispatch is still outstanding.
  if(r.state==='dispatching')return {state:'dispatching',observedAttempt:attempt};
  if(status==='completed'&&conclusion&&conclusion!=='unknown')return {state:conclusion==='success'?'resolved_success':'resolved_failure',observedAttempt:attempt};
  return {state:'observing',observedAttempt:attempt};
}
