// Folder trees (drawings, measurement groups). Pure functions over plain arrays: no DOM, no store.
import type { Folder } from './model'

/** Longest folder name and deepest nesting accepted. */
export const MAX_FOLDER_NAME = 200
export const MAX_FOLDER_DEPTH = 32

export interface TreeNode<T> {
  folder?: Folder
  item?: T
  children: TreeNode<T>[]
}

/**
 * Build a tree: folders first (by name), then items in their given order.
 * Items or folders whose parent is unknown go to the root.
 */
export function buildTree<T>(folders: readonly Folder[], items: readonly T[], parentOf: (item: T) => string | undefined): TreeNode<T>[] {
  const known = new Set(folders.map(f => f.id))
  const nodes = new Map<string, TreeNode<T>>(folders.map(f => [f.id, { folder: f, children: [] }]))
  const roots: TreeNode<T>[] = []
  const sorted = [...folders].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  for (const f of sorted) {
    const parent = f.parentId && known.has(f.parentId) ? nodes.get(f.parentId)! : undefined
    ;(parent ? parent.children : roots).push(nodes.get(f.id)!)
  }
  for (const it of items) {
    const pid = parentOf(it)
    const parent = pid && known.has(pid) ? nodes.get(pid)! : undefined
    ;(parent ? parent.children : roots).push({ item: it, children: [] })
  }
  return roots
}

/** The folder and all its sub-folders. */
export function subtreeIds(folders: readonly Folder[], id: string): Set<string> {
  const out = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
      out.add(f.id)
      grew = true
    }
  }
  return out
}

/** Folders from the root down to `id` (empty if unknown). Stops on a cycle. */
export function folderPath(folders: readonly Folder[], id: string | undefined): Folder[] {
  const byId = new Map(folders.map(f => [f.id, f]))
  const path: Folder[] = []
  const seen = new Set<string>()
  let cur = id ? byId.get(id) : undefined
  while (cur && !seen.has(cur.id) && path.length < MAX_FOLDER_DEPTH) {
    seen.add(cur.id)
    path.unshift(cur)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return path
}

/** "A \ B \ C" — the folder path as shown to the user. */
export function folderPathText(folders: readonly Folder[], id: string | undefined): string {
  return folderPath(folders, id)
    .map(f => f.name)
    .join(' \\ ')
}

/** Moving folder `id` under `target` would create a cycle (target is the folder itself or inside it). */
export function wouldCycle(folders: readonly Folder[], id: string, target: string | undefined): boolean {
  return !!target && subtreeIds(folders, id).has(target)
}

/**
 * Untrusted folders: drop duplicates, unknown parents become roots, cycles are broken.
 * Returns new objects; the input is not changed.
 */
export function sanitizeFolders(folders: readonly Folder[]): Folder[] {
  const out: Folder[] = []
  const ids = new Set<string>()
  for (const f of folders) {
    if (ids.has(f.id)) continue
    ids.add(f.id)
    out.push({ ...f })
  }
  for (const f of out) if (f.parentId && (!ids.has(f.parentId) || f.parentId === f.id)) delete f.parentId
  // break cycles: walk up from each folder; a revisit cuts the link
  const byId = new Map(out.map(f => [f.id, f]))
  for (const f of out) {
    const seen = new Set<string>([f.id])
    let cur = f
    let depth = 0
    while (cur.parentId) {
      const p = byId.get(cur.parentId)!
      if (seen.has(p.id) || ++depth > MAX_FOLDER_DEPTH) {
        delete cur.parentId
        break
      }
      seen.add(p.id)
      cur = p
    }
  }
  return out
}

/**
 * Find or create the folder chain `parts` (by name, case-insensitive) under `parentId`; mutates
 * `folders`. Returns the id of the deepest folder (undefined for an empty path).
 */
export function ensureFolderPath(folders: Folder[], parts: string[], make: (name: string, parentId: string | undefined) => Folder, parentId?: string): string | undefined {
  let parent = parentId
  for (const part of parts.slice(0, MAX_FOLDER_DEPTH)) {
    const name = part.trim().slice(0, MAX_FOLDER_NAME)
    if (!name) continue
    let f = folders.find(x => x.parentId === parent && x.name.toLowerCase() === name.toLowerCase())
    if (!f) {
      f = make(name, parent)
      folders.push(f)
    }
    parent = f.id
  }
  return parent
}

/** "A\B / C" → ["A", "B", "C"]: "\" or "/" in a folder name creates sub-folders. */
export function splitFolderPath(name: string): string[] {
  return name
    .split(/[\\/]/)
    .map(s => s.trim().slice(0, MAX_FOLDER_NAME))
    .filter(Boolean)
    .slice(0, MAX_FOLDER_DEPTH)
}
