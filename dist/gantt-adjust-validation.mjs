import { dateDay, nextWeekday, startCoordinate, endCoordinate, decimalMath } from './milestone-schedule-math.mjs';

// One point per weekday, with ranges located at fractions of a working day.
// Capacity already excludes leave. Compare it to the calendar, never subtract it here.
export function memberProblem(p) {
  const from=dateDay(p.from), through=dateDay(p.through);
  if(from!==null && through!==null && from>through)return '終了を開始以降にしてください。';
  const slots=p.blocked??[];
  const math=decimalMath([p.capacity,p.assigned,...slots.flatMap(s=>[s.start.fraction,s.finish.fraction])]);
  const {unit,exact}=math;
  const origin=from??0;
  const processed=[];
  let assigned=0n, leave=0n;
  for(const [i,s] of slots.entries()) {
    const label='区間'+(i+1)+'　';
    const begin=dateDay(s.start.date), end=dateDay(s.finish.date);
    if(begin===null || end===null)return label+'初日と最終日を入力してください。';
    if(nextWeekday(begin)!==begin || nextWeekday(end)!==end)return label+'初日と最終日は平日にしてください。';
    if(from===null || through===null || begin<from || end>through)return label+'稼働期間内にしてください。';
    const a=s.start.fraction,b=s.finish.fraction;
    if(![a,b].every(n=>Number.isFinite(n)&&n>=0&&n<=1))return label+'日内比率は0〜1で指定してください。';
    const start=BigInt(startCoordinate(origin,begin))*unit+exact(a);
    const finish=BigInt(startCoordinate(origin,end))*unit+exact(b);
    if(finish<=start)return label+'終了を開始より後にしてください。';
    const other=processed.findIndex(span=>span.start<finish && span.finish>start);
    if(other>=0)return label+'区間'+(other+1)+'と重なっています。';
    processed.push({start,finish});
    if(s.kind==='leave')leave+=finish-start;
    else assigned+=finish-start;
  }
  if(p.blocked && p.assigned!=null && exact(p.assigned)!==assigned)
    return '既存割当ptと区間の合計（'+math.number(assigned)+'pt）を合わせてください。';
  if(from!==null && through!==null && p.capacity!=null) {
    const days=BigInt(endCoordinate(origin,through)-startCoordinate(origin,from))*unit-leave;
    if(exact(p.capacity)>days)return '引受可能ptが休暇を除く平日数（'+math.number(days)+'日）を超えています。';
  }
  if(p.capacity!=null && p.assigned!=null && p.assigned>p.capacity)return '既存割当ptが引受可能ptを超えています。';
  return '';
}

export const sourceOf = task=>({start:task.startDate,order:task.order,role:task.role,owner:task.owner});

export function revisedFields(task,saved) {
  if(!saved)return ['作業追加'];
  const source=sourceOf(task);
  const labels={start:'開始可能日',order:'計画順',role:'役割',owner:'担当'};
  return Object.keys(labels).filter(key=>!saved.source || saved.source[key]!==source[key]).map(key=>labels[key]);
}

export function reviewReason(seed,settings) {
  if(!settings)return '';
  if(!settings.asOf)return '旧形式の試算条件です。現在の作業と照合してください。';
  if(settings.asOf!==seed.baseDate)return '基準日が'+settings.asOf+'から'+seed.baseDate+'に変わりました。残りの稼働期間・余力と区間を確認してください。';
  const records=new Map(settings.tasks.map(t=>[t.key,t]));
  if(seed.tasks.some(t=>!t.done && revisedFields(t,records.get(t.key)).length))
    return '取得した作業が変わりました。作業順・役割・開始可能日と担当を確認してください。';
  for(const person of settings.people) {
    const problem=memberProblem(person);
    if(problem)return person.id+'　'+problem;
  }
  return '';
}
