import process from 'node:process'
import { join } from 'node:path'

process.env.SPARK_PACK_RESULT = join(process.env.SPARK_MANAGER_TEST_RESULTS, `${process.pid}.json`)
await import('./pack-composer.mjs')
