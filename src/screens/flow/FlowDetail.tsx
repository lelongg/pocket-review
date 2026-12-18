import { Link } from 'react-router-dom'
import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import { promotionLabels, stageLabel, type Config, type FlowConfig } from './config'
import type { FlowData, Pin, PullRequest } from './load'
import { branchDisplay, currentSoak, currentStage, daysBetween, evictedStage, isStale, shortSha, stageText, summarize } from './model'

function ghPath(url: string) {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url)
  return m ? `/${m[1]}/${m[2]}/pull/${m[3]}` : null
}

export function FlowDetail({
  pr,
  data,
  flow,
  config,
  now,
  onClose,
  onOpen,
}: {
  pr: PullRequest
  data: FlowData
  flow: FlowConfig
  config: Config
  now: number
  onClose: () => void
  onOpen: (n: number) => void
}) {
  const stage = stageText(flow, pr)
  const soak = currentSoak(flow, pr)
  const review = ghPath(pr.url)
  const cur = currentStage(pr)
  const labels = promotionLabels(flow)
  const embeds = data.pullRequests.filter((p) => p.embeddedIn.includes(pr.number))
  const evicted = evictedStage(pr)
  return (
    <BottomSheet
      open
      onClose={onClose}
      title={
        <span className="fl-d-title">
          <span className="muted">#{pr.number}</span> {pr.title}
        </span>
      }
    >
      <div className="fl-detail">
        <div className="fl-d-meta">
          {flow.branches.length > 0 && <span className={`fl-stage tone-${stage.tone}`}>{stage.text}</span>}
          <span>{pr.author}</span>
          {pr.isMerged && <em className="tone-done">merged</em>}
          {pr.isDraft && <em className="muted">draft</em>}
          <code className="muted">{pr.headBranch}</code>
        </div>
        <div className="fl-d-actions">
          {review && (
            <Link className="btn btn-primary" to={review}>
              <Icon name="pr" size={16} /> Review
            </Link>
          )}
          <a className="btn" href={pr.url} target="_blank" rel="noreferrer">
            <Icon name="external" size={16} /> GitHub
          </a>
          {pr.evictionIssue && (
            <a className="btn fl-btn-danger" href={pr.evictionIssue.url} target="_blank" rel="noreferrer">
              <Icon name="alert" size={16} /> Eviction issue
            </a>
          )}
        </div>

        {flow.branches.length > 0 && (
          <section>
            <h3>Branches</h3>
            <ul className="fl-d-list">
              {flow.branches.map((b, i) => {
                const p = pr.branches[i]
                if (p?.kind === 'complete')
                  return (
                    <li key={b.name}>
                      <span className="tone-success">✓</span> {branchDisplay(b)}
                    </li>
                  )
                if (p?.kind === 'partial')
                  return (
                    <li key={b.name}>
                      <span className="tone-warning">~</span> {branchDisplay(b)}{' '}
                      <span className="tone-warning">
                        {p.integrated}/{p.total} commits: an earlier version, at <code>{shortSha(p.version)}</code>
                      </span>
                    </li>
                  )
                return (
                  <li key={b.name} className="muted">
                    · {branchDisplay(b)}
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {flow.promotionStages.length > 0 && (
          <section>
            <h3>Promotion</h3>
            <ul className="fl-d-list">
              {cur.kind === 'none' && <li className="muted">No integration branch</li>}
              {cur.kind === 'carried' && (
                <li className="tone-warning">
                  On {labels[cur.index]} through{' '}
                  <button className="link-btn" onClick={() => onOpen(cur.by)}>
                    #{cur.by}
                  </button>
                  , no branch of its own
                </li>
              )}
              {(cur.kind === 'at' || cur.kind === 'several') &&
                pr.stageBranches.map((rev, i) =>
                  rev ? (
                    <li key={i}>
                      <code>
                        {flow.promotionStages[i]}_{pr.number}
                      </code>{' '}
                      at <code>{shortSha(rev)}</code>
                      {rev !== pr.head && <span className="tone-warning"> · the pull request has newer commits</span>}
                    </li>
                  ) : null,
                )}
              {cur.kind === 'several' && <li className="tone-danger">Several integration branches</li>}
              {evicted !== null && pr.evictionIssue && (
                <li className="tone-danger">
                  Evicted from {labels[evicted]} by the integration rebuild: {pr.evictionIssue.cause ?? 'conflicts'}
                  {pr.evictionIssue.files.length > 0 && (
                    <ul className="fl-d-files">
                      {pr.evictionIssue.files.map((f) => (
                        <li key={f}>
                          <code>{f}</code>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )}
              {pr.stackedOn !== null && pr.isBehindBase && (
                <li className="tone-warning">
                  Based on an older head of{' '}
                  <button className="link-btn" onClick={() => onOpen(pr.stackedOn as number)}>
                    #{pr.stackedOn}
                  </button>
                  : merge its branch or update the branch on GitHub
                </li>
              )}
              {embeds.map((e) => (
                <li key={e.number} className="muted">
                  └ embeds{' '}
                  <button className="link-btn" onClick={() => onOpen(e.number)}>
                    #{e.number}
                  </button>{' '}
                  {e.title}
                </li>
              ))}
            </ul>
          </section>
        )}

        {pr.overlaps.length > 0 && (
          <section>
            <h3>Changes the same files as</h3>
            <ul className="fl-d-list">
              {pr.overlaps.map((o) => {
                const other = data.pullRequests.find((p) => p.number === o.number)
                return (
                  <li key={o.number}>
                    <button className="fl-d-overlap" onClick={() => onOpen(o.number)}>
                      <span className="tone-warning">#{o.number}</span> {other?.title}
                      <Icon name="chevronRight" size={14} className="fg-muted" />
                    </button>
                    <ul className="fl-d-files">
                      {o.files.slice(0, 4).map((f) => (
                        <li key={f}>
                          <code>{f}</code>
                        </li>
                      ))}
                      {o.files.length > 4 && <li className="muted">+{o.files.length - 4} more</li>}
                    </ul>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        <section>
          <h3>Deployments</h3>
          {data.targets.map((t, ti) => (
            <TargetBlock key={t.name} name={t.name} images={t.images} pins={pr.deployments[ti] ?? []} earlier={pr.earlierVersions[ti] ?? []} now={now} />
          ))}
          {soak && (
            <p className="fl-d-soak">
              In stage {stageLabel(flow, soak.stage)} since {soak.entered.date} ({daysBetween(soak.entered.timestamp, now)} d)
              {isStale(flow, pr, soak, config.staleAfterDays, now) && <strong className="tone-danger"> ! more than {config.staleAfterDays} d</strong>}
            </p>
          )}
        </section>
      </div>
    </BottomSheet>
  )
}

function TargetBlock({ name, images, pins, earlier, now }: { name: string; images: string[]; pins: (Pin | null)[]; earlier: (string | null)[]; now: number }) {
  const s = summarize(pins)
  const tone = s.kind === 'complete' ? 'success' : s.kind === 'partial' ? 'warning' : 'muted'
  return (
    <div className="fl-d-target">
      <div className="fl-d-target-head">
        <strong>{name}</strong>
        <span className={`tone-${tone}`}>
          {s.kind === 'absent' ? '·' : `${s.kind === 'partial' ? s.deployed : pins.length}/${pins.length} · ${daysBetween(s.first.timestamp, now)} d`}
        </span>
      </div>
      <ul className="fl-d-images">
        {images.map((img, i) => {
          const pin = pins[i]
          return (
            <li key={img}>
              <span className="fl-d-image">{img}</span>
              {pin ? (
                <span className="tone-success">
                  {daysBetween(pin.timestamp, now)} d <span className="muted">since {pin.date}</span>
                </span>
              ) : earlier[i] ? (
                <span className="tone-warning">
                  earlier version <code>{shortSha(earlier[i] as string)}</code>
                </span>
              ) : (
                <span className="muted">·</span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
