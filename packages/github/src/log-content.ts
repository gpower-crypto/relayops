import {createHash} from 'node:crypto';
const MAX_BYTES=20*1024*1024,MAX_LINES=100000,MAX_LINE=16384,MARK=' … [line truncated]';
// Strip terminal controls before any display. Keep tabs and line breaks, never interpret ANSI/HTML.
export function sanitizeLog(raw:Buffer,transportTruncated=false){
  const text=raw.toString('utf8').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,'');
  const rawLines=text.split('\n');if(rawLines.at(-1)==='')rawLines.pop();
  const lines:string[]=[];const reasons=new Set<string>();let bytes=0;
  if(transportTruncated)reasons.add('byte_cap');
  for(const rawLine of rawLines){
    if(lines.length>=MAX_LINES){reasons.add('line_count_cap');break;}
    let line=rawLine;let length=Buffer.byteLength(line);
    if(length>MAX_LINE){
      const max=MAX_LINE-Buffer.byteLength(MARK);let prefix='';
      // Slice bytes, then remove any replacement caused only by splitting a trailing codepoint.
      prefix=Buffer.from(line).subarray(0,max).toString('utf8').replace(/\uFFFD$/,'');
      while(Buffer.byteLength(prefix)>max)prefix=prefix.slice(0,-1);
      line=prefix+MARK;length=Buffer.byteLength(line);reasons.add('line_length_cap');
    }
    if(bytes+length+1>MAX_BYTES){reasons.add('byte_cap');break;}
    lines.push(line);bytes+=length+1;
  }
  const revision=createHash('sha256').update(lines.join('\n')+'\n').digest('hex');
  return {lines,byteCount:bytes,revision,state:reasons.size?'truncated' as const:'ready' as const,truncationReason:reasons.size?[...reasons].join(','):null};
}
