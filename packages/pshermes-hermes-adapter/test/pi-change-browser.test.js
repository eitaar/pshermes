import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'

const entry=process.env.PSHERMES_AGENT_BROWSER_ENTRY
const browserSession=process.env.PSHERMES_BROWSER_SESSION
const view=process.env.PSHERMES_CHANGE_VIEW
const seq=process.env.PSHERMES_CHANGE_SEQ
const nativeView=process.env.PSHERMES_NATIVE_CHANGE_VIEW
const browser=(...args)=>{
  const reply=JSON.parse(execFileSync(process.execPath,[entry,'--session',browserSession,...args,'--json'],{encoding:'utf8',timeout:120000}))
  assert.equal(reply.success,true,reply.error)
  return reply.data?.result
}
const evaluate=script=>browser('eval',script)
const click=selector=>{
  evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',behavior:'instant'})`)
  browser('click',selector)
}

const arm=()=>evaluate(`(() => {
  window.__pshChangeSends=[];
  const original=window.fetch;
  window.fetch=function(input,init){
    const url=typeof input==='string'?input:input?.url??String(input);
    if(url.includes('/api/session/prompt')||url.includes('/api/commands/execute'))window.__pshChangeSends.push(url);
    return original.apply(this,arguments);
  };
  return true;
})()`)

// Opt-in, read-only: open the existing disposable one-file creation verification
// view first. No conversation creation, prompt, command or model request here.
test('retained Pi write cards, net counts and historical/current previews survive page reload',{
  skip:!entry||!browserSession||!view||!seq,timeout:180000,
},()=>{
  const conversation=`[data-conversation-session=${JSON.stringify(view)}]`
  const changes='button[aria-label="View changes to note.txt"]'
  const write='[data-tool="write"]'
  const review='[data-slot="sidebar.right.pane.tab"]'
  const check=()=>{
    browser('wait',conversation)
    browser('wait',changes)
    const selected=evaluate('document.querySelector("[data-row-key][aria-selected=true]")?.dataset.rowKey')
    assert.equal(selected,'session:'+view)
    assert.match(evaluate(`document.querySelector(${JSON.stringify(changes)}).innerText`),/Edited note\.txt\s*\+1\s*-0/)
    const served=evaluate(`(async()=>{
      const query='?sessionId='+encodeURIComponent(${JSON.stringify(view)})+'&seq='+${JSON.stringify(seq)};
      const response=await fetch('/api/changes.summary'+query);
      return {status:response.status,value:await response.json()};
    })()`)
    assert.equal(served.status,200)
    assert.deepEqual(served.value,{turn:1,files:[{path:'note.txt',display:'note.txt',added:1,deleted:0}],total:1,added:1,deleted:0})
    const expanded=evaluate('[...document.querySelectorAll("button")].find(n=>n.textContent.startsWith("Completed in"))?.getAttribute("aria-expanded")')
    if(expanded==='false'){
      evaluate('[...document.querySelectorAll("button")].find(n=>n.textContent.startsWith("Completed in")).click()')
    }
    const group='button[data-process-activity="write"]'
    browser('wait',group)
    if(evaluate(`document.querySelector(${JSON.stringify(group)}).getAttribute('aria-expanded')`)==='false')click(group)
    browser('wait',write)
    const disclosure=write+' [data-disclosure-row]'
    if(evaluate(`document.querySelector(${JSON.stringify(disclosure)}).getAttribute('aria-expanded')`)==='false')click(disclosure)
    const card=evaluate(`document.querySelector(${JSON.stringify(write)}).innerText`)
    assert.match(card,/note\.txt/)
    assert.match(card,/\+1\s*-0/)
    assert.match(card,/hello pi changes/)
    assert.equal(evaluate(`document.querySelector(${JSON.stringify(write)}).getAttribute('data-variant')`),'write')
    assert.equal(evaluate(`document.querySelector(${JSON.stringify(write+' [data-diff]')}).checkVisibility()`),true)
    click(changes)
    browser('wait','button[aria-label="Choose the file to review"]')
    const history=evaluate(`document.querySelector(${JSON.stringify(review)}).innerText`)
    assert.match(history,/Created in this turn/)
    assert.match(history,/\+1\s*-0/)
    assert.match(history,/hello pi changes/)
    const current='button[aria-label^="Open "][aria-label$="note.txt in sidebar"]'
    click(current)
    browser('wait','[data-textpreview-state="text"]')
    const preview=evaluate(`Array.from(document.querySelectorAll('[data-textpreview-url]'),n=>({url:n.dataset.textpreviewUrl,text:n.innerText})).filter(n=>n.url.includes(${JSON.stringify(view)}))`)
    assert(preview.some(n=>n.text.includes('hello pi changes')),'current-file preview displays the real workspace file')
    assert.deepEqual(evaluate('window.__pshChangeSends'),[],'inspection must not submit another model turn')
  }
  arm()
  check()
  browser('reload','--wait-until','domcontentloaded')
  arm()
  check()
})

test('native dsh retains its recorded edit and write cards alongside the Pi changes provider',{
  skip:!entry||!browserSession||!view||!nativeView,timeout:90000,
},()=>{
  const nativeRow=`[data-row-key=${JSON.stringify('session:'+nativeView)}]`
  const piRow=`[data-row-key=${JSON.stringify('session:'+view)}]`
  arm()
  try{
    click(nativeRow)
    browser('wait',`[data-conversation-session=${JSON.stringify(nativeView)}]`)
    evaluate(`(() => {
      for(const button of document.querySelectorAll('button')){
        if(button.textContent.startsWith('Completed in')&&button.getAttribute('aria-expanded')==='false')button.click();
      }
    })()`)
    const group='button[data-process-activity="edit"]'
    browser('wait',group)
    if(evaluate(`document.querySelector(${JSON.stringify(group)}).getAttribute('aria-expanded')`)==='false')click(group)
    const edit=evaluate('document.querySelector("[data-tool=edit]").innerText')
    const write=evaluate('document.querySelector("[data-tool=write]").innerText')
    assert.match(edit,/index\.html[\s\S]*\+1\s*-1/)
    assert.match(write,/CONTEXT\.md[\s\S]*\+8\s*-2/)
    assert.equal(evaluate('document.querySelector("[data-tool=edit]").checkVisibility()'),true)
    assert.equal(evaluate('document.querySelector("[data-tool=write]").checkVisibility()'),true)
    assert.deepEqual(evaluate('window.__pshChangeSends'),[])
  }finally{
    click(piRow)
    browser('wait',`[data-conversation-session=${JSON.stringify(view)}]`)
  }
})
