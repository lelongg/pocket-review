import { graphql } from './client'

const BATCH = 50

function markMutation(paths: string[], viewed: boolean) {
  const op = viewed ? 'markFileAsViewed' : 'unmarkFileAsViewed'
  const vars = paths.map((_, i) => `$p${i}: String!`).join(', ')
  const fields = paths.map((_, i) => `m${i}: ${op}(input: { pullRequestId: $id, path: $p${i} }) { clientMutationId }`).join(' ')
  return `mutation($id: ID!, ${vars}) { ${fields} }`
}

export async function sendViewed(id: string, paths: string[], viewed: boolean) {
  for (let i = 0; i < paths.length; i += BATCH) {
    const chunk = paths.slice(i, i + BATCH)
    const vars: Record<string, unknown> = { id }
    chunk.forEach((p, j) => (vars[`p${j}`] = p))
    await graphql(markMutation(chunk, viewed), vars)
  }
}
