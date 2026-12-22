/**
 * Queries SonarQube Cloud (or SonarQube Server) for live Quality Gate status
 * and unresolved issues so PowerCut agents can react to real findings.
 * Never fabricates a passing gate when credentials are missing.
 */
export async function fetchSonarStatus() {
  const hostUrl = (process.env.SONAR_HOST_URL || 'https://sonarcloud.io').replace(/\/+$/, '');
  const projectKey = (process.env.SONAR_PROJECT_KEY || '').trim();
  const token = (process.env.SONAR_TOKEN || '').trim();

  if (!projectKey || !token) {
    return {
      configured: false,
      qualityGate: 'NOT_CONFIGURED',
      issues: [],
      detail: 'Set SONAR_PROJECT_KEY and SONAR_TOKEN in .env to enable live SonarQube feedback.'
    };
  }

  const authHeader = `Basic ${Buffer.from(`${token}:`).toString('base64')}`;
  const headers = {
    Authorization: authHeader,
    Accept: 'application/json'
  };

  try {
    const gateUrl = `${hostUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`;
    const issuesUrl = `${hostUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=20`;

    const [gateRes, issuesRes] = await Promise.all([
      fetch(gateUrl, { headers, signal: AbortSignal.timeout(10000) }),
      fetch(issuesUrl, { headers, signal: AbortSignal.timeout(10000) })
    ]);

    if (!gateRes.ok || !issuesRes.ok) {
      return {
        configured: true,
        qualityGate: 'API_ERROR',
        issues: [],
        detail: `SonarQube API returned HTTP ${gateRes.status}/${issuesRes.status}.`
      };
    }

    const gateJson = await gateRes.json();
    const issuesJson = await issuesRes.json();

    const issues = (issuesJson.issues ?? []).map((issue) => ({
      key: issue.key,
      rule: issue.rule,
      severity: issue.severity,
      type: issue.type,
      component: issue.component,
      line: issue.line ?? null,
      message: issue.message
    }));

    return {
      configured: true,
      qualityGate: gateJson.projectStatus?.status ?? 'UNKNOWN',
      conditions: gateJson.projectStatus?.conditions ?? [],
      issues,
      detail: `Quality Gate: ${gateJson.projectStatus?.status ?? 'UNKNOWN'}, open issues: ${issues.length}`
    };
  } catch (error) {
    return {
      configured: true,
      qualityGate: 'UNREACHABLE',
      issues: [],
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}
