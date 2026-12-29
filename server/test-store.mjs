import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { invalidCase as invalid, normalizeCaseValues, object, requestToken } from './test-case-values.mjs';
import { actOnCaseImport, createCaseImportSchema, listCaseImports, previewCaseImportUndo } from './test-case-import.mjs';
import { TestStoreError } from './test-errors.mjs';
import { evidenceNumber, retainMappingEvidence, validRequirements } from '../dist/testing/coverage-model.mjs';
import { createScopeSchema } from './test-release-scope.mjs';
import { createPlanSchema, loadPlans, newPlan, readPlans, savePlan, recordTestResult, setRetest } from './test-plan-store.mjs';

export { TestStoreError } from './test-errors.mjs';
const coverageError = () => new TestStoreError(400, 'invalid_coverage');
function packet(value) {
  if (!object(value) || Object.keys(value).sort().join() !== 'requestId,revision,values') throw invalid();
  const values = normalizeCaseValues(value.values);
  if (value.revision !== null && (!Number.isSafeInteger(value.revision) || value.revision < 1)) throw invalid();
  if (!requestToken(value.requestId)) throw invalid();
  return { values, revision: value.revision, requestId: value.requestId };
}

// バグ管理とは別のDB。ケース更新はケースと再送受付だけを同時に確定する。
export class TestStore {
  constructor(directory, { timeout = 3000 } = {}) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(path.join(directory, 'tests.sqlite'), { timeout });
    try {
      this.db.exec('PRAGMA foreign_keys=ON;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (![0,1,2,3,4,5].includes(version)) throw new Error('Unsupported test database version');
      if (version === 0 && this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()) throw new Error('Unrecognized test database');
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (![0,1,2,3,4,5].includes(this.db.prepare('PRAGMA user_version').get().user_version)) throw new Error('Unsupported test database version');
        // 別接続の初期化が先に終わっていても、同じスキーマで安全に開始する。
        this.db.exec(`CREATE TABLE IF NOT EXISTS case_ids (id INTEGER PRIMARY KEY AUTOINCREMENT);
          CREATE TABLE IF NOT EXISTS cases (
            id INTEGER PRIMARY KEY REFERENCES case_ids(id),
            values_json TEXT NOT NULL CHECK(json_valid(values_json)),
            revision INTEGER NOT NULL CHECK(revision > 0),
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS case_receipts (
            request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
            response_json TEXT NOT NULL CHECK(json_valid(response_json)));`);
        this.db.exec(`CREATE TABLE IF NOT EXISTS test_design (
          id INTEGER PRIMARY KEY CHECK(id=1),
          revision INTEGER NOT NULL CHECK(revision > 0),
          requirements TEXT NOT NULL CHECK(json_valid(requirements)))`);
        createPlanSchema(this.db);
        createCaseImportSchema(this.db);
        createScopeSchema(this.db);
        this.db.exec('PRAGMA user_version=5; COMMIT;');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  loadPlans() { return loadPlans(this.db); }
  coverageSnapshot() {
    const design = this.db.prepare('SELECT revision,requirements FROM test_design WHERE id=1').get();
    return {
      revision: design?.revision ?? 0,
      requirements: design ? JSON.parse(design.requirements) : [],
      cases: this.load().cases,
      hiddenImports: Object.fromEntries(this.db.prepare(`SELECT case_id,import_id
        FROM test_case_import_members WHERE hidden_at IS NOT NULL`).all().map(row => ['TC-' + row.case_id, row.import_id])),
      plans: readPlans(this.db, { includeHistory: false }).plans,
    };
  }
  loadCoverage() {
    this.db.exec('BEGIN');
    try {
      const snapshot = this.coverageSnapshot();
      this.db.exec('COMMIT');
      return snapshot;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  saveCoverage(input) {
    if (!object(input) || !Number.isSafeInteger(input.revision) || input.revision < 0) throw coverageError();
    const hasChange = input.change !== undefined;
    if (hasChange && (!object(input.change) || input.requirements !== undefined)) throw coverageError();
    if (!hasChange && !Array.isArray(input.requirements)) throw coverageError();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const stored = this.db.prepare('SELECT revision,requirements FROM test_design WHERE id=1').get();
      const revision = stored?.revision ?? 0;
      if (revision !== input.revision && revision !== input.revision + 1) {
        throw new TestStoreError(409, 'coverage_conflict');
      }
      const previous = stored ? JSON.parse(stored.requirements) : [];
      const values = hasChange ? this.applyCoverageChange(previous, input.change) : input.requirements;
      if (!validRequirements(values)) throw coverageError();
      const requirements = JSON.stringify(values);
      if (Buffer.byteLength(requirements) > 16 * 1024 * 1024) {
        throw new TestStoreError(413, 'coverage_too_large');
      }
      if (revision !== input.revision) {
        if (stored.requirements !== requirements) throw new TestStoreError(409, 'coverage_conflict');
      } else {
        this.db.prepare(`INSERT INTO test_design VALUES (1, ?, ?)
          ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, requirements=excluded.requirements`)
          .run(revision + 1, requirements);
      }
      const snapshot = this.coverageSnapshot();
      this.db.exec('COMMIT');
      return snapshot;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  applyCoverageChange(requirements, change) {
    if (change.kind === 'analysis' && object(change.analysis)) {
      const { id } = change.analysis;
      const index = requirements.findIndex(item => item.id === id);
      const previous = requirements[index];
      const next = { ...change.analysis, mappings: previous?.mappings ?? [] };
      if (!validRequirements([next])) throw coverageError();
      if (previous) next.mappings = retainMappingEvidence(previous, next);
      if (index < 0) return [...requirements, next];
      return requirements.map((item, position) => position === index ? next : item);
    }
    if (change.kind !== 'mapping' || !object(change.mapping) || !Array.isArray(change.mapping.links)) {
      throw coverageError();
    }
    const previous = requirements.find(item => item.id === change.requirementId);
    if (!previous) throw coverageError();
    const { key, decision } = change.mapping;
    const old = previous.mappings.find(mapping => mapping.key === key);
    const links = change.mapping.links.map(link => {
      if (!object(link)) throw coverageError();
      const { caseId, step, expected } = link;
      const carried = old?.links.find(item => item.caseId === caseId && item.step === step && item.expected === expected);
      if (!change.confirm || change.confirm.caseId !== caseId) return carried ?? { caseId, step, expected };
      const testCase = this.load().cases.find(item => item.id === caseId);
      if (!testCase || testCase.revision !== change.confirm.revision) throw new TestStoreError(409, 'coverage_case_conflict');
      return evidenceNumber(testCase, { step, expected }) !== undefined
        ? { caseId, step, expected, reviewedRevision: testCase.revision }
        : { caseId, step, expected };
    });
    const mapping = { key, decision, links, ...(old?.context !== undefined && { context: old.context }) };
    const mappings = old ? previous.mappings.map(item => item.key === key ? mapping : item) : [...previous.mappings, mapping];
    return requirements.map(item => item === previous ? { ...item, mappings } : item);
  }
  newPlan() { return newPlan(this.db); }
  recordOther(input) {
    if (!['Blocked','Skipped','Not Applicable'].includes(input?.status)) throw new TestStoreError(400,'invalid_plan');
    return recordTestResult(this.db, input, input.status);
  }
  setRetest(input) { return setRetest(this.db,input); }
  recordRetest(input) { return recordTestResult(this.db,input,input?.status,false,true); }
  correctResult(input) { return recordTestResult(this.db, input, input?.status, true); }
  recordPass(input) { return recordTestResult(this.db, input, 'Passed'); }
  recordFailure(input) { return recordTestResult(this.db, input, 'Failed'); }
  savePlan(input) { return savePlan(this.db,input); }
  listCaseImports() { return listCaseImports(this.db); }
  previewCaseImportUndo(id) { return previewCaseImportUndo(this.db, id); }
  actOnCaseImport(input) { return actOnCaseImport(this.db, input); }
  record(row) { return row ? { ...JSON.parse(row.values_json), revision: row.revision } : null; }
  load() {
    const cases = this.db.prepare(`SELECT values_json,revision FROM cases
      WHERE NOT EXISTS (SELECT 1 FROM test_case_import_members m WHERE m.case_id=cases.id AND m.hidden_at IS NOT NULL)
      ORDER BY id`).all().map(row => this.record(row));
    return { cases, categories: [...new Set(cases.map(row => row.category).filter(Boolean))].sort() };
  }
  newCase() {
    const row = this.db.prepare('INSERT INTO case_ids DEFAULT VALUES').run();
    return { id: `TC-${row.lastInsertRowid}` };
  }
  save(input) {
    const { values, revision, requestId } = packet(input), id = Number(values.id.slice(3));
    const fingerprint = createHash('sha256').update(JSON.stringify([values, revision])).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const receipt = this.db.prepare('SELECT fingerprint,response_json FROM case_receipts WHERE request_id=?').get(requestId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new TestStoreError(409, 'request_reused');
        this.db.exec('COMMIT'); return JSON.parse(receipt.response_json);
      }
      if (this.db.prepare('SELECT 1 FROM test_case_import_members WHERE case_id=? AND hidden_at IS NOT NULL').get(id)) {
        throw new TestStoreError(409, 'case_hidden');
      }
      const current = this.record(this.db.prepare('SELECT values_json,revision FROM cases WHERE id=?').get(id));
      if ((current?.revision ?? null) !== revision) throw new TestStoreError(409, 'case_conflict', current);
      if (!current && !this.db.prepare('SELECT id FROM case_ids WHERE id=?').get(id)) throw invalid();
      const next = { ...values, revision: (current?.revision ?? 0) + 1 }, now = new Date().toISOString();
      if (current) this.db.prepare('UPDATE cases SET values_json=?,revision=?,updated_at=? WHERE id=?').run(JSON.stringify(values), next.revision, now, id);
      else this.db.prepare('INSERT INTO cases(id,values_json,revision,created_at,updated_at) VALUES(?,?,?,?,?)').run(id, JSON.stringify(values), next.revision, now, now);
      this.db.prepare('INSERT INTO case_receipts VALUES(?,?,?)').run(requestId, fingerprint, JSON.stringify(next));
      this.db.exec('COMMIT'); return next;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
