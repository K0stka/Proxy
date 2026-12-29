// Hourly counts of everything charts group or filter by, so long periods do not parse every event.
// Triggers maintain them, which also covers older generations still writing to the same database.
const HOUR = 3600000, CHUNK = 5000;
const field = (row, name) => `json_extract(${row}data,'$.${name}')`;
const text = (row, name) => `COALESCE(CAST(${field(row, name)} AS TEXT),'')`;
const shown = (row, name) => `COALESCE(${field(row, name)},0)=0`;
const present = (row, name) => `(${text(row, name)}!='')`;
export const presence = { generation: 1, details: 2, url: 4, source: 8 };
export const suspicious = (row) => `CASE WHEN ${row}kind='traffic' AND (${field(row, 'suspicious')}=1 OR ${field(row, 'event')}='Exploit-path probe') THEN 'Suspicious' ELSE 'Normal' END`;
export const dimensions = {
  service: (row) => `${row}service`, kind: (row) => `${row}kind`,
  uptimeKumaShown: (row) => shown(row, 'uptimeKuma'), cs2RendererShown: (row) => shown(row, 'cs2Renderer'),
  ...Object.fromEntries(['status', 'method', 'event', 'action', 'severity', 'role'].map((name) => [name, (row) => text(row, name)])),
  suspicious,
  present: (row) => Object.entries(presence).map(([name, bit]) => `${bit}*${present(row, name)}`).join('+'),
  inspected: (row) => `COALESCE(${field(row, 'securityInspected')},0)`,
  securityAction: (row) => text(row, 'securityAction'), securityEngine: (row) => text(row, 'securityEngine'),
};
const names = Object.keys(dimensions);
const values = (row) => names.map((name) => dimensions[name](row));
const columns = `hour,${names.join(',')}`;

function createRollup(db) {
  const match = `hour=substr(OLD.time,1,13) AND ${values('OLD.').map((value, i) => `${names[i]}=${value}`).join(' AND ')}`;
  // Rows below log_hour_pending.below predate the rollup and are not counted yet.
  db.exec(`CREATE TABLE log_hour(${columns},n INTEGER NOT NULL, PRIMARY KEY(${columns})) WITHOUT ROWID;
    CREATE TABLE log_hour_pending(below INTEGER NOT NULL);
    INSERT INTO log_hour_pending SELECT COALESCE(MAX(id)+1,0) FROM logs;
    CREATE TRIGGER log_hour_added AFTER INSERT ON logs BEGIN
      INSERT INTO log_hour VALUES(substr(NEW.time,1,13),${values('NEW.').join(',')},1) ON CONFLICT DO UPDATE SET n=n+1; END;
    CREATE TRIGGER log_hour_removed AFTER DELETE ON logs WHEN OLD.id>=(SELECT below FROM log_hour_pending) BEGIN
      UPDATE log_hour SET n=n-1 WHERE ${match};
      DELETE FROM log_hour WHERE ${match} AND n<=0; END;
    CREATE INDEX log_security ON logs(time) WHERE kind='traffic' AND json_extract(data,'$.securityAction') IN ('Blocked','Detected');`);
}

export function rollupReady(db) {
  try { return db.prepare('SELECT below FROM log_hour_pending').get().below === 0; } catch { return false; }
}

// Counts one bounded chunk of existing rows per write lock, so other writers are never starved.
export function advanceRollup(db) {
  if (rollupReady(db)) return true;
  try {
    db.exec('BEGIN IMMEDIATE');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='log_hour'").get()) createRollup(db);
    const { below } = db.prepare('SELECT below FROM log_hour_pending').get();
    const oldest = db.prepare('SELECT MIN(id) AS id FROM logs').get().id ?? below;
    const next = below - CHUNK > oldest ? below - CHUNK : 0;
    db.prepare(`INSERT INTO log_hour SELECT substr(time,1,13),${values('').join(',')},COUNT(*) FROM logs
      WHERE id>=? AND id<? GROUP BY ${columns.split(',').map((_, i) => i + 1).join(',')}
      ON CONFLICT DO UPDATE SET n=n+excluded.n`).run(next, below);
    db.prepare('UPDATE log_hour_pending SET below=?').run(next);
    db.exec('COMMIT');
    return next === 0;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

// A table equivalent to logs in [from,to): whole hours come from the rollup; hours split by
// a bound or by one of the cuts are read from the events themselves.
export function hourlyCells(from, to, cuts = []) {
  const key = (time) => new Date(time).toISOString().slice(0, 13);
  const start = Date.parse(from), end = Date.parse(to);
  const split = [...new Set([start, end, ...cuts].filter((time) => time % HOUR).map((time) => Math.floor(time / HOUR) * HOUR))];
  const ranges = split.map((hour) => [new Date(Math.max(start, hour)).toISOString(), new Date(Math.min(end, hour + HOUR)).toISOString()]);
  return {
    sql: `WITH cells AS (
      SELECT hour||':00:00.000Z' AS time,${names.join(',')},n FROM log_hour WHERE hour>=? AND hour<? AND hour NOT IN (SELECT value FROM json_each(?))
      UNION ALL SELECT logs.time,${values('logs.').map((value, i) => `${value} AS ${names[i]}`).join(',')},1
      FROM json_each(?) AS part CROSS JOIN logs INDEXED BY log_time ON logs.time>=json_extract(part.value,'$[0]') AND logs.time<json_extract(part.value,'$[1]'))`,
    values: [key(start), key(Math.ceil(end / HOUR) * HOUR), JSON.stringify(split.map(key)), JSON.stringify(ranges)],
  };
}
