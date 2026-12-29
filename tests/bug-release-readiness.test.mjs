import test from 'node:test';
import assert from 'node:assert/strict';
import {otherReports,remainingWork,evidenceHref,workKey,selectedScope} from '../dist/bugs/release-readiness.mjs';

const scope={planId:'TP-4',version:'1.1',candidateBuild:'R3',configured:true,revision:2};
const row={planId:'TP-4',caseId:'TC-5',envId:'desk',required:true,reason:'failed',
  href:'/testing/plans.html?plan=TP-4&case=TC-5&env=desk&entry=31',
  latest:{entryId:31},observed:{entryId:32},reportIds:['a','b']};
const response={
  scope,summary:{required:1,passed:0,remaining:1,unknown:0},
  sources:{scope:'complete',results:'complete',reports:'complete'},
  units:[row,{...row,required:false,caseId:'TC-6'}]
};

test('複数報告と必須外の関連があっても、残作業には必須の組だけを一度載せる',()=>{
  const work=remainingWork(scope,response);
  assert.deepEqual(work.rows,[row]);
  assert.notEqual(workKey(scope,row),workKey({...scope,candidateBuild:'R4'},row));
  assert.notEqual(workKey(scope,row),workKey(scope,{...row,envId:'mobile'}));
});

test('関連の取得が不完全なら空の関連を確定扱いしない',()=>{
  for(const reports of ['partial','failed']){
    const work=remainingWork(scope,{...response,units:[{...row,reportIds:[]}],sources:{...response.sources,reports}});
    assert.equal(work.partial,true);
    assert.equal(work.rows.length,1);
  }
});

test('必須未指定と明示した0件を区別する',()=>{
  const unset={...scope,configured:false,candidateBuild:null};
  const empty={...response,units:[],summary:{required:0,passed:0,remaining:0,unknown:0}};
  assert.equal(remainingWork(unset,{...empty,scope:unset,summary:null}),null);
  assert.deepEqual(remainingWork(scope,empty).rows,[]);
});

test('対象変更、結果の欠損、組の重複を残り0件と表示しない',()=>{
  for(const patch of [
    {scope:null},{scope:{...scope,version:'1.2'}},{scope:{...scope,candidateBuild:'R5'}},
    {scope:{...scope,revision:3}},{sources:{...response.sources,results:'partial'}},
    {units:[]},{units:[{...row,href:null}]},
    {units:[row,row],summary:{required:2,passed:0,remaining:2,unknown:0}}
  ])assert.throws(()=>remainingWork(scope,{...response,...patch}));
});

test('対象ビルドの履歴だけを開き、記録がなければ元の組を開く',()=>{
  assert.equal(evidenceHref(row),row.href);
  const base=row.href.split('&entry')[0];
  assert.equal(evidenceHref({...row,latest:null,href:base}),base);
  for(const href of [base+'&entry=32',row.href.replace('desk','mobile'),'https://example.invalid/'])
    assert.equal(evidenceHref({...row,href}),null);
});

test('選んだ計画・対象版・候補ビルドをすべて照合し、表示順が変わっても最新の範囲を使う',()=>{
  const other={...scope,planId:'TP-5'},current={...scope,revision:4};
  const key=JSON.stringify([scope.planId,scope.version,scope.candidateBuild]);
  assert.equal(selectedScope([other,current],key),current);
  for(const stale of [other,{...scope,version:'1.2'},{...scope,candidateBuild:'R4'}])
    assert.equal(selectedScope([stale],key),undefined);
  assert.equal(selectedScope([current],'invalid'),undefined);
});

test('最初に開いたときだけ設定済みの計画を優先し、選択済みの必須未指定も保持する',()=>{
  const unset={...scope,planId:'TP-6',candidateBuild:null,configured:false};
  const choices=[unset,scope];
  assert.equal(selectedScope(choices),scope);
  assert.equal(selectedScope(choices,JSON.stringify(['TP-6',scope.version,null])),unset);
  assert.equal(selectedScope([unset]),unset);
  assert.equal(selectedScope([]),undefined);
});

test('持ち越し候補にできる関連報告は、残る必須の組と共有せず、確認完了でもない報告に限る',()=>{
  const byId=new Map(['a','b','c'].map(id=>[id,{id,rank:'C',status:id==='c'?'complete':'working'}]));
  const extra={...row,required:false,caseId:'TC-6',reportIds:['a','b','b','c']};
  const passed={...row,reason:'passed',caseId:'TC-7',reportIds:['b']};
  const mandatory={...row,reportIds:['a']};
  const work={rows:[mandatory],units:[mandatory,extra,passed],partial:false};
  assert.deepEqual(otherReports({rows:[row],units:[row,extra,passed],partial:false},byId),[]);
  assert.deepEqual(otherReports(work,byId),[{report:byId.get('b'),units:[extra,passed]}]);
  assert.deepEqual(otherReports({...work,partial:true},byId),[]);
});
