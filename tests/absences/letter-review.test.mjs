// letter-review.js : dates de révision (mois en fin de mois, JJ.MM.AAAA, états), sans DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const ctx = vm.createContext({ Intl, Date });
vm.runInContext(readFileSync(new URL('../../assets/js/letter-review.js', import.meta.url), 'utf8'), ctx);
const R = ctx.LetterReview;

test('addMonths : fin de mois, changement d\'année, années bissextiles', () => {
  assert.equal(R.addMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(R.addMonths('2027-08-31', 6), '2028-02-29');
  assert.equal(R.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(R.addMonths('2026-12-09', 12), '2027-12-09');
  assert.equal(R.addMonths('2026-12-31', 2), '2027-02-28');
  assert.equal(R.addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(R.addMonths('2026-12-09', 24), '2028-12-09');
  assert.equal(R.addMonths('pas une date', 1), null);
  assert.equal(R.addMonths(null, 1), null);
});

test('fmtDay, reviewState et reviewText', () => {
  assert.equal(R.fmtDay('2027-02-05'), '05.02.2027');
  assert.equal(R.fmtDay('2027-02-05T10:00:00+00:00'), '05.02.2027');
  assert.equal(R.fmtDay(null), '');
  assert.equal(R.reviewState(null, '2026-12-09'), 'none');
  assert.equal(R.reviewState('2026-12-08', '2026-12-09'), 'overdue');
  assert.equal(R.reviewState('2026-12-09', '2026-12-09'), 'soon');
  assert.equal(R.reviewState('2027-02-07', '2026-12-09'), 'soon');
  assert.equal(R.reviewState('2027-02-08', '2026-12-09'), 'ok');
  assert.equal(R.reviewText('2026-12-01', '2026-12-09'), 'Révision échue depuis le 01.12.2026');
  assert.equal(R.reviewText('2027-01-15', '2026-12-09'), 'À réviser avant le 15.01.2027');
  assert.equal(R.reviewText('2028-01-15', '2026-12-09'), 'Révision prévue le 15.01.2028');
  assert.equal(R.reviewText(null), 'Sans échéance de révision');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(R.todayIso()));
  assert.equal(R.todayIso(new Date('2026-12-09T23:30:00Z')), '2026-12-10', 'Zurich : déjà le lendemain');
  assert.equal(R.todayIso(new Date('2026-07-01T21:30:00Z')), '2026-07-01');
  assert.ok(R.STATUS.every(([v, l, icon]) => v && l && icon), 'chaque statut a un texte et une icône');
});
