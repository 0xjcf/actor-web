// @vitest-environment node
import { createLlmProvider } from '@actor-web/agent';
import { expect, it, vi } from 'vitest';
import { runShipmentInquiry } from './logistics-inquiry';

const shipment = {
  shipmentId: 'SHIP-42',
  status: 'route-assigned',
  providerFacility: 'East Depot',
} as const;

const providerFor = (fetch: typeof globalThis.fetch) =>
  createLlmProvider({
    endpoint: 'https://example.invalid/v1/chat/completions',
    model: 'scripted',
    fetch,
  });

function call(id: string, name: string, input: Record<string, string>) {
  const tool_calls = [
    { id, type: 'function', function: { name, arguments: JSON.stringify(input) } },
  ];
  return Response.json({
    choices: [{ message: { role: 'assistant', content: null, tool_calls } }],
  });
}

function finalJson(payload: unknown) {
  return Response.json({
    choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) } }],
  });
}

it('enforces observed 2-tool flow, keeps examples separate, and renders host-validated summary', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockImplementationOnce(async (_url, init) => {
      const observation = JSON.parse(String(init?.body)).messages.at(-1);
      const { facility } = JSON.parse(observation.content).output;
      return call('alerts', 'check_facility_alerts', { facility_name: facility });
    })
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: shipment.providerFacility,
        alerts_checked: true,
        alerts: ['Loading suspended by weather.'],
      })
    );

  await expect(
    runShipmentInquiry(shipment, ['Loading suspended by weather.'], providerFor(fetch))
  ).resolves.toBe(
    'SHIP-42: route-assigned. Last known facility: East Depot. Active alerts: Loading suspended by weather..'
  );

  const [first, second, third] = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(first.messages).toEqual([
    {
      role: 'system',
      content: expect.stringMatching(/get_shipment_status[\s\S]+check_facility_alerts/),
    },
    { role: 'user', content: '{"tracking_id":"SHIP-42"}' },
  ]);
  expect(first.messages[0].content).toContain('Examples in tool descriptions are not observations');
  expect(first.messages[0].content).toContain('Return one JSON value matching this schema:');
  expect(first.tools).toMatchObject([
    {
      type: 'function',
      function: { name: 'get_shipment_status', parameters: { required: ['tracking_id'] } },
    },
    {
      type: 'function',
      function: { name: 'check_facility_alerts', parameters: { required: ['facility_name'] } },
    },
  ]);
  const examples = (description: string) => {
    const [, label, ...pairs] = description.split('\n');
    expect(label).toContain('not observations from this task');
    return pairs.map((pair) => JSON.parse(pair));
  };
  expect(examples(first.tools[0].function.description)).toEqual([
    {
      input: { tracking_id: 'EXAMPLE-1' },
      result: { facility: 'Example Yard', status: 'in-transit' },
    },
  ]);
  expect(examples(first.tools[1].function.description)).toEqual([
    {
      input: { facility_name: 'Example Yard' },
      result: { alerts: ['Loading suspended by weather.'] },
    },
    { input: { facility_name: 'Example Dock' }, result: { alerts: [] } },
  ]);
  expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'lookup' });
  expect(JSON.parse(second.messages.at(-1).content)).toEqual({
    ok: true,
    output: { facility: 'East Depot', status: 'route-assigned' },
  });
  expect(third.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'alerts' });
  expect(JSON.parse(third.messages.at(-1).content)).toEqual({
    ok: true,
    output: { alerts: ['Loading suspended by weather.'] },
  });
  expect(JSON.stringify(third.messages)).not.toMatch(/EXAMPLE-1|Example Yard|Example Dock/);
});

it('renders checked-and-empty alerts distinctly when check_facility_alerts returns []', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: shipment.providerFacility,
        alerts_checked: true,
        alerts: [],
      })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).resolves.toBe(
    'SHIP-42: route-assigned. Last known facility: East Depot. No active alerts reported.'
  );
});

