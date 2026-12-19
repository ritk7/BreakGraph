import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, AlertCircle, ArrowRight, Bell, CalendarDays, Check,
  CircleHelp, GitCompareArrows, Moon, Play, ShieldCheck, Users,
} from 'lucide-react'
import { api, readOnly } from './api'
import type { Dashboard, DateRange, Replay, Review, StudentImpact, Updates } from './api'
import '@fontsource-variable/inter'
import './style.css'

const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const day = (iso: string) => formatDate.format(new Date(iso))
const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const nightText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'
const optionsBetween = (start: string, end: string) => {
  const cursor = new Date(start)
  const days: string[] = []
  while (cursor <= new Date(end)) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

function Status({ row }: { row: StudentImpact }) {
  if (row.status === 'unknown') return <span className="status unknown"><CircleHelp size={14} /> Unresolved</span>
  if (row.status === 'covered') return <span className="status covered"><Check size={14} /> Covered</span>
  return <span className="status affected"><AlertCircle size={14} /> {nightText(row.nights ?? 0)} uncovered</span>
}

function Timeline({ rows, roster, closure, selected, onSelect }: {
  rows: StudentImpact[]; roster: StudentImpact[]; closure: string; selected: string
  onSelect: (id: string) => void
}) {
  const dates = roster.flatMap(row => row.required ? [row.required.start, row.required.end] : []).sort()
  const lastDate = dates.at(-1)
  const nights = dates[0] && lastDate ? optionsBetween(dates[0], lastDate).slice(0, -1) : []
  return <div className="timeline-wrap">
    <table className="timeline">
      <caption className="sr-only">Accommodation coverage by night and fictional student</caption>
      <thead><tr><th scope="col">Student</th>{nights.map(night =>
        <th scope="col" className={night === closure ? 'closure' : ''} key={night}>
          <span className="sr-only">{day(night)}{night === closure ? ', first closed night' : ''}</span>
          <span aria-hidden="true"><span className="night-month">{day(night).split(' ')[0]} </span>{Number(night.slice(-2))}</span>
        </th>)}
        <th scope="col" className="plan-column">Plan status</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} className={row.id === selected ? 'selected-row' : ''}>
        <th scope="row">
          <button className="student-row" aria-pressed={row.id === selected} onClick={() => onSelect(row.id)}>Student {row.id}</button>
          <small className="row-hostel">{row.hostel}</small>
          <small className="row-mobile-status">{row.status === 'unknown' ? 'Unresolved' : row.status === 'covered' ? 'Covered' : `${row.nights} uncovered`}</small>
        </th>
        {nights.map(night => {
          const within = (range: DateRange) => range.start <= night && night < range.end
          const gap = row.gaps.some(within)
          const kind = row.coverage.find(within)?.kind
          let label = 'Outside required stay'
          if (!row.required) label = 'Unknown'
          else if (within(row.required)) {
            const coverageLabels = { hostel: 'Hostel', alternative: 'Alternative', exception: 'Exception' }
            label = gap ? 'Uncovered' : kind ? coverageLabels[kind] : 'Covered'
          }
          const style = label === 'Outside required stay' ? 'none'
            : label === 'Uncovered' ? 'gap' : label === 'Unknown' ? 'uncertain' : kind
          return <td className={night === closure ? 'closure' : ''} key={night}>
            <span className={`night ${style}`} title={label}>
              <span className="sr-only">{label}</span>
              <span aria-hidden="true">{gap ? '!' : !row.required ? '?' : label === 'Outside required stay' ? '·' : label[0]}</span>
            </span>
          </td>
        })}
        <td className="plan-column"><Status row={row} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

function App() {
  const [data, setData] = useState<Dashboard>()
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
  const [replay, setReplay] = useState<Replay>()
  const [replayStep, setReplayStep] = useState<number>()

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

  useEffect(() => {
    void refresh().catch(cause => setError(errorMessage(cause))).finally(() => setBusy(false))
  }, [refresh])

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
    }, true)
  }

  const dates = data && { proposed: data.proposed.closure, comparison: data.comparison.closure }
  const replaying = replay !== undefined && replayStep !== undefined
  const step = replaying ? replay.steps[replayStep] : undefined
  const scenario = step?.scenario ?? data?.proposed
  const alternative = step && replay
    ? { ...replay.alternative, confirmed: step.alternative_confirmed }
    : data?.alternative
  const existingClosure = replaying ? replay.existing_closure : data?.baseline.closure
  const canWrite = !replaying && !readOnly && !busy && !simulationStale
  const noticeCount = updates && updates.policy_version === data?.policy_version
    && updates.itinerary_version === data.itinerary_version ? updates.delivery.delivered : data?.notices.length
  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }
  const row = scenario?.rows.find(student => student.id === selected)
  const visibleRows = scenario?.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []

  function startReplay() {
    return act(async () => {
      const next = replay ?? await api<Replay>('/simulation?view=replay')
      if (!next.steps?.length) throw new Error('The replay is unavailable on this API version.')
      setReplay(next)
      setSelected(next.alternative.student_id)
      setAllRows(false)
      setReplayStep(0)
    })
  }

  return <>
    <header className="topbar">
      <div className="shell nav">
        <a className="brand" href="./"><span className="brand-mark"><Activity size={21} /></span>BreakGraph</a>
        <div className="nav-right">
          <span className="demo-label">Fictional demo data</span>
          {data && !replaying && !readOnly && <button className="nav-button" onClick={() => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeStudent('')
            setNoticeView(true)
          }} aria-label="Open targeted updates">
            <Bell size={17} /> <span>Updates</span> {!simulationStale && <span className="count" title="Delivered updates">{noticeCount}</span>}
          </button>}
        </div>
      </div>
    </header>
    <main className="shell main">
      <div className="page-heading">
        <div><h1>Winter Housing Simulator</h1><p>See who needs a place to stay before changing hostel closure dates.</p></div>
        {data && request && <div className="page-actions">
          <button className="secondary" disabled={busy}
            onClick={() => replaying ? setReplayStep(undefined) : void startReplay()}>
            {!replaying && <Play size={16} />} {replaying ? 'Return to simulator' : 'Replay demo'}
          </button>
          {!replaying && !readOnly && <button className="primary" disabled={!canWrite || data.proposed.closure === data.baseline.closure}
            onClick={() => act(async () => { setApproved(false); setReview(await api('/review', request)) }, true)}>
            Review policy <ArrowRight size={17} />
          </button>}
        </div>}
      </div>
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}
      {simulationStale && !replaying && <div className="message bad">
        {data ? 'Showing the last successful simulation. Refresh before changing a plan or policy.' : 'The simulation is unavailable.'}
        {' '}<button className="secondary compact" disabled={busy} onClick={() => act(() => refresh(dates))}>Refresh simulation</button>
      </div>}
      {!data && busy && <p role="status">Calculating housing coverage…</p>}
      {data && request && dates && scenario && alternative && existingClosure && <>
        <section className="card hero" aria-labelledby="timeline-heading">
          <div className="hero-heading">
            <div>
              <h2 id="timeline-heading">Accommodation timeline</h2>
              <p>Proposed closure begins on {day(scenario.closure)}.</p>
            </div>
            <button className="secondary compact" aria-pressed={allRows}
              onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button>
          </div>

          {replaying ? <>
            <p className="replay-context">Fictional replay · existing closure {day(existingClosure)} · read-only</p>
            <div className="replay-steps" role="group" aria-label="Uncovered nights by replay step">
              {replay.steps.map(({ scenario: outcome, alternative_confirmed: confirmed }, index) =>
                <button key={`${outcome.closure}-${confirmed}`} className="replay-step" aria-pressed={replayStep === index}
                  onClick={() => setReplayStep(index)}>
                  <span>{day(outcome.closure)}{confirmed ? ' + stay' : ' closure'}</span>
                  <strong>{outcome.nights}</strong>
                  <span>Uncovered nights</span>
                </button>
              )}
            </div>
          </> : <div className="dates" aria-label="Closure dates">
            <div className="date-field"><CalendarDays size={18} /><div><span>Existing closure</span><strong>{day(existingClosure)}</strong></div></div>
            <div className="date-field"><CalendarDays size={18} /><label>Proposed closure
              <select disabled={busy} value={dates.proposed} onChange={event => {
                const proposed = event.target.value
                void act(() => refresh({ ...dates, proposed }))
              }}>
                {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
              </select>
            </label></div>
            <div className="date-field date-window"><ShieldCheck size={18} /><div><span>Operating window</span><strong>{day(data.limits.earliest)}–{day(data.limits.latest)}</strong></div></div>
          </div>}

          <div className="stats" aria-label="Proposed impact" aria-live="polite">
            <div className="stat"><Users size={17} /><div><h3>Affected students</h3><strong>{scenario.affected}</strong></div></div>
            <div className="stat"><Moon size={17} /><div><h3>Uncovered nights</h3><strong>{scenario.nights}</strong></div></div>
            <div className={scenario.unknown ? 'stat unresolved' : 'stat'}><CircleHelp size={17} />
              <div><h3>Incomplete plans</h3><strong>{scenario.unknown}</strong><p>{scenario.unknown ? 'Unresolved' : 'All dates supplied'}</p></div>
            </div>
          </div>
          <Timeline rows={visibleRows} roster={scenario.rows} closure={scenario.closure} selected={selected} onSelect={setSelected} />
          <div className="timeline-caption">
            <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span><span className="none">· Outside stay</span></div>
            <p>Each column is one night. Departure dates are excluded.</p>
          </div>
        </section>

        <div className={replaying ? 'details' : 'details detail-grid'}>
          {row && <section className="card panel student-detail" aria-labelledby="student-heading">
            <div className="panel-heading">
              <div>
                <h2 id="student-heading">Student {row.id}</h2>
                <p>{row.required ? `${row.hostel} · Departs ${day(row.required.end)}` : row.hostel}</p>
              </div>
              <Status row={row} />
            </div>
            <p className="reason">{row.reason}</p>
            {row.gaps.length > 0 && <p className="reason">Uncovered ranges (end date excluded) {row.gaps.map(dateRange).join(', ')}.</p>}
            {row.id === alternative.student_id && <div className="alternative-box">
              <p><strong>{alternative.confirmed ? 'Alternative confirmed' : 'Pending alternative'}</strong><br />{dateRange(alternative)} at Cedar Guesthouse</p>
              {!replaying && !alternative.confirmed && !readOnly && <button className="secondary compact" disabled={!canWrite}
                onClick={() => change('/confirm-alternative', request, 'Student C’s alternative stay was confirmed.')}>
                Confirm alternative <Check size={15} /></button>}
            </div>}
          </section>}
          {!replaying && <section className="card panel">
            <div className="section-title"><GitCompareArrows size={18} /><h2>Compare a closure</h2></div>
            <label className="comparison-label">Comparison date
              <select disabled={busy} value={dates.comparison} onChange={event => {
                const comparison = event.target.value
                void act(() => refresh({ ...dates, comparison }))
              }}>
                {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
              </select>
            </label>
            <p className="comparison-result" aria-live="polite"><strong>{data.comparison.affected} affected · {nightText(data.comparison.nights)} uncovered</strong></p>
            <p className="muted">{data.comparison.unknown} incomplete {data.comparison.unknown === 1 ? 'plan' : 'plans'}</p>
            <button className="secondary full" disabled={busy || data.proposed.closure === data.comparison.closure}
              onClick={() => act(() => refresh({ ...dates, proposed: dates.comparison }))}>Use comparison date <ArrowRight size={16} /></button>
          </section>}
        </div>
        {!replaying && <footer>Policy v{data.policy_version} <span>·</span> Itinerary v{data.itinerary_version}
          {readOnly && <><span>·</span> Hosted read-only demo</>}</footer>}
      </>}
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
    </main>
  </>
}

function StudentInbox({ student, updates }: { student: string; updates: Updates }) {
  const notices = updates.notices.filter(notice => notice.student_id === student)
  const pending = updates.delivery.status === 'pending' || updates.delivery.status === 'partial'
  return <section className="notice-list" aria-label={`Student ${student} inbox`}>
    <p className="font-semibold">Student {student} · Inbox</p>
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
