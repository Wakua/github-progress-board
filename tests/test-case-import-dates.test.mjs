import assert from 'node:assert/strict';
import { test } from 'node:test';
import { excelIsoText, excelSerialText } from '../dist/testing/case-import-dates.mjs';

const format = id => ({id});
const custom = code => ({id:164,custom:code});

test('[CI-07-1][CI-07-2][CI-07-5][CI-07-6] the two Excel epochs give the same calendar date and differ at their beginning',()=>{
  for (const [serial, date1904] of [['40729',false],['39267',true]]) {
    assert.equal(excelSerialText(serial,format(14),date1904),'2011-07-05');
    assert.equal(excelSerialText(serial+'.5',format(22),date1904),'2011-07-05 12:00:00');
  }
  assert.equal(excelSerialText('0',format(14),true),'1904-01-01');
  assert.equal(excelSerialText('1',format(14),false),'1900-01-01');
  assert.equal(excelSerialText('59',format(14),false),'1900-02-28');
  assert.equal(excelSerialText('61',format(14),false),'1900-03-01');
  assert.equal(excelSerialText('2958465',format(14),false),'9999-12-31');
});

test('[CI-08-5] invalid Excel dates keep the original text',()=>{
  for (const raw of ['0','59.999999999','60','60.5','-1','NaN','1e100','2958466','0x31','']) {
    assert.equal(excelSerialText(raw,format(22),false),raw);
  }
  assert.equal(excelSerialText('40729',format(14),null),'40729');
});

test('[CI-07-3][CI-07-4] time and date-time formats keep values outside the two Excel serial ranges',()=>{
  for (const [date1904,lastDay] of [[false,2958465],[true,2957003]]) {
    assert.equal(excelSerialText('0',format(21),date1904),'00:00:00');
    assert.equal(excelSerialText('0.5',format(21),date1904),'12:00:00');
    assert.equal(excelSerialText(lastDay+'.5',format(21),date1904),'12:00:00');
    assert.equal(excelSerialText(lastDay+'.5',format(22),date1904),'9999-12-31 12:00:00');
    const firstOutOfRange=String(lastDay+1);
    for (const raw of [firstOutOfRange,firstOutOfRange+'.5','1e100']) {
      assert.equal(excelSerialText(raw,format(21),date1904),raw);
      assert.equal(excelSerialText(raw,format(22),date1904),raw);
    }
  }
});

test('[CI-08-1][CI-08-2][CI-08-3] number formats distinguish date, clock, elapsed time, and ordinary numeric values',()=>{
  for (const [raw,style,expected] of [
    ['0.5',format(32),'12:00:00'],
    ['0.5',custom('hh:mm:ss AM/PM'),'12:00:00'],
    ['40729',custom('[$-0411]ggge"年"m"月"d"日"'),'2011-07-05'],
    ['40729.5',custom('yyyy-mm-dd"T"hh:mm:ss'),'2011-07-05 12:00:00'],
    ['40729',custom('m"月";General;General'),'2011-07-05'],
    ['0',custom('yyyy-mm-dd;General;"0;0"'),'0'],
    ['0.53125',custom('mm:ss.000'),'12:45:00'],
    ['1.5',format(46),'1.5'],
    ['1.5',custom('[h]:mm:ss'),'1.5'],
    ['1234',format(0),'1234'],
    ['12.50',format(2),'12.50'],
    ['0.125',format(9),'0.125'],
    ['0.125',custom('0.0%" h; d"'),'0.125'],
    ['123',custom('0.00E+00'),'123'],
    ['12.50',custom('[>=1]0.00;yyyy-mm-dd'),'12.50'],
    ['40729',format(52),'40729'],
    ['40729',format(200),'40729']
  ]) {
    assert.equal(excelSerialText(raw,style,false),expected,raw+' '+(style.custom??style.id));
  }
});

test('native ISO cell values use the same output layout without correcting invalid dates',()=>{
  for (const [raw,expected] of [
    ['2024-02-29','2024-02-29'],
    ['2024-02-29T07:08:09.25','2024-02-29 07:08:09.250'],
    ['12:34','12:34:00'],
    ['2026-02-29T01:02:03','2026-02-29T01:02:03'],
    ['2024-02-29T24:00:00','2024-02-29T24:00:00'],
    ['2024-02-29T20:00:00+09:00','2024-02-29T20:00:00+09:00'],
  ]) {
    assert.equal(excelIsoText(raw),expected);
  }
});
