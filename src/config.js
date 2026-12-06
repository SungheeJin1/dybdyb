// 환경 변수에서 설정을 읽습니다. GitHub Actions에서는 저장소 Secrets / Variables로 넣습니다.

export const DEFAULT_SITE_URL = 'https://consultingdyb.wixstudio.com/interview';

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const falsy = (v) => /^(0|false|no|off)$/i.test(String(v ?? '').trim());

export function splitList(value) {
  return String(value ?? '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  return {
    siteUrl: (env.SITE_URL || DEFAULT_SITE_URL).trim(),
    // 알림을 눌렀을 때 열 주소. 기본은 iPhone에서 기본 브라우저와 상관없이 Safari로 여는 x-safari-https:// 주소.
    clickUrl: (env.CLICK_URL || `x-safari-${(env.SITE_URL || DEFAULT_SITE_URL).trim()}`).trim(),
    // 로그인 방법 1: 이메일 + 비밀번호 (자동 로그인)
    email: (env.WIX_EMAIL || '').trim(),
    password: env.WIX_PASSWORD || '',
    // 로그인 방법 2: 브라우저에서 복사한 로그인 쿠키 (Google 계정으로만 로그인하는 경우)
    cookies: (env.WIX_COOKIES || '').trim(),
    // 이름 또는 학생 번호(예: 2026-101). 쉼표나 줄바꿈으로 여러 명.
    targets: splitList(env.TARGET_NAMES),
    // 알림 대상 검토 상태. 기본은 ALL(상태와 상관없이 대상 학생의 새 제출이면 모두 알림).
    // 예: 'SUBMITTED'로 두면 '제출 완료(피드백 대기 중)'만 알립니다.
    statuses: splitList(env.WATCH_STATUSES || 'ALL').map((s) => s.toUpperCase()),
    ntfy: {
      server: (env.NTFY_SERVER || 'https://ntfy.sh').trim().replace(/\/+$/, ''),
      topic: (env.NTFY_TOPIC || '').trim(),
      token: (env.NTFY_TOKEN || '').trim(),
      priority: Number(env.NTFY_PRIORITY || 4),
    },
    // Bark(iOS 전용 푸시 앱). 앱 첫 화면의 주소(https://api.day.app/키/...) 또는 키만 넣어도 됩니다.
    bark: parseBark(env.BARK_KEY, env.BARK_SERVER),
    statePath: env.STATE_PATH || '.state/state.bin',
    // 도장판 목록: 이 학생들의 제출을 상태와 상관없이 암호화 파일(ENLIST_OUT)로 내보냅니다. 비어 있으면 안 함.
    enlist: {
      names: splitList(env.ENLIST_NAMES),
      key: env.ENLIST_KEY || '',
      out: (env.ENLIST_OUT || '').trim(),
    },
    // 저장 상태(로그인 세션 포함)를 암호화하는 키. 따로 없으면 WIX_PASSWORD, 그것도 없으면
    // NTFY_TOPIC(둘 다 Secret이라 공개 저장소에서도 밖에서 알 수 없음)으로 만듭니다.
    stateSecret: env.STATE_SECRET || env.WIX_PASSWORD || env.NTFY_TOPIC || env.BARK_KEY || '',
    notifyExisting: truthy(env.NOTIFY_EXISTING),
    errorNotifyHours: Number(env.ERROR_NOTIFY_HOURS || 6),
    browser: {
      channel: (env.BROWSER_CHANNEL || '').trim(),
      executablePath: (env.CHROME_PATH || '').trim(),
      headless: !falsy(env.HEADLESS),
    },
  };
}

export function parseBark(value, server) {
  const raw = String(value ?? '').trim();
  if (!raw) return { server: '', key: '' };
  const m = raw.match(/^(https?:\/\/[^/]+)\/([^/?#]+)/);
  if (m) return { server: (server || m[1]).replace(/\/+$/, ''), key: m[2] };
  return { server: (server || 'https://api.day.app').trim().replace(/\/+$/, ''), key: raw };
}

export const KNOWN_STATUSES = ['SUBMITTED', 'REVISION_REQUESTED', 'FEEDBACK_READY', 'COMPLETED'];

export function missingSettings(cfg, { needSite = true } = {}) {
  const missing = [];
  if (!cfg.ntfy.topic && !cfg.bark.key) missing.push('BARK_KEY 또는 NTFY_TOPIC');
  if (needSite) {
    if (!cfg.cookies && !(cfg.email && cfg.password)) missing.push('WIX_COOKIES (또는 WIX_EMAIL + WIX_PASSWORD)');
    if (!cfg.targets.length) missing.push('TARGET_NAMES');
    const bad = cfg.statuses.filter((s) => s !== 'ALL' && !KNOWN_STATUSES.includes(s));
    if (bad.length) missing.push(`WATCH_STATUSES(알 수 없는 값: ${bad.join(', ')})`);
  }
  return missing;
}
