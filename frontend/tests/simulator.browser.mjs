import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { after, before, test } from 'node:test'
import { URL } from 'node:url'

const app = 'http://127.0.0.1:5173'
const { chromium } = await import(process.env.BREAKGRAPH_PLAYWRIGHT)
const repository = new URL('../../', import.meta.url)
const dashboard = JSON.parse(execFileSync(process.env.BREAKGRAPH_PYTHON || 'python3', [
  '-c', 'import json; from breakgraph.service import dashboard, MemoryStore; print(json.dumps(dashboard(MemoryStore(), {})))',
], {
  cwd: repository,
  env: { ...process.env, PYTHONPATH: 'backend' },
  encoding: 'utf8',
}))

let browser
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.BREAKGRAPH_CHROME })
})
after(async () => { await browser?.close() })

function ok(route, json) {
  return route.fulfill({ json })
}

function unavailable(route, error) {
  return route.fulfill({ status: 503, json: { error } })
}

async function withPage(mockApi, check) {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  try {
    await page.route('**/api/**', route => mockApi(route, new URL(route.request().url())))
    await page.goto(app)
    await page.getByRole('heading', { name: 'Affected students' }).waitFor()
    await check(page)
  } finally {
    await page.close()
  }
}

for (const [label, name, initial] of [
  ['Proposed closure', 'proposed', '2026-12-20'],
  ['Comparison date', 'comparison', '2026-12-22'],
]) {
  test(`failed ${name} request keeps dates paired with prior results and blocks review`, async () => {
    await withPage((route, url) => url.searchParams.get(name) === '2026-12-21'
      ? unavailable(route, 'Simulation temporarily unavailable.')
      : ok(route, dashboard), async page => {
      const date = page.getByRole('combobox', { name: new RegExp(`^${label}`) })
      await date.selectOption('2026-12-21')
      await page.getByText(/Showing the last successful simulation/).waitFor()
      assert.equal(await date.inputValue(), initial)
      assert.equal(await page.getByRole('button', { name: 'Review policy' }).isDisabled(), true)
      await page.getByRole('button', { name: 'Refresh simulation' }).click()
      await page.getByText(/Showing the last successful simulation/).waitFor({ state: 'hidden' })
      assert.equal(await page.getByRole('button', { name: 'Review policy' }).isEnabled(), true)
    })
  })
}

for (const outcome of ['acknowledged', 'unknown']) {
  test(`a write with ${outcome} outcome and failed refresh leaves the simulation marked stale`, async () => {
    let changeAttempted = false
    await withPage((route, url) => {
      if (url.pathname === '/api/confirm-alternative') {
        changeAttempted = true
        return outcome === 'acknowledged' ? ok(route, { policy_version: 1, itinerary_version: 2 })
          : route.abort('connectionfailed')
      }
      return changeAttempted ? unavailable(route, 'Simulation unavailable.') : ok(route, dashboard)
    }, async page => {
      const confirm = page.getByRole('button', { name: 'Confirm alternative' })
      await confirm.click()
      await page.getByText(/Showing the last successful simulation/).waitFor()
      assert.equal(await confirm.isDisabled(), true)
      assert.equal(await page.getByRole('button', { name: 'Review policy' }).isDisabled(), true)
      assert.equal(await page.getByText('Student C’s alternative stay was confirmed.').isVisible(),
        outcome === 'acknowledged')
    })
  })
}

test('publish acknowledgement precedes delivery and inbox polling reports stored receipts', async () => {
  let requests = 0
  let published = false
  const studentF = { id: 'test-f', student_id: 'F', message: 'Confirm your stay dates.' }
  const studentC = { id: 'test-c', student_id: 'C', message: 'Two nights are uncovered.' }
  await withPage((route, url) => {
    switch (url.pathname) {
      case '/api/review': return ok(route, { token: 'test-review', notices: [studentC, studentF] })
      case '/api/publish':
        published = true
        return ok(route, { policy_version: 2, itinerary_version: 1 })
      case '/api/updates': {
        const delivered = Math.min(requests++, 2)
        return ok(route, {
          policy_version: 2,
          itinerary_version: 1,
          delivery: { status: ['pending', 'partial', 'delivered'][delivered], delivered, expected: 2 },
          notices: [studentC, studentF].slice(0, delivered),
        })
      }
      default: return ok(route, { ...dashboard, policy_version: published ? 2 : 1 })
    }
  }, async page => {
    await page.getByRole('button', { name: 'Review policy' }).click()
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Publish policy' }).click()
    await page.getByText('Policy published.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Open targeted updates' }).click()
    await page.getByText('Delivery pending. 0 of 2 updates delivered.').waitFor()
    await page.getByText('Delivery pending. 1 of 2 updates delivered.').waitFor()
    await page.getByText('Delivered 2 of 2 updates.').waitFor()
    assert.equal(await page.getByRole('dialog').getByRole('listitem').count(), 2)
  })
})
