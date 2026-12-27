import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';

// 作成要求の開始からこの時間が過ぎるまで、Issue一覧に載らないことが「該当なし」の根拠にならない。
export const creationSettleMs = 60000;
export const searchLimits = { queryLength: 200, words: 10 };
export const initialPolicy = { maxBytes: 1024 ** 3, maxFiles: 20 };
export const tagRoleNames = ['none', 'main', 'sub'];
export const maxCategories = 50;
// 報告の種別。不具合（bug）、要望（request）、確認（question：仕様や動作の質問）。ツールの中だけで持ち、GitHubには書かない。
export const reportKinds = ['bug', 'request', 'question'];
// 要望の判定。未判定（既定）、対応する、保留。理由は短い文で残す。ツールの中だけで持ち、GitHubには書かない。
export const requestDecisions = ['undecided', 'accept', 'defer'];
export const maxDecisionNote = 500;
export class BugError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const digest = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
// 公開APIの受付キーには使えない区切りで、テスト結果の内部キーを分離する。
export const isTestResultKey = value => typeof value==='string' && /^test-result:[0-9a-f]{64}$/.test(value);
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
export function validatePolicy(policy) {
  if (!Number.isSafeInteger(policy?.maxBytes) || policy.maxBytes < 1
      || !Number.isSafeInteger(policy?.maxFiles) || policy.maxFiles < 1) throw new BugError(400, '容量と件数の設定を確認してください。');
  return policy;
}

// 登録前のカテゴリの形を確かめ、idの小さい順にそろえる。未指定は空とする。
export function normalizeCategories(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxCategories || value.some(id => !Number.isSafeInteger(id) || id < 1)
      || new Set(value).size !== value.length) throw new BugError(400, 'カテゴリを確認してください。');
  return [...value].sort((a,b) => a - b);
}

