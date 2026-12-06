import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boardTitle, koreanDateLabel, readEnlist, selectEnlist, toBoardRows, toEnlistItems, writeEnlist } from '../src/enlist.js';

const subs = [
  { _id: 'a', title: '김이준 자소서 기반 개별 질문 6 - 주장과 근거', studentName: '김이준', attemptNo: 2, status: 'COMPLETED', submittedAt: '2026-12-05T15:30:00Z' },
  { _id: 'b', title: '공통 2023 [인성]', studentName: '김 이준', attemptNo: 1, status: 'SUBMITTED', revisionRequired: true, submittedAt: '2026-12-04T01:00:00Z' },
  { _id: 'c', title: '다른 학생', studentName: '홍길동', attemptNo: 1, submittedAt: '2026-12-05T01:00:00Z' },
  { _id: 'd', title: '삭제', studentName: '김이준', deletedAt: '2026-12-01T00:00:00Z' },
];

test('도장판 목록: 이름만 맞으면 상태와 상관없이, 삭제·다른 학생 제외', () => {
  assert.deepEqual(selectEnlist(subs, ['김이준']).map((s) => s._id), ['a', 'b']);
  assert.deepEqual(selectEnlist(subs, []), []);
});

test('도장판 문제 이름 정리', () => {
  assert.equal(boardTitle('김이준 자소서 기반 개별 질문 6 - 주장과 근거', ['김이준']), '자소서 개별 06 · 주장과 근거');
  assert.equal(boardTitle('공통 2023 [인성]', ['김이준']), '공통 2023 [인성]');
  assert.equal(boardTitle('학교생활 14 - 존경하는 인물'), '학교생활 14 · 존경하는 인물');
  assert.equal(boardTitle(''), '(과제명 없음)');
});

test('한국 시간 날짜, since 이후만, 같은 제출은 같은 doc_id', () => {
  assert.equal(koreanDateLabel('2026-12-05T15:30:00Z'), '12/6');
  const items = toEnlistItems(selectEnlist(subs, ['김이준']), ['김이준']);
  assert.deepEqual(items.map((i) => i.title), ['공통 2023 [인성]', '자소서 개별 06 · 주장과 근거']);
  const rows = toBoardRows(items, '2026-12-05T00:00:00Z');
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0].data, order: 0 }, { date: '12/6', q: '자소서 개별 06 · 주장과 근거', round: '2차', order: 0, stampId: rows[0].doc_id, submittedAt: '2026-12-05T15:30:00.000Z', source: 'auto' });
  assert.equal(toBoardRows(items)[1].doc_id, rows[0].doc_id);
  assert.match(rows[0].doc_id, /^s-[0-9a-f]{20}$/);
});

test('암호화 파일: 내용이 같으면 다시 쓰지 않고, 키 없이는 못 읽음', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'enlist-'));
  const path = join(dir, 'e.bin');
  const items = toEnlistItems(selectEnlist(subs, ['김이준']), ['김이준']);
  assert.equal(await writeEnlist(path, 'k', items), true);
  const first = await readFile(path);
  assert.equal(await writeEnlist(path, 'k', items), false);
  assert.deepEqual(await readFile(path), first);
  assert.ok(!first.toString('utf8').includes('주장'));
  assert.deepEqual(await readEnlist(path, 'k'), items);
  await assert.rejects(readEnlist(path, 'wrong'));
  assert.equal(await writeEnlist(path, 'k', items.slice(1)), true);
});
