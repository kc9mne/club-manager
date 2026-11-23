// A plain portable package: the app, no demonstration data, and an empty
// records folder beside the executable.
//
// This exists because the installer is unsigned, and Windows 11's Smart App
// Control blocks unsigned installers outright -- no "run anyway" button. A
// folder copied across by remote desktop never picks up the internet mark
// that triggers that check, which is how the first copy reached the club.
//
//   npx electron-builder --win --dir && node scripts/pack-portable.mjs
import { cpSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const built = join(root, 'release', 'win-unpacked')
if (!existsSync(join(built, 'Club Manager.exe'))) {
  console.error('Run "npx electron-builder --win --dir" first.')
  process.exit(1)
}

const out = join(root, 'release', `Club-Manager-${version}-portable`)
rmSync(out, { recursive: true, force: true })
cpSync(built, out, { recursive: true })

// Anything a demonstration package left behind would ship a fake club's books.
for (const leftover of ['club-data', 'club-data-EMPTY', 'READ ME FIRST.txt']) {
  rmSync(join(out, leftover), { recursive: true, force: true })
}
mkdirSync(join(out, 'club-data'), { recursive: true })

writeFileSync(join(out, 'READ ME FIRST.txt'), [
  `Club Manager ${version}  --  portable`,
  '========================================',
  '',
  'Nothing to install. Start it with "Club Manager.exe" in this folder.',
  '',
  'WHERE THE RECORDS GO',
  '',
  'In the "club-data" folder beside the program. The whole club -- the',
  'books, the members, the settings -- is that one folder, so copying this',
  'folder copies the club with it.',
  '',
  'MOVING AN EXISTING CLUB INTO THIS COPY',
  '',
  'If a club is already set up in an installed copy of Club Manager:',
  '',
  '  1. Open the installed copy and choose',
  '     Help > "Where the club records are kept".',
  '  2. Close Club Manager completely. Do not copy while it is running --',
  '     the database is mid-write and you would get a torn file.',
  '  3. Copy the "data" folder from the folder that opened, into the',
  '     "club-data" folder here, so you end up with',
  '     club-data\\data\\clubmanager.db',
  '  4. Start "Club Manager.exe" here. Everything should be as it was.',
  '',
  'Copy the "branding" folder too if the club put its own logo in.',
  '',
  'SEVERAL CLUBS',
  '',
  'One copy of this folder per club is the simplest way, and each keeps its',
  'own club-data. From an installed copy there is a tidier route: Setup >',
  '"Another club on this computer" makes a desktop shortcut per club.',
  '',
  'WHY THERE IS NO INSTALLER HERE',
  '',
  'The installer is not code-signed yet, and Windows 11 Smart App Control',
  'refuses unsigned installers with no way to allow them. This folder',
  'sidesteps that. Copy it across with remote desktop or a USB stick',
  'rather than downloading it, so Windows does not mark it as internet',
  'content.',
  ''
].join('\r\n'))

execFileSync('powershell', ['-NoProfile', '-Command',
  `Compress-Archive -Path '${out}\\*' -DestinationPath '${out}.zip' -Force`],
  { stdio: 'inherit' })

console.log('portable folder :', out)
console.log('portable zip    :', out + '.zip')
