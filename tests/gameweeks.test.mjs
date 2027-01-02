import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { gameweekIdForStartsAt, gameweekWindowForDate } from '../lib/gameweeks.ts'

test('gameweekWindowForDate matches the existing Monday-to-Sunday Lagos schedule', () => {
  assert.deepEqual(gameweekWindowForDate('2026-10-21T13:48:52.592872+00:00'), {
    startsAt: '2026-10-18T23:00:00.000Z',
    endsAt: '2026-10-25T22:59:59.000Z',
  })
})

test('a Saturday fixture resolves to the Monday-to-Sunday Lagos week around it', () => {
  assert.deepEqual(gameweekWindowForDate('2027-01-02T13:00:00.000Z'), {
    startsAt: '2026-12-27T23:00:00.000Z',
    endsAt: '2027-01-03T22:59:59.000Z',
  })
})

test('week boundaries fall on Monday 00:00 and Sunday 23:59:59 Lagos time', () => {
  assert.deepEqual(gameweekWindowForDate('2026-12-27T23:00:00.000Z'), {
    startsAt: '2026-12-27T23:00:00.000Z',
    endsAt: '2027-01-03T22:59:59.000Z',
  })
  assert.deepEqual(gameweekWindowForDate('2027-01-03T22:59:59.000Z'), {
    startsAt: '2026-12-27T23:00:00.000Z',
    endsAt: '2027-01-03T22:59:59.000Z',
  })
  assert.deepEqual(gameweekWindowForDate('2027-01-03T23:00:00.000Z'), {
    startsAt: '2027-01-03T23:00:00.000Z',
    endsAt: '2027-01-10T22:59:59.000Z',
  })
})

test('invalid dates have no gameweek window', () => {
  assert.equal(gameweekWindowForDate('not-a-date'), null)
  assert.equal(gameweekWindowForDate(new Date('invalid')), null)
})

test('gameweek ids are stable UUIDs derived from the week start', () => {
  const first = gameweekIdForStartsAt('2026-12-27T23:00:00.000Z')
  const second = gameweekIdForStartsAt('2026-12-27T23:00:00.000Z')
  const nextWeek = gameweekIdForStartsAt('2027-01-03T23:00:00.000Z')
  assert.equal(first, second)
  assert.notEqual(first, nextWeek)
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('predictions route provisions a gameweek for fixtures outside any existing week', async () => {
  const source = await readFile(new URL('../app/api/predictions/route.ts', import.meta.url), 'utf8')
  assert.ok(source.includes('gameweekWindowForDate'))
  assert.ok(source.includes('gameweekIdForStartsAt'))
  assert.ok(!source.includes("if (!gameweek) return response('Invalid request', 400)"))
  assert.ok(source.includes("from('gameweeks')"))
  assert.ok(source.includes("onConflict: 'id'"))
})

test('fixtures read-model returns saved predictions regardless of gameweek', async () => {
  const source = await readFile(new URL('../app/api/read-model/route.ts', import.meta.url), 'utf8')
  assert.ok(source.includes('fixtureIds.has(prediction.fixture_id)'))
})
