import { createHash } from 'node:crypto'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'

if (Number(process.versions.node.split('.')[0]) < 22)
  throw Error('Needs Node 22+')
const path = '.local/run-benchmark.sh'
await mkdir('.local', { recursive: true })
let data
try {
  data = await readFile(path)
} catch (e) {
  if (e.code !== 'ENOENT') throw e
  const response = await fetch(
    'https://hack.produck.dev/flame/run-benchmark.sh',
    { redirect: 'error' },
  )
  if (!response.ok) throw Error('Runner download failed')
  data = Buffer.from(await response.arrayBuffer())
}
if (
  createHash('sha256').update(data).digest('hex') !==
  '5bf5f8fd7e2edb127a944a6e6db51afa4cf689e4e47990a61598f1708cea298c'
)
  throw Error(
    'Runner changed. Review the official script before updating the digest.',
  )
try {
  await writeFile(path, data, { flag: 'wx' })
} catch (e) {
  if (e.code !== 'EEXIST') throw e
}
const bash =
  process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
for (const args of [
  ['-n', path],
  [path, '--help'],
]) {
  if (spawnSync(bash, args, { stdio: 'inherit' }).status !== 0)
    throw Error('Check Bash installation')
}
console.log('Runner verified. No engine or hosted run started.')
