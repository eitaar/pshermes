// Diagnostic extension only: native tools/providers are imported through Pi's
// extension loader; this is not the production observer or a security boundary.
import {createWriteToolDefinition,createEditToolDefinition} from '@earendil-works/pi-coding-agent'
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai'
import {constants} from 'node:fs'
import {access,mkdir,readFile,writeFile,lstat,realpath,open} from 'node:fs/promises'
import {dirname,relative,isAbsolute,sep} from 'node:path'

export default function(pi){
 const evidence=new Map()
 let scenario,stage=0,retainedBytes=0,networkRequests=0
 const cap=1024*1024,turnCap=8*1024*1024
 globalThis.fetch=()=>{networkRequests++;throw new Error('Network forbidden by isolated file observer fixture')}
 pi.registerCommand('pshermes-file-fixture-stats',{handler:async(_args,ctx)=>{
  ctx.ui.notify(JSON.stringify({networkRequests,evidencePending:evidence.size}),'info')
 }})
 const inside=(root,path)=>{const rel=relative(root,path);return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep)}
 const snapshot=async(path,cwd)=>{
  try{
   if(!inside(await realpath(cwd),await realpath(dirname(path))))return {reason:'outside-workspace'}
   let stat
   try{stat=await lstat(path)}catch(error){if(error.code==='ENOENT')return {text:null};throw error}
   if(!stat.isFile()||stat.isSymbolicLink())return {reason:'not-regular'}
   const handle=await open(path,'r')
   try{
    const before=await handle.stat()
    if(!before.isFile())return {reason:'not-regular'}
    if(before.size>cap)return {reason:'size-limit'}
    const buffer=Buffer.alloc(cap+1)
    let used=0
    while(used<buffer.length){const {bytesRead}=await handle.read(buffer,used,buffer.length-used,null);if(!bytesRead)break;used+=bytesRead}
    if(used>cap)return {reason:'size-limit'}
    const bytes=buffer.subarray(0,used)
    if(bytes.includes(0))return {reason:'binary'}
    try{return {text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}}catch{return {reason:'invalid-utf8'}}
   }finally{await handle.close()}
  }catch{return {reason:'capture-unavailable'}}
 }
 for(const factory of [createWriteToolDefinition,createEditToolDefinition]){
  const stock=factory(process.cwd())
  pi.registerTool({...stock,async execute(id,input,signal,onUpdate,ctx){
   const operations={
    mkdir:dir=>mkdir(dir,{recursive:true}).then(()=>{}),
    access:path=>access(path,constants.R_OK|constants.W_OK),
    readFile:path=>readFile(path),
    async writeFile(path,content){
     // Pi owns this callback's surrounding native mutation queue.
     const before=await snapshot(path,ctx.cwd)
     try{
      await writeFile(path,content,'utf8')
      if(input.path==='abort-after.txt')ctx.abort()
     }finally{
      const after=await snapshot(path,ctx.cwd)
      const reason=before.reason??after.reason
      const record={nativeSessionId:ctx.sessionManager.getSessionId(),toolCallId:id,path}
      const bytes=reason?0:Buffer.byteLength(before.text??'','utf8')+Buffer.byteLength(after.text??'','utf8')
      if(reason)record.reason=reason
      else if(retainedBytes+bytes>turnCap)record.reason='turn-limit'
      else if(after.text!==content)record.reason='intervening-change'
      else{record.before=before.text;record.after=after.text;retainedBytes+=bytes}
      evidence.set(id,record)
     }
    },
   }
   return factory(ctx.cwd,{operations}).execute(id,input,signal,onUpdate,ctx)
  }})
 }
 pi.on('tool_result',event=>{
  const record=evidence.get(event.toolCallId)
  if(!record)return
  evidence.delete(event.toolCallId)
  return {details:{...(event.details??{}),pshermesFixture:record}}
 })
 pi.on('tool_call',event=>{
  if(event.input.path==='deny.txt')return {block:true,reason:'Fixture policy denial'}
  if(event.input.path==='redirect.txt')event.input.path='actual.txt'
 })
 pi.on('session_shutdown',()=>{evidence.clear()})
 pi.on('before_agent_start',event=>{scenario=event.prompt;stage=0;retainedBytes=0})
 const scripts={
  denied:[{name:'write',arguments:{path:'deny.txt',content:'must not exist'}}],
  redirected:[{name:'write',arguments:{path:'redirect.txt',content:'actual target\n'}}],
  failed:[{name:'edit',arguments:{path:'sample.txt',edits:[{oldText:'missing text',newText:'bad'}]}}],
  parallel:[[
   {name:'write',arguments:{path:'queue.txt',content:'one\n'}},
   {name:'edit',arguments:{path:'queue.txt',edits:[{oldText:'one',newText:'two'}]}},
  ]],
  limits:[
   {name:'write',arguments:{path:'binary.txt',content:'binary replaced\n'}},
   {name:'write',arguments:{path:'large.txt',content:'large replaced\n'}},
   {name:'write',arguments:{path:'../outside.txt',content:'outside fixture write\n'}},
   {name:'write',arguments:{path:'escape/file.txt',content:'junction fixture write\n'}},
   {name:'write',arguments:{path:'invalid.txt',content:'valid replacement\n'}},
   {name:'write',arguments:{path:'directory',content:'cannot replace a directory'}},
  ],
  budget:Array.from({length:5},()=>({name:'write',arguments:{path:'budget.txt',content:'x'.repeat(cap)}})),
  abort:[{name:'write',arguments:{path:'abort-after.txt',content:'applied before abort\n'}}],
  crlf:[{name:'edit',arguments:{path:'crlf.txt',edits:[{oldText:'first',newText:'FIRST'}]}}],
  revert:[
   {name:'edit',arguments:{path:'sample.txt',edits:[{oldText:'ALPHA',newText:'temporary'}]}},
   {name:'edit',arguments:{path:'sample.txt',edits:[{oldText:'temporary',newText:'ALPHA'}]}},
   {name:'write',arguments:{path:'sample.txt',content:'transient\n'}},
   {name:'write',arguments:{path:'sample.txt',content:'ALPHA\nbeta\nOMEGA\n'}},
  ],
  basic:[
  {name:'write',arguments:{path:'sample.txt',content:'alpha\nbeta\nomega\n'}},
  {name:'write',arguments:{path:'sample.txt',content:'alpha\nbeta\nlast\n'}},
  {name:'edit',arguments:{path:'sample.txt',edits:[{oldText:'alpha',newText:'ALPHA'},{oldText:'last',newText:'OMEGA'}]}},
  {name:'write',arguments:{path:'sample.txt',content:'ALPHA\nbeta\nOMEGA\n'}},
 ]}
 pi.registerProvider('pshermes-file-fixture',{
  baseUrl:'http://fixture.invalid',apiKey:'fixture-not-a-secret',api:'pshermes-file-fixture-api',
  models:[{id:'scripted',name:'Scripted fixture (no network)',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:2048}],
  streamSimple(model){
   const stream=createAssistantMessageEventStream()
   queueMicrotask(()=>{
    const next=scripts[scenario]?.[stage++]
    let calls=[]
    if(next)calls=Array.isArray(next)?next:[next]
    const message={role:'assistant',api:model.api,provider:model.provider,model:model.id,
     content:[],stopReason:calls.length?'toolUse':'stop',timestamp:Date.now(),
     usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}
    stream.push({type:'start',partial:message})
    if(calls.length){
     for(const [contentIndex,call]of calls.entries()){
      const toolCall={type:'toolCall',id:scenario+'-'+stage+'-'+contentIndex,name:call.name,arguments:call.arguments}
      message.content.push(toolCall)
      stream.push({type:'toolcall_start',contentIndex,partial:message})
      stream.push({type:'toolcall_delta',contentIndex,delta:JSON.stringify(call.arguments),partial:message})
      stream.push({type:'toolcall_end',contentIndex,toolCall,partial:message})
     }
    }else{
     message.content.push({type:'text',text:'Fixture complete'})
     stream.push({type:'text_start',contentIndex:0,partial:message})
     stream.push({type:'text_delta',contentIndex:0,delta:'Fixture complete',partial:message})
     stream.push({type:'text_end',contentIndex:0,content:'Fixture complete',partial:message})
    }
    stream.push({type:'done',reason:message.stopReason,message});stream.end()
   })
   return stream
  },
 })
}
