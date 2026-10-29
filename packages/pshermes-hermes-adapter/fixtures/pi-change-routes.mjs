// Diagnostic bridge only. No deployed adapter mapping, Loader or storage policy.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {readFile,writeFile,readdir} from 'node:fs/promises'
import {join,relative,isAbsolute,sep} from 'node:path'
import {spawnSync} from 'node:child_process'
import {createProjection} from '../src/projection.js'
import {withPiFileObserver} from './pi-file-observer-client.mjs'

assert(process.env.PSHERMES_DSH_ENTRY)
const req=createRequire(process.env.PSHERMES_DSH_ENTRY)
const mod=name=>import(pathToFileURL(req.resolve('@deepseek-ai/'+name)))
const {Context}=await mod('cordis')
const {SessionStore}=await mod('dsh-session')
const {LocalFileSystem}=await mod('dsh-fs-local')
const {LocalSubprocessRuntime}=await mod('dsh-subprocess-local')
const changes=await mod('dsh-workspace-changes')
const deliverables=await mod('dsh-client-ui-deliverables')
const {structuredPatch}=req('diff')

function netEvidence(records,cwd,turn,nativeSessionId){
 const paths=new Map()
 for(const record of records){
  assert.equal(record.nativeSessionId,nativeSessionId)
  // shortcut: only fully captured successful fixture calls, expand with production coverage states.
  assert.equal(record.reason,undefined)
  assert(typeof record.before==='string'||record.before===null)
  assert.equal(typeof record.after,'string')
  const path=relative(cwd,record.path)
  assert(path&&!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep))
  const previous=paths.get(path)
  if(previous){assert.equal(record.before,previous.after,'reject a discontinuous evidence chain');previous.after=record.after}
  else paths.set(path,{before:record.before,after:record.after})
 }
 const files=[],diffs=[]
 for(const [path,{before,after}]of [...paths].sort(([a],[b])=>{if(a===b)return 0;return a<b?-1:1})){
  if(before===after)continue
  const patch=structuredPatch('','',before??'',after,undefined,undefined,{context:3,timeout:100})
  assert(patch,'fixture comparisons must complete inside the time bound')
  const hunks=patch.hunks.map(({oldStart,oldLines,newStart,newLines,lines})=>({oldStart,oldLines,newStart,newLines,lines}))
  const body=hunks.flatMap(h=>h.lines)
  const added=body.filter(line=>line.startsWith('+')).length,deleted=body.filter(line=>line.startsWith('-')).length
  const display=path.split(sep).join('/')
  files.push({path,display,added,deleted})
  diffs.push({kind:'text',path,display,before:before!==null,after:true,hunks,coarse:false})
 }
 return {summary:{turn,cwd,files,total:files.length,added:files.reduce((n,f)=>n+f.added,0),deleted:files.reduce((n,f)=>n+f.deleted,0)},diffs}
}

async function withRoutes(retained,cwd,check){
 const ctx=new Context(),fibers=[]
 const log=Object.assign(()=>log,{info(){},warn(){},error(){}})
 ctx.provide('logger',log)
 try{
  for(const plugin of [SessionStore,LocalFileSystem,LocalSubprocessRuntime]){
   const fiber=ctx.plugin(plugin,plugin===LocalFileSystem?{cwd}:undefined)
   fibers.push(fiber);await fiber.await()
  }
  const realm=ctx.isolate('workspaceChanges')
  const observer=realm.plugin(changes,{timeoutMs:10000,outputMaxBytes:8*1024*1024,maxFiles:500,maxFileBytes:1024*1024,diffTimeoutMs:100})
  fibers.push(observer);await observer.await()
  const native=realm.get('workspaceChanges')
  const summaryMethod=native.summary,diffMethod=native.diff
  const provider=ctx.plugin({name:'fixture-pi-evidence-provider',apply(scoped){
   scoped.provide('workspaceChanges',{
    summary:(id,seq)=>retained.get(id+':'+seq)?.summary??native.summary(id,seq),
    diff:(id,seq,index,signal)=>{
     signal.throwIfAborted()
     const record=retained.get(id+':'+seq)
     return record?Promise.resolve(record.diffs[index]):native.diff(id,seq,index,signal)
    },
   })
  }})
  fibers.push(provider);await provider.await()
  const routes=new Map()
  for(const [key,value]of Object.entries({
   systemPrompt:{section(){},getSectionOrder(){return 0}},
   connection:{fetch:{register(route){routes.set(route.path,route)}}},
   sessionQuery:{},sessionController:{},workspaceFiles:{},sandboxPolicy:{},
  }))ctx.provide(key,value)
  const router=ctx.plugin(deliverables);fibers.push(router);await router.await()
  const request=(path,id,seq,index)=>{
   const url=new URL(path,'http://fixture.invalid')
   url.searchParams.set('sessionId',id);url.searchParams.set('seq',String(seq))
   if(index!==undefined)url.searchParams.set('index',String(index))
   return routes.get(path).fetch(new Request(url))
  }
  await check({ctx,native,request})
  assert.equal(native.summary,summaryMethod);assert.equal(native.diff,diffMethod)
  assert.equal(ctx.workspaceChanges.summary('session-native-other',999),native.summary('session-native-other',999))
 }finally{for(const fiber of fibers.toReversed())await fiber.dispose()}
}

