import { useQuery, useQueryClient } from '@tanstack/react-query'
import { pullQuery } from '../../api/pull'
import type { PrRef, PullFile, PullRequest } from '../../api/types'
import { BottomSheet } from '../../components/BottomSheet'
import { Spinner } from '../../components/Spinner'
import { filesQuery, useSetViewed } from './api'
import { splitPath } from './model'
import './MarkViewedSheet.css'

const plural = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`

export function MarkViewedSheet({
  prRef,
  pr,
  files,
  paths,
  head,
  onDone,
}: {
  prRef: PrRef
  pr: PullRequest
  files: PullFile[]
  paths: string[]
  head: string | null
  onDone: (notice?: string) => void
}) {
  const setViewed = useSetViewed(prRef, pr)
  const qc = useQueryClient()
  const latest = useQuery({
    queryKey: ['mark-latest', prRef.owner, prRef.repo, prRef.number, head, paths],
    queryFn: async () => {
      await Promise.all([
        qc.fetchQuery({ ...pullQuery(prRef), persister: undefined, staleTime: 0 }),
        qc.fetchQuery({ ...filesQuery(prRef), persister: undefined, staleTime: 0 }),
      ])
      return true
    },
    persister: undefined,
    meta: { persist: false },
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  const inPull = new Set(files.map((f) => f.filename))
  const found = paths.filter((p) => inPull.has(p))
  const missing = paths.filter((p) => !inPull.has(p))
  const moved = !!head && !pr.head.sha.startsWith(head)

  const mark = () =>
    setViewed.mutate({ paths: found, viewed: true }, { onSuccess: (res) => onDone(res.queued ? `${plural(found.length)} will be marked as viewed once online` : `${plural(found.length)} marked as viewed`) })

  if (latest.isPending)
    return (
      <BottomSheet open onClose={() => onDone()} title="Mark files as viewed?">
        <Spinner label="Loading the latest files…" />
      </BottomSheet>
    )

  return (
    <BottomSheet open onClose={() => onDone()} title={`Mark ${plural(found.length)} as viewed?`}>
      <p className="mark-hint muted">This link lists files to mark as viewed on GitHub with your account.</p>
      {latest.isError && <p className="mark-warning">Couldn't load the latest files, so this list is checked against the copy saved on this device.</p>}
      {moved && <p className="mark-warning">The pull request has new commits since this list was made. Check that it still holds.</p>}
      <PathList paths={found} />
      {missing.length > 0 && (
        <>
          <p className="mark-hint muted">Not in this pull request, ignored:</p>
          <PathList paths={missing} />
        </>
      )}
      {setViewed.error && <p className="mark-error">Couldn't update viewed state: {setViewed.error.message}</p>}
      <div className="mark-actions">
        <button className="btn" onClick={() => onDone()}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={mark} disabled={!found.length || setViewed.isPending}>
          {setViewed.isPending ? 'Marking…' : 'Mark as viewed'}
        </button>
      </div>
    </BottomSheet>
  )
}

function PathList({ paths }: { paths: string[] }) {
  return (
    <ul className="mark-list">
      {paths.map((p) => {
        const { dir, base } = splitPath(p)
        return (
          <li key={p}>
            <span className="muted">{dir && `${dir}/`}</span>
            {base}
          </li>
        )
      })}
    </ul>
  )
}
