import { expect, it } from 'vitest'
import { WEB_SNAPSHOT_SERIAL_PROJECT, webSnapshotProjects } from './web-snapshot-projects.ts'

it('isolates HMR from parallel snapshots while it rewrites client artifacts', () => {
  const hmr = 'apps/web/tests/hmr-live.e2e.ts'
  const projects = webSnapshotProjects(['apps/web/tests/**/*.e2e.ts'], [])
  const owners = projects.filter(project => project.test.include.includes(hmr))
  expect(owners.map(project => project.test.name)).toEqual([WEB_SNAPSHOT_SERIAL_PROJECT])
  expect(projects.find(project => project.test.name === 'web')?.test.exclude).toContain(hmr)
})
