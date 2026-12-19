export const verdicts = { A: '合格', D: '不合格', E: '実施不可', Z: 'ケース不備' };

export function resultLabel({ decision, state }) {
  if (decision) return decision + '（' + verdicts[decision] + '）';
  return state === 'mixed' ? '合格・スキップ混在' : '未実施';
}

export function tally(cases) {
  const counts = { A: 0, D: 0, E: 0, Z: 0, none: 0 };
  for (const { result } of cases) counts[result.decision || 'none']++;
  return counts;
}

export function matrixLegend(table) {
  return table.fields.some(({ values }) => values.some(({ marks }) => marks.some(mark => mark.startsWith('ー'))))
    ? '「ー」はこのケースで確認しない項目。空欄はその値を選択しないことを示す。'
    : '';
}

export function matrixRows(table) {
  return table.fields.flatMap(({ group, item, values }) => values.map(({ value, marks }) => ({
    group, item: item === '備考' ? '設計時の備考' : item, value,
    marks: marks.map(mark => mark === '○' ? '●' : mark),
  })));
}

function isOptionalGroup(group) {
  return group === 'オプション条件' || group === 'オプション条件（操作）';
}

function selected(field, index) {
  return field.values.flatMap(({ value, marks }) => {
    const mark = marks[index].trim();
    return mark === '○' ? [value] : mark ? [mark] : [];
  }).join('\n');
}

export function comparisonRows(table) {
  const { fields, cases } = table;
  const groups = [
    { label: '条件', rows: [] },
    { label: '期待結果', rows: [] },
    { label: '確認件数', rows: [] },
    { label: 'ケース情報', rows: [] },
  ];
  for (const field of fields) {
    const values = cases.map((_, index) => selected(field, index));
    if (field.group === '期待される結果') {
      const counts = values.map(value => value.match(/^隠す(\d+)・外す(\d+)・残す(\d+)$/u));
      if (field.item === '確認の件数' && counts.every(Boolean)) {
        ['一覧から隠す', '計画から外す', '残す'].forEach((item, index) => {
          groups[2].rows.push({ item, values: counts.map(match => Number(match[index + 1])) });
        });
      } else {
        groups[1].rows.push({ item: field.item, values });
      }
    } else if (field.group === 'ケース情報') {
      if (field.item !== '備考') groups[3].rows.push({ item: field.item, values });
    } else {
      const item = field.item + (isOptionalGroup(field.group) ? '（任意）' : '');
      groups[0].rows.push({ item, values });
    }
  }
  return groups.filter(({ rows }) => rows.length);
}
