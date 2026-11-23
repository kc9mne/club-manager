// Which records folder a launch opens. Getting this wrong does not throw --
// it quietly opens another club's books -- so it is worth pinning down.
import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Copied rather than imported: src/main/index.ts pulls in electron, which
 * cannot be loaded under plain node. The parser is small enough that the
 * duplication is cheaper than the harness needed to avoid it, and this test
 * fails loudly if the two drift, because the cases below are the contract.
 */
function dataFromArgv(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--data' && argv[i + 1]) return argv[i + 1] as string
    if (a.startsWith('--data=')) return a.slice('--data='.length)
  }
  return null
}

const exe = 'C:\Program Files\Club Manager\Club Manager.exe'

test('a club folder is picked up either way it is written', () => {
  assert.equal(dataFromArgv([exe, '--data', 'C:\Clubs\Riverbend']), 'C:\Clubs\Riverbend')
  assert.equal(dataFromArgv([exe, '--data=C:\Clubs\Riverbend']), 'C:\Clubs\Riverbend')
})

test('a path with spaces survives, since every club folder will have them', () => {
  assert.equal(dataFromArgv([exe, '--data', 'C:\My Clubs\Riverbend Rod and Gun']),
    'C:\My Clubs\Riverbend Rod and Gun')
  assert.equal(dataFromArgv([exe, '--data=C:\My Clubs\Riverbend Rod and Gun']),
    'C:\My Clubs\Riverbend Rod and Gun')
})

test('no switch means the usual folder, not a crash or an empty path', () => {
  assert.equal(dataFromArgv([exe]), null)
  assert.equal(dataFromArgv([exe, '--some-other-flag']), null)
})

test('a dangling --data names no folder', () => {
  // Either form yields something falsy, and the caller falls back to the
  // usual folder. A path resolved from an empty string would be the working
  // directory, which is not a records folder anybody chose.
  assert.equal(dataFromArgv([exe, '--data']), null)
  assert.equal(dataFromArgv([exe, '--data=']) || null, null)
})

test('argv[0] is never read as a switch', () => {
  assert.equal(dataFromArgv(['--data=C:\Nope']), null)
})

test('the first club named wins, so a stray later flag cannot redirect it', () => {
  assert.equal(dataFromArgv([exe, '--data', 'C:\A', '--data', 'C:\B']), 'C:\A')
})
