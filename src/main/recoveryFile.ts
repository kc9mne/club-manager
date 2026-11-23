import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const RECOVERY_FILENAME = 'recovery code.txt'

/**
 * Writes the recovery code to a plain text file in the club's records folder.
 *
 * Why on disk at all: the code's job is to be findable a year later, by a
 * volunteer treasurer, under pressure, which a code shown once on screen and
 * written on a sticky note is not. The records folder is also what gets copied
 * when the club moves the app to another machine, so the code travels with the
 * books instead of being stranded.
 *
 * It is not a secret kept from anyone who has the computer -- nothing here is.
 * The database has never been encrypted, so physical control of the machine
 * already means access to the club's records. What the file does keep out is
 * someone at the keyboard during an event, who is not going to go opening
 * folders, and that is exactly the case the PIN is for.
 */
export function writeRecoveryFile(dataDir: string, code: string): string {
  const path = join(dataDir, RECOVERY_FILENAME)
  // Local date, not UTC: a file written in the evening and dated tomorrow
  // looks like a mistake to whoever opens it.
  const today = new Date().toLocaleDateString('en-CA')
  writeFileSync(path, [
    'Club Manager  --  recovery code',
    '===============================',
    '',
    '    ' + code,
    '',
    'WHAT IT IS FOR',
    '',
    'If the treasurer forgets their PIN and nobody else can sign in, this',
    'code sets a new one. On the sign-in screen click',
    '"Forgotten your PIN?", pick the person, and type this code.',
    '',
    'Dashes, spaces and capitals do not matter when you type it.',
    '',
    'KEEP A SECOND COPY SOMEWHERE OTHER THAN THIS COMPUTER',
    '',
    "Print it and file it with the club's papers, or put it in the",
    "treasurer's password manager. If this computer dies and nobody has the",
    'code, a new one can still be made -- but only by someone who can',
    'already sign in.',
    '',
    'WHAT IT IS NOT',
    '',
    'It is not what protects the records. The database is not encrypted and',
    'the backups are plain files, so whoever has this computer already has',
    "the club's books. The code only gets the treasurer back into the app.",
    '',
    'Written ' + today + '. Making a new code under Setup replaces this file,',
    'and the old code stops working.',
    ''
  ].join('\r\n'), 'utf8')
  return path
}
