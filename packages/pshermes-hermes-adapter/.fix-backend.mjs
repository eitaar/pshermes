import fs from 'node:fs'
const p = 'src/backend.js'
let s = fs.readFileSync(p, 'utf8')
const broken = `      const diagnostic = () => {
        const lines = output.split(/?
/).map(line => line.trim())
          .filter(line => line !== '' && !line.startsWith('HERMES_'))`
const fixed = `      const diagnostic = () => {
        const lines = output.split(String.fromCharCode(10)).map(line => line.trim())
          .filter(line => line !== '' && !line.startsWith('HERMES_'))`
if (!s.includes(broken)) { console.log('anchor missing'); process.exit(1) }
s = s.replace(broken, fixed)
fs.writeFileSync(p, s)
console.log('regex replaced')
