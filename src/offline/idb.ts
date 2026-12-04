const DB_NAME = 'pocket-review'
const VERSION = 1

export const DATA = 'query-data'
export const META = 'query-meta'

export type StoreName = typeof DATA | typeof META

let opening: Promise<IDBDatabase | null> | null = null

export function openDb(): Promise<IDBDatabase | null> {
  if (opening) return opening
  opening = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null)
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(DB_NAME, VERSION)
    } catch {
      return resolve(null)
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(DATA)) db.createObjectStore(DATA)
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      resolve(db)
    }
    req.onerror = () => resolve(null)
    req.onblocked = () => resolve(null)
  })
  return opening
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
  })
}

function result<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function get<T>(store: StoreName, key: string): Promise<T | undefined> {
  const db = await openDb()
  if (!db) return undefined
  return result(db.transaction(store, 'readonly').objectStore(store).get(key)) as Promise<T | undefined>
}

export async function getAll<T>(store: StoreName): Promise<[string, T][]> {
  const db = await openDb()
  if (!db) return []
  const os = db.transaction(store, 'readonly').objectStore(store)
  const [keys, values] = await Promise.all([result(os.getAllKeys()), result(os.getAll())])
  return keys.map((k, i) => [String(k), values[i] as T])
}

export async function write(ops: { store: StoreName; key: string; value?: unknown }[]): Promise<void> {
  if (!ops.length) return
  const db = await openDb()
  if (!db) return
  const stores = [...new Set(ops.map((o) => o.store))]
  const tx = db.transaction(stores, 'readwrite')
  for (const o of ops) {
    const os = tx.objectStore(o.store)
    if (o.value === undefined) os.delete(o.key)
    else os.put(o.value, o.key)
  }
  await done(tx)
}

export async function clear(stores: StoreName[]): Promise<void> {
  const db = await openDb()
  if (!db) return
  const tx = db.transaction(stores, 'readwrite')
  for (const s of stores) tx.objectStore(s).clear()
  await done(tx)
}
