/**
 * Zustandsbehafteter Supabase-Fake: Tabellen sind Arrays im Speicher, Filter
 * (eq, neq, is, gte, lte, in, not) werden wirklich ausgewertet und Updates
 * ändern die Zeilen. Damit lassen sich bedingte Updates (Idempotenz) und
 * Zählabfragen realistisch prüfen — ohne Netz.
 *
 * failOn(table, op) lässt die nächste passende Operation mit einem Fehler
 * scheitern.
 */

function matches(row, filters) {
  return filters.every(([name, column, value, extra]) => {
    const cell = row[column];
    switch (name) {
      case 'eq': return String(cell) === String(value);
      case 'neq': return cell !== null && cell !== undefined && String(cell) !== String(value);
      case 'is': return value === null ? cell === null || cell === undefined : cell === value;
      case 'gte': return cell !== null && cell !== undefined && String(cell) >= String(value);
      case 'lte': return cell !== null && cell !== undefined && String(cell) <= String(value);
      case 'in': return value.map(String).includes(String(cell));
      case 'not':
        if (value === 'is' && extra === null) return cell !== null && cell !== undefined;
        throw new Error(`not(${value}) nicht unterstützt`);
      default: throw new Error(`Filter ${name} nicht unterstützt`);
    }
  });
}

export function createMemorySupabase(initial = {}, { users = {} } = {}) {
  const tables = {};
  for (const [name, rows] of Object.entries(initial)) tables[name] = rows.map((row) => ({ ...row }));
  const log = [];
  const failures = [];
  let idCounter = 0;

  const failOn = (table, op, error = { message: `${table}.${op} failed` }) => failures.push({ table, op, error });
  const takeFailure = (table, op) => {
    const index = failures.findIndex((f) => f.table === table && f.op === op);
    return index === -1 ? null : failures.splice(index, 1)[0].error;
  };

  function builder(table) {
    const state = { table, op: 'select', filters: [], payload: null, head: false, count: false, returning: false, order: null, limit: null };
    const b = {};
    const filter = (name) => (column, value, extra) => { state.filters.push([name, column, value, extra]); return b; };
    for (const name of ['eq', 'neq', 'is', 'gte', 'lte', 'in']) b[name] = filter(name);
    b.not = (column, operator, value) => { state.filters.push(['not', column, operator, value]); return b; };
    b.select = (_cols, options = {}) => {
      if (state.op === 'select') {
        state.head = !!options.head;
        state.count = !!options.count;
      } else {
        state.returning = true;
      }
      return b;
    };
    b.insert = (payload) => { state.op = 'insert'; state.payload = payload; return b; };
    b.update = (payload) => { state.op = 'update'; state.payload = payload; return b; };
    b.delete = () => { state.op = 'delete'; return b; };
    b.order = (column, options = {}) => { state.order = [column, options.ascending !== false]; return b; };
    b.limit = (n) => { state.limit = n; return b; };

    const run = () => {
      log.push({ ...state, filters: [...state.filters] });
      const error = takeFailure(table, state.op);
      if (error) return { data: null, error, count: null };
      tables[table] = tables[table] || [];
      const rows = tables[table];

      if (state.op === 'insert') {
        const list = (Array.isArray(state.payload) ? state.payload : [state.payload]).map((row) => ({
          id: row.id ?? `${table}-${++idCounter}`,
          created_at: row.created_at ?? new Date().toISOString(),
          ...row,
        }));
        rows.push(...list);
        return { data: Array.isArray(state.payload) ? list : list[0], error: null };
      }
      if (state.op === 'update') {
        const hit = rows.filter((row) => matches(row, state.filters));
        hit.forEach((row) => Object.assign(row, state.payload));
        return { data: state.returning ? hit.map((row) => ({ ...row })) : null, error: null };
      }
      if (state.op === 'delete') {
        const removed = rows.filter((row) => matches(row, state.filters));
        tables[table] = rows.filter((row) => !matches(row, state.filters));
        return { data: state.returning ? removed.map((row) => ({ ...row })) : null, error: null };
      }
      let hit = rows.filter((row) => matches(row, state.filters)).map((row) => ({ ...row }));
      if (state.order) {
        const [column, asc] = state.order;
        hit.sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : 1) * (asc ? 1 : -1));
      }
      if (state.limit) hit = hit.slice(0, state.limit);
      if (state.head) return { data: null, error: null, count: hit.length };
      return { data: hit, error: null, count: state.count ? hit.length : null };
    };

    b.single = async () => {
      const result = run();
      if (result.error) return result;
      const data = Array.isArray(result.data) ? result.data[0] : result.data;
      return data ? { data, error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
    };
    b.maybeSingle = async () => {
      const result = run();
      if (result.error) return result;
      const data = Array.isArray(result.data) ? result.data[0] ?? null : result.data;
      return { data, error: null };
    };
    b.then = (resolve, reject) => Promise.resolve(run()).then(resolve, reject);
    return b;
  }

  return {
    client: {
      from: builder,
      auth: {
        getUser: async (token) => (users[token]
          ? { data: { user: users[token] }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } }),
      },
    },
    tables,
    log,
    failOn,
  };
}
