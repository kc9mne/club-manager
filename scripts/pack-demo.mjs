// Builds the reviewer package: the app, a seeded demonstration club, and a
// blank set of records so the same copy can be used for a real club.
// Kept as a script because the readme and the blank folder were twice lost to
// a rebuild when they only existed inside release/.
import { cpSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'release', 'win-unpacked')
if (!existsSync(join(out, 'Club Manager.exe'))) {
  console.error('Run "npx electron-builder --win --dir" first.')
  process.exit(1)
}

execFileSync(process.execPath, [join(root, 'scripts', 'seed-demo.mjs'), join(out, 'club-data')],
  { stdio: 'inherit' })

cpSync(join(root, 'packaging', 'READ ME FIRST.txt'), join(out, 'READ ME FIRST.txt'))

const blank = join(out, 'club-data-EMPTY')
rmSync(blank, { recursive: true, force: true })
mkdirSync(blank, { recursive: true })
writeFileSync(join(blank, 'what this folder is.txt'), [
  'This folder is empty on purpose.',
  '',
  'It is a blank set of club records, ready for a real club.',
  '',
  'To use it:',
  '  1. Close Club Manager.',
  '  2. Rename the folder  club-data        to  club-data-DEMO',
  '  3. Rename this folder club-data-EMPTY  to  club-data',
  '  4. Start Club Manager again.',
  '',
  'It will ask you to create the first sign-in and then walk you through',
  'setting up the club. Nothing from the demonstration carries over.',
  '',
  'To go back to the demonstration, swap the two names round again.',
  ''
].join('\n'))

console.log('package ready:', out)
