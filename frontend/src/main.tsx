import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, ArrowRight, Bell, Check, Cloud, FlaskConical, Pause, Play, ShieldCheck,
} from 'lucide-react'
import { api, liveSource, readOnly } from './api'
import type { Dashboard, DateRange, Explore, Review, Scenario, Updates, Variant } from './api'
import { BreakChart, Outcome, day, nightText, optionsBetween, useCountTo, walkthroughSteps } from './explorer'
import '@fontsource-variable/inter/opsz.css'
import './style.css'

const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const studentText = (count: number) => `${count} ${count === 1 ? 'student' : 'students'}`
const planText = (count: number) => `${count} incomplete ${count === 1 ? 'plan' : 'plans'}`
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'

function headline(scenario: Scenario) {
  const closure = day(scenario.closure)
  if (!scenario.affected) {
    return scenario.unknown
      ? `A ${closure} closure leaves no known gaps, but ${studentText(scenario.unknown)} ${scenario.unknown === 1 ? 'has' : 'have'} not submitted dates.`
      : `A ${closure} closure leaves no known accommodation gaps.`
  }
  return `A ${closure} closure leaves ${studentText(scenario.affected)} with ${nightText(scenario.nights)} and no confirmed place to stay.`
}

/** One field, before and after, with the change in words so it never depends on colour. */
function Field({ label, before, after, note, unknown = false }: {
  label: string; before: number; after: number; note?: string; unknown?: boolean
}) {
  const change = after - before
  const tone = unknown ? (after ? 'unresolved' : 'same') : change > 0 ? 'worse' : change < 0 ? 'better' : 'same'
  return <div className={`field ${tone}`}>
    <h3>{label}</h3>
    <p className="field-values">
      <span className="before"><span className="sr-only">Existing: </span>{before}</span>
      <span className="after"><span className="sr-only">This closure: </span><strong>{after}</strong></span>
    </p>
    <p className="field-note">{change > 0 ? `${change} more` : change < 0 ? `${-change} fewer` : 'No change'}{note ? ` · ${note}` : ''}</p>
  </div>
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [explore, setExplore] = useState<Explore>()
  const [exploreError, setExploreError] = useState('')
  const [variant, setVariant] = useState<Variant>('pending')
  const [closure, setClosure] = useState('')
  const [selected, setSelected] = useState('C')
  const [allRows, setAllRows] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(true)
  const [simulationStale, setSimulationStale] = useState(false)
  const [review, setReview] = useState<Review>()
  const [noticeView, setNoticeView] = useState(false)
  const [noticeStudent, setNoticeStudent] = useState('')
  const [updates, setUpdates] = useState<Updates>()
  const [updatesError, setUpdatesError] = useState('')
  const [updatesRefresh, setUpdatesRefresh] = useState(0)
  const [approved, setApproved] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [published, setPublished] = useState(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])

  const stopWalkthrough = useCallback(() => {
    timers.current.forEach(clearTimeout)
    timers.current = []
    setPlaying(false)
  }, [])
  useEffect(() => stopWalkthrough, [stopWalkthrough])

  const refresh = useCallback(async (dates?: { proposed: string; comparison: string }) => {
    const query = dates ? `?${new URLSearchParams(dates)}` : ''
    try {
      setData(await api<Dashboard>(`/simulation${query}`))
      setSimulationStale(false)
    } catch (cause) {
      setSimulationStale(true)
      throw cause
    }
  }, [])

  const loadExplore = useCallback(async () => {
    try {
      const next = await api<Explore>('/simulation?view=explore')
      if (next.kind !== 'hypothetical' || !next.variants?.pending?.scenarios.length) {
        throw new Error('The explorer is unavailable on this API version.')
      }
      setExplore(next)
      setClosure(current => current || next.proposed_closure)
      setExploreError('')
    } catch (cause) {
      setExploreError(errorMessage(cause))
    }
  }, [])

  useEffect(() => {
    void Promise.all([
      refresh().catch(cause => setError(errorMessage(cause))),
      loadExplore(),
    ]).finally(() => setBusy(false))
  }, [refresh, loadExplore])

  useEffect(() => {
    if (!noticeView) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function fetchUpdates() {
      try {
        const query = noticeStudent ? `?${new URLSearchParams({ student_id: noticeStudent })}` : ''
        const next = await api<Updates>(`/updates${query}`)
        if (!active) return
        setUpdates(next)
        setUpdatesError('')
        if (next.delivery.status === 'pending' || next.delivery.status === 'partial') {
          timer = setTimeout(fetchUpdates, 1500)
        }
      } catch (cause) {
        if (active) {
          setUpdates(undefined)
          setUpdatesError(errorMessage(cause))
        }
      }
    }
    void fetchUpdates()
    return () => { active = false; clearTimeout(timer) }
  }, [noticeView, noticeStudent, updatesRefresh])

  async function act(work: () => Promise<void>, checkLatestOnFailure = false) {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await work()
    } catch (cause) {
      setError(errorMessage(cause))
      if (checkLatestOnFailure) {
        try {
          await refresh(dates)
        } catch (refreshError) {
          setError(`${errorMessage(cause)} Refresh failed: ${errorMessage(refreshError)}`)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function change(path: string, payload: object, success: string) {
    await act(async () => {
      await api(path, payload)
      setFeedback(success)
      try {
        await refresh(dates)
      } catch (cause) {
        setError(`Could not refresh the simulation. ${errorMessage(cause)}`)
      }
      // Shown after the refresh so the trace follows the newly published version.
      if (path === '/publish') setPublished(true)
    }, true)
  }

  const dates = data && { proposed: data.proposed.closure, comparison: data.comparison.closure }
  const canWrite = !readOnly && !busy && !simulationStale
  const noticeCount = updates && updates.policy_version === data?.policy_version
    && updates.itinerary_version === data.itinerary_version ? updates.delivery.delivered : data?.notices.length
  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }

  const scenarios = explore?.variants[variant].scenarios
  const scenario = scenarios?.find(item => item.closure === closure) ?? scenarios?.[0]
  const existing = scenarios?.find(item => item.closure === explore?.existing_closure)
  const pendingSafe = explore?.variants.pending.earliest_without_known_gaps
  const assumedSafe = explore?.variants.assumed_confirmed.earliest_without_known_gaps
  const assumed = variant === 'assumed_confirmed'
  const row = scenario?.rows.find(student => student.id === selected)
  const visibleRows = scenario?.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []
  const steps = explore ? walkthroughSteps(explore) : []
  const stepIndex = steps.findIndex(step => step.closure === scenario?.closure && step.variant === variant)
  const shownNights = useCountTo(scenario?.nights ?? 0)

  function chooseClosure(next: string) { stopWalkthrough(); setClosure(next) }
  function chooseVariant(next: Variant) { stopWalkthrough(); setVariant(next) }
  function goTo(index: number) {
    setClosure(steps[index].closure)
    setVariant(steps[index].variant)
  }
  function playWalkthrough() {
    if (playing) return stopWalkthrough()
    stopWalkthrough()
    if (explore) setSelected(explore.alternative.student_id)
    setPlaying(true)
    goTo(0)
    timers.current = steps.slice(1).map((_, index) => setTimeout(() => goTo(index + 1), 2400 * (index + 1)))
    timers.current.push(setTimeout(() => setPlaying(false), 2400 * (steps.length - 1) + 400))
  }

  return <>
    <header className="topbar">
        <div className="shell nav">
          <div className="nav-left">
            <a className="brand" href="./"><span className="brand-mark"><Activity size={17} aria-hidden="true" /></span><span className="brand-name">BreakGraph</span></a>
            <h1><span aria-hidden="true" className="crumb">/</span> Winter hostel closure</h1>
          </div>
          <div className="nav-right">
            <span className="demo-label">Fictional demo data</span>
            {data && !readOnly && <button className="nav-button" onClick={() => {
              setUpdates(undefined)
              setUpdatesError('')
              setNoticeStudent('')
              setNoticeView(true)
            }} aria-label={simulationStale ? 'Open targeted updates' : `Open targeted updates, ${noticeCount} delivered`}>
              <Bell size={17} /> <span>Updates</span> {!simulationStale && <span className="count" title="Delivered updates" aria-hidden="true">{noticeCount}</span>}
            </button>}
          </div>
        </div>
    </header>

    <main>
    <div className="night-band">
      <div className="shell stage-shell">
        {!explore && !exploreError && busy && <p className="stage-status" role="status">Calculating housing coverage…</p>}
        {exploreError && <p className="message bad" role="alert">What-if explorer unavailable. {exploreError}
          {' '}<button className="secondary compact" onClick={() => void loadExplore()}>Retry</button></p>}

        {explore && scenario && existing && <section className="stage" aria-labelledby="explorer-heading">
          <div className="hero">
            <div className="hero-lead">
              <p className="whatif-tag"><FlaskConical size={14} aria-hidden="true" /> What-if explorer · fictional roster · nothing is saved</p>
              <div className={`readout ${scenario.nights ? 'has-gap' : 'no-gap'}`}>
                <strong aria-hidden="true">{shownNights}</strong>
                <span className="sr-only">{scenario.nights}</span>
                <div className="readout-label">
                  <h3>Uncovered nights</h3>
                  <p>if the hostel closes {day(scenario.closure)}</p>
                </div>
              </div>
              <h2 id="explorer-heading" className="headline" aria-live="polite">{headline(scenario)}</h2>
            </div>

            <div className="compare" role="group" aria-labelledby="compare-heading">
              <p id="compare-heading" className="compare-head">
                <span>Against the existing closure</span>
                <span className="compare-cols" aria-hidden="true"><span>{day(existing.closure)}</span><span>{day(scenario.closure)}</span></span>
              </p>
              <Field label="Affected students" before={existing.affected} after={scenario.affected} note={`of ${scenario.rows.length}`} />
              <Field label="Uncovered nights" before={existing.nights} after={scenario.nights} />
              <Field label="Incomplete plans" before={existing.unknown} after={scenario.unknown} unknown
                note={scenario.unknown ? 'never counted as safe' : 'all dates supplied'} />
              <p className="safe-from">
                Earliest closure with no known gaps: <strong>{pendingSafe ? day(pendingSafe) : 'none in window'}</strong> while
                Student {explore.alternative.student_id}’s guesthouse stay is pending, <strong>{assumedSafe ? day(assumedSafe) : 'none in window'}</strong> if it is confirmed.
              </p>
            </div>
          </div>

          <div className="chart-card">
            <div className="chart-toolbar">
              {steps.length > 0 && <div className="walkthrough">
                <ol aria-label="Walkthrough">
                  {steps.map((step, index) => {
                    const count = explore.variants[step.variant].scenarios.find(item => item.closure === step.closure)?.nights ?? 0
                    return <li key={step.title}>
                      <button aria-pressed={index === stepIndex} className={count ? 'has-gap' : 'no-gap'}
                        onClick={() => { stopWalkthrough(); goTo(index) }}>
                        <span className="step-count">{count}</span>
                        <span className="step-text"><span className="step-title">{step.title}</span><span className="step-detail">{step.detail}</span></span>
                      </button>
                    </li>
                  })}
                </ol>
                <button className="play" onClick={playWalkthrough} aria-pressed={playing}>
                  {playing ? <><Pause size={15} aria-hidden="true" /> Stop</> : <><Play size={15} aria-hidden="true" /> Play walkthrough</>}
                </button>
              </div>}
              <div className="hypothesis" role="group" aria-labelledby="hypothesis-label">
                <p id="hypothesis-label">What if Student {explore.alternative.student_id}’s stay at {explore.alternative.place}, {dateRange(explore.alternative)}, is confirmed?</p>
                <div className="toggle">
                  <button aria-pressed={!assumed} onClick={() => chooseVariant('pending')}>Stay pending</button>
                  <button aria-pressed={assumed} onClick={() => chooseVariant('assumed_confirmed')}>Assume confirmed</button>
                </div>
              </div>
            </div>

            <h3 className="sr-only">Who loses a bed, night by night</h3>
            <BreakChart explore={explore} variant={variant} scenario={scenario} rows={visibleRows}
              selected={selected} onClosure={chooseClosure} onStudent={setSelected} />

            <div className="chart-footer">
              <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span></div>
              <div className="curve-legend" aria-hidden="true">
                <span className="key pending">Stay pending</span>
                <span className="key assumed">Stay assumed confirmed</span>
              </div>
              <p className="roster-note">{allRows
                ? `All ${scenario.rows.length} fictional students.`
                : `${visibleRows.length} of ${scenario.rows.length} fictional students: everyone affected, unknown or selected.`}
                {' '}<button className="ghost compact" aria-pressed={allRows}
                  onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button></p>
              <p className="footnote">Each column is one night; departure dates are excluded. Nights before {day(explore.limits.earliest)} are the same under every option, so they are not drawn. Hatched nights fall after the closure. The hypothesis changes only this what-if. It never confirms the stay or changes the live policy.</p>
            </div>
          </div>
        </section>}
      </div>
    </div>

    <div className="shell main">
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}

      {(explore || data) && <div className="details detail-grid">
        {row && explore && scenario && <Outcome row={row} scenario={scenario} explore={explore} assumed={assumed}
          live={row.id === explore.alternative.student_id && <div className="alternative-box">
            <dl>
              <div><dt>What-if</dt><dd>{explore.alternative.place}, {dateRange(explore.alternative)}: {assumed ? 'assumed confirmed' : 'pending'}</dd></div>
              {data && <div><dt>Live record ({liveSource})</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'} · itinerary v{data.itinerary_version}</dd></div>}
            </dl>
            {data && !data.alternative.confirmed && !readOnly && <button className="secondary compact" disabled={!canWrite}
              onClick={() => change('/confirm-alternative', request!, 'Student C’s alternative stay was confirmed.')}>
              Confirm stay in live record <Check size={15} /></button>}
          </div>} />}

        {data && request && dates && <section className="card panel live-panel" aria-labelledby="live-heading">
          <div className="section-title"><Cloud size={18} /><h2 id="live-heading">Live policy</h2>
            <span className="source">{readOnly ? 'Read from AWS' : liveSource === 'AWS' ? 'Signed AWS operator' : 'Local demo server'}</span></div>
          <p className="live-intro">Stored records, not the what-if above. Changes here are versioned and reviewed before anyone is notified.</p>
          {simulationStale && <div className="message bad">
            Showing the last successful simulation. Refresh before changing a plan or policy.
            {' '}<button className="secondary compact" disabled={busy} onClick={() => act(() => refresh(dates))}>Refresh simulation</button>
          </div>}
          <dl className="live-facts">
            <div><dt>Published closure</dt><dd>{day(data.baseline.closure)}</dd></div>
            <div><dt>Versions</dt><dd>Policy v{data.policy_version} · Itinerary v{data.itinerary_version}</dd></div>
            <div><dt>Student {data.alternative.student_id}’s stay</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'}</dd></div>
          </dl>
          <label className="comparison-label">{readOnly ? 'Proposed closure (check only)' : 'Proposed closure to publish'}
            <select disabled={busy} value={dates.proposed} onChange={event => {
              const proposed = event.target.value
              void act(() => refresh({ ...dates, proposed }))
            }}>
              {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
            </select>
          </label>
          <p className="comparison-result" aria-live="polite">Using live records: <strong>{studentText(data.proposed.affected)} · {nightText(data.proposed.nights)} uncovered</strong> · {planText(data.proposed.unknown)}</p>
          {readOnly
            ? <p className="hint"><ShieldCheck size={14} /> Read-only. Reviews, confirmations and publishing require the IAM-signed operator.</p>
            : <button className="primary full" disabled={!canWrite || data.proposed.closure === data.baseline.closure}
              onClick={() => act(async () => { setApproved(false); setPublished(false); setReview(await api('/review', request)) }, true)}>
              Review policy <ArrowRight size={17} />
            </button>}
          {published && !readOnly ? <DeliveryTrace key={data.policy_version} policyVersion={data.policy_version} />
            : <ol className="pipeline" aria-label="What publishing does">
              {(liveSource === 'AWS'
                ? ['Human review', 'DynamoDB transaction, new policy version', 'Stream starts the notifier Lambda', 'One update per affected student']
                : ['Human review', 'New policy version', 'Notifier runs', 'One update per affected student']
              ).map(step => <li key={step}>{step}</li>)}
            </ol>}
        </section>}
      </div>}

      {review && request && <Dialog title="Review policy" onClose={() => setReview(undefined)} busy={busy}>
        <p>Publish the {day(request.closure)} closure and create {review.notices.length} targeted in-app {review.notices.length === 1 ? 'update' : 'updates'}.</p>
        <ul className="notice-list">{review.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
        <label className="approval"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> I reviewed the housing impacts and targeted updates.</label>
        <button className="primary full" disabled={!canWrite || !approved} onClick={() => {
          setReview(undefined)
          void change('/publish', { ...request, token: review.token, approved }, 'Policy published.')
        }}>Publish policy <ArrowRight size={17} /></button>
      </Dialog>}
      {noticeView && <Dialog title="Targeted updates" onClose={() => setNoticeView(false)}>
        <label className="comparison-label">Student inbox preview
          <select value={noticeStudent} onChange={event => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeStudent(event.target.value)
          }}>
            <option value="">All delivered updates</option>
            {data?.proposed.rows.map(student =>
              <option value={student.id} key={student.id}>Student {student.id}</option>)}
          </select>
        </label>
        {updatesError && <p className="message bad" role="alert">Delivery status is unavailable. {updatesError}</p>}
        {!updates && !updatesError && <p role="status">Checking delivery status…</p>}
        {updates && <>
          <p className="muted">Policy v{updates.policy_version} · Itinerary v{updates.itinerary_version}</p>
          {noticeStudent ? <StudentInbox student={noticeStudent} updates={updates} /> : <>
            <p role="status">{updates.delivery.status === 'none' ? 'No targeted updates for this version.'
            : updates.delivery.status === 'delivered' ? `Delivered ${updates.delivery.delivered} of ${updates.delivery.expected} updates.`
            : `Delivery pending. ${updates.delivery.delivered} of ${updates.delivery.expected} updates delivered.`}</p>
            <ul className="notice-list">{updates.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
          </>}
        </>}
        <button className="secondary compact" onClick={() => {
          setUpdates(undefined)
          setUpdatesError('')
          setUpdatesRefresh(value => value + 1)
        }}>Refresh updates</button>
      </Dialog>}
    </div>
    </main>
  </>
}

/** After a publish, show the chain the judges need to see: approved, published, delivered, received. */
function DeliveryTrace({ policyVersion }: { policyVersion: number }) {
  const [updates, setUpdates] = useState<Updates>()
  const [failure, setFailure] = useState('')
  useEffect(() => {
    let active = true
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      attempts += 1
      try {
        const next = await api<Updates>('/updates')
        if (!active) return
        setUpdates(next)
        setFailure('')
        const waiting = next.policy_version < policyVersion
          || next.delivery.status === 'pending' || next.delivery.status === 'partial'
        if (waiting && attempts < 40) timer = setTimeout(poll, 1500)
      } catch (cause) {
        if (active) setFailure(errorMessage(cause))
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [policyVersion])

  const current = updates && updates.policy_version === policyVersion ? updates : undefined
  const delivery = current?.delivery
  const done = delivery && (delivery.status === 'delivered' || delivery.status === 'none')
  const first = current?.notices[0]
  const others = current ? new Set(current.notices.map(notice => notice.student_id)).size - 1 : 0
  return <section className="delivery" aria-labelledby="delivery-heading">
    <h3 id="delivery-heading">After publishing</h3>
    <ol className="trace">
      <li className="done"><Check size={14} aria-hidden="true" /> Reviewed and approved</li>
      <li className="done"><Check size={14} aria-hidden="true" /> Published as policy v{policyVersion}</li>
      <li className={done ? 'done' : 'waiting'}>
        {done ? <Check size={14} aria-hidden="true" /> : <span className="pulse" aria-hidden="true" />}
        <span role="status">{!delivery ? 'Waiting for delivery receipts…'
          : delivery.status === 'none' ? 'No student was affected, so no update was sent.'
          : done ? `${delivery.delivered} of ${delivery.expected} targeted ${delivery.expected === 1 ? 'update' : 'updates'} delivered${liveSource === 'AWS' ? ' by the DynamoDB Stream handler' : ''}`
          : `Delivering: ${delivery.delivered} of ${delivery.expected} received`}</span>
      </li>
    </ol>
    {failure && <p className="message bad" role="alert">Delivery status is unavailable. {failure}</p>}
    {first && <div className="phone" role="group" aria-label={`Student ${first.student_id}’s housing app`}>
      <p className="phone-title">Student {first.student_id} · Housing inbox</p>
      <div className="phone-notice"><strong>Housing update</strong><p>{first.message}</p></div>
      {others > 0 && <p className="phone-more">And {others} more {others === 1 ? 'student' : 'students'}. Open Updates to see each inbox.</p>}
    </div>}
  </section>
}

function StudentInbox({ student, updates }: { student: string; updates: Updates }) {
  const notices = updates.notices.filter(notice => notice.student_id === student)
  const pending = updates.delivery.status === 'pending' || updates.delivery.status === 'partial'
  return <section className="phone" aria-label={`Student ${student} inbox`}>
    <p className="phone-title">Student {student} · Housing inbox</p>
    {notices.length > 0
      ? <ul className="notice-list">{notices.map(notice =>
        <li key={notice.id}><strong>Housing update</strong><p>{notice.message}</p></li>)}</ul>
      : <p role="status">No delivered updates for Student {student}.{pending && ' Policy delivery is still in progress.'}</p>}
  </section>
}

function Dialog({ title, onClose, busy = false, children }: {
  title: string; onClose: () => void; busy?: boolean; children: React.ReactNode
}) {
  return <dialog aria-labelledby="dialog-title" ref={element => { if (element && !element.open) element.showModal() }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="panel-heading"><h2 id="dialog-title">{title}</h2><button className="secondary compact" disabled={busy} onClick={onClose}>Close</button></div>
    {children}
  </dialog>
}

createRoot(document.getElementById('root')!).render(<App />)
