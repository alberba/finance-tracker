import { describe, expect, it, vi } from 'vitest'
import { findValidatedPullRequest } from '../../.github/scripts/reuse-pr-validation.mjs'

function scenario() {
  const pull = {
    merged_at: '2026-10-23T18:00:00Z',
    merge_commit_sha: 'merge',
    base: { ref: 'main' },
    head: { sha: 'pr-head' },
  }
  const run = {
    id: 42,
    conclusion: 'success',
    head_sha: 'pr-head',
    html_url: 'https://example.test/run/42',
  }
  const api = vi
    .fn()
    .mockResolvedValueOnce([pull])
    .mockResolvedValueOnce({ workflow_runs: [run] })
  const readTree = vi.fn().mockResolvedValue('validated-tree\n')
  const options = {
    repository: 'owner/repo',
    sha: 'merge',
    tree: 'validated-tree',
    branch: 'main',
    api,
    readTree,
  }
  return { pull, run, options, api, readTree }
}

describe('reuse of successful PR validation', () => {
  it('reuses a successful PR run only when the tested merge tree matches the push', async () => {
    const { options, api } = scenario()
    await expect(findValidatedPullRequest(options)).resolves.toBe('https://example.test/run/42')
    expect(api).toHaveBeenLastCalledWith(
      expect.stringContaining('event=pull_request&status=success&head_sha=pr-head'),
    )
  })

  it('requires fresh validation when merging changes the tree', async () => {
    const { options } = scenario()
    await expect(
      findValidatedPullRequest({ ...options, tree: 'different-tree' }),
    ).resolves.toBeUndefined()
  })
})
