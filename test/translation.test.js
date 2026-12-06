import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { dict } from '../src/ui/strings.js';
import { diagnosis, findingText, technical } from '../src/ui/translation.js';

test('every interface and accessibility translation key exists in all three languages', async () => {
  const html = await readFile(new URL('../src/ui/index.html',import.meta.url),'utf8');
  const app = await readFile(new URL('../src/ui/app.js',import.meta.url),'utf8');
  const keys = [
    ...Array.from(html.matchAll(/data-(?:i|placeholder|empty|aria|title)="([^"]+)"/g),match=>match[1]),
    ...Array.from(app.matchAll(/\bt\('([^']+)'\)/g),match=>match[1]),
  ];
  for (const [language,dictionary] of Object.entries(dict)) {
    for (const key of new Set(keys)) assert.ok(dictionary[key],`${language}: missing ${key}`);
  }
});

test('localizes diagnoses, compatibility explanations and actionable errors', () => {
  const finding = {kind:'dependency-unknown',reason:'Uncertain dependency range'};
  const item = {code:'java-version',cause:'Java failed',solution:'Check the Java version'};
  assert.match(diagnosis(item,'tr')[0],/sınıfı/);
  assert.match(diagnosis(item,'ru')[0],/класс/);
  assert.deepEqual(diagnosis(item,'en'),[item.cause,item.solution]);
  assert.match(findingText(finding,'tr'),/karşılaştırılamadı/);
  assert.match(findingText(finding,'ru'),/сравнить/);
  assert.equal(findingText(finding,'en'),finding.reason);
  assert.match(technical('Select a server folder first','tr'),/klasörü seçin/);
  assert.match(technical('Select a server folder first','ru'),/папку сервера/);
  assert.match(technical('Managed server did not exit; stop it before closing VoxelHelm','tr'), /sunucuyu durdurun/);
  assert.match(technical('Managed server did not exit; stop it before closing VoxelHelm','ru'), /остановите/);
  assert.match(technical('World session.lock is actively locked; stop the other server before starting','tr'), /diğer sunucuyu durdurun/);
  assert.match(technical('World session.lock is actively locked; stop the other server before starting','ru'), /другой сервер/);
  assert.match(technical("ENOENT: no such file or directory, open 'latest.log'",'tr','ENOENT'),/bulunamadı.*latest\.log/);
});
