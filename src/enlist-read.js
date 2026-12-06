#!/usr/bin/env node
// Claude 예약 작업용: enlist-data 브랜치의 암호화 파일을 풀어 도장판에 넣을 줄을 JSON으로 출력합니다.
//   ENLIST_KEY=... node src/enlist-read.js <enlist.bin 경로> [since(ISO 시각)]
import { readEnlist, toBoardRows } from './enlist.js';

const [path, since] = process.argv.slice(2);
const key = process.env.ENLIST_KEY;
if (!path || !key) {
  console.error('사용법: ENLIST_KEY=... node src/enlist-read.js <enlist.bin> [since]');
  process.exit(2);
}
if (since && Number.isNaN(Date.parse(since))) {
  console.error(`since 값이 올바른 시각이 아닙니다: ${since}`);
  process.exit(2);
}
// since는 고정된 시작 시각입니다(마지막 실행 시각이 아님). 늦게 올라온 제출도 다음 실행에서 들어가고,
// 같은 제출은 doc_id가 같아 중복되지 않습니다.
const items = await readEnlist(path, key);
console.log(JSON.stringify(toBoardRows(items, since), null, 1));
