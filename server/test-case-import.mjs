import { createHash } from 'node:crypto';
import { TestStoreError } from './test-errors.mjs';
import { normalizeCaseValues, object, requestToken } from './test-case-values.mjs';
import { loadPlan, replaceImportedPlanCases } from './test-plan-store.mjs';

const fail = (code = 'invalid_case_import', status = 400) => { throw new TestStoreError(status, code); };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const planNumber = id => Number(id.slice(3));
const caseId = id => 'TC-' + id;
const planChanged = 'case_import_plan_unavailable';

export function createCaseImportSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS test_case_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      plan_id INTEGER REFERENCES test_plans(id)
    );
    CREATE TABLE IF NOT EXISTS test_case_import_members (
      import_id INTEGER NOT NULL REFERENCES test_case_imports(id),
      case_id INTEGER NOT NULL UNIQUE REFERENCES cases(id),
      hidden_at TEXT,
      PRIMARY KEY(import_id,case_id)
    );
    CREATE TABLE IF NOT EXISTS test_case_import_receipts (
      request_id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      response_json TEXT NOT NULL CHECK(json_valid(response_json))
    );
    CREATE INDEX IF NOT EXISTS plan_units_case ON plan_units(case_id)
  `);
}

export function listCaseImports(db) {
  const imports = db.prepare(`
    SELECT i.id,i.source,i.created_at,i.plan_id,COUNT(m.case_id) total,
      COUNT(m.hidden_at) hidden,
      SUM(CASE WHEN m.hidden_at IS NULL AND json_extract(c.values_json,'$.status')='Active'
        AND NOT EXISTS (
          SELECT 1 FROM json_each(p.values_json,'$.caseIds') attached
          WHERE attached.value='TC-'||m.case_id AND p.deleted_at IS NULL
            AND json_extract(p.values_json,'$.state') IN ('Draft','In Progress')
        )
        THEN 1 ELSE 0 END) available,
      p.deleted_at,json_extract(p.values_json,'$.name') plan_name,json_extract(p.values_json,'$.state') plan_state
    FROM test_case_imports i JOIN test_case_import_members m ON m.import_id=i.id
    JOIN cases c ON c.id=m.case_id LEFT JOIN test_plans p ON p.id=i.plan_id
    GROUP BY i.id ORDER BY i.id DESC
  `).all();
  return { imports: imports.map(({id,source,created_at,total,hidden,available,plan_id,plan_name,plan_state,deleted_at}) => ({
    id,source,createdAt:created_at,total,hidden,available,
    plan: plan_id === null ? null : {
      id:'TP-' + plan_id,name:plan_name,available:!deleted_at && ['Draft','In Progress'].includes(plan_state)
    }
  })) };
}

function importRecord(db,id) {
  const record = db.prepare('SELECT * FROM test_case_imports WHERE id=?').get(id);
  if (!record) fail('case_import_missing',404);
  return record;
}

function canAddCases(plan) { return Boolean(plan && ['Draft','In Progress'].includes(plan.state)); }

function openPlan(db,id) {
  const plan = loadPlan(db,id);
  if (!canAddCases(plan)) fail(planChanged,409);
  return plan;
}

function undoTargets(db,id) {
  const record = importRecord(db,id);
  const rows = db.prepare(`
    WITH membership AS (
      SELECT p.id plan_id, c.value case_id FROM test_plans p, json_each(p.values_json,'$.caseIds') c
      WHERE p.deleted_at IS NULL
    )
    SELECT m.case_id,
      EXISTS (SELECT 1 FROM plan_units u WHERE u.case_id=m.case_id AND u.recorded_at IS NOT NULL) recorded,
      EXISTS (SELECT 1 FROM membership u WHERE u.case_id='TC-'||m.case_id AND u.plan_id IS NOT ?) reused,
      EXISTS (SELECT 1 FROM membership u WHERE u.case_id='TC-'||m.case_id AND u.plan_id IS ?) attached
    FROM test_case_import_members m WHERE m.import_id=? AND m.hidden_at IS NULL ORDER BY m.case_id
  `).all(record.plan_id,record.plan_id,id);
  const plan = record.plan_id === null ? null : loadPlan(db,record.plan_id);
  const editable = canAddCases(plan);
  const eligible = rows.filter(row => !row.recorded && !row.reused && (!row.attached || editable));
  const attached = eligible.filter(row => row.attached).map(row => row.case_id);
  const caseIds = eligible.map(row => row.case_id);
  return { plan,caseIds,attached,kept:rows.length-caseIds.length,
    token:hash([id,caseIds,attached,rows.length]) };
}

export function previewCaseImportUndo(db,id) {
  const {caseIds,attached,kept,token} = undoTargets(db,id);
  return { count:caseIds.length,planCount:attached.length,kept,token };
}

function appendCases(db, planId, ids) {
  const plan = openPlan(db,planId);
  const extra = ids.filter(id => !plan.caseIds.includes(id));
  if (plan.caseIds.length + extra.length > 500) fail('case_import_plan_limit',409);
  if (extra.length) replaceImportedPlanCases(db,plan,[...plan.caseIds,...extra]);
  return extra.length;
}

function importCases(db,input,now) {
  const target = input.planId === null ? null : planNumber(input.planId);
  if (target !== null) openPlan(db,target);
  const id = Number(db.prepare('INSERT INTO test_case_imports(source,created_at,plan_id) VALUES(?,?,?)')
    .run(input.source,now,target).lastInsertRowid);
  const allocate = db.prepare('INSERT INTO case_ids DEFAULT VALUES');
  const insert = db.prepare('INSERT INTO cases(id,values_json,revision,created_at,updated_at) VALUES(?,?,1,?,?)');
  const link = db.prepare('INSERT INTO test_case_import_members(import_id,case_id) VALUES(?,?)');
  const active = [];
  for (const row of input.cases) {
    const number = Number(allocate.run().lastInsertRowid);
    const values = {...row,id:caseId(number)};
    insert.run(number,JSON.stringify(values),now,now);
    link.run(id,number);
    if (values.status === 'Active') active.push(values.id);
  }
  const added = target === null ? 0 : appendCases(db,target,active);
  return {id,count:input.cases.length,active:active.length,added};
}

function addToPlan(db,input) {
  const record = importRecord(db,input.id);
  const target = planNumber(input.planId);
  if (record.plan_id !== null && record.plan_id !== target && canAddCases(loadPlan(db,record.plan_id))) fail(planChanged,409);
  const rows = db.prepare(`
    SELECT m.case_id FROM test_case_import_members m JOIN cases c ON c.id=m.case_id
    WHERE m.import_id=? AND m.hidden_at IS NULL AND json_extract(c.values_json,'$.status')='Active'
    ORDER BY m.case_id
  `).all(input.id);
  const added = appendCases(db,target,rows.map(row => caseId(row.case_id)));
  db.prepare('UPDATE test_case_imports SET plan_id=? WHERE id=?').run(target,input.id);
  return {id:input.id,added};
}

function undoImport(db,input,now) {
  const {plan,caseIds,attached,kept,token} = undoTargets(db,input.id);
  if (input.token !== token) fail('case_import_preview_changed',409);
  if (attached.length) {
    const remove = new Set(attached.map(caseId));
    replaceImportedPlanCases(db,plan,plan.caseIds.filter(id => !remove.has(id)));
  }
  const hide = db.prepare('UPDATE test_case_import_members SET hidden_at=? WHERE import_id=? AND case_id=?');
  for (const id of caseIds) hide.run(now,input.id,id);
  return {id:input.id,count:caseIds.length,planCount:attached.length,kept};
}

function restoreImport(db,id) {
  importRecord(db,id);
  const result = db.prepare('UPDATE test_case_import_members SET hidden_at=NULL WHERE import_id=? AND hidden_at IS NOT NULL').run(id);
  return {id,count:Number(result.changes)};
}

function checkPlanId(id) {
  if (typeof id !== 'string' || !/^TP-[1-9]\d{0,9}$/.test(id)) fail();
}

function packet(value) {
  if (!object(value) || !requestToken(value.requestId)) fail();
  const keys = Object.keys(value).sort().join(',');
  if (value.action === 'import') {
    if (keys !== 'action,cases,planId,requestId,source' || !['PICT','Excel'].includes(value.source)
      || !Array.isArray(value.cases) || value.cases.length < 1 || value.cases.length > 500) fail();
    if (value.planId !== null) checkPlanId(value.planId);
    const cases = value.cases.map(row => {
      if (!object(row) || 'id' in row || !['Draft','Active','Deprecated'].includes(row.status)) fail();
      return normalizeCaseValues({...row,id:'TC-1'});
    });
    return {...value,cases};
  }
  if (!Number.isSafeInteger(value.id) || value.id < 1) fail();
  switch (value.action) {
    case 'add':
      if (keys !== 'action,id,planId,requestId') fail();
      checkPlanId(value.planId);
      break;
    case 'undo':
      if (keys !== 'action,id,requestId,token' || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) fail();
      break;
    case 'restore':
      if (keys !== 'action,id,requestId') fail();
      break;
    default: fail();
  }
  return value;
}

export function actOnCaseImport(db,body) {
  const input = packet(body);
  const fingerprint = hash(Object.entries(input).sort(([a],[b])=>a.localeCompare(b)));
  db.exec('BEGIN IMMEDIATE');
  try {
    const receipt = db.prepare('SELECT * FROM test_case_import_receipts WHERE request_id=?').get(input.requestId);
    if (receipt && receipt.fingerprint !== fingerprint) fail('request_reused',409);
    let result;
    if (receipt) result = JSON.parse(receipt.response_json);
    else {
      const now = new Date().toISOString();
      switch (input.action) {
        case 'import': result = importCases(db,input,now); break;
        case 'add': result = addToPlan(db,input); break;
        case 'undo': result = undoImport(db,input,now); break;
        case 'restore': result = restoreImport(db,input.id); break;
      }
      db.prepare('INSERT INTO test_case_import_receipts VALUES(?,?,?)').run(input.requestId,fingerprint,JSON.stringify(result));
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
