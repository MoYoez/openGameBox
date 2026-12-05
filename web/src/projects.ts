import type { Attachment, Remote } from './api'
import { request, sendJSON } from './api'

export interface Project {
  id: number
  name: string
  description: string
  currentVersionId: string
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
export const getProject = (id: string) => request<Project>(collection + '/' + encodeURIComponent(id))
export const updateProject = (id: string, changes: { name?: string; workDir?: string; server?: Remote | null }) =>
  request<Project>(collection + '/' + encodeURIComponent(id), sendJSON('PATCH', changes))
export const createProject = (project: NewProject) => request<Project>(collection, sendJSON('POST', project))
