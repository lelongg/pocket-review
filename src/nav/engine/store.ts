export interface NavStore {
  get<T>(bucket: Bucket, key: string): Promise<T | undefined>
  put(bucket: Bucket, key: string, value: unknown): Promise<void>
}

export type Bucket = 'blob' | 'analysis' | 'tree'

const BUCKETS: Bucket[] = ['blob', 'analysis', 'tree']

export function memoryStore(): NavStore {
  const maps = new Map<Bucket, Map<string, unknown>>(BUCKETS.map((b) => [b, new Map()]))
  return {
    async get<T>(bucket: Bucket, key: string) {
      return maps.get(bucket)!.get(key) as T | undefined
    },
    async put(bucket, key, value) {
      maps.get(bucket)!.set(key, value)
    },
  }
}

export function idbStore(name = 'pocket-review-nav'): NavStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null
  const open = () => {
    dbPromise ??= new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(name, 1)
        req.onupgradeneeded = () => {
          for (const b of BUCKETS) if (!req.result.objectStoreNames.contains(b)) req.result.createObjectStore(b)
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    return dbPromise
  }
  const fallback = memoryStore()
  return {
    async get<T>(bucket: Bucket, key: string) {
      const db = await open()
      if (!db) return fallback.get<T>(bucket, key)
      return new Promise<T | undefined>((resolve) => {
        try {
          const req = db.transaction(bucket, 'readonly').objectStore(bucket).get(key)
          req.onsuccess = () => resolve(req.result as T | undefined)
          req.onerror = () => resolve(undefined)
        } catch {
          resolve(undefined)
        }
      })
    },
    async put(bucket, key, value) {
      const db = await open()
      if (!db) return fallback.put(bucket, key, value)
      return new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(bucket, 'readwrite')
          tx.objectStore(bucket).put(value, key)
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    },
  }
}
