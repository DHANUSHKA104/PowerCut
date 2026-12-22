import { redactSensitive } from './safety.mjs';

/**
 * Parses SonarQube Quality Gate, unresolved issues, and component measures JSON payloads.
 * @param {{ gateJson: object, issuesJson: object, measuresJson?: object }} payloads
 */
export function parseSonarResponses({ gateJson, issuesJson, measuresJson }) {
  const issues = (issuesJson?.issues ?? []).map((issue) => ({
    key: issue.key,
    rule: issue.rule,
    severity: issue.severity,
    type: issue.type,
    component: issue.component,
    line: issue.line ?? null,
    message: issue.message
  }));

  const measures = {};
  for (const m of measuresJson?.component?.measures ?? []) {
    measures[m.metric] = m.value;
  }

  const qualityGate = gateJson?.projectStatus?.status ?? 'UNKNOWN';
  const conditions = gateJson?.projectStatus?.conditions ?? [];

  return {
    configured: true,
    qualityGate,
    conditions,
    issues,
    measures,
    detail: `Quality Gate: ${qualityGate}, open issues: ${issues.length}`
  };
}

function stripTrailingSlashes(url) {
  let out = String(url || '');
  while (out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out;
}

/**
 * Queries SonarQube Cloud (or SonarQube Server) for live Quality Gate status,
 * unresolved issues, and metrics on the target branch.
 * Never fabricates a passing gate when credentials are missing or API fails.
 * @param {{ env?: Record<string, string | undefined>, fetchImpl?: typeof fetch }} [options]
 */
export async function fetchSonarStatus(options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;

  const hostUrl = stripTrailingSlashes(env.SONAR_HOST_URL || 'https://sonarcloud.io');
  const organization = (env.SONAR_ORGANIZATION || '').trim();
  const projectKey = (env.SONAR_PROJECT_KEY || '').trim();
  const token = (env.SONAR_TOKEN || '').trim();
  const branch = (env.SONAR_BRANCH || 'main').trim();

  if (!projectKey || !token) {
    return {
      configured: false,
      organization: organization || null,
      projectKey: projectKey || null,
      branch,
      qualityGate: 'NOT_CONFIGURED',
      conditions: [],
      issues: [],
      measures: {},
      detail: 'Set SONAR_PROJECT_KEY and SONAR_TOKEN in .env to enable live SonarQube feedback.'
    };
  }

  const authHeader = `Basic ${Buffer.from(`${token}:`).toString('base64')}`;
  const headers = {
    Authorization: authHeader,
    Accept: 'application/json'
  };

  try {
    const branchParam = branch ? `&branch=${encodeURIComponent(branch)}` : '';
    const gateUrl = `${hostUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}${branchParam}`;
    const issuesUrl = `${hostUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}${branchParam}&resolved=false&ps=20`;
    const measuresUrl = `${hostUrl}/api/measures/component?component=${encodeURIComponent(projectKey)}${branchParam}&metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage`;

    const [gateRes, issuesRes, measuresRes] = await Promise.all([
      fetchImpl(gateUrl, { headers, signal: AbortSignal.timeout(10000) }),
      fetchImpl(issuesUrl, { headers, signal: AbortSignal.timeout(10000) }),
      fetchImpl(measuresUrl, { headers, signal: AbortSignal.timeout(10000) })
    ]);

    if (!gateRes.ok || !issuesRes.ok) {
      return {
        configured: true,
        organization: organization || null,
        projectKey,
        branch,
        qualityGate: 'API_ERROR',
        conditions: [],
        issues: [],
        measures: {},
        detail: `SonarQube API returned HTTP ${gateRes.status}/${issuesRes.status}.`
      };
    }

    const [gateJson, issuesJson, measuresJson] = await Promise.all([
      gateRes.json(),
      issuesRes.json(),
      measuresRes.ok ? measuresRes.json() : Promise.resolve({})
    ]);

    return {
      organization: organization || null,
      projectKey,
      branch,
      ...parseSonarResponses({ gateJson, issuesJson, measuresJson })
    };
  } catch (error) {
    return {
      configured: true,
      organization: organization || null,
      projectKey,
      branch,
      qualityGate: 'UNREACHABLE',
      conditions: [],
      issues: [],
      measures: {},
      detail: redactSensitive(error instanceof Error ? error.message : String(error))
    };
  }
}
