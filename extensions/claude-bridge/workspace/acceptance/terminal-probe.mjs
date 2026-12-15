// Executed by the candidate's shell. Only the live PTY can supply stdin.
import { writeFileSync } from 'node:fs'

const [result] = process.argv.slice(2)
process.stdin.setRawMode(true)
process.stdin.resume()
let received = ''
const deadline = setTimeout(() => finish(), 5000)
let settled
function finish() {
  clearTimeout(deadline)
  clearTimeout(settled)
  process.stdin.setRawMode(false)
  writeFileSync(result, JSON.stringify(received), { flag: 'wx' })
  process.exit(0)
}
process.stdin.on('data', chunk => {
  received += chunk
  if (received.length > 4096) process.exit(1)
  // Keep collecting after the final cursor report to catch duplicate replies.
  if (received.includes('\x1b[3;7R')) {
    clearTimeout(settled)
    settled = setTimeout(finish, 250)
  }
})
process.stdout.write('\x1b]4;1;#123456;1;?\x07\x1b]104;1\x07\x1b]4;1;?\x07')
process.stdout.write('\x1b]10;?;?;?\x1b\\\x1b[5n\x1b[18')
setTimeout(() => process.stdout.write('t\x1b[3;7H\x1b[6n'), 30)
