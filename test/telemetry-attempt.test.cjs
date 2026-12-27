'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { TelemetryCollector } = loadTs('src/main/telemetry.ts');

const attr = (key, value) => ({ key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value } });

function apiRequests(agentId, sessionId, requests) {
  return {
    resourceLogs: [{
      resource: { attributes: [attr('agent.id', agentId)] },
      scopeLogs: [{
        logRecords: requests.map(({ model, effort }) => ({
          body: { stringValue: 'claude_code.api_request' },
          attributes: [attr('event.name', 'api_request'), attr('session.id', sessionId), attr('model', model),
            ...(effort ? [attr('effort', effort)] : [])]
        }))
      }]
    }]
  };
}

function metrics(agentId, sessionId, output, usd) {
  const point = (value, extra) => ({ asDouble: value, attributes: [attr('session.id', sessionId), ...extra] });
  return {
    resourceMetrics: [{
      resource: { attributes: [attr('agent.id', agentId)] },
      scopeMetrics: [{
        metrics: [
          { name: 'claude_code.token.usage', sum: { dataPoints: [point(output, [attr('type', 'output')])] } },
          { name: 'claude_code.cost.usage', sum: { dataPoints: [point(usd, [])] } }
        ]
      }]
    }]
  };
}

async function collector(t) {
  const telemetry = new TelemetryCollector({ host: '127.0.0.1', port: 0 });
  await telemetry.start();
  t.after(() => telemetry.stop());
  const post = async (kind, body) => {
    const response = await fetch(`${telemetry.endpoint()}/v1/${kind}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    await response.text();
  };
  return { telemetry, post };
}

test('api_request logs give the calls, the model and the effort', async (t) => {
  const { telemetry, post } = await collector(t);
  assert.equal(telemetry.getAgentCalls('a'), null);
  await post('logs', apiRequests('a', 's', [{ model: 'claude-sonnet-4-6[1m]', effort: 'medium' }]));
  await post('logs', apiRequests('a', 's', [{ model: 'claude-sonnet-4-6', effort: 'medium' }]));
  assert.deepEqual(telemetry.getAgentCalls('a'), { calls: 2, model: 'claude-sonnet-4-6', effort: 'medium', models: 1 });
});

test('of two models in one session, the one with the most calls is named', async (t) => {
  const { telemetry, post } = await collector(t);
  await post('logs', apiRequests('a', 's', [
    { model: 'claude-haiku-4-5' },
    { model: 'claude-opus-4-8', effort: 'high' },
    { model: 'claude-opus-4-8', effort: 'high' }
  ]));
  await post('metrics', metrics('a', 's', 50, 0.2));
  assert.deepEqual(telemetry.getAgentCalls('a'), { calls: 3, model: 'claude-opus-4-8', effort: 'high', models: 2 });
  assert.equal(telemetry.getLiveUsage('a').usd, 0.2);
});

test('a reused agent ID does not carry over the last run', async (t) => {
  const { telemetry, post } = await collector(t);
  const before = Date.now();
  await post('logs', apiRequests('a', 'old', [{ model: 'claude-opus-4-8' }]));
  await post('metrics', metrics('a', 'old', 50, 0.2));
  assert.equal(telemetry.figuresSince('a', before), true);
  telemetry.forgetAgent('a');
  assert.equal(telemetry.getAgentCalls('a'), null);
  assert.equal(telemetry.figuresSince('a', before), false);
  await post('logs', apiRequests('a', 'new', [{ model: 'claude-sonnet-4-6' }]));
  assert.deepEqual(telemetry.getAgentCalls('a'), { calls: 1, model: 'claude-sonnet-4-6', effort: undefined, models: 1 });
});

test('figures are new once both a call and a metric have arrived since then', async (t) => {
  const { telemetry, post } = await collector(t);
  const since = Date.now();
  await post('logs', apiRequests('a', 's', [{ model: 'claude-sonnet-4-6' }]));
  assert.equal(telemetry.figuresSince('a', since), false);
  await post('metrics', metrics('a', 's', 5, 0.1));
  assert.equal(telemetry.figuresSince('a', since), true);
  assert.equal(telemetry.figuresSince('a', Date.now() + 1000), false);
});