it('can finish from a status observation without claiming an alert lookup when the facility is null', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockImplementationOnce(async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body));
      expect(messages[0].content).toContain('skip the alert lookup');
      expect(JSON.parse(messages.at(-1).content).output).toEqual({
        status: shipment.status,
        facility: null,
      });
      return finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: null,
        alerts_checked: false,
        alerts: null,
      });
    });

  await expect(
    runShipmentInquiry({ ...shipment, providerFacility: null }, [], providerFor(fetch))
  ).resolves.toBe('SHIP-42: route-assigned. Facility unknown. Alerts were not checked.');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('refuses check_facility_alerts before get_shipment_status is observed (reversed order)', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).rejects.toMatchObject({
    code: 'STATUS_NOT_OBSERVED',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('refuses check_facility_alerts with an unobserved or illustrative facility after status is observed', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: 'Example Yard' })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).rejects.toMatchObject({
    code: 'LOOKUP_DENIED',
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('refuses check_facility_alerts when the observed facility is null', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: 'East Depot' })
    );

  await expect(
    runShipmentInquiry({ ...shipment, providerFacility: null }, [], providerFor(fetch))
  ).rejects.toMatchObject({
    code: 'FACILITY_MISSING',
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects early final output before get_shipment_status is observed', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
    finalJson({
      tracking_id: shipment.shipmentId,
      status: shipment.status,
      facility: shipment.providerFacility,
      alerts_checked: false,
      alerts: null,
    })
  );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).rejects.toMatchObject({
    code: 'STATUS_NOT_OBSERVED',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects claiming alerts were checked when check_facility_alerts was not observed', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: null,
        alerts_checked: true,
        alerts: [],
      })
    );

  await expect(
    runShipmentInquiry({ ...shipment, providerFacility: null }, [], providerFor(fetch))
  ).rejects.toMatchObject({
    code: 'ALERTS_NOT_OBSERVED',
  });
});

it('rejects claiming alerts were unchecked when check_facility_alerts was observed', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: shipment.providerFacility,
        alerts_checked: false,
        alerts: null,
      })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).rejects.toMatchObject({
    code: 'ALERTS_CHECK_CONFLICT',
  });
});

it('rejects mismatched status, facility, or alert list against observed tool receipts', async () => {
  const mismatchedStatus = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: 'delivered',
        facility: shipment.providerFacility,
        alerts_checked: true,
        alerts: [],
      })
    );
  await expect(
    runShipmentInquiry(shipment, [], providerFor(mismatchedStatus))
  ).rejects.toMatchObject({
    code: 'STATUS_MISMATCH',
  });

  const mismatchedFacility = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: 'Example Yard',
        alerts_checked: true,
        alerts: [],
      })
    );
  await expect(
    runShipmentInquiry(shipment, [], providerFor(mismatchedFacility))
  ).rejects.toMatchObject({
    code: 'FACILITY_MISMATCH',
  });

  const mismatchedAlerts = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      call('alerts', 'check_facility_alerts', { facility_name: shipment.providerFacility })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: shipment.providerFacility,
        alerts_checked: true,
        alerts: ['Fabricated delay'],
      })
    );
  await expect(
    runShipmentInquiry(shipment, [], providerFor(mismatchedAlerts))
  ).rejects.toMatchObject({
    code: 'ALERTS_MISMATCH',
  });
});

it('rejects claiming checked alerts when facility is known but check_facility_alerts was never called', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: shipment.providerFacility,
        alerts_checked: true,
        alerts: [],
      })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(fetch))).rejects.toMatchObject({
    code: 'ALERTS_NOT_OBSERVED',
  });
});

it('rejects non-JSON final output or naming alerts alongside alerts_checked: false', async () => {
  const plainText = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { role: 'assistant', content: 'SHIP-42 is route-assigned.' } }],
      })
    );

  await expect(runShipmentInquiry(shipment, [], providerFor(plainText))).rejects.toMatchObject({
    code: 'INVALID_JSON',
  });

  const alertsWithFalseFlag = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      call('lookup', 'get_shipment_status', { tracking_id: shipment.shipmentId })
    )
    .mockResolvedValueOnce(
      finalJson({
        tracking_id: shipment.shipmentId,
        status: shipment.status,
        facility: null,
        alerts_checked: false,
        alerts: ['Weather delay'],
      })
    );

  await expect(
    runShipmentInquiry(
      { ...shipment, providerFacility: null },
      [],
      providerFor(alertsWithFalseFlag)
    )
  ).rejects.toMatchObject({
    code: 'SCHEMA_MISMATCH',
  });
});
