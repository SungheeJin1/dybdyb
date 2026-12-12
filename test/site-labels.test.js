import assert from 'node:assert/strict';
import test from 'node:test';
import { isLoggedInLabel, isLoggedOutLabel, isStudentFeedbackLabel, isSubmissionsResponse, isTeacherFeedbackLabel } from '../src/site.js';

test('메뉴 글자: 한국어·영어 모두 인정 (2026-12 사이트 영어 전환)', () => {
  assert.ok(isLoggedInLabel('My Account'));
  assert.ok(isLoggedInLabel('내 계정'));
  assert.ok(!isLoggedInLabel('Log In'));
  assert.ok(isLoggedOutLabel('Log In'));
  assert.ok(isLoggedOutLabel('로그인'));
  assert.ok(!isLoggedOutLabel('My Account'));
  assert.ok(!isLoggedOutLabel(''));
  assert.ok(isTeacherFeedbackLabel('Student Feedback'));
  assert.ok(isTeacherFeedbackLabel('학생 피드백'));
  assert.ok(isStudentFeedbackLabel('My Feedback'));
  assert.ok(!isTeacherFeedbackLabel('My Feedback'));
});

test('adminList 응답 중 제출 목록이 든 것(또는 오류)만 사용', () => {
  assert.ok(isSubmissionsResponse(200, { result: { submissions: [] } }));
  assert.ok(isSubmissionsResponse(200, { submissions: [] }));
  assert.ok(isSubmissionsResponse(200, { result: { __dybFailure: true, code: 'x' } }));
  assert.ok(isSubmissionsResponse(500, null));
  assert.ok(!isSubmissionsResponse(200, { result: { mode: 'progressRoster', students: [] } }));
  assert.ok(!isSubmissionsResponse(200, null));
});
