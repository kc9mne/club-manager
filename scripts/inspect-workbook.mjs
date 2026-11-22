// Shows what Club Manager makes of a club's bookkeeping spreadsheet, without
// importing anything. Useful when a club's workbook differs from the ones the
// importer was built against.
//
//   node scripts/inspect-workbook.mjs "C:\path\to\book.xlsx"
import ExcelJS from 'exceljs'
import { readWorkbook } from '../src/main/importFinancials.ts'

const file = process.argv[2]
if (!file) {
  console.error('Give it a path to an .xlsx file.')
  process.exit(1)
}

const flatten = (v) => {
  if (v === null || v === undefined) return null
  if (v instanceof Date || typeof v === 'number' || typeof v === 'string') return v
  if ('result' in v) return flatten(v.result)
  if ('text' in v) return v.text
  if ('richText' in v) return v.richText.map((t) => t.text).join('')
  return null
}

const wb = new ExcelJS.Workbook()
await wb.xlsx.readFile(file)

const sheets = []
wb.eachSheet((ws) => {
  const rows = []
  for (let r = 1; r <= ws.rowCount; r++) {
    const v = ws.getRow(r).values
    rows.push((Array.isArray(v) ? v.slice(1) : []).map(flatten))
  }
  sheets.push({ name: ws.name, rows })
})

const reading = readWorkbook(sheets)
console.log('tabs in file     :', sheets.length)
console.log('registers found  :', reading.layouts.map((l) => l.name + ' [' + l.kind + ']').join(', ') || 'none')
console.log('tabs ignored     :', reading.skipped.length)
console.log('transactions read:', reading.rows.length)

for (const l of reading.layouts) {
  console.log('')
  console.log('-- ' + l.name + ' --')
  console.log('   categories: ' + l.categories.map((c) => c.header).join(' | '))
}

console.log('')
console.log('-- transactions --')
let mismatches = 0
for (const r of reading.rows) {
  const ok = r.statedCents === r.splitCents
  if (!ok) mismatches++
  const amount = '$' + (r.statedCents / 100).toFixed(2)
  const who = String(r.payee ?? r.note ?? '').slice(0, 26)
  const splits = r.splits.map((s) => s.header + '=' + (s.cents / 100).toFixed(2)).join(', ')
  console.log('  ' + (ok ? 'ok      ' : 'MISMATCH') + ' ' + r.date + '  '
    + who.padEnd(28) + amount.padStart(10) + '   ' + splits)
}
console.log('')
console.log('rows whose split does not match the stated amount:', mismatches)
