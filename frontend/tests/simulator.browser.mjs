import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { after, before, test } from 'node:test'
import { URL } from 'node:url'

const app = 'http://127.0.0.1:5173'
const { chromium } = await import(process.env.BREAKGRAPH_PLAYWRIGHT)
const repository = new URL('../../', import.meta.url)
const { dashboard, replay } = JSON.parse(execFileSync(process.env.BREAKGRAPH_PYTHON || 'python3', [
  '-c', 'import json; from breakgraph.service import dashboard, demo_replay, MemoryStore; print(json.dumps({"dashboard": dashboard(MemoryStore(), {}), "replay": demo_replay()}))',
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

test('the read-only replay updates the timeline and keeps Student F unresolved', async () => {
  const methods = []
  await withPage((route, url) => {
    methods.push(route.request().method())
    return ok(route, url.searchParams.get('view') === 'replay' ? replay : dashboard)
  }, async page => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.getByRole('button', { name: 'Replay demo' }).click()
    const steps = page.getByRole('group', { name: 'Uncovered nights by replay step' })
    await steps.waitFor()
    assert.deepEqual(await steps.locator('strong').allTextContents(), ['7', '2', '0'])
    const timeline = page.getByRole('table', { name: 'Accommodation coverage by night and fictional student' })
    const studentC = timeline.getByRole('row').filter({ has: page.getByRole('button', { name: 'Student C' }) })
    const studentF = timeline.getByRole('row').filter({ has: page.getByRole('button', { name: 'Student F' }) })
    assert.match(await studentC.textContent(), /4 uncovered/)
    assert.match(await studentF.textContent(), /Unresolved/)
    await steps.getByRole('button', { name: /Dec 22 closure/ }).focus()
    await page.keyboard.press('Enter')
    assert.match(await studentC.textContent(), /2 uncovered/)
    await steps.getByRole('button', { name: /Dec 22 \+ stay/ }).click()
    assert.match(await studentC.textContent(), /Covered/)
    assert.equal(await studentC.getByText('Alternative', { exact: true }).count(), 2)
    assert.match(await studentF.textContent(), /Unresolved/)
    assert.equal(await page.getByRole('button', { name: 'Publish policy' }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Confirm alternative' }).count(), 0)
    assert.equal(await page.locator('body').evaluate(body => body.scrollWidth), 375)
    await page.getByRole('button', { name: 'Return to simulator' }).click()
    assert.equal(await steps.count(), 0)
    await page.getByRole('button', { name: 'Replay demo' }).click()
    assert.match(await studentC.textContent(), /4 uncovered/)
    assert.ok(methods.every(method => method === 'GET'))
  })
})

test('the student inbox shows only actual receipts for the selected student', async () => {
  const targets = []
  const delivered = { id: 'receipt-f', student_id: 'F', message: 'Fictional housing follow-up.' }
  await withPage((route, url) => {
    if (url.pathname !== '/api/updates') return ok(route, dashboard)
    const selected = url.searchParams.get('student_id')
    targets.push(selected)
    return ok(route, {
      policy_version: 2,
      itinerary_version: 2,
      delivery: { status: 'delivered', delivered: 1, expected: 1 },
      notices: selected === 'C' ? [] : [delivered],
    })
  }, async page => {
    await page.getByRole('button', { name: 'Open targeted updates' }).click()
    const preview = page.getByRole('combobox', { name: /Student inbox preview/ })
    await preview.selectOption('F')
    const inbox = page.getByRole('region', { name: 'Student F inbox' })
    await inbox.getByText(delivered.message).waitFor()
    await preview.selectOption('C')
    await page.getByText('No delivered updates for Student C.').waitFor()
    assert.equal(await page.getByText(delivered.message).count(), 0)
    assert.ok(targets.includes('F') && targets.includes('C'))
  })
})
