import { engineServer } from './http.ts'
import { createEngine } from './engine.ts'
import { readFileSync } from 'node:fs'

const index = process.env.SEARCH_INDEX
  ? JSON.parse(readFileSync(process.env.SEARCH_INDEX, 'utf8'))
  : []
const run = createEngine({ index })
const port = Number(process.env.PORT || 8787)
const server = engineServer(run)
server.listen(port, '127.0.0.1', () =>
  console.log('Listening on 127.0.0.1:' + port),
)
