#!/usr/bin/env node
// 한 번 실행: 사이트 확인 → 대상 학생의 새 제출이 있으면 푸시(Bark·ntfy) → 상태 저장.
//
//   node src/index.js                 일반 실행
//   node src/index.js --dry-run       푸시를 보내지 않고 건수만 확인(상태도 저장 안 함)
//   node src/index.js --dry-run --verbose   일치한 제출 내용까지 출력(개인 PC에서만 쓰세요)
//   node src/index.js --test-notify   테스트 푸시 한 건만 보냄

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { loadConfig, missingSettings } from './config.js';
import { parseCookies } from './cookies.js';
import { baselineReason, findNew, previousStatuses, selectMatches, statusFilterKey, submissionKey, toDate, STATUS_LABELS, submissionStatus } from './match.js';
import { formatDigest, formatSubmission, sendPush } from './notify.js';
import { LoginError, fetchSubmissions } from './site.js';
import { encryptState, loadState, pruneSeen, saveState } from './state.js';
import { selectEnlist, toEnlistItems, writeEnlist } from './enlist.js';

const args = new Set(process.argv.slice(2));
const log = {
  info: (...a) => console.log(new Date().toISOString(), ...a),
  warn: (...a) => console.warn(new Date().toISOString(), '[경고]', ...a),
  error: (...a) => console.error(new Date().toISOString(), '[오류]', ...a),
};

// 새 제출이 이 개수를 넘으면 한 알림으로 묶습니다. 폰이 꺼져 있거나 연결이 끊긴 동안 같은 앱 알림이
// 여러 개 오면 Apple은 마지막 1개만 보관했다가 전달하므로, 여러 건은 반드시 한 알림에 담습니다.
const MAX_SEPARATE_PUSHES = 1;

async function testNotify(cfg) {
  const missing = missingSettings(cfg, { needSite: false });
  if (missing.length) throw new Error(`설정이 비어 있습니다: ${missing.join(', ')}`);
  await sendPush(cfg, {
    title: '테스트 알림',
    // 대상 이름은 Secret이라 GitHub에서 다시 볼 수 없으므로, 확인용으로 폰 알림에만 넣습니다(로그에는 남기지 않음).
    message: `학생 제출 알림이 이 기기로 잘 도착합니다.\n감시 대상(${cfg.targets.length}명): ${cfg.targets.join(', ') || '없음'}\n검토 상태: ${cfg.statuses.join(', ')}`,
    tags: ['white_check_mark'],
    click: cfg.clickUrl,
  });
  log.info('테스트 푸시를 보냈습니다.');
}

