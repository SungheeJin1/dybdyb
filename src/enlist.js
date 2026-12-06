// '도장판 목록'(enlist): 지정한 학생(ENLIST_NAMES)의 제출을 검토 상태와 상관없이 모아
// 암호화 파일로 내보냅니다. GitHub Actions가 이 파일을 enlist-data 브랜치에 올리고,
// 하루 한 번 Claude 예약 작업이 읽어 면접 연습 도장판에 새 줄로 넣습니다.
// 저장소가 공개이므로 파일은 ENLIST_KEY로 암호화하고, 학생 이름은 넣지 않습니다.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { matchesTarget, submissionKey, toDate } from './match.js';
import { decryptState, encryptState } from './state.js';

export function selectEnlist(submissions, names) {
  if (!names?.length) return [];
  return (Array.isArray(submissions) ? submissions : [])
    .filter((s) => s && typeof s === 'object' && !s.deletedAt)
    .filter((s) => matchesTarget(s, names));
}

// 도장판 문제 칸에 쓸 이름. 앞에 붙은 학생 이름을 떼고 ' - '를 ' · '로 바꿉니다.
// 예: '김이준 자소서 기반 개별 질문 16 - 운동…' → '자소서 개별 16 · 운동…'
export function boardTitle(title, names = []) {
  let t = String(title ?? '').trim();
  for (const n of names) {
    const raw = String(n).trim();
    if (raw && t.startsWith(raw)) t = t.slice(raw.length).trim();
  }
  t = t.replace(/자소서\s*기반\s*개별\s*질문/, '자소서 개별');
  t = t.replace(/^(자소서 개별|학교생활)\s+(\d)(?!\d)/, '$1 0$2');
  t = t.replace(/\s+-\s+/, ' · ');
  return t || '(과제명 없음)';
}

export function toEnlistItems(subs, names = []) {
  return subs
    .map((s) => ({
      key: submissionKey(s),
      title: boardTitle(s.title, names),
      attemptNo: s.attemptNo ?? null,
      submittedAt: toDate(s.submittedAt)?.toISOString() ?? null,
    }))
    .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)) || a.key.localeCompare(b.key));
}

// 내용이 같으면 쓰지 않습니다(10분마다 같은 파일을 올리지 않도록). 바뀌었으면 true.
export async function writeEnlist(path, secret, items) {
  const payload = { version: 1, items };
  try {
    const old = decryptState(await readFile(path), secret);
    if (JSON.stringify(old.items) === JSON.stringify(items)) return false;
  } catch {}
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, encryptState(payload, secret));
  await rename(`${path}.tmp`, path);
  return true;
}

export async function readEnlist(path, secret) {
  const data = decryptState(await readFile(path), secret);
  return Array.isArray(data.items) ? data.items : [];
}

// 한국 시간 기준 'M/D' (도장판 날짜 칸)
export function koreanDateLabel(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

// 도장판 rows 컬렉션에 넣을 문서. 같은 제출은 항상 같은 doc_id라 여러 번 넣어도 한 줄입니다.
export function toBoardRows(items, sinceIso) {
  const since = sinceIso ? Date.parse(sinceIso) : 0;
  return items
    .filter((it) => it.submittedAt && Date.parse(it.submittedAt) > since)
    .map((it) => {
      const id = `s-${createHash('sha256').update(it.key).digest('hex').slice(0, 20)}`;
      return {
        doc_id: id,
        data: {
          date: koreanDateLabel(it.submittedAt),
          q: it.title,
          round: it.attemptNo ? `${it.attemptNo}차` : '',
          order: Date.parse(it.submittedAt),
          stampId: id,
          submittedAt: it.submittedAt,
          source: 'auto',
        },
      };
    });
}
