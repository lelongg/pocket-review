import { useQuery } from '@tanstack/react-query'
import { rest } from './client'
import type { User } from './types'

export function useViewer(enabled = true) {
  return useQuery({
    queryKey: ['viewer'],
    queryFn: () => rest<User>('/user'),
    enabled,
    staleTime: Infinity,
  })
}
