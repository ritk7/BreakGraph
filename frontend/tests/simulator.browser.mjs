import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { after, before, test } from 'node:test'
import { URL } from 'node:url'

const app = 'http://127.0.0.1:5173'
const { chromium } = await import(process.env.BREAKGRAPH_PLAYWRIGHT)
const repository = new URL('../../', import.meta.url)
const { dashboard, explore } = JSON.parse(execFileSync(process.env.BREAKGRAPH_PYTHON || 'python3', [
  '-c', 'import json; from breakgraph.service import dashboard, demo_explore, MemoryStore; print(json.dumps({"dashboard": dashboard(MemoryStore(), {}), "explore": demo_explore()}))',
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

async function withPage(mockApi, check, ready = 'Affected students') {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  try {
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      return url.searchParams.get('view') === 'explore' && !mockApi.explore
        ? ok(route, explore) : mockApi(route, url)
    })
    await page.goto(app)
    await page.getByRole('heading', { name: ready }).waitFor()
    await check(page)
  } finally {
    await page.close()
  }
}

test('a failed proposed-closure request keeps the prior live result and blocks review', async () => {
  await withPage((route, url) => url.searchParams.get('proposed') === '2026-12-21'
    ? unavailable(route, 'Simulation temporarily unavailable.')
    : ok(route, dashboard), async page => {
    const date = page.getByRole('combobox', { name: /^Proposed closure/ })
    await date.selectOption('2026-12-21')
    await page.getByText(/Showing the last successful simulation/).waitFor()
    assert.equal(await date.inputValue(), '2026-12-20')
    assert.equal(await page.getByRole('button', { name: 'Review policy' }).isDisabled(), true)
    await page.getByRole('button', { name: 'Refresh simulation' }).click()
    await page.getByText(/Showing the last successful simulation/).waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('button', { name: 'Review policy' }).isEnabled(), true)
  })
})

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
      const confirm = page.getByRole('button', { name: 'Confirm stay in live record' })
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
    const trace = page.getByRole('region', { name: 'After publishing' })
    await trace.getByText('Published as policy v2').waitFor()
    await trace.getByText('Delivering: 0 of 2 received').waitFor()
    await trace.getByText('Delivering: 1 of 2 received').waitFor()
    await trace.getByText('2 of 2 targeted updates delivered').waitFor()
    await page.getByRole('group', { name: 'Student C’s housing app' }).getByText(studentC.message).waitFor()
    await trace.getByText('And 1 more student. Open Updates to see each inbox.').waitFor()
    await page.getByRole('button', { name: 'Open targeted updates' }).click()
    await page.getByText('Delivered 2 of 2 updates.').waitFor()
    assert.equal(await page.getByRole('dialog').getByRole('listitem').count(), 2)
  })
})

test('the explorer is served read-only and its hypothesis never touches the live record', async () => {
  const requests = []
  const live = { ...dashboard, policy_version: 2, itinerary_version: 2,
    alternative: { ...dashboard.alternative, confirmed: false } }
  await withPage((route, url) => {
    requests.push(`${route.request().method()} ${url.pathname}${url.search}`)
    return ok(route, live)
  }, async page => {
    await page.setViewportSize({ width: 375, height: 812 })
    const headline = page.getByRole('heading', { level: 2, name: /closure leaves/ })
    assert.equal(await headline.textContent(), 'A Dec 20 closure leaves 3 students with 7 nights and no confirmed place to stay.')
    const picker = page.getByRole('group', { name: 'Closure date' })
    assert.deepEqual(await picker.locator('strong').allTextContents(), ['7', '4', '2', '1', '0'])
    const timeline = page.getByRole('table', { name: 'Accommodation coverage by night and fictional student' })
    const studentC = timeline.getByRole('row').filter({ has: page.getByRole('button', { name: 'Student C' }) })
    const studentF = timeline.getByRole('row').filter({ has: page.getByRole('button', { name: 'Student F' }) })
    assert.match(await studentC.textContent(), /4 nights uncovered/)
    assert.match(await studentF.textContent(), /Dates missing/)
    const liveRequests = requests.length
    await picker.getByRole('button', { name: /Dec 22/ }).focus()
    await page.keyboard.press('Enter')
    assert.match(await studentC.textContent(), /2 nights uncovered/)
    await page.getByRole('button', { name: 'Assume confirmed' }).click()
    assert.deepEqual(await picker.locator('strong').allTextContents(), ['5', '2', '0', '0', '0'])
    assert.match(await studentC.textContent(), /Covered/)
    assert.equal(await studentC.getByText('Alternative', { exact: true }).count(), 2)
    assert.match(await studentF.textContent(), /Dates missing/)
    assert.match(await headline.textContent(), /no known gaps, but 1 student has not submitted dates/)
    const detail = page.getByRole('region', { name: 'Student C' })
    await detail.getByText('Cedar Guesthouse, Dec 22–Dec 24: assumed confirmed').waitFor()
    await detail.getByText('Not confirmed · itinerary v2').waitFor()
    const livePanel = page.getByRole('region', { name: 'Live policy' })
    await livePanel.getByText('Policy v2 · Itinerary v2').waitFor()
    assert.match(await livePanel.textContent(), /Student C’s stayNot confirmed/)
    assert.equal(await page.locator('body').evaluate(body => body.scrollWidth), 375)
    assert.ok(requests.every(request => request.startsWith('GET ')))
    assert.equal(requests.length, liveRequests, 'what-if changes must not call the live API')
  })
})

