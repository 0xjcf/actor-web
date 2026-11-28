import { createLlmProvider } from '@actor-web/agent';
import { runShipmentInquiry } from './logistics-inquiry';

let turn = 0;

// Capture the serialized request at the fetch boundary without opening a connection.
const preview = createLlmProvider({
  endpoint: 'https://example.invalid/v1/chat/completions',
  model: 'offline-preview',
  fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    if (turn === 0) {
      console.log(JSON.stringify(body, null, 2));
      turn++;
      return Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_status',
                  type: 'function',
                  function: {
                    name: 'get_shipment_status',
                    arguments: JSON.stringify({ tracking_id: 'SHIP-42' }),
                  },
                },
              ],
            },
          },
        ],
      });
    }
    if (turn === 1) {
      const receipt = JSON.parse(body.messages.at(-1)?.content ?? '{}') as {
        output?: { facility?: string | null };
      };
      turn++;
      return Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_alerts',
                  type: 'function',
                  function: {
                    name: 'check_facility_alerts',
                    arguments: JSON.stringify({ facility_name: receipt.output?.facility ?? '' }),
                  },
                },
              ],
            },
          },
        ],
      });
    }
    const statusReceipt = JSON.parse(body.messages.at(-3)?.content ?? '{}') as {
      output?: { status?: string; facility?: string | null };
    };
    const alertsReceipt = JSON.parse(body.messages.at(-1)?.content ?? '{}') as {
      output?: { alerts?: string[] };
    };
    return Response.json({
      choices: [
        {
          message: {
            role: 'assistant',
            content: JSON.stringify({
              tracking_id: 'SHIP-42',
              status: statusReceipt.output?.status ?? '',
              facility: statusReceipt.output?.facility ?? null,
              alerts_checked: true,
              alerts: alertsReceipt.output?.alerts ?? [],
            }),
          },
        },
      ],
    });
  },
});

await runShipmentInquiry(
  { shipmentId: 'SHIP-42', status: 'route-assigned', providerFacility: 'East Depot' },
  [],
  preview
);
