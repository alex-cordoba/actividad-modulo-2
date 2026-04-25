const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, PutCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');

const region = process.env.AWS_REGION_TARGET || process.env.AWS_REGION;
const TABLE = process.env.DYNAMODB_TABLE;
const SENDER = process.env.SES_SENDER;
const RECIPIENT = process.env.SES_RECIPIENT;

// Single counter item shared across all Lambda invocations.
// Atomic ADD updates guarantee no lost increments under concurrency.
const STATS_PK = '__STATS__';
const STATS_SK = 'counters';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
const ses = new SESClient({ region });

async function putItem(item) {
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: item,
  }));
}

async function incrementCounter(eventType) {
  const attrName = eventType === 'Emergency'
    ? 'total_emergency_events'
    : 'total_position_events';

  const result = await ddb.send(new UpdateCommand({
    TableName: TABLE,
    Key: { vehicle_plate: STATS_PK, timestamp_event: STATS_SK },
    UpdateExpression: `ADD ${attrName} :one`,
    ExpressionAttributeValues: { ':one': 1 },
    ReturnValues: 'ALL_NEW',
  }));

  return {
    total_emergency_events: Number(result.Attributes?.total_emergency_events ?? 0),
    total_position_events: Number(result.Attributes?.total_position_events ?? 0),
  };
}

async function sendEmergencyEmail(event) {
  const subject = `[EMERGENCY] Vehicle ${event.vehicle_plate}`;
  const body = [
    'An emergency event was received.',
    '',
    `Vehicle: ${event.vehicle_plate}`,
    `Latitude: ${event.coordinates?.latitude}`,
    `Longitude: ${event.coordinates?.longitude}`,
    `Status: ${event.status}`,
  ].join('\n');

  const result = await ses.send(new SendEmailCommand({
    Source: SENDER,
    Destination: { ToAddresses: [RECIPIENT] },
    Message: {
      Subject: { Data: subject, Charset: 'UTF-8' },
      Body: { Text: { Data: body, Charset: 'UTF-8' } },
    },
  }));

  return result.MessageId;
}

async function processRecord(record) {
  const event = JSON.parse(record.body);

  // SentTimestamp = moment API Gateway called SendMessage on SQS.
  // Server-side proxy for "API Gateway received request".
  const sqsSentEpochMs = Number(record.attributes?.SentTimestamp);
  const apiGwReceivedAt = new Date(sqsSentEpochMs).toISOString();

  // Increment global counter atomically for every processed record.
  const totals = await incrementCounter(event.type);

  if (event.type !== 'Emergency') {
    return;
  }

  const messageId = await sendEmergencyEmail(event);
  const sesEmailSentAt = new Date().toISOString();

  await putItem({
    vehicle_plate: event.vehicle_plate,
    timestamp_event: apiGwReceivedAt,
    event_type: 'EMERGENCY_PROCESSED',
    coordinates: event.coordinates,
    ses_email_sent_at: sesEmailSentAt,
    ses_message_id: messageId,
    total_emergency_events: totals.total_emergency_events,
    total_position_events: totals.total_position_events,
  });

  console.log(JSON.stringify({
    level: 'info',
    message: 'emergency_processed',
    vehicle_plate: event.vehicle_plate,
    api_gw_received_at: apiGwReceivedAt,
    ses_email_sent_at: sesEmailSentAt,
    ses_message_id: messageId,
    total_emergency_events: totals.total_emergency_events,
    total_position_events: totals.total_position_events,
  }));
}

exports.handler = async (sqsEvent) => {
  const batchItemFailures = [];

  await Promise.allSettled(sqsEvent.Records.map(async (record) => {
    try {
      await processRecord(record);

      const event = JSON.parse(record.body);
      console.log(JSON.stringify({
        level: 'info',
        message: 'request_processed',
        type: event.type,
        vehicle_plate: event.vehicle_plate,
        messageId: record.messageId,
        processed_at: new Date().toISOString(),
      }));
    } catch (err) {
      console.error(JSON.stringify({
        level: 'error',
        message: 'record_failed',
        messageId: record.messageId,
        error: err.message,
      }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }));

  return { batchItemFailures };
};
