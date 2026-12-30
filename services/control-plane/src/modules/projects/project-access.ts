import { Project } from './project.model'

// Every user-facing lookup goes through here so that another account's project
// and one being deleted both look like a missing project.
export async function ownedProject(slug: unknown, userId: string) {
    if (typeof slug !== 'string') return null
    return Project.findOne({ slug, userId, deletingAt: null })
}
