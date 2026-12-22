import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSonarStatus, parseSonarResponses } from '../src/sonar-adapter.mjs';

test('fetchSonarStatus returns NOT_CONFIGURED when project key or token is missing', async () => {
  const result = await fetchSonarStatus({
    env: { SONAR_HOST_URL: 'https://sonarcloud.io', SONAR_PROJECT_KEY: '', SONAR_TOKEN: '' }
  });
  assert.equal(result.configured, false);
  assert.equal(result.qualityGate, 'NOT_CONFIGURED');
  assert.deepEqual(result.issues, []);
});

test('fetchSonarStatus parses live-shaped Quality Gate, issues, and measures on main', async () => {
  const requestedUrls = [];
  const result = await fetchSonarStatus({
    env: {
      SONAR_HOST_URL: 'https://sonarcloud.io',
      SONAR_ORGANIZATION: 'dhanushka104',
      SONAR_PROJECT_KEY: 'DHANUSHKA104_PowerCut',
      SONAR_TOKEN: 'dummy_sonar_val',
      SONAR_BRANCH: 'main'
    },
    fetchImpl: async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes('project_status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            projectStatus: {
              status: 'OK',
              conditions: [{ metricKey: 'new_bugs', status: 'OK', actualValue: '0' }]
            }
          })
        };
      }
      if (String(url).includes('issues/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            issues: [
              {
                key: 'AX1',
                rule: 'javascript:S1854',
                severity: 'MAJOR',
                type: 'CODE_SMELL',
                component: 'src/cli.mjs',
                line: 10,
                message: 'Remove unused assignment'
              }
            ]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          component: {
            measures: [
              { metric: 'bugs', value: '0' },
              { metric: 'coverage', value: '84.5' }
            ]
          }
        })
      };
    }
  });

  assert.equal(result.configured, true);
  assert.equal(result.qualityGate, 'OK');
  assert.equal(result.issues.length, 1);
  assert.equal(result.measures.bugs, '0');
  assert.equal(result.measures.coverage, '84.5');
  assert.ok(requestedUrls.every((u) => u.includes('branch=main')));
});

test('fetchSonarStatus reports API_ERROR cleanly without leaking token', async () => {
  const result = await fetchSonarStatus({
    env: {
      SONAR_PROJECT_KEY: 'DHANUSHKA104_PowerCut',
      SONAR_TOKEN: 'dummy_sonar_val'
    },
    fetchImpl: async () => ({ ok: false, status: 401 })
  });

  assert.equal(result.configured, true);
  assert.equal(result.qualityGate, 'API_ERROR');
  assert.equal(result.detail.includes('dummy_sonar_val'), false);
});

test('parseSonarResponses handles ERROR quality gate accurately', () => {
  const parsed = parseSonarResponses({
    gateJson: { projectStatus: { status: 'ERROR', conditions: [] } },
    issuesJson: { issues: [] },
    measuresJson: {}
  });
  assert.equal(parsed.qualityGate, 'ERROR');
});