async function readRoutes({request,ctx,native},retained){
 const results=[]
 for(const [key,record]of retained){
  const split=key.lastIndexOf(':'),id=key.slice(0,split),seq=Number(key.slice(split+1))
  assert.equal(native.summary(id,seq),undefined,'no native Git/intents evidence supplies this result')
  const summary=await request('/api/changes.summary',id,seq)
  assert.equal(summary.status,200)
  const {turn,files,total,added,deleted}=record.summary
  const body=await summary.json()
  assert.deepEqual(body,{turn,files,total,added,deleted})
  const diffs=[]
  for(let i=0;i<record.diffs.length;i++){
   const response=await request('/api/changes.diff',id,seq,i)
   assert.equal(response.status,200)
   const diff=await response.json();assert.deepEqual(diff,record.diffs[i]);diffs.push(diff)
  }
  assert.equal((await request('/api/changes.diff',id,seq,999)).status,404)
  const cancelled=new AbortController();cancelled.abort()
  assert.throws(()=>ctx.workspaceChanges.diff(id,seq,0,cancelled.signal),{name:'AbortError'})
  results.push({summary:body,diffs})
 }
 assert.equal((await request('/api/changes.summary','session-native-other',999)).status,404)
 return results
}

try{
if(process.argv[2]==='--replay'){
 // Only trusted scratch JSON generated below; not a production store reader.
 const saved=JSON.parse(await readFile(process.argv[3],'utf8'))
 const retained=new Map(saved.retained)
 let results
 await withRoutes(retained,saved.cwd,async services=>{results=await readRoutes(services,retained)})
 console.log(JSON.stringify({pid:process.pid,results}))
}else await withPiFileObserver(async({root,cwd,sessions,rpc,run,notifications})=>{
 const state=await rpc.request('get_state')
 await rpc.request('set_auto_compaction',{enabled:false})
 await writeFile(join(cwd,'sample.txt'),'original\n')
 const retained=new Map(),netCounts=[],observed=[]
 let liveResults,projectedEvents,realPiCalls=0
 await withRoutes(retained,cwd,async services=>{
  const {ctx}=services
  const session=ctx.sessions.prepare('session-pshermes-pi-capture',{meta:{cwd,agentPreset:'pshermes-pi-owned'}})
  const detach=ctx.sessions.enter(session);ctx.sessions.announce(session)
  try{
   for(const [index,script]of ['basic','revert','parallel'].entries()){
    const turn=index+1
    const projection=createProjection({session,turn,nativeSessionId:state.sessionId,harness:'pi',emit(){},startTurn(){
     session.append('turn/start',{turn})
     session.append('user/message',{id:'user-'+turn,role:'user',source:{kind:'user',rpcId:script},content:[{type:'text',text:script}]},{surfaceOp:'append'})
    }})
    const stop=rpc.onEvent(record=>{
     if(record.type==='tool_execution_start')projection.accept('tool.start',{tool_id:record.toolCallId,name:record.toolName,args:record.args})
     if(record.type==='tool_execution_end')projection.accept('tool.complete',{
      tool_id:record.toolCallId,name:record.toolName,result:{is_error:record.isError},
      result_text:record.result.content.filter(part=>part.type==='text').map(part=>part.text).join('\n'),
     })
    })
    let results
    try{results=await run(script)}finally{stop()}
    assert(results.every(record=>!record.isError&&record.parentToolCallId===undefined))
    realPiCalls+=results.length
    const records=results.map(record=>record.result.details.pshermesFixture)
    observed.push(...records)
    projection.complete({response_reused:true});projection.closeStep()
    session.append('turn/end',{turn,reason:{kind:'completed'}})
    await ctx.parallel('agent/turn-stopping',{agent:{session},turn})
    const net=netEvidence(records,cwd,turn,state.sessionId)
    netCounts.push({files:net.summary.total,added:net.summary.added,deleted:net.summary.deleted})
    if(net.summary.total){
     // Fixture publication only; production needs write-before-announcement persistence.
     const event=session.append('workspace/changes',{turn})
     retained.set(session.id+':'+event.seq,net)
    }
   }
   assert.deepEqual(netCounts,[{files:1,added:3,deleted:1},{files:0,added:0,deleted:0},{files:1,added:1,deleted:0}])
   projectedEvents=session.snapshotEvents()
   const results=projectedEvents.filter(event=>event.type==='tool/result')
   assert.equal(results.length,10)
   assert(results.every(event=>event.data.meta===undefined),'product per-tool metadata mapping remains unimplemented')
   liveResults=await readRoutes(services,retained)
  }finally{detach()}
 })
 const transcript=(await readdir(sessions)).find(file=>file.endsWith('.jsonl'))
 assert(transcript)
 const disk=(await readFile(join(sessions,transcript),'utf8')).trim().split('\n').map(JSON.parse)
 assert.deepEqual(disk.filter(entry=>entry.type==='message'&&entry.message.role==='toolResult').map(entry=>entry.message.details.pshermesFixture),observed)
 const saved=join(root,'retained-route-fixture.json')
 await writeFile(saved,JSON.stringify({cwd,retained:[...retained],projectedEvents}))
 // Live Cordis scope is gone; current content is not historical evidence.
 await writeFile(join(cwd,'sample.txt'),'unrelated later contents\n')
 const replay=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--replay',saved],{encoding:'utf8',timeout:30000,windowsHide:true})
 assert.equal(replay.status,0,replay.stderr||replay.error?.message||replay.stdout)
 const fresh=JSON.parse(replay.stdout)
 assert.notEqual(fresh.pid,process.pid)
 assert.deepEqual(fresh.results,liveResults)
 await rpc.request('prompt',{message:'/pshermes-file-fixture-stats'})
 const stats=JSON.parse(notifications.findLast(record=>record.method==='notify').message)
 assert.equal(stats.networkRequests,0);assert.equal(stats.evidencePending,0)
 console.log(JSON.stringify({realPiCalls,netCounts,networkRequests:stats.networkRequests,stockRoutes:true,freshProcessReplay:true,historicalEvidenceIndependentOfCurrentFile:true,productProjectionStillGeneric:true}))
})
}catch(cause){throw new Error('Pi-to-dsh diagnostic failed',{cause})}
