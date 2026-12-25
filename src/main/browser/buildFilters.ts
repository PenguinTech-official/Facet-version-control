import { rename, writeFile } from 'node:fs/promises'
import { ElectronBlocker } from '@ghostery/adblocker-electron'

/**
 * Downloads the filter lists and makes them into one ready-made file, in a process of its own. Doing this takes some 170 MB,
 * which Auralis would hold on to for as long as it is open.
 */
const file = process.argv[2]!
void (async () => {
  // "Full" = ads, trackers and annoyances, including uBlock Origin's lists with their
  // harmless stand-in responses, which stop many pages from retrying blocked requests.
  const engine = await ElectronBlocker.fromPrebuiltFull(fetch)
  await writeFile(`${file}.new`, engine.serialize())
  await rename(`${file}.new`, file)
  process.exit(0)
})().catch((err) => {
  console.error('[adblock] could not build the filters:', err)
  process.exit(1)
})
