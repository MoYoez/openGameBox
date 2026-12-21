import type { Attachment, Remote } from './api'
import { request, sendJSON } from './api'

export interface Project {
  id: number
  name: string
  description: string
  coverUrl?: string
  orgId: number | null
  workDir: string
  server: Remote | null
  createdAt: string
  updatedAt: string
}

export type NewProject = Pick<Project, 'name' | 'description'> & { template: string; attachments: Attachment[] }

const collection = '/v1/projects'
export const projectsKey = ['projects'] as const

export const listProjects = () => request<Project[]>(collection)
export const getProject = (id: string) => request<Project & { currentVersionId: string }>(collection + '/' + encodeURIComponent(id))
export const uploadProjectCover = (id: string, file: File) =>
  request<Project>(collection + '/' + encodeURIComponent(id) + '/cover', { method: 'PUT', body: file })
export const updateProject = (id: string, changes: { name?: string; workDir?: string; server?: Remote | null }) =>
  request<Project>(collection + '/' + encodeURIComponent(id), sendJSON('PATCH', changes))
// importProject makes a game from a project's files, a zip exported from this or another studio.
export const importProject = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return request<Project>('/v1/projects/import', { method: 'POST', body: form })
}
export const createProject = (project: NewProject) => request<Project>(collection, sendJSON('POST', project))
