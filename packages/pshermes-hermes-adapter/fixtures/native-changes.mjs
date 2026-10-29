import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtemp, writeFile, readFile, rm, mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {setImmediate as immediate} from 'node:timers/promises'
import {createProjection} from '../src/projection.js'

assert(process.env.PSHERMES_DSH_ENTRY, 'Set PSHERMES_DSH_ENTRY to the installed dsh CLI entry')
const req=createRequire(process.env.PSHERMES_DSH_ENTRY)
const mod=name=>import(pathToFileURL(req.resolve('@deepseek-ai/'+name)))
const {Context}=await mod('cordis')
const {SessionStore}=await mod('dsh-session')
const {LocalFileSystem}=await mod('dsh-fs-local')
const {LocalSubprocessRuntime}=await mod('dsh-subprocess-local')
const changes=await mod('dsh-workspace-changes')
const deliverables=await mod('dsh-client-ui-deliverables')
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const bounded=(promise,label)=>Promise.race([promise,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Timeout: '+label)),12000);timer.unref()})])
const root=await mkdtemp(join(tmpdir(),'pshermes-stock-changes-'))
const report=[]

async function scenario({name,git=true,early=false,ignored=false,composed=false}){
 const cwd=join(root,name)
 await mkdir(cwd)
 if(git)execFileSync('git',['init','--quiet',cwd],{stdio:'pipe',windowsHide:true})
 await writeFile(join(cwd,'.gitignore'),'ignored.txt\n')
 const file=ignored?'ignored.txt':'sample.txt'
 await writeFile(join(cwd,file),'before\n')
 const gate=deferred(),entered=deferred(),baseline=deferred(),announced=deferred()
 const expected=git&&!early&&!ignored
 let snapshots=0
 const warnings=[]
 const ctx=new Context()
 const log=Object.assign(()=>log,{info(){},warn(message){warnings.push(String(message))},error(message){warnings.push(String(message))}})
 ctx.provide('logger',log)
 class ObservedSubprocess extends LocalSubprocessRuntime{
  async resolveExecutable(...args){entered.resolve();await gate.promise;return super.resolveExecutable(...args)}
  spawn(spec){
   const handle=super.spawn(spec)
   if(spec.argv.includes('write-tree'))void handle.done.then(result=>{if(result.exitCode===0&&++snapshots===1)baseline.resolve()}).catch(error=>warnings.push(error.message))
   return handle
  }
 }
 const fibers=[]
 let detach
 try{
  for(const plugin of [SessionStore,LocalFileSystem,ObservedSubprocess]){
   const fiber=ctx.plugin(plugin,plugin===LocalFileSystem?{cwd}:undefined)
   fibers.push(fiber);await fiber.await()
  }
  const nativeContext=composed?ctx.isolate('workspaceChanges'):ctx
  const observer=nativeContext.plugin(changes,{timeoutMs:10000,outputMaxBytes:8*1024*1024,maxFiles:500,maxFileBytes:1024*1024,diffTimeoutMs:100})
  fibers.push(observer);await observer.await()
  let native,provider,retained=new Map(),routes
  const mountProvider=async()=>{
   native=nativeContext.get('workspaceChanges')
   provider=ctx.plugin({name:'fixture-retained-changes',apply(scoped){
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
  }
  if(composed)await mountProvider()
  ctx.on('session/event',(_session,event)=>{if(event.type==='workspace/changes')announced.resolve(event)})
  const session=ctx.sessions.prepare('session-pshermes-pi-'+name,{meta:{cwd,agentPreset:'pshermes-pi-owned'}})
  detach=ctx.sessions.enter(session);ctx.sessions.announce(session)
  const startTurn=()=>{session.append('turn/start',{turn:1});session.append('user/message',{id:'user-'+name,role:'user',source:{kind:'user',rpcId:name},content:[{type:'text',text:'isolated contract fixture'}]},{surfaceOp:'append'})}
  const projection=createProjection({session,turn:1,nativeSessionId:'fixture-native',harness:'pi',startTurn,emit(){}})
  projection.accept('tool.start',{tool_id:'write-1',name:'write',args:{path:file,content:'after\n'}})
  await bounded(entered.promise,'Git discovery entered')
  if(!early){gate.resolve();if(git)await bounded(baseline.promise,'baseline snapshot');await immediate()}
  // Direct Node fs stands in for an external writer, bypassing dsh tool/fs intents.
  await writeFile(join(cwd,file),'after\n')
  if(early)gate.resolve()
  projection.accept('tool.complete',{tool_id:'write-1',name:'write',result:{is_error:false},result_text:'Success'})
  projection.complete({response_reused:true});projection.closeStep()
  session.append('turn/end',{turn:1,reason:{kind:'completed'}})
  if(expected)await bounded(announced.promise,'summary from natural turn/end, without synthetic Agent lifecycle')
  else {
   // Negative fixtures only: drain queued work before asserting absence. This
   // barrier must not be needed to make the positive case produce its summary.
   await ctx.parallel('agent/turn-stopping',{agent:{session},turn:1})
  }
  const events=session.snapshotEvents()
  const event=events.filter(e=>e.type==='workspace/changes').at(-1)
  const summary=event?ctx.workspaceChanges.summary(session.id,event.seq):undefined
  const diff=summary?await ctx.workspaceChanges.diff(session.id,event.seq,0,new AbortController().signal):undefined
  assert.equal(Boolean(summary),expected,name+' summary coverage')
  if(expected){
   assert.equal(summary.total,1)
   assert.equal(summary.files[0].path,file)
   assert.equal(summary.added,1);assert.equal(summary.deleted,1)
   assert.equal(diff.kind,'text')
   assert(diff.hunks.some(h=>h.lines.includes('-before')&&h.lines.includes('+after')))
   assert.deepEqual(ctx.workspaceChanges.summary(session.id,event.seq),summary,'a second read/reload lookup retains the same live record')
  }
  assert.equal(await readFile(join(cwd,file),'utf8'),'after\n')
  const nativeResults=events.filter(e=>e.type==='tool/result')
  assert.equal(nativeResults.length,1)
  assert.equal(nativeResults[0].data.meta,undefined,'existing projection still has no rich per-tool evidence')
  let composedReplay
  if(composed){
   assert(expected&&event)
   const summaryMethod=native.summary,diffMethod=native.diff
   // Diagnostic retention only: no production schema/store is implemented here.
   retained.set(session.id+':'+event.seq,{summary,diffs:[diff]})
   const retainedPath=join(cwd,'retained-fixture.json')
   await writeFile(retainedPath,JSON.stringify([...retained]))
   routes=new Map()
   const stubs={
    systemPrompt:{section(){},getSectionOrder(){return 0}},
    connection:{fetch:{register(route){routes.set(route.path,route)}}},
    sessionQuery:{},sessionController:{},workspaceFiles:{},sandboxPolicy:{},
   }
   for(const [name,value]of Object.entries(stubs))ctx.provide(name,value)
   const mountRoutes=async()=>{
    const fiber=ctx.plugin(deliverables)
    fibers.push(fiber);await fiber.await()
    return fiber
   }
   const requestRoute=async(path,index)=>{
    const url=new URL(path,'http://fixture.invalid')
    url.searchParams.set('sessionId',session.id)
    url.searchParams.set('seq',String(event.seq))
    if(index!==undefined)url.searchParams.set('index',String(index))
    return routes.get(path).fetch(new Request(url))
   }
   const liveRoutes=await mountRoutes()
   assert.equal((await requestRoute('/api/changes.summary')).status,200)
   assert.equal((await requestRoute('/api/changes.diff',0)).status,200)
   assert.equal(native.summary,summaryMethod,'never patch native service methods')
   assert.equal(native.diff,diffMethod)
   assert.deepEqual(ctx.workspaceChanges.summary(session.id,event.seq),native.summary(session.id,event.seq))
   // A different/native identity is delegated, never answered from Pi evidence.
   assert.equal(ctx.workspaceChanges.summary('session-native-other',event.seq),native.summary('session-native-other',event.seq))
   await liveRoutes.dispose()
   await provider.dispose()
   retained.clear()
   await observer.dispose()
   const freshNative=nativeContext.plugin(changes,{timeoutMs:10000,outputMaxBytes:8*1024*1024,maxFiles:500,maxFileBytes:1024*1024,diffTimeoutMs:100})
   fibers.push(freshNative);await freshNative.await()
   retained=new Map(JSON.parse(await readFile(retainedPath,'utf8')))
   await mountProvider()
   assert.equal(native.summary(session.id,event.seq),undefined)
   routes.clear()
   await mountRoutes()
   const replayed=await requestRoute('/api/changes.summary')
   assert.equal(replayed.status,200)
   const {turn,files,total,added,deleted}=summary
   const publicSummary={turn,files,total,added,deleted}
   assert.deepEqual(await replayed.json(),publicSummary)
   assert.deepEqual(await (await requestRoute('/api/changes.diff',0)).json(),diff)
   assert.equal((await requestRoute('/api/changes.diff',9)).status,404)
   const cancelled=new AbortController();cancelled.abort()
   assert.throws(()=>ctx.workspaceChanges.diff(session.id,event.seq,0,cancelled.signal),{name:'AbortError'})
   composedReplay={stockSummaryRoute:200,stockDiffRoute:200,missingIndex:404,restoredFromFixtureDisk:true,nativeMethodsUnmodified:true}
  }else if(event){
   assert.deepEqual(event.data,{turn:1})
   await observer.dispose()
   const fresh=ctx.plugin(changes,{timeoutMs:10000,outputMaxBytes:8*1024*1024,maxFiles:500,maxFileBytes:1024*1024,diffTimeoutMs:100})
   fibers.push(fresh);await fresh.await()
   assert.equal(ctx.workspaceChanges.summary(session.id,event.seq),undefined,'fresh observer cannot restore an old summary from the durable event')
  }
  report.push({name,passed:true,summary:summary?{files:summary.total,added:summary.added,deleted:summary.deleted}:null,snapshots,observerRecreationLosesSummary:Boolean(event),...(composedReplay?{composedReplay}:{}),warnings})
 }finally{
  gate.resolve()
  detach?.()
  for(const fiber of [...fibers].reverse())await fiber.dispose()
 }
}
try{
 await scenario({name:'git-baseline-ready'})
 await scenario({name:'git-before-baseline',early:true})
 await scenario({name:'git-ignored',ignored:true})
 await scenario({name:'without-git',git:false})
 await scenario({name:'scoped-provider-replay',composed:true})
 console.log(JSON.stringify({root,cases:report,scope:'real installed dsh plugins and actual pshermes projection; isolated external filesystem write, no live Pi/browser/Host restart'},null,2))
}finally{await rm(root,{recursive:true,force:true})}
