/**
 * url-parser.service.js
 *
 * Parses any GitHub / GitLab / Bitbucket URL format into a
 * normalized descriptor used by the clone + detection pipeline.
 *
 * Supported input formats:
 *   https://github.com/user/repo
 *   https://github.com/user/repo.git
 *   https://github.com/user/repo/tree/main
 *   https://github.com/user/repo/tree/main/apps/react-vite
 *   https://github.com/user/repo/tree/feature/my-branch/subfolder
 *   https://gitlab.com/user/repo/-/tree/main/apps/web
 *   https://bitbucket.org/user/repo/src/main/frontend
 *
 * Returns:
 * {
 *   cloneUrl:  string,   // clean HTTPS clone URL (no /tree/...)
 *   branch:    string,   // branch name or 'HEAD'
 *   subdir:    string,   // subfolder path within repo or ''
 *   host:      string,   // 'github' | 'gitlab' | 'bitbucket'
 *   isSubdir:  boolean,
 *   original:  string    // original input for logs
 * }
 */

'use strict'

const KNOWN_BRANCHES = ['main', 'master', 'develop', 'dev', 'staging', 'production']

/**
 * Parse any repo URL into a normalized descriptor.
 * Throws if the URL is not a recognized Git host.
 */
function parseRepoUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('No repo URL provided')
  }

  const url = rawUrl.trim().replace(/\/$/, '')  // strip trailing slash

  // ── GitHub ───────────────────────────────────────────────
  // https://github.com/user/repo/tree/BRANCH/PATH
  const ghTree = url.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/tree\/([^/]+)(\/(.+))?$/
  )
  if (ghTree) {
    const [, user, repo, branch, , subpath] = ghTree
    return make('github', `https://github.com/${user}/${repo}.git`, branch, subpath || '', url)
  }

  // https://github.com/user/repo  (plain, no tree)
  const ghPlain = url.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/
  )
  if (ghPlain) {
    const [, user, repo] = ghPlain
    return make('github', `https://github.com/${user}/${repo}.git`, 'HEAD', '', url)
  }

  // ── GitLab ───────────────────────────────────────────────
  // https://gitlab.com/user/repo/-/tree/BRANCH/PATH
  const glTree = url.match(
    /^https:\/\/gitlab\.com\/(.+?)(?:\.git)?(?:\/-)?\/tree\/([^/]+)(\/(.+))?$/
  )
  if (glTree) {
    const [, path, branch, , subpath] = glTree
    return make('gitlab', `https://gitlab.com/${path}.git`, branch, subpath || '', url)
  }

  const glPlain = url.match(/^https:\/\/gitlab\.com\/(.+?)(?:\.git)?$/)
  if (glPlain) {
    return make('gitlab', `https://gitlab.com/${glPlain[1]}.git`, 'HEAD', '', url)
  }

  // ── Bitbucket ────────────────────────────────────────────
  // https://bitbucket.org/user/repo/src/BRANCH/PATH
  const bbSrc = url.match(
    /^https:\/\/bitbucket\.org\/([^/]+)\/([^/]+?)(?:\.git)?\/src\/([^/]+)(\/(.+))?$/
  )
  if (bbSrc) {
    const [, user, repo, branch, , subpath] = bbSrc
    return make('bitbucket', `https://bitbucket.org/${user}/${repo}.git`, branch, subpath || '', url)
  }

  const bbPlain = url.match(/^https:\/\/bitbucket\.org\/([^/]+)\/([^/]+?)(?:\.git)?$/)
  if (bbPlain) {
    const [, user, repo] = bbPlain
    return make('bitbucket', `https://bitbucket.org/${user}/${repo}.git`, 'HEAD', '', url)
  }

  throw new Error(
    `Unrecognized repo URL: "${url}"\n` +
    'Supported: github.com, gitlab.com, bitbucket.org'
  )
}

function make(host, cloneUrl, branch, subdir, original) {
  // Normalize subdir — strip leading/trailing slashes
  const cleanSubdir = (subdir || '').replace(/^\/+|\/+$/g, '')

  return {
    host,
    cloneUrl,
    branch:   branch || 'HEAD',
    subdir:   cleanSubdir,
    isSubdir: cleanSubdir.length > 0,
    original,
  }
}

/**
 * Validate that the cloneUrl is from an allowed host.
 * Used as a security gate before running git clone.
 */
function validateParsed(parsed) {
  const ALLOWED = /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\//
  if (!ALLOWED.test(parsed.cloneUrl)) {
    throw new Error(
      `Only GitHub, GitLab, and Bitbucket repositories are supported.\n` +
      `Got: ${parsed.cloneUrl}`
    )
  }
  return parsed
}

module.exports = { parseRepoUrl, validateParsed }