export class BugStore {
  constructor(dataDir, { initialize = false, policy = initialPolicy } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.filesDir = path.join(this.dataDir, 'files');
    const dbFile = path.join(this.dataDir, 'reports.sqlite');
    if (!initialize && !existsSync(dbFile)) throw new Error('先にbug:initで保存先を初期化してください。');
    mkdirSync(this.filesDir, { recursive: true });
    this.db = new DatabaseSync(dbFile, { timeout: 3000 });
    try {
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (![0,1,2,3,4,5,6,7,8,9,10].includes(version)) throw new Error('未対応の報告データです。保存先を保持しました。');
      if (version === 0) {
        if (!initialize || this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n) throw new Error('報告データの形式を確認できません。');
        validatePolicy(policy);
        this.db.exec(`
          BEGIN IMMEDIATE;
          CREATE TABLE policy(id INTEGER PRIMARY KEY CHECK(id=1), max_bytes INTEGER NOT NULL, max_files INTEGER NOT NULL) STRICT;
          CREATE TABLE users(id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('tester','admin'))) STRICT;
          CREATE TABLE api_keys(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1) STRICT;
          CREATE TABLE sessions(hash TEXT PRIMARY KEY, key_id TEXT NOT NULL REFERENCES api_keys(id), expires_at INTEGER NOT NULL) STRICT;
          CREATE TABLE reports(id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL,
            request_hash TEXT NOT NULL, body TEXT NOT NULL, version TEXT NOT NULL, created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
            UNIQUE(reporter_id,request_id)) STRICT;
          CREATE TABLE attachments(id TEXT PRIMARY KEY, report_id TEXT REFERENCES reports(id), owner_id TEXT NOT NULL REFERENCES users(id),
            name TEXT NOT NULL, size INTEGER NOT NULL, type TEXT NOT NULL, hash TEXT,
            state TEXT NOT NULL CHECK(state IN ('uploading','ready','missing')), created_at TEXT NOT NULL) STRICT;
          CREATE TABLE registration_queue(report_id TEXT PRIMARY KEY REFERENCES reports(id), state TEXT NOT NULL DEFAULT 'pending') STRICT;
          PRAGMA user_version=1;
        `);
        this.db.prepare('INSERT INTO policy VALUES(1,?,?)').run(policy.maxBytes, policy.maxFiles);
        this.db.exec('COMMIT');
      }
      this.policy;
      if(this.db.prepare('PRAGMA user_version').get().user_version===1) this.transaction(()=>{
        this.db.exec(`
          ALTER TABLE registration_queue ADD COLUMN repository TEXT;
          ALTER TABLE registration_queue ADD COLUMN issue_number INTEGER;
          ALTER TABLE registration_queue ADD COLUMN issue_url TEXT;
          ALTER TABLE registration_queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE registration_queue ADD COLUMN error TEXT;
          ALTER TABLE registration_queue ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE registration_queue ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
          ALTER TABLE registration_queue ADD COLUMN labels TEXT;
          ALTER TABLE registration_queue ADD COLUMN label_state TEXT NOT NULL DEFAULT 'unfetched';
          ALTER TABLE registration_queue ADD COLUMN labels_at TEXT;
          ALTER TABLE registration_queue ADD COLUMN labels_error TEXT;
          ALTER TABLE registration_queue ADD COLUMN checked_at INTEGER;
          ALTER TABLE registration_queue ADD COLUMN candidates TEXT;
          CREATE TABLE github_runtime(id INTEGER PRIMARY KEY CHECK(id=1),instance_id TEXT NOT NULL,cooldown_until INTEGER NOT NULL DEFAULT 0) STRICT;
          PRAGMA user_version=2;
        `);
        this.db.prepare('INSERT INTO github_runtime(id,instance_id) VALUES(1,?)').run(randomUUID());
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===2) this.transaction(()=>{
        this.db.exec(`
          ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','working','fixed','checking','complete'));
          ALTER TABLE reports ADD COLUMN target_version TEXT NOT NULL DEFAULT '';
          ALTER TABLE reports ADD COLUMN developer_note TEXT NOT NULL DEFAULT '';
          CREATE TABLE report_events(id INTEGER PRIMARY KEY,report_id TEXT NOT NULL REFERENCES reports(id),actor_id TEXT NOT NULL REFERENCES users(id),
            kind TEXT NOT NULL CHECK(kind IN ('status','confirmation')),from_status TEXT NOT NULL,to_status TEXT NOT NULL,
            target_version TEXT NOT NULL,version TEXT,result TEXT CHECK(result IN ('resolved','unresolved')),matches_target INTEGER CHECK(matches_target IN (0,1)),
            note TEXT NOT NULL,created_at TEXT NOT NULL,request_id TEXT NOT NULL,request_hash TEXT NOT NULL,
            UNIQUE(report_id,actor_id,request_id)) STRICT;
          PRAGMA user_version=3;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===3) this.transaction(()=>{
        this.db.exec('ALTER TABLE registration_queue ADD COLUMN attempted_at INTEGER; PRAGMA user_version=4;');
        // 更新前の版が作成要求を送った時刻は分からない。作成中と結果未確認の報告は、更新の時点を要求の時刻とみなす。
        this.db.prepare("UPDATE registration_queue SET attempted_at=? WHERE state IN ('creating','unknown')").run(Date.now());
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===4) this.transaction(()=>{
        // 識別子はGitHubのタグのid。名前を変えても割り当てが残る。行がないタグは未設定で、新しいタグとして数える。
        this.db.exec(`
          CREATE TABLE tag_roles(label_id INTEGER PRIMARY KEY,role TEXT NOT NULL CHECK(role IN ('none','main','sub'))) STRICT;
          PRAGMA user_version=5;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===5) this.transaction(()=>{
        // 登録前のカテゴリは、GitHubのタグのidで持つ。登録後はGitHubのタグが元になるが、作成後の最初の取得で付いたかを確かめるため、残す。
        // category_missは、その確認で付いていなかったタグ。次の取得で消す。
        this.db.exec(`
          CREATE TABLE report_categories(report_id TEXT NOT NULL REFERENCES reports(id),label_id INTEGER NOT NULL,PRIMARY KEY(report_id,label_id)) STRICT;
          ALTER TABLE registration_queue ADD COLUMN category_miss TEXT;
          PRAGMA user_version=6;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===6) this.transaction(()=>{
        // 既存の報告は、すべて不具合として扱う。
        this.db.exec(`
          ALTER TABLE reports ADD COLUMN kind TEXT NOT NULL DEFAULT 'bug' CHECK(kind IN ('bug','request','question'));
          PRAGMA user_version=7;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===7) this.transaction(()=>{
        // 既存の報告は、すべて未判定として扱う。
        this.db.exec(`
          ALTER TABLE reports ADD COLUMN decision TEXT NOT NULL DEFAULT 'undecided' CHECK(decision IN ('undecided','accept','defer'));
          ALTER TABLE reports ADD COLUMN decision_note TEXT NOT NULL DEFAULT '';
          ALTER TABLE reports ADD COLUMN decided_at TEXT;
          PRAGMA user_version=8;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===8) this.transaction(()=>{
        this.db.exec(`
          CREATE TABLE report_body_changes(
            id INTEGER PRIMARY KEY, report_id TEXT NOT NULL REFERENCES reports(id),
            actor_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
            mode TEXT NOT NULL CHECK(mode IN ('edit','append')), name TEXT NOT NULL,
            created_at TEXT NOT NULL, previous_body TEXT NOT NULL,
            UNIQUE(report_id,actor_id,request_id)
          ) STRICT;
          PRAGMA user_version=9;
        `);
      });
      if(this.db.prepare('PRAGMA user_version').get().user_version===9) this.transaction(()=>{
        this.db.exec(`
          CREATE TABLE report_rank_changes(
            id INTEGER PRIMARY KEY, report_id TEXT NOT NULL REFERENCES reports(id),
            actor_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
            name TEXT NOT NULL, created_at TEXT NOT NULL,
            previous_rank TEXT CHECK(previous_rank IN ('A','B','C')), rank TEXT CHECK(rank IN ('A','B','C')),
            UNIQUE(report_id,actor_id,request_id)
          ) STRICT;
          CREATE INDEX report_rank_history ON report_rank_changes(report_id,id);
          PRAGMA user_version=10;
        `);
      });
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  get policy() {
    const value = this.db.prepare('SELECT max_bytes,max_files FROM policy WHERE id=1').get();
    if (!value) throw new Error('報告の容量設定がありません。');
    return validatePolicy({ maxBytes: value.max_bytes, maxFiles: value.max_files });
  }
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createUser(id, name, role) {
    if (!validId(id) || typeof name !== 'string' || !name.trim() || name.length > 100 || !['tester','admin'].includes(role)) throw new BugError(400, '利用者の設定を確認してください。');
    this.db.prepare('INSERT INTO users VALUES(?,?,?)').run(id, name.trim(), role);
    return { id, name: name.trim(), role };
  }
  sharedActor() {
    const id='local-shared';
    const user=this.db.prepare('SELECT * FROM users WHERE id=?').get(id) || this.createUser(id,'共通の利用者','admin');
    if(user.role!=='admin')throw new Error('共通の利用者の設定を確認してください。');
    return {...user,shared:true};
  }
  issueKey(userId) {
    if (!this.db.prepare('SELECT id FROM users WHERE id=?').get(userId)) throw new BugError(404, '利用者が見つかりません。');
    const secret = 'br_' + randomBytes(32).toString('hex');
    const id = randomUUID();
    this.db.prepare('INSERT INTO api_keys(id,user_id,hash) VALUES(?,?,?)').run(id, userId, digest(secret));
    return { id, secret };
  }
  revokeKey(id) {
    const result = this.db.prepare('UPDATE api_keys SET active=0 WHERE id=?').run(id);
    if (!result.changes) throw new BugError(404, 'キーが見つかりません。');
  }
  actorForKey(secret) {
    if (typeof secret !== 'string' || secret.length > 200) return null;
    return this.db.prepare('SELECT users.*,api_keys.id AS keyId FROM api_keys JOIN users ON users.id=api_keys.user_id WHERE hash=? AND active=1').get(digest(secret)) || null;
  }
  startSession(secret) {
    const actor = this.actorForKey(secret);
    if (!actor) throw new BugError(401, 'APIキーを確認してください。');
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), actor.keyId, Date.now() + 86400000);
    return { token, actor };
  }
  actorForSession(token) {
    if (typeof token !== 'string' || token.length > 200) return null;
    return this.db.prepare(`SELECT users.*,api_keys.id AS keyId FROM sessions JOIN api_keys ON api_keys.id=sessions.key_id
      JOIN users ON users.id=api_keys.user_id WHERE sessions.hash=? AND sessions.expires_at>? AND api_keys.active=1`).get(digest(token), Date.now()) || null;
  }
  endSession(token) { if (token) this.db.prepare('DELETE FROM sessions WHERE hash=?').run(digest(token)); }
  assertActive(actor) {
    if(actor.shared && actor.id===this.sharedActor().id && actor.role==='admin')return;
    const key=this.db.prepare('SELECT user_id,active FROM api_keys WHERE id=?').get(actor.keyId);
    if (!key?.active || key.user_id !== actor.id) throw new BugError(401,'APIキーが取り消されています。');
  }
  reportRow(actor, id, {ownOnly=true}={}) {
    // 旧版で受け付けたNUL以降はSQLiteのTEXT取得で欠落するため、該当する本文だけバイト列で読む。
    const report = this.db.prepare('SELECT *, CASE WHEN instr(body,char(0)) THEN CAST(body AS BLOB) END AS raw_body FROM reports WHERE id=?').get(id);
    if (!report || (ownOnly && actor.role !== 'admin' && report.reporter_id !== actor.id)) throw new BugError(404, '報告が見つかりません。');
    if(report.raw_body)report.body=Buffer.from(report.raw_body).toString('utf8');
    delete report.raw_body;
    return report;
  }
  registration(id) {
    const value=this.db.prepare('SELECT * FROM registration_queue WHERE report_id=?').get(id);
    return {state:value.state,repository:value.repository,number:value.issue_number,url:value.issue_url,error:value.error,retryAt:value.retry_at,revision:value.revision,
      tags:{state:value.label_state,labels:value.labels?JSON.parse(value.labels):[],fetchedAt:value.labels_at,error:value.labels_error,missing:value.category_miss?JSON.parse(value.category_miss):[]},
      checkedAt:value.checked_at,candidates:value.candidates?JSON.parse(value.candidates):null,
      holdUntil:value.state==='unknown'&&value.attempted_at!==null?value.attempted_at+creationSettleMs:null};
  }
  // 登録前のカテゴリ（GitHubのタグのid）。idの小さい順に返す。
  categoryIdsOf(id) {
    return this.db.prepare('SELECT label_id FROM report_categories WHERE report_id=? ORDER BY label_id').all(id).map(row => row.label_id);
  }
  summary(row,actor,categories=this.categoryIdsOf(row.id)) {
    const totals = this.db.prepare("SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM attachments WHERE report_id=? AND state<>'uploading'").get(row.id);
    const person = this.db.prepare('SELECT name FROM users WHERE id=?').get(row.reporter_id);
    const github=this.registration(row.id);
    return { id: row.id, title: row.body.trim().split(/\r?\n/)[0].slice(0,72), status: row.status, targetVersion: row.target_version, developerNote: row.developer_note, ticketState: github.state, github,
      rank: row.rank===undefined?this.currentRank(row.id):row.rank, categories, kind: row.kind, decision: { value: row.decision, note: row.decision_note, at: row.decided_at },
      reportedVersion: row.version, createdAt: row.created_at, updatedAt: row.updated_at, revision: row.revision,
      reporterName: person.name, isOwn: row.reporter_id===actor.id, attachmentCount: totals.count, attachmentBytes: totals.bytes };
  }
  listReports(actor) {
    const rows = this.db.prepare('SELECT *, (SELECT rank FROM report_rank_changes WHERE report_id=reports.id ORDER BY id DESC LIMIT 1) AS rank FROM reports ORDER BY updated_at DESC,id').all();
    // 報告の数だけ問い合わせないよう、カテゴリは1回で読む。
    const categories = new Map();
    for (const item of this.db.prepare('SELECT report_id,label_id FROM report_categories ORDER BY label_id').all()) {
      if (!categories.has(item.report_id)) categories.set(item.report_id,[]);
      categories.get(item.report_id).push(item.label_id);
    }
    return rows.map(row => this.summary(row,actor,categories.get(row.id) ?? []));
  }
  searchReports(query) {
    if (typeof query !== 'string') throw new BugError(400, '検索語を文字列で指定してください。');
    const words = query.split(/\s+/).filter(Boolean); // \s は全角空白を含む
    if (!words.length) throw new BugError(400, '検索語を入力してください。');
    if (query.length > searchLimits.queryLength || words.length > searchLimits.words) throw new BugError(400, `検索語は${searchLimits.queryLength}文字以内、${searchLimits.words}語までです。`);
    const match = words.map(() => 'instr(lower(body),lower(?))>0').join(' AND ');
    return this.db.prepare(`SELECT id FROM reports WHERE ${match} ORDER BY updated_at DESC,id`).all(...words).map(row => row.id);
  }
  pendingUploads(actor) {
    if(actor.shared)return this.db.prepare("SELECT id,name,size,type,hash,state FROM attachments WHERE report_id IS NULL AND state='ready' ORDER BY created_at,id").all();
    if (actor.role !== 'tester') return [];
    return this.db.prepare("SELECT id,name,size,type,hash,state FROM attachments WHERE owner_id=? AND report_id IS NULL AND state='ready' ORDER BY created_at,id").all(actor.id);
  }
  getReport(actor, id) {
    const row = this.reportRow(actor,id,{ownOnly:false});
    const attachments = this.db.prepare("SELECT id,name,size,type,hash,state,created_at FROM attachments WHERE report_id=? AND state<>'uploading' ORDER BY created_at,id").all(id);
    const history=this.db.prepare('SELECT report_events.*,users.name AS actor_name FROM report_events JOIN users ON users.id=report_events.actor_id WHERE report_id=? ORDER BY report_events.id').all(id).map(event=>({
      id:event.id,kind:event.kind,fromStatus:event.from_status,toStatus:event.to_status,targetVersion:event.target_version,
      version:event.version,result:event.result,matchesTarget:event.matches_target===null?null:Boolean(event.matches_target),note:event.note,at:event.created_at,actorName:event.actor_name
    }));
    const bodyChangeCount=this.db.prepare('SELECT count(*) AS count FROM report_body_changes WHERE report_id=?').get(id).count;
    return { ...this.summary(row,actor), bodyChangeCount, ...(isTestResultKey(row.request_id)?{fromTest:true}:{}), body: row.body, attachments: attachments.map(item => ({ ...item, addedAt: item.created_at })),history,confirmations:history.filter(event=>event.kind==='confirmation') };
  }
  // 変更時に直前の本文だけを退避する。最初の変更前が受付原文で、既存報告の移行時に複製は不要。
  bodyHistory(actor,id) {
    const row=this.reportRow(actor,id,{ownOnly:false});
    const changes=this.db.prepare(
      'SELECT mode,name,created_at AS at,previous_body FROM report_body_changes WHERE report_id=? ORDER BY id'
    ).all(id);
    const original={mode:'initial',name:this.db.prepare('SELECT name FROM users WHERE id=?').get(row.reporter_id).name,
      at:row.created_at,body:changes[0]?.previous_body??row.body};
    return [original,...changes.map(({mode,name,at},index)=>({
      mode,name,at,body:changes[index+1]?.previous_body??row.body
    }))];
  }

  currentRank(id) {
    return this.db.prepare('SELECT rank FROM report_rank_changes WHERE report_id=? ORDER BY id DESC LIMIT 1').get(id)?.rank??null;
  }
  rankHistory(actor,id) {
    const {revision}=this.reportRow(actor,id,{ownOnly:false});
    const history=this.db.prepare('SELECT name,created_at AS at,previous_rank AS previousRank,rank FROM report_rank_changes WHERE report_id=? ORDER BY id DESC').all(id);
    return {revision,rank:history[0]?.rank??null,history};
  }
  changeRank(actor,id,input) {
    const {rank,name,requestId,revision}=input??{};
    if(!['A','B','C',null].includes(rank)||!validId(requestId)||!Number.isSafeInteger(revision)||revision<1)
      throw new BugError(400,'ランク、受付キー、更新番号を確認してください。');
    if(typeof name!=='string'||!name.trim()||name.length>100||/[\r\n\0]/.test(name)||!name.isWellFormed())
      throw new BugError(400,'名前を1行、100文字以内で入力してください。');
    const hash=digest(JSON.stringify([rank,name,revision]));
    return this.transaction(()=>{
      this.assertActive(actor);
      const row=this.reportRow(actor,id);
      const saved=this.db.prepare('SELECT request_hash FROM report_rank_changes WHERE report_id=? AND actor_id=? AND request_id=?')
        .get(id,actor.id,requestId);
      if(saved) {
        if(saved.request_hash!==hash)throw new BugError(409,'同じ受付キーで別の変更は保存できません。');
        return this.getReport(actor,id);
      }
      if(row.revision!==revision)throw new BugError(409,'別の画面で報告が更新されました。');
      const previous=this.currentRank(id);
      if(previous===rank)throw new BugError(400,'ランクに変更がありません。');
      const at=now();
      this.db.prepare('INSERT INTO report_rank_changes(report_id,actor_id,request_id,request_hash,name,created_at,previous_rank,rank) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,actor.id,requestId,hash,name.trim(),at,previous,rank);
      this.db.prepare('UPDATE reports SET updated_at=?,revision=revision+1 WHERE id=?').run(at,id);
      return this.getReport(actor,id);
    });
  }
  changeBody(actor,id,input) {
    const {mode,name,text,revision,requestId}=input??{};
    if(!['edit','append'].includes(mode)||!Number.isSafeInteger(revision)||revision<1||!validId(requestId))
      throw new BugError(400,'操作、更新番号、受付キーを確認してください。');
    if(typeof name!=='string'||!name.trim()||name.length>100||/[\r\n\0]/.test(name)||!name.isWellFormed())
      throw new BugError(400,'名前を1行、100文字以内で入力してください。');
    if(typeof text!=='string'||!text.trim()||text.includes('\0')||!text.isWellFormed())
      throw new BugError(400,mode==='append'?'追記する内容を入力してください。':'報告文を入力してください。');
    const hash=digest(JSON.stringify([mode,name,text,revision]));
    return this.transaction(()=>{
      this.assertActive(actor);
      const row=this.reportRow(actor,id);
      // 名前は自己申告。再送の照合には名前を利用者IDとして使わない。
      const previous=this.db.prepare('SELECT request_hash FROM report_body_changes WHERE report_id=? AND actor_id=? AND request_id=?')
        .get(id,actor.id,requestId);
      if(previous) {
        if(previous.request_hash!==hash)throw new BugError(409,'同じ受付キーで別の変更は保存できません。');
        return this.getReport(actor,id);
      }
      if(revision!==row.revision)throw new BugError(409,'別の画面で報告が更新されました。');
      if(row.body.includes('\0'))throw new BugError(400,'元の報告文に制御文字（NUL）が含まれるため、編集・追記できません。');
      const body=mode==='append'?row.body+'\n'+text:text;
      if(body.length>256000)throw new BugError(400,'変更後の報告文を256,000文字以内にしてください。');
      if(row.body===body)throw new BugError(400,'報告文に変更がありません。');
      const at=now();
      this.db.prepare('INSERT INTO report_body_changes(report_id,actor_id,request_id,request_hash,mode,name,created_at,previous_body) VALUES(?,?,?,?,?,?,?,?)')
        .run(id,actor.id,requestId,hash,mode,name.trim(),at,row.body);
      this.db.prepare('UPDATE reports SET body=?,updated_at=?,revision=revision+1 WHERE id=?').run(body,at,id);
      return this.getReport(actor,id);
    });
  }
  createReport(actor, input, {fromTest=false}={}) {
    if (actor.role !== 'tester'&&!actor.shared) throw new BugError(403, '報告を作成できる利用者として操作してください。');
    if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > 256000
        || typeof input.reportedVersion !== 'string' || input.reportedVersion.length > 200 || !(fromTest ? isTestResultKey(input.requestId) : validId(input.requestId))
        || !Array.isArray(input.uploadIds) || input.uploadIds.some(id => typeof id !== 'string')
        || new Set(input.uploadIds).size !== input.uploadIds.length) throw new BugError(400, '報告文と添付を確認してください。');
    const categories = normalizeCategories(input.categories), kind = input.kind === undefined ? 'bug' : input.kind;
    if (!reportKinds.includes(kind)) throw new BugError(400, '種別を確認してください。');
    // カテゴリと種別を指定しない要求（種別は不具合のとき）は、それらを足す前の版と同じ値にする。更新前の要求の再送が、別の報告にならないようにする。
    const fingerprint = digest(JSON.stringify([input.body,input.reportedVersion,input.uploadIds,...(categories.length ? [{categories}] : []),...(kind !== 'bug' ? [{kind}] : [])]));
    return this.transaction(() => {
      this.assertActive(actor);
      const previous = this.db.prepare('SELECT * FROM reports WHERE reporter_id=? AND request_id=?').get(actor.id,input.requestId);
      if (previous) {
        if (previous.request_hash !== fingerprint) throw new BugError(409, '同じ受付キーで別の報告は送れません。');
        return this.getReport(actor,previous.id);
      }
      if(input.body.includes('\0'))throw new BugError(400,'報告文から制御文字（NUL）を取り除いてください。');
      this.assertSelectable(categories);
      const files = input.uploadIds.map(id => this.db.prepare('SELECT * FROM attachments WHERE id=?').get(id));
      if (files.some(item => !item || (!actor.shared && item.owner_id !== actor.id) || item.report_id || item.state !== 'ready' || !existsSync(this.filePath(item.id)))) throw new BugError(409, '添付の保存完了を確認してください。');
      this.checkBudget(files.length,files.reduce((sum,item) => sum + item.size,0));
      const id = randomUUID(), at = now();
      this.db.prepare('INSERT INTO reports(id,reporter_id,request_id,request_hash,body,version,created_at,updated_at,kind) VALUES(?,?,?,?,?,?,?,?,?)').run(id,actor.id,input.requestId,fingerprint,input.body,input.reportedVersion,at,at,kind);
      for (const file of files) this.db.prepare('UPDATE attachments SET report_id=? WHERE id=?').run(id,file.id);
      this.db.prepare('INSERT INTO registration_queue(report_id,repository) VALUES(?,?)').run(id,this.githubRepository||null);
      for (const labelId of categories) this.db.prepare('INSERT INTO report_categories(report_id,label_id) VALUES(?,?)').run(id,labelId);
      return this.getReport(actor,id);
    });
  }
  // 選べるのは、「カテゴリの設定」でメインかサブを割り当てたタグだけ。
  assertSelectable(ids) {
    if (!ids.length) return;
    const selectable = new Set(this.tagRoles().tags.filter(tag => tag.role === 'main' || tag.role === 'sub').map(tag => tag.id));
    if (ids.some(id => !selectable.has(id))) throw new BugError(400, 'カテゴリに選べないタグが含まれています。「カテゴリの設定」でメインかサブを割り当てたタグを選んでください。');
  }
  // 登録前の報告のカテゴリを置き換える。Issueを作る要求を送る前の状態（登録待ち・登録失敗）だけで変えられる。
  // 作成中・結果未確認は、要求がすでに送られたか、送られた可能性があり、登録後はGitHubのタグが元になる。
  setCategories(actor,id,input) {
    if (!Array.isArray(input?.categories) || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new BugError(400,'カテゴリと更新番号を指定してください。');
    const categories = normalizeCategories(input.categories);
    return this.transaction(() => {
      this.assertActive(actor);
      const row = this.reportRow(actor,id), state = this.db.prepare('SELECT state FROM registration_queue WHERE report_id=?').get(id).state;
      if (state === 'registered') throw new BugError(409,'登録後のカテゴリは、GitHubのタグで付けてください。');
      if (state !== 'pending' && state !== 'failed') throw new BugError(409,'GitHubへ登録している最中は、カテゴリを変えられません。');
      const current = this.categoryIdsOf(id);
      if (categories.length === current.length && categories.every((labelId,index) => labelId === current[index])) return this.getReport(actor,id);
      if (row.revision !== input.revision) throw new BugError(409,'報告が更新されています。「更新」で最新の状況を確認してください。');
      this.assertSelectable(categories);
      this.db.prepare('DELETE FROM report_categories WHERE report_id=?').run(id);
      for (const labelId of categories) this.db.prepare('INSERT INTO report_categories(report_id,label_id) VALUES(?,?)').run(id,labelId);
      this.db.prepare('UPDATE reports SET updated_at=?,revision=revision+1 WHERE id=?').run(now(),id);
      return this.getReport(actor,id);
    });
  }
  // 種別を変える。ツールの中だけで持つため、登録の状態によらず、いつでも変えられ、GitHubへは何も書かない。
  setKind(actor,id,input) {
    if (!reportKinds.includes(input?.kind) || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new BugError(400,'種別と更新番号を指定してください。');
    return this.transaction(() => {
      this.assertActive(actor);
      const row = this.reportRow(actor,id);
      if (row.kind === input.kind) return this.getReport(actor,id);
      if (row.revision !== input.revision) throw new BugError(409,'報告が更新されています。「更新」で最新の状況を確認してください。');
      this.db.prepare('UPDATE reports SET kind=?,updated_at=?,revision=revision+1 WHERE id=?').run(input.kind,now(),id);
      return this.getReport(actor,id);
    });
  }
  // 要望の判定を残す。要望だけに置き、ツールの中だけで持つ。未判定へ戻すと、理由と日付を消す。変えていないときは、更新番号も日付も変えない。
  setDecision(actor,id,input) {
    const note = input?.note === undefined ? '' : input.note;
    if (!requestDecisions.includes(input?.decision) || typeof note !== 'string' || !Number.isSafeInteger(input.revision) || input.revision < 1) throw new BugError(400,'判定と更新番号を指定してください。');
    if (note.length > maxDecisionNote) throw new BugError(400,'理由は'+maxDecisionNote+'文字以内にしてください。');
    return this.transaction(() => {
      this.assertActive(actor);
      const row = this.reportRow(actor,id);
      if (row.kind !== 'request') throw new BugError(400,'判定は、要望だけに残せます。');
      const text = input.decision === 'undecided' ? '' : note.trim();
      if (row.decision === input.decision && row.decision_note === text) return this.getReport(actor,id);
      if (row.revision !== input.revision) throw new BugError(409,'報告が更新されています。「更新」で最新の状況を確認してください。');
      const at = now();
      this.db.prepare('UPDATE reports SET decision=?,decision_note=?,decided_at=?,updated_at=?,revision=revision+1 WHERE id=?')
        .run(input.decision,text,input.decision === 'undecided' ? null : at,at,id);
      return this.getReport(actor,id);
    });
  }
  validateAction(input) {
    if(!Number.isSafeInteger(input?.revision)||input.revision<1||!validId(input.requestId))throw new BugError(400,'更新番号と再送用の受付キーを指定してください。');
  }
  previousEvent(actor,id,input,fingerprint) {
    const event=this.db.prepare('SELECT * FROM report_events WHERE report_id=? AND actor_id=? AND request_id=?').get(id,actor.id,input.requestId);
    if(event&&event.request_hash!==fingerprint)throw new BugError(409,'同じ受付キーで別の更新は送れません。');
    return event;
  }
  updateStatus(actor,id,input) {
    if(actor.role!=='admin')throw new BugError(403,'対応状況は管理者だけが更新できます。');
    this.validateAction(input);
    if(typeof input.targetVersion!=='string'||input.targetVersion.length>200||typeof input.developerNote!=='string'||input.developerNote.length>4000)throw new BugError(400,'修正が含まれたバージョンと開発側からの連絡を確認してください。');
    const target=input.targetVersion.trim(),note=input.developerNote.trim();
    const fingerprint=digest(JSON.stringify(['status',input.revision,target,note]));
    return this.transaction(()=>{
      this.assertActive(actor);const row=this.reportRow(actor,id);
      if(this.previousEvent(actor,id,input,fingerprint))return this.getReport(actor,id);
      if(row.revision!==input.revision)throw new BugError(409,'報告が更新されています。「更新」で最新の状況を確認してください。');
      const next={received:'working',working:'fixed',fixed:'checking'}[row.status];
      if(!next)throw new BugError(409,'テスターからの確認結果を待ってください。');
      if(next==='checking'&&!target)throw new BugError(400,'修正が含まれたバージョンを入力してください。');
      const at=now();
      this.db.prepare('UPDATE reports SET status=?,target_version=?,developer_note=?,updated_at=?,revision=revision+1 WHERE id=?').run(next,target,note,at,id);
      this.db.prepare('INSERT INTO report_events(report_id,actor_id,kind,from_status,to_status,target_version,note,created_at,request_id,request_hash) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,actor.id,'status',row.status,next,target,note,at,input.requestId,fingerprint);
      return this.getReport(actor,id);
    });
  }
  recordConfirmation(actor,id,input) {
    if(actor.role!=='tester'&&!actor.shared)throw new BugError(403,'確認結果を送信できる利用者として操作してください。');
    this.validateAction(input);
    if(typeof input.version!=='string'||!input.version.trim()||input.version.length>200||!['resolved','unresolved'].includes(input.result)||typeof input.note!=='string'||input.note.length>4000)throw new BugError(400,'確認したバージョンと結果を入力してください。');
    const version=input.version.trim(),note=input.note.trim();
    const fingerprint=digest(JSON.stringify(['confirmation',input.revision,version,input.result,note]));
    return this.transaction(()=>{
      this.assertActive(actor);const row=this.reportRow(actor,id);
      const previous=this.previousEvent(actor,id,input,fingerprint);
      if(previous)return {report:this.getReport(actor,id),matchesTarget:Boolean(previous.matches_target),confirmationId:previous.id};
      if(row.revision!==input.revision)throw new BugError(409,'報告が更新されています。「更新」で最新の対応状況を確認してください。');
      if(row.status!=='checking')throw new BugError(409,'修正版の確認を依頼されている報告で送信してください。');
      const matches=version===row.target_version,next=input.result==='resolved'?'complete':'working',at=now();
      this.db.prepare('UPDATE reports SET status=?,updated_at=?,revision=revision+1 WHERE id=?').run(next,at,id);
      const result=this.db.prepare('INSERT INTO report_events(report_id,actor_id,kind,from_status,to_status,target_version,version,result,matches_target,note,created_at,request_id,request_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,actor.id,'confirmation',row.status,next,row.target_version,version,input.result,Number(matches),note,at,input.requestId,fingerprint);
      return {report:this.getReport(actor,id),matchesTarget:matches,confirmationId:Number(result.lastInsertRowid)};
    });
  }
  checkBudget(count,bytes) {
    const policy = this.policy;
    if (count > policy.maxFiles || bytes > policy.maxBytes) throw new BugError(413, '再現データが容量または件数の上限を超えています。');
  }
  reserveAttachment(actor, reportId, file) {
    if (actor.role !== 'tester'&&!actor.shared) throw new BugError(403, '再現データを追加できる利用者として操作してください。');
    if (typeof file.name !== 'string' || !file.name || file.name.length > 240 || /[\x00-\x1f/\\]/.test(file.name)
        || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.type !== 'string' || file.type.length > 160
        || /[\x00-\x1f]/.test(file.type)) throw new BugError(400, 'ファイルの情報を確認してください。');
    return this.transaction(() => {
      this.assertActive(actor);
      if (reportId) this.reportRow(actor,reportId);
      const totals = reportId
        ? this.db.prepare('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM attachments WHERE report_id=?').get(reportId)
        : actor.shared ? this.db.prepare('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM attachments WHERE report_id IS NULL').get()
        : this.db.prepare('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM attachments WHERE owner_id=? AND report_id IS NULL').get(actor.id);
      this.checkBudget(totals.count + 1,totals.bytes + file.size);
      const id = randomUUID();
      this.db.prepare("INSERT INTO attachments(id,report_id,owner_id,name,size,type,state,created_at) VALUES(?,?,?,?,?,?,'uploading',?)").run(id,reportId,actor.id,file.name,file.size,file.type,now());
      return { id,...file };
    });
  }
  finishAttachment(id,hash,actor) {
    return this.transaction(() => {
      if (actor) this.assertActive(actor);
      const row = this.db.prepare("SELECT * FROM attachments WHERE id=? AND state='uploading'").get(id);
      if (!row) throw new BugError(409, '添付の保存状態を確認できません。');
      this.db.prepare("UPDATE attachments SET state='ready',hash=? WHERE id=?").run(hash,id);
      if (row.report_id) this.db.prepare('UPDATE reports SET updated_at=?,revision=revision+1 WHERE id=?').run(now(),row.report_id);
      return { id,name:row.name,size:row.size,type:row.type,hash,state:'ready' };
    });
  }
  discardIncomplete(id) { this.db.prepare("DELETE FROM attachments WHERE id=? AND state='uploading'").run(id); }
  filePath(id, partial = false) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error('ファイルIDが不正です。');
    return path.join(this.filesDir,id + (partial ? '.part' : ''));
  }
  attachment(actor,reportId,id) {
    this.reportRow(actor,reportId,{ownOnly:false});
    const item = this.db.prepare("SELECT * FROM attachments WHERE id=? AND report_id=? AND state='ready'").get(id,reportId);
    if (!item) throw new BugError(404, '再現データが見つかりません。');
    return item;
  }
  // GitHubから読めるのは報告用のIssueだけで、repositoryのタグ一覧は読めない。そのため、タグの一覧は取得済みの報告に付いているタグから作る。
  tagRoles() {
    const assigned = new Map(this.db.prepare('SELECT label_id,role FROM tag_roles').all().map(row => [row.label_id,row.role]));
    const found = new Map();
    // 取得の時期が違う報告に同じタグがあるときは、新しい取得の名前と色を使う。
    for (const row of this.db.prepare('SELECT labels FROM registration_queue WHERE labels IS NOT NULL ORDER BY labels_at').all())
      for (const label of JSON.parse(row.labels)) found.set(label.id,{ id: label.id, name: label.name, color: label.color, role: assigned.get(label.id) ?? null });
    const tags = [...found.values()].sort((a,b) => a.name.localeCompare(b.name,'ja') || a.id - b.id);
    return { tags, newCount: tags.filter(tag => tag.role === null).length };
  }
  setTagRoles(actor, input) {
    const roles = input?.roles;
    if (!Array.isArray(roles) || !roles.length || roles.length > 1000
        || roles.some(item => !Number.isSafeInteger(item?.id) || item.id < 1 || !tagRoleNames.includes(item.role))
        || new Set(roles.map(item => item.id)).size !== roles.length) throw new BugError(400, 'タグと役割を確認してください。');
    return this.transaction(() => {
      this.assertActive(actor);
      const upsert = this.db.prepare('INSERT INTO tag_roles(label_id,role) VALUES(?,?) ON CONFLICT(label_id) DO UPDATE SET role=excluded.role');
      for (const item of roles) upsert.run(item.id,item.role);
      return this.tagRoles();
    });
  }
}
