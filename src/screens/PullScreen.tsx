import { useParams } from 'react-router-dom'
import { TopBar } from '../components/TopBar'

export function PullScreen() {
  const { owner, repo, number } = useParams()
  return <TopBar title={`#${number}`} subtitle={`${owner}/${repo}`} back="/" />
}