// 제출 데이터에 어떤 항목(키)이 있는지 이름과 개수만 출력합니다(값은 출력하지 않음).
async function listFields(cfg) {
  const state = await loadState(cfg.statePath, cfg.stateSecret, log);
  const { submissions } = await fetchSubmissions(cfg, { storageState: startingSession(cfg, state), log, debugDir: 'debug' });
  const counts = new Map();
  const add = (k, v) => {
    const t = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
    const key = `${k} : ${t}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  for (const s of submissions) {
    for (const [k, v] of Object.entries(s || {})) {
      add(k, v);
      if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) add(`${k}.${k2}`, v2);
      if (Array.isArray(v) && v[0] && typeof v[0] === 'object') for (const [k2, v2] of Object.entries(v[0])) add(`${k}[].${k2}`, v2);
    }
  }
  log.info(`제출 ${submissions.length}건의 항목:`);
  for (const [k, n] of [...counts].sort()) console.log(`  ${k}  (${n})`);
}

// 지원 학교에 '국제고'가 들어간 제출만, 시각·선생님 이름 항목만 골라 ENLIST_KEY로 암호화해 씁니다(피드백 본문 제외).
async function intlReport(cfg) {
  const out = process.env.RESEND_OUT;
  if (!out || !cfg.enlist.key) throw new Error('RESEND_OUT과 ENLIST_KEY가 필요합니다.');
  const state = await loadState(cfg.statePath, cfg.stateSecret, log);
  const { submissions } = await fetchSubmissions(cfg, { storageState: startingSession(cfg, state), log, debugDir: 'debug' });
  const iso = (v) => toDate(v)?.toISOString() ?? null;
  const items = submissions
    .filter((s) => s && !s.deletedAt && /국제고/.test(String(s.targetSchool || '')))
    .map((s) => ({
      name: s.studentName, studentNo: s.studentNo, targetSchool: s.targetSchool, title: s.title, attemptNo: s.attemptNo ?? null,
      status: STATUS_LABELS[submissionStatus(s)], submittedAt: iso(s.submittedAt),
      feedbackAt: iso(s.feedback?.updatedAt), feedbackBy: s.feedback?.authorName ?? null,
      acknowledgedAt: iso(s.feedbackAcknowledgedAt), acknowledged: Boolean(s.feedbackAcknowledged),
    }))
    .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)));
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, encryptState({ version: 1, items }, cfg.enlist.key));
  log.info(`국제고 제출 ${items.length}건을 암호화해 썼습니다.`);
}

// 국제고 지원 학생을 이름 가나다순으로 세운 뒤 앞의 ACK_FIRST_N명의 제출만, 시각(초 단위)을 골라
// 저장소의 공개 키(keys/report_pub.pem)로 암호화합니다. 푸는 비밀 키는 저장소에 없습니다.
async function ackReport(cfg) {
  const out = process.env.RESEND_OUT;
  const n = Number(process.env.ACK_FIRST_N || 2);
  const { readFile } = await import('node:fs/promises');
  const { publicEncrypt, randomBytes, createCipheriv, constants } = await import('node:crypto');
  const pub = await readFile('keys/report_pub.pem', 'utf8');
  const state = await loadState(cfg.statePath, cfg.stateSecret, log);
  const { submissions } = await fetchSubmissions(cfg, { storageState: startingSession(cfg, state), log, debugDir: 'debug' });
  const intl = submissions.filter((s) => s && !s.deletedAt && /국제고/.test(String(s.targetSchool || '')));
  const names = [...new Set(intl.map((s) => s.studentName))].sort((a, b) => a.localeCompare(b, 'ko'));
  const pick = new Set(names.slice(0, n));
  const iso = (v) => toDate(v)?.toISOString() ?? null;
  const items = intl.filter((s) => pick.has(s.studentName)).map((s) => ({
    name: s.studentName, title: s.title, attemptNo: s.attemptNo ?? null, status: STATUS_LABELS[submissionStatus(s)],
    submittedAt: iso(s.submittedAt), feedbackAt: iso(s.feedback?.updatedAt), feedbackBy: s.feedback?.authorName ?? null,
    acknowledgedAt: iso(s.feedbackAcknowledgedAt), acknowledged: Boolean(s.feedbackAcknowledged),
  })).sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)));
  const key = randomBytes(32), iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify({ version: 1, items }), 'utf8'), c.final()]);
  const wrapped = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ k: wrapped.toString('base64'), iv: iv.toString('base64'), t: c.getAuthTag().toString('base64'), d: body.toString('base64') }));
  log.info(`대상 ${pick.size}명, 제출 ${items.length}건을 공개 키로 암호화해 썼습니다.`);
}

// 지정한 시각 이후 제출을 (이미 알렸어도) 한 알림으로 다시 보냅니다. 상태는 바꾸지 않습니다.
// 폰 앱을 다시 깔아 알림을 놓쳤을 때 씁니다.
async function resendSince(cfg, sinceRaw, { listOnly = false } = {}) {
  const since = Date.parse(sinceRaw);
  if (Number.isNaN(since)) throw new Error(`다시 보낼 기준 시각이 올바르지 않습니다: ${sinceRaw}`);
  const missing = missingSettings(cfg);
  if (missing.length) throw new Error(`설정이 비어 있습니다: ${missing.join(', ')}`);
  const state = await loadState(cfg.statePath, cfg.stateSecret, log);
  const { submissions } = await fetchSubmissions(cfg, { storageState: startingSession(cfg, state), log, debugDir: 'debug' });
  // --all-students: 대상 학생과 상관없이 전체(목록만 쓸 때만). 이름은 암호화 파일에만 들어갑니다.
  const pool = listOnly && args.has('--all-students')
    ? submissions.filter((s) => s && typeof s === 'object' && !s.deletedAt)
    : selectMatches(submissions, cfg);
  const subs = pool
    .filter((s) => (toDate(s.submittedAt)?.getTime() ?? 0) >= since)
    .sort((a, b) => (toDate(a.submittedAt)?.getTime() ?? 0) - (toDate(b.submittedAt)?.getTime() ?? 0));
  log.info(`다시 보내기: ${new Date(since).toISOString()} 이후 제출 ${subs.length}건`);
  // 목록만: 푸시 대신 ENLIST_KEY로 암호화한 파일(RESEND_OUT)로 씁니다(공개 로그에는 건수만).
  if (listOnly) {
    const out = process.env.RESEND_OUT;
    if (!out || !cfg.enlist.key) throw new Error('목록 파일을 쓰려면 RESEND_OUT과 ENLIST_KEY가 필요합니다.');
    const items = subs.map((s) => ({
      name: s.studentName, title: s.title, attemptNo: s.attemptNo ?? null,
      status: STATUS_LABELS[submissionStatus(s)], submittedAt: toDate(s.submittedAt)?.toISOString() ?? null,
    }));
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, encryptState({ version: 1, since: new Date(since).toISOString(), items }, cfg.enlist.key));
    log.info('목록 파일을 썼습니다.');
    return;
  }
  if (!subs.length) {
    await sendPush(cfg, { title: '다시 보낼 제출 없음', message: '지정한 시각 이후 대상 학생의 제출이 없습니다.', tags: ['white_check_mark'], click: cfg.clickUrl });
    return;
  }
  const note = subs.length === 1 ? formatSubmission(subs[0], cfg.clickUrl) : formatDigest(subs, cfg.clickUrl, 30);
  await sendPush(cfg, { ...note, title: `[다시 보냄] ${note.title}` });
  log.info('다시 보내기 완료');
}

async function run(cfg, { dryRun, verbose }) {
  const missing = missingSettings(cfg);
  if (missing.length) throw new Error(`설정이 비어 있습니다: ${missing.join(', ')}`);

  const state = await loadState(cfg.statePath, cfg.stateSecret, log);
  const now = new Date().toISOString();
  await mkdir('debug', { recursive: true }).catch(() => {});

  // 같은 비밀번호로 이미 로그인에 실패했다면 다시 시도하지 않습니다(틀린 비밀번호로 10분마다 로그인 시도 방지).
  const pwHash = cfg.password ? createHash('sha256').update(`${cfg.email}\n${cfg.password}`).digest('hex').slice(0, 16) : null;
  const skipPasswordLogin = pwHash && state.badPasswordHash === pwHash;
  const siteCfg = skipPasswordLogin ? { ...cfg, password: '' } : cfg;
  if (skipPasswordLogin) log.warn('지난번에 틀린 이메일/비밀번호라 이번에는 이메일 로그인을 시도하지 않습니다. Secret을 고치면 다시 시도합니다.');

  try {
    const fetchOnce = () => fetchSubmissions(siteCfg, { storageState: startingSession(cfg, state), log, debugDir: 'debug' });
    let result;
    try {
      result = await fetchOnce();
    } catch (err) {
      // 사이트가 잠깐 로그아웃 상태처럼 보이는 경우가 있어, WIX_COOKIES 원본으로 한 번 더 시도합니다.
      if (!(err instanceof LoginError) || err.badCredentials || !cfg.cookies) throw err;
      log.warn('로그인 상태 확인에 실패해 WIX_COOKIES로 한 번 더 시도합니다.');
      state.storageState = null;
      result = await fetchOnce();
    }
    const { submissions, storageState } = result;
    state.storageState = storageState;

    const matches = selectMatches(submissions, cfg);
    const baseline = cfg.notifyExisting ? null : baselineReason(state, cfg.statuses);
    // 조건이 바뀐 실행에서도 예전 조건으로 원래 알렸어야 할 새 제출은 그대로 알립니다.
    const fresh =
      baseline === 'first' ? [] : findNew(baseline ? selectMatches(submissions, { ...cfg, statuses: previousStatuses(state) }) : matches, state.seen);
    // 로그에는 이름·과제명을 남기지 않습니다(건수만).
    log.info(`학생 피드백 ${submissions.length}건 중 조건에 맞는 제출 ${matches.length}건, 새 제출 ${fresh.length}건`);
    if (verbose) for (const s of matches) log.info(' -', s.studentName, s.studentNo, s.title, s.status);

    if (dryRun) {
      log.info('dry-run: 푸시를 보내지 않고 상태도 저장하지 않습니다.');
      return;
    }

    await exportEnlist(cfg, submissions);

    const statusText = cfg.statuses.includes('ALL') ? '상태와 상관없이' : `검토 상태 ${cfg.statuses.join(', ')}인`;
    if (baseline) {
      const freshKeys = new Set(fresh.map(submissionKey));
      for (const s of matches) if (!freshKeys.has(submissionKey(s))) state.seen[submissionKey(s)] = now;
      state.initializedAt ||= now;
      if (baseline === 'filter-changed') log.info('알림 대상 상태가 바뀌어 지금 목록을 알림 없이 다시 기록했습니다.');
      await sendPush(cfg, {
        title: baseline === 'first' ? '학생 제출 알림 시작' : '학생 제출 알림 조건 변경',
        message:
          baseline === 'first'
            ? `대상 ${cfg.targets.length}명 감시를 시작합니다. 지금 목록에 있는 제출 ${matches.length}건은 알림 없이 기록했고, 앞으로 ${statusText} 새로 제출하면 알려드립니다.`
            : `알림 조건이 바뀌었습니다. 지금 목록에 있던 대상 학생 제출 ${matches.length - freshKeys.size}건은 알림 없이 기록했고, 앞으로 ${statusText} 새로 제출하면 알려드립니다.`,
        tags: ['white_check_mark'],
        priority: 3,
        click: cfg.clickUrl,
      });
    }
    if (fresh.length > MAX_SEPARATE_PUSHES) {
      await sendPush(cfg, formatDigest(fresh, cfg.clickUrl));
      for (const s of fresh) state.seen[submissionKey(s)] = now;
    } else {
      for (const s of fresh) {
        await sendPush(cfg, formatSubmission(s, cfg.clickUrl));
        state.seen[submissionKey(s)] = now; // 보낸 것만 기록 → 실패하면 다음 실행에서 다시 시도
      }
    }
    state.initializedAt ||= now;
    state.statusFilter = statusFilterKey(cfg.statuses);
    state.seen = pruneSeen(state.seen, matches.map(submissionKey));
    state.lastErrorNotifiedAt = null;
    state.failures = 0;
    state.badPasswordHash = null;
    if (fresh.length) log.info(`푸시 ${fresh.length}건 전송 완료`);
  } catch (err) {
    state.failures = (state.failures || 0) + 1;
    if (err instanceof LoginError) {
      state.storageState = null; // 만료된 세션은 버림
      if (err.badCredentials && pwHash) state.badPasswordHash = pwHash;
    }
    if (!dryRun) await notifyErrorThrottled(cfg, state, err, now);
    throw err;
  } finally {
    if (!dryRun) await saveState(cfg.statePath, cfg.stateSecret, state);
  }
}

// 지난 실행에서 저장한 세션을 씁니다. WIX_COOKIES를 처음 넣었거나 새 값으로 바꿨으면 그 쿠키로 시작합니다.
function startingSession(cfg, state) {
  if (!cfg.cookies) return state.storageState;
  const hash = createHash('sha256').update(cfg.cookies).digest('hex').slice(0, 16);
  if (state.storageState && state.cookieSecretHash === hash) return state.storageState;
  const cookies = parseCookies(cfg.cookies, cfg.siteUrl);
  if (!cookies.length) throw new Error('WIX_COOKIES 값에서 쿠키를 읽지 못했습니다. 복사한 값을 다시 확인하세요.');
  log.info(`WIX_COOKIES에서 쿠키 ${cookies.length}개를 불러왔습니다.`);
  state.cookieSecretHash = hash;
  return { cookies, origins: [] };
}

// 도장판 목록 내보내기. 실패해도 알림 기능에는 영향을 주지 않습니다(로그에는 건수만).
async function exportEnlist(cfg, submissions) {
  const { names, key, out } = cfg.enlist;
  if (!names.length || !key || !out) return;
  try {
    const items = toEnlistItems(selectEnlist(submissions, names), names);
    const changed = await writeEnlist(out, key, items);
    log.info(`도장판 목록 ${items.length}건${changed ? ' (바뀜, 파일 갱신)' : ' (변화 없음)'}`);
  } catch (err) {
    log.warn(`도장판 목록을 내보내지 못했습니다: ${err.message}`);
  }
}

// 일시적인 오류 한 번으로는 알리지 않습니다.
// 계속 실패하는 동안에는 몇 시간(ERROR_NOTIFY_HOURS)에 한 번만 알립니다.
async function notifyErrorThrottled(cfg, state, err, now) {
  if (!cfg.ntfy.topic && !cfg.bark.key) return;
  // 틀린 비밀번호만 바로 알리고, 나머지(로그인 풀림 포함)는 2번 연속(약 20분) 실패해야 알립니다.
  if (!(err instanceof LoginError && err.badCredentials) && state.failures < 2) return;
  const last = state.lastErrorNotifiedAt ? Date.parse(state.lastErrorNotifiedAt) : 0;
  if (Date.now() - last < cfg.errorNotifyHours * 3600 * 1000) return;
  try {
    await sendPush(cfg, {
      title: '학생 제출 알림 오류',
      message: `확인 중 문제가 생겼습니다: ${err.message}\nGitHub Actions 실행 기록을 확인하세요.`,
      tags: ['warning'],
      priority: 3,
    });
    state.lastErrorNotifiedAt = now;
  } catch (e) {
    log.warn('오류 알림도 보내지 못했습니다:', e.message);
  }
}

async function main() {
  const cfg = loadConfig();
  if (args.has('--test-notify')) return testNotify(cfg);
  if (args.has('--fields')) return listFields(cfg);
  if (args.has('--intl-report')) return intlReport(cfg);
  if (args.has('--ack-report')) return ackReport(cfg);
  const resend = process.argv.slice(2).find((a) => a.startsWith('--resend-since='));
  if (resend) return resendSince(cfg, resend.split('=')[1], { listOnly: args.has('--list-only') });
  return run(cfg, { dryRun: args.has('--dry-run'), verbose: args.has('--verbose') });
}

main().catch((err) => {
  log.error(err.message);
  process.exitCode = 1;
});
