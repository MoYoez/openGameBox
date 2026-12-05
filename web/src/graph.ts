import type { Commit } from './api'

export interface Row {
  commit: Commit
  lane: 0 | 1
  above: boolean
  below: boolean
}

export function buildGraph(commits: Commit[], main: string) {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const base = (commit: Commit) => {
    let item = commit
    while (item.branch) item = byId.get(item.parents[0])!
    return item.id
  }
  const tips = new Set<string>()
  const seen = new Set<string>()
  for (const commit of commits) {
    if (commit.branch && !seen.has(commit.branch)) {
      seen.add(commit.branch)
      tips.add(commit.id)
    }
  }
  const behind = (commit: Commit) => commit.branch !== null && base(commit) !== main
  const history = (id: string) => {
    const found = new Set<string>()
    const walk = [id]
    while (walk.length) {
      const next = walk.pop()!
      if (found.has(next)) continue
      found.add(next)
      walk.push(...byId.get(next)!.parents)
    }
    return found
  }
  const mainChain: Commit[] = []
  for (let commit = byId.get(main); commit; commit = commit.parents[0] ? byId.get(commit.parents[0]) : undefined) mainChain.push(commit)
  const rows: Row[] = mainChain.flatMap(item => {
    const drafts = commits.filter(commit => commit.branch && base(commit) === item.id)
    const branches = [...new Set(drafts.map(commit => commit.branch))]
    return [
      ...branches.flatMap(branch => {
        const own = drafts.filter(commit => commit.branch === branch)
        return own.map((commit, index) => ({ commit, lane: 1 as const, above: index > 0, below: index < own.length - 1 }))
      }),
      { commit: item, lane: 0 as const, above: false, below: false },
    ]
  })
  return { byId, rows, tips, behind, history }
}
