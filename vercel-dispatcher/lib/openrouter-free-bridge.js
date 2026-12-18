// Model credential transport for GitHub Actions -> Vercel Office.
// This never confers a tool permission. GitHub OIDC and existing Office RBAC remain authoritative.
const WORKFLOW_WHITELIST = /\.github\/workflows\/(?:quantdeus-hourly-openclaw|agent-role-cron|qa-self-heal|seven-priority-cycle|news-manifest-cycle|growth-site-cycle|telegram-bot|site-agent-replies|openclaw-admin-smoke|emh-marketing-qa-stress|daily-swarm-learning|octet-squad)\.yml(?:@|$)/;

export function openRouterBridge(req, claims, {vercelInternal = false} = {}) {
  const requested = String(req?.headers?.['x-quantdeus-openrouter-only'] || '').trim() === 'true';
  const suppliedKey = String(req?.headers?.['x-quantdeus-openrouter-key'] || '').trim();
  const suppliedMode = String(req?.headers?.['x-quantdeus-openrouter-mode'] || '').trim();
  if (!requested) {
    if (suppliedKey || suppliedMode) {
      throw Object.assign(new Error('openrouter_unexpected_credential'), {status: 403});
    }
    return {enabled:false,key:'',mode:'none'};
  }

  const mode = suppliedMode || 'free';
  if (!['free','auto'].includes(mode)) {
    throw Object.assign(new Error('openrouter_route_mode_invalid'), {status:400});
  }

  const workflowRef = String(claims?.workflow_ref || claims?.job_workflow_ref || '');
  if (
    vercelInternal ||
    claims?.repository !== 'quantdeus/quantdeus.github.io' ||
    claims?.ref !== 'refs/heads/main' ||
    !WORKFLOW_WHITELIST.test(workflowRef)
  ) {
    throw Object.assign(new Error('openrouter_route_requires_main_workflow_oidc'), {status:403});
  }

  // Auto Router may select billable models. Keep it limited to an explicit
  // workflow_dispatch on the research role runner; scheduled cycles stay free-only.
  if (
    mode === 'auto' &&
    (!/\.github\/workflows\/agent-role-cron\.yml(?:@|$)/.test(workflowRef) ||
      claims?.event_name !== 'workflow_dispatch')
  ) {
    throw Object.assign(new Error('openrouter_auto_requires_manual_agent_role_dispatch'), {status:403});
  }

  if (!/^[A-Za-z0-9._-]{20,256}$/.test(suppliedKey)) {
    throw Object.assign(new Error('openrouter_route_key_missing_or_invalid'), {status:503});
  }

  return {
    enabled:true,
    key:suppliedKey,
    mode,
    model:mode === 'auto' ? 'openrouter/auto' : 'openrouter/free'
  };
}
