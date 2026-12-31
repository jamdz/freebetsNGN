// Minimal in-memory Supabase query-builder fake for the TRX payout tests.
// Supports the exact chains used by lib/server/tron/requests.ts and lib/server/tron/queue.ts.

export function createFakeDb({ tables = {}, rpc = null } = {}) {
  const db = {
    tables: {},
    calls: { rpc: [], updates: [], inserts: [], upserts: [] },
  }
  for (const [name, rows] of Object.entries(tables)) db.tables[name] = rows.map((row) => ({ ...row }))
  db.rows = (name) => (db.tables[name] ??= [])
  db.from = (name) => new FakeQuery(db, name)
  db.rpc = async (fn, params) => {
    db.calls.rpc.push({ fn, params })
    return rpc ? await rpc(fn, params, db) : { data: null, error: null }
  }
  return db
}

class FakeQuery {
  constructor(db, table) {
    this.db = db
    this.table = table
    this.filters = []
    this.mode = 'select'
    this.patch = null
    this.payload = null
    this.onConflict = null
    this.returning = false
    this.single = null
    this.limitN = null
  }

  select() {
    if (this.mode === 'update') this.returning = true
    return this
  }
  eq(column, value) { this.filters.push((row) => row[column] === value); return this }
  in(column, values) { this.filters.push((row) => values.includes(row[column])); return this }
  is(column, value) { this.filters.push((row) => (value === null ? row[column] === null || row[column] === undefined : row[column] === value)); return this }
  gte(column, value) { this.filters.push((row) => String(row[column]) >= String(value)); return this }
  lt(column, value) { this.filters.push((row) => row[column] !== null && row[column] !== undefined && String(row[column]) < String(value)); return this }
  order() { return this }
  limit(count) { this.limitN = count; return this }
  update(patch) { this.mode = 'update'; this.patch = patch; return this }
  insert(row) { this.mode = 'insert'; this.payload = row; return this }
  upsert(row, options) { this.mode = 'upsert'; this.payload = row; this.onConflict = options?.onConflict ?? null; return this }
  maybeSingle() { this.single = 'maybe'; return this }
  single() { this.single = 'one'; return this }

  execute() {
    const rows = this.db.rows(this.table)

    if (this.mode === 'insert') {
      rows.push({ ...this.payload })
      this.db.calls.inserts.push({ table: this.table, row: this.payload })
      return { data: this.payload, error: null }
    }

    if (this.mode === 'upsert') {
      const columns = (this.onConflict ?? Object.keys(this.payload)[0]).split(',').map((c) => c.trim()).filter(Boolean)
      const existing = rows.find((row) => columns.every((column) => row[column] === this.payload[column]))
      if (existing) Object.assign(existing, this.payload)
      else rows.push({ ...this.payload })
      this.db.calls.upserts.push({ table: this.table, row: this.payload })
      return { data: null, error: null }
    }

    const matched = rows.filter((row) => this.filters.every((filter) => filter(row)))

    if (this.mode === 'update') {
      for (const row of matched) Object.assign(row, this.patch)
      this.db.calls.updates.push({ table: this.table, patch: this.patch, matched: matched.length })
      const data = this.returning ? matched.map((row) => ({ ...row })) : null
      return { data: this.finalize(data), error: null }
    }

    let data = matched.map((row) => ({ ...row }))
    if (this.limitN !== null) data = data.slice(0, this.limitN)
    return { data: this.finalize(data), error: null }
  }

  finalize(data) {
    if (this.single) return data && data.length ? data[0] : null
    return data
  }

  then(resolve, reject) {
    Promise.resolve().then(() => this.execute()).then(resolve, reject)
  }
}
