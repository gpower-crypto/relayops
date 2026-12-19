export class DomainError extends Error {
  constructor(public readonly status:number, public readonly code:string, message:string,public readonly details?:Record<string,unknown>){super(message);this.name='DomainError';}
}
export const notFound=()=>new DomainError(404,'not_found','Resource not found or inaccessible.');
export const forbidden=()=>new DomainError(403,'action_forbidden','This action is not permitted.');
export const conflict=(code:string,message:string,details?:Record<string,unknown>)=>new DomainError(409,code,message,details);
export const unavailable=(code:string,message:string)=>new DomainError(503,code,message);