test('an explorer outage leaves the live policy workflow available', async () => {
  const mock = (route, url) => url.searchParams.get('view') === 'explore'
    ? unavailable(route, 'Explorer offline.') : ok(route, dashboard)
  mock.explore = true
  await withPage(mock, async page => {
    await page.getByText('What-if explorer unavailable. Explorer offline.').waitFor()
    assert.equal(await page.getByRole('button', { name: 'Review policy' }).isEnabled(), true)
  }, 'Live policy')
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

test('the walkthrough steps through the fixture’s 7, 2 and 0 nights without calling the live API', async () => {
  const requests = []
  await withPage((route, url) => {
    requests.push(`${route.request().method()} ${url.pathname}${url.search}`)
    return ok(route, dashboard)
  }, async page => {
    const liveRequests = requests.length
    const steps = page.getByRole('list', { name: 'Walkthrough' })
    assert.deepEqual(await steps.locator('.step-count').allTextContents(), ['7', '2', '0'])
    const readout = page.locator('.readout strong')
    const outcome = page.getByRole('region', { name: 'Student C' })
    await outcome.getByText('4 nights with nowhere confirmed to sleep').waitFor()

    await page.getByRole('button', { name: 'Play walkthrough' }).click()
    await page.getByRole('button', { name: 'Stop' }).waitFor()
    await page.getByRole('heading', { level: 2, name: /^A Dec 22 closure leaves 1 student with 2 nights/ }).waitFor({ timeout: 6000 })
    await page.getByRole('heading', { level: 2, name: /^A Dec 22 closure leaves no known gaps/ }).waitFor({ timeout: 6000 })
    await page.getByRole('button', { name: 'Play walkthrough' }).waitFor({ timeout: 3000 })
    await readout.filter({ hasText: /^0$/ }).waitFor()
    assert.equal(await readout.textContent(), '0')
    assert.equal(await page.getByRole('button', { name: 'Assume confirmed' }).getAttribute('aria-pressed'), 'true')
    await outcome.getByText('A bed every night until Dec 24').waitFor()
    await outcome.getByText('This assumes Cedar Guesthouse confirms. It is a what-if, not a booking.').waitFor()
    await outcome.getByText('Not confirmed · itinerary v1').waitFor()

    await steps.getByRole('button', { name: /Close Dec 20/ }).click()
    assert.equal(await page.getByRole('button', { name: 'Stay pending', exact: true }).getAttribute('aria-pressed'), 'true')
    await outcome.getByText('4 nights with nowhere confirmed to sleep').waitFor()
    assert.ok(requests.every(request => request.startsWith('GET ')))
    assert.equal(requests.length, liveRequests, 'the walkthrough must not call the live API')
  })
})

test('with reduced motion the readout jumps straight to the new count', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  try {
    await page.route('**/api/**', route => {
      const url = new URL(route.request().url())
      return ok(route, url.searchParams.get('view') === 'explore' ? explore : dashboard)
    })
    await page.goto(app)
    await page.getByRole('heading', { name: 'Affected students' }).waitFor()
    await page.getByRole('group', { name: 'Closure date' }).getByRole('button', { name: /Dec 22/ }).click()
    assert.equal(await page.locator('.readout strong').textContent(), '2')
    assert.equal(await page.locator('.readout .sr-only').textContent(), '2')
  } finally {
    await page.close()
  }
})
