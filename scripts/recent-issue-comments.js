'use strict';

// Read a bounded, newest-first GitHub Issue comment window. The API response is
// reversed so callers retain the chronological order expected by their logic.
function recentIssueComments(gh, repository, issueNumber, limit = 100) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 100));
  const path = `repos/${repository}/issues/${Number(issueNumber)}/comments?per_page=${safeLimit}&sort=created&direction=desc`;
  const result = gh(['api', path]);
  const comments = result ? JSON.parse(result) : [];
  return Array.isArray(comments) ? comments.reverse() : [];
}

module.exports = { recentIssueComments };
