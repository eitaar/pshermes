import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {connectPi} from '../src/pi-rpc.js'
import {atLeastVersion} from '../src/pi-rpc.js'

// Diagnostic only: share the disposable, offline native RPC child between probes.
export async function withPiFileObserver(check, { extensions, keepDefaultExtensions = false, env = {} } = {}){
 const cli=process.env.PSHERMES_PI_CLI
 assert(cli,'Set PSHERMES_PI_CLI to the pinned installed Pi CLI')
 let piVersion
 try{({version:piVersion}=JSON.parse(await readFile(join(dirname(cli),'..','..','package.json'),'utf8')))}
 catch(cause){throw new Error('Cannot read the isolated fixture Pi version',{cause})}
 assert(/^\d+\.\d+\.\d+$/.test(piVersion) && atLeastVersion(piVersion, '1.4.0'), `Unsupported Pi ${piVersion}`)
 const root=await mkdtemp(join(tmpdir(),'pshermes-pi-file-observer-'))
 let child,rpc,rejectTurn
 let stderr=''
 const bounded=(promise,label)=>{
  let timer
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Timed out: '+label+' '+stderr)),30000)})]).finally(()=>clearTimeout(timer))
 }
 try{
  const cwd=join(root,'workspace'),home=join(root,'agent'),sessions=join(root,'sessions')
  await Promise.all([cwd,home,sessions].map(dir=>mkdir(dir)))
  const requested = extensions ?? [fileURLToPath(new URL('./pi-file-observer-extension.js', import.meta.url))]
  const extensionArgs = requested.flatMap(path => ['--extension', path])
  const loading = keepDefaultExtensions ? [] : ['--no-extensions']
  child=spawn(process.execPath,[cli,'--mode','rpc','--offline',...loading,...extensionArgs,
   '--no-skills','--no-prompt-templates','--no-context-files','--no-mcp','--session-dir',sessions,
   '--provider','pshermes-file-fixture','--model','scripted','--thinking','off','--tools','edit,write'],{
   cwd,windowsHide:true,env:{...process.env,...env,PI_CODING_AGENT_DIR:home,PI_OFFLINE:'1',PI_SKIP_VERSION_CHECK:'1',PI_TELEMETRY:'0'},stdio:['pipe','pipe','pipe'],
  })
  child.stderr.on('data',chunk=>{stderr+=String(chunk).slice(0,3000-stderr.length)})
  const notifications=[],events=[]
  rpc=connectPi(child,{onUI:record=>notifications.push(record),onExit:error=>rejectTurn?.(error),timeoutMs:30000})
  rpc.onEvent(record=>events.push(record))
  async function run(message){
   const first=events.length
   let stop
   const settled=new Promise((resolve,reject)=>{
    rejectTurn=reject
    stop=rpc.onEvent(record=>{
     if(record.type==='agent_settled')resolve()
     if(record.type==='extension_error')reject(new Error(record.error))
    })
   })
   // Keep early extension failure handled while waiting for prompt admission.
   settled.catch(()=>{})
   try{
    const reply=await rpc.request('prompt',{message})
    assert.equal(reply.disposition,'started',stderr)
    await bounded(settled,'native Pi turn')
    return events.slice(first).filter(record=>record.type==='tool_execution_end')
   }finally{stop();rejectTurn=undefined}
  }
  return await check({root,cwd,sessions,events,notifications,rpc,run,piVersion})
 }finally{
  try{
   if(child){
    const exited=child.exitCode===null&&child.signalCode===null?once(child,'exit'):Promise.resolve()
    rpc?.close()
    if(!rpc)child.kill()
    try{await bounded(exited,'child shutdown')}catch(error){child.kill();throw error}
   }
  }finally{await rm(root,{recursive:true,force:true})}
 }
}
