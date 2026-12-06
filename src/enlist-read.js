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
const items = await readEnlist(path, key);
console.log(JSON.stringify(toBoardRows(items, since), null, 1));
