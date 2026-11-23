// Every row of a tab that has any content at all, with the type of each cell.
// Used when a register the importer recognises still yields no transactions:
// it shows whether the rows are missing, or present but shaped unexpectedly.
//
//   node scripts/scan-sheet.mjs "C:\path\to\book.xlsx" "2026 Income"
import ExcelJS from 'exceljs'

const file = process.argv[2]
const want = (process.argv[3] ?? '').toLowerCase()

const flatten = (v) => {
  if (v === null || v === undefined) return null
  if (v instanceof Date || typeof v === 'number' || typeof v === 'string') return v
  if ('result' in v) return flatten(v.result)
  if ('text' in v) return v.text
  if ('richText' in v) return v.richText.map((t) => t.text).join('')
  return null
}

const show = (c) =>
  c === null || c === undefined || c === '' ? null
    : c instanceof Date ? 'Date(' + c.toISOString().slice(0, 10) + ')'
    : typeof c === 'number' ? 'num(' + c + ')'
    : 'str(' + String(c).slice(0, 28) + ')'

const wb = new ExcelJS.Workbook()
await wb.xlsx.readFile(file)

wb.eachSheet((ws) => {
  if (!ws.name.toLowerCase().includes(want)) return
  console.log('=== ' + ws.name + ' ===  ' + ws.rowCount + ' rows')
  for (let r = 1; r <= ws.rowCount; r++) {
    const v = ws.getRow(r).values
    const cells = (Array.isArray(v) ? v.slice(1) : []).map(flatten)
    const filled = cells.map((c, i) => [i + 1, show(c)]).filter(([, s]) => s !== null)
    if (filled.length === 0) continue
    console.log(String(r).padStart(4) + ' | ' + filled.map(([i, s]) => 'c' + i + '=' + s).join('  '))
  }
})
